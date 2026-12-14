'use strict';
/** Roles, permisos, alcance de datos y protecciones de seguridad. */
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { setup, agent, jpeg, expectOk, db } = require('./helpers');

let app; let ids;
test.before(async () => { ({ app, ids } = await setup()); });
test.after(async () => { await db.destroy(); });

async function webRequest(name) {
  const c = await agent(app);
  const r = await c.multipart('/solicitar', {
    service_type: 'diagnostico', problem_description: `Equipo de ${name} no enciende correctamente.`,
    equipment: { type: 'notebook' }, client: { first_name: name, last_name: 'Prueba', phone: '11 4444-0000' }, privacy_consent: 'on',
  }, [{ buffer: await jpeg(), name: 'foto.jpg' }]);
  expectOk(r, 'solicitud');
  const conf = await c.get('/solicitud/confirmacion');
  const number = /PC-\d{4}-\d{4}/.exec(conf.text)[0];
  await c.refresh('/mi-ticket');
  const t = await db('tickets').where({ number }).first();
  return { c, t };
}

test('numeración correlativa y único por ticket', async () => {
  const a = await webRequest('Ana');
  const b = await webRequest('Beto');
  const y = new Date().getFullYear();
  assert.equal(a.t.number, `PC-${y}-0001`);
  assert.equal(b.t.number, `PC-${y}-0002`);
});

test('el cliente solo puede ver y operar su propio ticket', async () => {
  const a = await webRequest('Carla');
  const b = await webRequest('Diego');
  const admin = await agent(app, 'admin.test');
  await admin.form(`/panel/tickets/${b.t.id}/presupuesto`, { 'items[0][item_type]': 'servicio', 'items[0][description]': 'Diagnóstico', 'items[0][unit_price]': '10000', and_send: '1' });
  const fileB = await db('attachments').where({ ticket_id: b.t.id }).first();
  const docB = await db('documents').where({ ticket_id: b.t.id }).first();
  const quoteB = await db('quotes').where({ ticket_id: b.t.id }).first();
  assert.equal((await a.c.get(`/mi-ticket/archivos/${fileB.id}`)).status, 404);
  assert.equal((await a.c.get(`/mi-ticket/documentos/${docB.id}.pdf`)).status, 404);
  const r = await a.c.form(`/mi-ticket/presupuestos/${quoteB.id}/decidir`, { decision: 'aceptar', signer_name: 'Carla Prueba', signer_doc: '20111222', accept: 'on' });
  assert.ok([404, 409].includes(r.status), `no puede decidir presupuestos ajenos (${r.status})`);
  assert.equal((await db('quotes').where({ id: quoteB.id }).first()).status, 'enviado');
  assert.equal((await b.c.get(`/mi-ticket/documentos/${docB.id}.pdf`)).status, 200, 'el dueño sí puede');
  // el cliente no accede al panel interno
  const p = await a.c.get('/panel/tickets');
  assert.equal(p.status, 302);
  assert.equal(p.headers.location, '/acceso');
  const post = await a.c.form(`/panel/tickets/${b.t.id}/pagos`, { amount: '1', method: 'efectivo' });
  assert.equal(post.status, 403);
});

test('comerciales: cada vendedor ve solo sus clientes y operaciones', async () => {
  const v1 = await agent(app, 'vendedor1.test');
  const v2 = await agent(app, 'vendedor2.test');
  let r = await v1.form('/panel/clientes', { first_name: 'Eva', last_name: 'Cliente', phone: '11 3333-2222', doc_number: '27999888', privacy_consent: 'on' });
  expectOk(r, 'cliente v1');
  const client = await db('clients').where({ doc_number: '27999888' }).first();
  assert.equal(client.captured_by_user_id, ids.sales1, 'se registra quién captó al cliente');
  r = await v1.multipart('/panel/tickets', { client_mode: 'existente', client_id: client.id, service_type: 'armado_upgrade', problem_description: 'Upgrade de placa de video y fuente.', equipment: { type: 'pc_escritorio' } });
  expectOk(r, 'ticket v1');
  const t = await db('tickets').where({ client_id: client.id }).first();
  assert.equal(t.seller_id, ids.sales1);
  assert.equal(t.channel, 'comercial');
  // el comercial prepara y envía presupuestos de sus tickets
  r = await v1.form(`/panel/tickets/${t.id}/presupuesto`, { 'items[0][item_type]': 'repuesto', 'items[0][description]': 'Fuente 650 W', 'items[0][unit_price]': '80000', and_send: '1' });
  expectOk(r, 'presupuesto v1');
  // seguimiento y venta
  expectOk(await v1.form(`/panel/tickets/${t.id}/seguimientos`, { contact_channel: 'whatsapp', notes: 'Se envió presupuesto por WhatsApp', next_contact_at: '2026-12-20T10:00' }), 'seguimiento');
  expectOk(await v1.form('/comercial/ventas', { client_id: client.id, ticket_id: t.id, concept: 'Mouse gamer', amount: '25.000' }), 'venta');
  assert.equal(Number((await db('sales').where({ seller_id: ids.sales1 }).first()).amount_cents), 2500000);
  // vendedor 2 no ve nada de esto
  assert.equal((await v2.get(`/panel/tickets/${t.id}`)).status, 403);
  assert.equal((await v2.get(`/panel/clientes/${client.id}`)).status, 403);
  assert.ok(!(await v2.get('/panel/tickets?vista=todos')).text.includes(t.number));
  assert.ok(!(await v2.get('/comercial/ventas')).text.includes('Mouse gamer'));
  r = await v2.multipart('/panel/tickets', { client_mode: 'existente', client_id: client.id, service_type: 'otro', problem_description: 'Intento con cliente ajeno', equipment: { type: 'otro' } });
  assert.equal(r.status, 403);
  r = await v2.form('/comercial/ventas', { client_id: client.id, concept: 'Venta ajena', amount: '1000' });
  assert.equal(r.status, 403);
  // el comercial no registra pagos, recepciones, OT ni accede a administración
  assert.equal((await v1.form(`/panel/tickets/${t.id}/pagos`, { amount: '1', method: 'efectivo' })).status, 403);
  assert.equal((await v1.form(`/panel/tickets/${t.id}/retiro`, {})).status, 403);
  assert.equal((await v1.form(`/panel/tickets/${t.id}/orden-trabajo`, {})).status, 403);
  assert.equal((await v1.get('/admin')).status, 403);
  assert.equal((await v1.get('/admin/auditoria')).status, 403);
});

test('técnicos: solo tickets asignados y solo acciones técnicas', async () => {
  const { t } = await webRequest('Fede');
  const tech = await agent(app, 'tecnico.test');
  const tech2 = await agent(app, 'tecnico2.test');
  const admin = await agent(app, 'admin.test');
  assert.equal((await tech.get(`/panel/tickets/${t.id}`)).status, 403, 'no asignado');
  expectOk(await admin.form(`/panel/tickets/${t.id}/tecnico`, { technician_id: ids.tech }), 'asignar');
  assert.equal((await tech.get(`/panel/tickets/${t.id}`)).status, 200);
  assert.equal((await tech2.get(`/panel/tickets/${t.id}`)).status, 403, 'otro técnico no lo ve');
  const page = await tech.get(`/panel/tickets/${t.id}`);
  assert.ok(!page.text.includes('11 4444-0000'), 'el técnico no ve los datos de contacto del cliente');
  assert.equal((await tech.form(`/panel/tickets/${t.id}/presupuesto`, { 'items[0][item_type]': 'servicio', 'items[0][description]': 'x', 'items[0][unit_price]': '1' })).status, 403);
  assert.equal((await tech.form(`/panel/tickets/${t.id}/pagos`, { amount: '1', method: 'efectivo' })).status, 403);
  assert.equal((await tech.form(`/panel/tickets/${t.id}/cerrar`)).status, 403);
  assert.equal((await tech.form(`/panel/tickets/${t.id}/estado`, { to_status: 'cancelado', notes: 'prueba' })).status, 403);
  assert.equal((await tech.get('/admin')).status, 403);
  assert.equal((await tech.get('/comercial')).status, 403);
  // administración no carga tareas técnicas en nombre del técnico
  assert.equal((await admin.form(`/panel/tickets/${t.id}/tareas`, { description: 'x', minutes: '1' })).status, 403);
});

test('reglas del circuito: transiciones inválidas y cambios manuales', async () => {
  const { t } = await webRequest('Gabi');
  const admin = await agent(app, 'admin.test');
  let r = await admin.form(`/panel/tickets/${t.id}/cerrar`);
  assert.equal(r.status, 409, 'no se cierra un ticket no entregado');
  r = await admin.form(`/panel/tickets/${t.id}/pagos`, { amount: '100', method: 'efectivo' });
  assert.equal(r.status, 409, 'no hay pagos sin presupuesto aceptado');
  r = await admin.form(`/panel/tickets/${t.id}/estado`, { to_status: 'entregado', notes: 'forzar entrega' });
  assert.equal(r.status, 409, 'no se puede forzar un estado fuera de las transiciones permitidas');
  r = await admin.form(`/panel/tickets/${t.id}/estado`, { to_status: 'cancelado', notes: 'Cliente desistió por teléfono', visible: 'on' });
  expectOk(r, 'cancelar');
  const h = await db('status_history').where({ ticket_id: t.id, to_status: 'cancelado' }).first();
  assert.equal(h.event, 'cambio_manual');
  assert.match(h.actor_label, /Ana Administradora/);
});

test('seguridad: CSRF, autenticación, archivos y desactivación de usuarios', async () => {
  const admin = await agent(app, 'admin.test');
  const { t } = await webRequest('Hugo');
  // CSRF obligatorio
  let r = await admin.post(`/panel/tickets/${t.id}/observaciones`).set('Accept', 'application/json').type('form').send({ notes: 'sin token' });
  assert.equal(r.status, 403);
  assert.equal(r.body.code, 'csrf');
  // anónimo
  const anon = await agent(app);
  r = await anon.form(`/panel/tickets/${t.id}/observaciones`, { notes: 'hola' });
  assert.equal(r.status, 403);
  assert.equal((await request(app).get('/admin')).headers.location, '/acceso');
  // login fallido queda auditado
  const bad = request.agent(app);
  const lp = await bad.get('/acceso');
  r = await bad.post('/acceso').type('form').send({ _csrf: /name="_csrf" value="([a-f0-9]+)"/.exec(lp.text)[1], username: 'admin.test', password: 'incorrecta' });
  assert.equal(r.headers.location, '/acceso');
  assert.ok(await db('audit_log').where({ action: 'auth.login_fallido' }).first());
  // archivo ejecutable disfrazado de imagen
  r = await admin.multipart(`/panel/tickets/${t.id}/archivos`, { category: 'documento' }, [{ buffer: Buffer.from('MZ\x90\x00\x03\x00\x00\x00binario'), name: 'virus.jpg' }]);
  assert.equal(r.status, 400);
  // un HTML subido se descarga como adjunto (no se ejecuta en el navegador)
  r = await admin.multipart(`/panel/tickets/${t.id}/archivos`, { category: 'documento' }, [{ buffer: Buffer.from('<html><script>alert(1)</script></html>'), name: 'reporte.html' }]);
  expectOk(r, 'html');
  const f = await db('attachments').where({ ticket_id: t.id, original_name: 'reporte.html' }).first();
  r = await admin.get(`/panel/tickets/${t.id}/archivos/${f.id}`);
  assert.match(r.headers['content-disposition'], /^attachment/);
  assert.equal(r.headers['content-type'], 'application/octet-stream');
  // EXIF eliminado de las fotos (se re-codifican)
  const img = await db('attachments').where({ ticket_id: t.id, is_image: true }).first();
  assert.equal(img.mime, 'image/jpeg');
  // cabeceras de seguridad
  r = await request(app).get('/');
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(r.headers['x-frame-options'], 'SAMEORIGIN');
  // usuario desactivado pierde el acceso
  const v2 = await agent(app, 'vendedor2.test');
  expectOk(await admin.form(`/admin/usuarios/${ids.sales2}/estado`, { active: '0' }), 'desactivar');
  assert.equal((await v2.get('/comercial')).status, 302);
  // política de contraseñas
  r = await admin.form('/admin/usuarios', { username: 'debil', full_name: 'Clave Débil', role: 'tecnico', password: '1234' });
  assert.equal(r.status, 400);
});

test('el código de acceso puede regenerarse y el anterior deja de funcionar', async () => {
  const c = await agent(app);
  await c.multipart('/solicitar', { service_type: 'software', problem_description: 'Reinstalar Windows y drivers.', equipment: { type: 'notebook' }, client: { first_name: 'Inés', last_name: 'Prueba', phone: '1144440000' }, privacy_consent: 'on' });
  const conf = await c.get('/solicitud/confirmacion');
  const number = /PC-\d{4}-\d{4}/.exec(conf.text)[0];
  const oldCode = /<div class="code">([A-Z0-9-]+)<\/div>/.exec(conf.text)[1];
  const t = await db('tickets').where({ number }).first();
  const admin = await agent(app, 'admin.test');
  const r = await admin.form(`/panel/tickets/${t.id}/codigo`);
  expectOk(r, 'regenerar');
  const page = await admin.get(`/panel/tickets/${t.id}`);
  const newCode = /código de acceso para PC-\d{4}-\d{4}: ([A-Z0-9-]+)/.exec(page.text)[1];
  const x = await agent(app);
  assert.equal((await x.form('/seguimiento', { number, access_code: oldCode })).headers.location, '/seguimiento');
  assert.equal((await x.form('/seguimiento', { number, access_code: newCode })).headers.location, '/mi-ticket');
});
