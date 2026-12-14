'use strict';
/**
 * PRUEBA OBLIGATORIA DEL CIRCUITO COMPLETO
 * Un cliente solicita limpieza y mantenimiento de una PC Gamer desde la web y el ticket recorre
 * todas las etapas hasta el cierre, con cada usuario actuando solo dentro de sus permisos.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, agent, jpeg, signaturePng, expectOk, db } = require('./helpers');

let app; let ids;
const ctx = {};

test.before(async () => { ({ app, ids } = await setup()); });
test.after(async () => { await db.destroy(); });

test('circuito completo de reparación de una PC Gamer', async (t) => {
  const client = await agent(app);
  const admin = await agent(app, 'admin.test');
  const tech = await agent(app, 'tecnico.test');
  const sig = await signaturePng();

  await t.test('1-5. el cliente solicita el servicio desde la web, carga características, fotos e informe', async () => {
    const res = await client.multipart('/solicitar', {
      service_type: 'limpieza_mantenimiento',
      problem_description: 'La PC gamer levanta mucha temperatura en juegos y los ventiladores hacen ruido. Hace 2 años que no se limpia.',
      equipment: { type: 'pc_gamer', brand: 'Armada propia', model: 'Torre ATX', cpu: 'AMD Ryzen 7 5800X', gpu: 'NVIDIA RTX 3070', ram: '32 GB DDR4 3600', storage: 'SSD NVMe 1 TB + HDD 2 TB', motherboard: 'B550 Tomahawk', psu: '750 W 80+ Gold', case_desc: 'Lian Li Lancool II', operating_system: 'Windows 11' },
      client: { first_name: 'Lucía', last_name: 'Gómez', phone: '11 5555-1234', email: 'lucia.gomez@example.com', doc_number: '30.123.456', city: 'CABA', address: 'Av. Siempre Viva 742' },
      pickup_requested: 'on', pickup_address: 'Av. Siempre Viva 742, CABA', pickup_availability: 'Lunes a viernes 14 a 18 h',
      privacy_consent: 'on',
    }, [{ buffer: await jpeg('#202020'), name: 'pc-frente.jpg' }, { buffer: Buffer.from('HWiNFO64 Report\nCPU: AMD Ryzen 7 5800X\nCPU Temp max: 94 C\n'), name: 'hwinfo.txt' }]);
    expectOk(res, 'solicitud web');
    assert.equal(res.headers.location, '/solicitud/confirmacion');
    const conf = await client.get('/solicitud/confirmacion');
    const number = /PC-\d{4}-\d{4}/.exec(conf.text)[0];
    const code = /<div class="code">([A-Z0-9]{5}-[A-Z0-9]{5})<\/div>/.exec(conf.text)[1];
    assert.match(number, new RegExp(`^PC-${new Date().getFullYear()}-0001$`));
    const again = await client.get('/solicitud/confirmacion');
    assert.equal(again.status, 302, 'el código se muestra una sola vez');
    const ticket = await db('tickets').where({ number }).first();
    Object.assign(ctx, { number, code, id: ticket.id });
    assert.equal(ticket.status, 'solicitud');
    assert.equal(ticket.channel, 'web');
    assert.ok(ticket.access_code_hash.startsWith('$2'), 'el código se guarda hasheado');
    const files = await db('attachments').where({ ticket_id: ticket.id });
    assert.equal(files.length, 2);
    assert.ok(files.some((f) => f.is_image && f.category === 'solicitud'));
    assert.ok(files.some((f) => f.category === 'informe_hardware'));
    const eq = await db('equipment').where({ ticket_id: ticket.id }).first();
    assert.equal(eq.gpu, 'NVIDIA RTX 3070');
    const cl = await db('clients').where({ id: ticket.client_id }).first();
    assert.equal(cl.doc_number, '30123456');
    assert.ok(cl.privacy_consent);
  });

  await t.test('el cliente consulta su ticket con número y código privado', async () => {
    const c2 = await agent(app);
    let r = await c2.form('/seguimiento', { number: ctx.number, access_code: 'AAAAA-BBBBB' });
    assert.equal(r.headers.location, '/seguimiento', 'código incorrecto rechazado');
    r = await c2.form('/seguimiento', { number: ctx.number.toLowerCase(), access_code: ctx.code.replace('-', '').toLowerCase() });
    assert.equal(r.headers.location, '/mi-ticket');
    const page = await c2.refresh('/mi-ticket');
    assert.equal(page.status, 200);
    assert.match(page.text, /Solicitud recibida/);
    ctx.clientAgent = c2;
  });

  await t.test('6. administración prepara el presupuesto (borrador, modificación y envío)', async () => {
    let r = await admin.form(`/panel/tickets/${ctx.id}/presupuesto`, {
      'items[0][item_type]': 'servicio', 'items[0][description]': 'Limpieza integral y mantenimiento preventivo', 'items[0][quantity]': '1', 'items[0][unit_price]': '35.000',
      'items[1][item_type]': 'repuesto', 'items[1][description]': 'Pasta térmica Arctic MX-6', 'items[1][quantity]': '1', 'items[1][unit_price]': '8500',
      valid_days: '10', estimated_time: '48 h hábiles', warranty: '90 días sobre mano de obra', and_send: '0',
    });
    expectOk(r, 'borrador');
    const pv = await admin.get(`/panel/tickets/${ctx.id}/presupuestos/${(await db('quotes').where({ ticket_id: ctx.id }).first()).id}/vista-previa.pdf`);
    assert.equal(pv.headers['content-type'], 'application/pdf');
    // modificar el borrador antes de enviarlo (agrega limpieza de GPU y descuento)
    r = await admin.form(`/panel/tickets/${ctx.id}/presupuesto`, {
      'items[0][item_type]': 'servicio', 'items[0][description]': 'Limpieza integral y mantenimiento preventivo', 'items[0][quantity]': '1', 'items[0][unit_price]': '35.000',
      'items[1][item_type]': 'repuesto', 'items[1][description]': 'Pasta térmica Arctic MX-6', 'items[1][quantity]': '1', 'items[1][unit_price]': '8500',
      'items[2][item_type]': 'mano_obra', 'items[2][description]': 'Limpieza de placa de video y cambio de pasta', 'items[2][quantity]': '1', 'items[2][unit_price]': '12000,50',
      discount: '500,50', valid_days: '10', estimated_time: '48 h hábiles', warranty: '90 días sobre mano de obra', and_send: '1',
    });
    expectOk(r, 'enviar presupuesto');
    const quotes = await db('quotes').where({ ticket_id: ctx.id });
    assert.equal(quotes.length, 1);
    assert.equal(quotes[0].status, 'enviado');
    assert.equal(Number(quotes[0].total_cents), 5500000, 'total 35.000 + 8.500 + 12.000,50 − 500,50 = 55.000');
    ctx.quoteId = quotes[0].id;
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'presupuestado');
    const doc = await db('documents').where({ ticket_id: ctx.id, type: 'presupuesto' }).first();
    assert.equal(doc.status, 'pendiente_firma');
  });

  await t.test('7. el cliente acepta el presupuesto desde el portal', async () => {
    const c = ctx.clientAgent;
    const page = await c.get('/mi-ticket');
    assert.match(page.text, /Presupuesto pendiente de respuesta/);
    const r = await c.form(`/mi-ticket/presupuestos/${ctx.quoteId}/decidir`, { decision: 'aceptar', signer_name: 'Lucía Gómez', signer_doc: '30123456', accept: 'on' });
    expectOk(r, 'aceptación');
    const q = await db('quotes').where({ id: ctx.quoteId }).first();
    assert.equal(q.status, 'aceptado');
    const s = await db('signatures').where({ ticket_id: ctx.id }).first();
    assert.equal(s.decision, 'aceptado');
    assert.equal(s.channel, 'portal');
    assert.equal(s.document_version, 1);
    assert.equal(s.document_hash.length, 64);
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'aceptado');
    // no se puede volver a decidir
    const again = await c.form(`/mi-ticket/presupuestos/${ctx.quoteId}/decidir`, { decision: 'rechazar', signer_name: 'Lucía Gómez', signer_doc: '30123456', accept: 'on' });
    assert.equal(again.status, 409);
    // ni modificar un presupuesto ya aceptado
    const mod = await admin.form(`/panel/tickets/${ctx.id}/presupuesto`, { 'items[0][item_type]': 'servicio', 'items[0][description]': 'x', 'items[0][unit_price]': '1' });
    assert.equal(mod.status, 409);
  });

  await t.test('8. administración programa el retiro y registra la recepción con inventario, estado físico y fotos', async () => {
    let r = await admin.form(`/panel/tickets/${ctx.id}/retiro`, { scheduled_at: '2026-12-16T15:00', address: 'Av. Siempre Viva 742, CABA', contact_name: 'Lucía Gómez' });
    expectOk(r, 'retiro');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'retiro_programado');
    // sin fotos no se permite
    r = await admin.multipart(`/panel/tickets/${ctx.id}/recepcion`, { modality: 'domicilio', equipment: { type: 'pc_gamer' }, components: { 0: { category: 'Procesador', description: 'Ryzen 7', condition: 'bueno' } } });
    assert.equal(r.status, 400);
    r = await admin.multipart(`/panel/tickets/${ctx.id}/recepcion`, {
      modality: 'domicilio', technician_id: ids.tech,
      equipment: { type: 'pc_gamer', brand: 'Armada propia', model: 'Torre ATX', serial_number: 'SN-GAMER-001', cpu: 'AMD Ryzen 7 5800X', gpu: 'NVIDIA RTX 3070', ram: '32 GB DDR4 3600', storage: 'SSD NVMe 1 TB + HDD 2 TB', motherboard: 'B550 Tomahawk', psu: '750 W 80+ Gold', case_desc: 'Lian Li Lancool II', operating_system: 'Windows 11' },
      components: {
        0: { category: 'Procesador', description: 'AMD Ryzen 7 5800X', condition: 'bueno' },
        1: { category: 'Placa de video', description: 'NVIDIA RTX 3070 8 GB', serial: 'GPU-778899', condition: 'bueno' },
        2: { category: 'Memoria RAM', description: '2 x 16 GB DDR4 3600', condition: 'bueno' },
        3: { category: 'Fuente', description: '750 W 80+ Gold', condition: 'bueno' },
      },
      accessories: { 0: { category: 'Cargador / Cable de alimentación', description: 'Cable de alimentación 220 V', condition: 'bueno' }, 1: { category: 'Otro', description: '' } },
      physical: { carcasa: 'marcas', panel_lateral: 'ok', ventiladores: 'ok', puertos: 'ok', pantalla: 'no_aplica', teclado: 'no_aplica' },
      physical_condition: 'Rayón leve en el lateral derecho del gabinete.', observations: 'Mucho polvo acumulado en filtros.',
    }, [{ buffer: await jpeg('#333'), name: 'ingreso-1.jpg' }, { buffer: await jpeg('#555'), name: 'ingreso-2.png' }]);
    expectOk(r, 'recepción');
    const tk = await db('tickets').where({ id: ctx.id }).first();
    assert.equal(tk.status, 'recibido');
    assert.equal(tk.technician_id, ids.tech);
    assert.equal(await db('components').where({ ticket_id: ctx.id, kind: 'componente' }).count({ c: '*' }).first().then((x) => Number(x.c)), 4);
    assert.equal(await db('components').where({ ticket_id: ctx.id, kind: 'accesorio' }).count({ c: '*' }).first().then((x) => Number(x.c)), 1, 'la fila vacía se descarta');
    const pickup = await db('deliveries').where({ ticket_id: ctx.id, direction: 'ingreso' }).first();
    assert.equal(pickup.status, 'completado');
    ctx.actaRecepcion = await db('documents').where({ ticket_id: ctx.id, type: 'acta_recepcion' }).first();
    assert.equal(ctx.actaRecepcion.status, 'pendiente_firma');
    const content = JSON.parse(ctx.actaRecepcion.content_json);
    assert.equal(content.reception.photos.length, 2);
    assert.equal(content.reception.components[1].serial, 'GPU-778899');
  });

  await t.test('regla: no se puede diagnosticar sin acta de recepción firmada', async () => {
    const r = await tech.form(`/panel/tickets/${ctx.id}/diagnostico/iniciar`);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /acta de recepción/);
  });

  await t.test('9-10. el cliente firma el acta de recepción (firma electrónica con trazo)', async () => {
    const c = ctx.clientAgent;
    const page = await c.get(`/mi-ticket/firmar/${ctx.actaRecepcion.id}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /Inventario de componentes/);
    let r = await c.form(`/mi-ticket/firmar/${ctx.actaRecepcion.id}`, { signer_name: 'Lucía Gómez', signer_doc: '30123456', accept: 'on' });
    assert.equal(r.status, 400, 'el acta exige firma dibujada');
    r = await c.form(`/mi-ticket/firmar/${ctx.actaRecepcion.id}`, { signer_name: 'Lucía Gómez', signer_doc: '30123456', accept: 'on', signature_data: sig });
    expectOk(r, 'firma acta');
    const doc = await db('documents').where({ id: ctx.actaRecepcion.id }).first();
    assert.equal(doc.status, 'firmado');
    const s = await db('signatures').where({ document_id: doc.id }).first();
    assert.ok(s.signature_key, 'se guardó la imagen de la firma');
    assert.equal(s.document_hash, doc.content_hash);
    const pdf = await c.get(`/mi-ticket/documentos/${doc.id}.pdf`);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.equal(pdf.body.slice(0, 5).toString(), '%PDF-');
  });

  await t.test('11. el técnico realiza el diagnóstico', async () => {
    let r = await tech.form(`/panel/tickets/${ctx.id}/diagnostico/iniciar`);
    expectOk(r, 'iniciar diagnóstico');
    r = await tech.multipart(`/panel/tickets/${ctx.id}/diagnostico`, {
      findings: 'Acumulación severa de polvo en disipador de CPU, filtros y placa de video. Pasta térmica seca.',
      problems_found: 'CPU alcanza 94 °C en carga. Ventilador trasero con ruido de rodamiento.',
      recommendation: 'Limpieza integral, cambio de pasta en CPU y GPU, lubricar o reemplazar ventilador trasero.',
      test_results: 'Cinebench R23 10 min: 94 °C CPU / 83 °C GPU',
      components: { 0: { category: 'Refrigeración', description: 'Ventilador trasero 120 mm', condition: 'regular' } },
    }, [{ buffer: await jpeg('#777'), name: 'polvo.jpg' }]);
    expectOk(r, 'diagnóstico');
    assert.equal(await db('diagnoses').where({ ticket_id: ctx.id }).count({ c: '*' }).first().then((x) => Number(x.c)), 1);
  });

  await t.test('12. administración emite la orden de trabajo', async () => {
    const r = await admin.form(`/panel/tickets/${ctx.id}/orden-trabajo`, { technician_id: ids.tech, instructions: 'Ejecutar solo lo autorizado. Registrar temperaturas finales.' });
    expectOk(r, 'OT');
    const wo = await db('work_orders').where({ ticket_id: ctx.id }).first();
    assert.equal(wo.number, `OT-${ctx.number}`);
    assert.equal(JSON.parse(wo.authorized_scope).length, 3, 'el alcance son los 3 ítems aceptados');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'en_reparacion');
  });

  await t.test('13. el técnico ejecuta el trabajo, registra tareas, tiempos, repuestos y pide un adicional', async () => {
    let r = await tech.multipart(`/panel/tickets/${ctx.id}/tareas`, { description: 'Desarme, limpieza de filtros, disipadores y placa de video', minutes: '75' }, [{ buffer: await jpeg('#999'), name: 'limpio.jpg' }]);
    expectOk(r, 'tarea 1');
    r = await tech.multipart(`/panel/tickets/${ctx.id}/tareas`, { description: 'Cambio de pasta térmica en CPU y GPU', minutes: '40' });
    expectOk(r, 'tarea 2');
    r = await tech.form(`/panel/tickets/${ctx.id}/repuestos`, { description: 'Pasta térmica Arctic MX-6 4 g', quantity: '1', origin: 'stock' });
    expectOk(r, 'repuesto');
    r = await tech.form(`/panel/tickets/${ctx.id}/adicionales`, { description: 'Reemplazo del ventilador trasero 120 mm (rodamiento dañado)', amount: '9.000' });
    expectOk(r, 'adicional');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'esperando_autorizacion');
    // con autorización pendiente no se puede pasar a control de calidad
    r = await tech.form(`/panel/tickets/${ctx.id}/calidad`, { result: 'aprobado' });
    assert.equal(r.status, 400, 'checklist incompleto');
  });

  await t.test('el cliente autoriza el trabajo adicional', async () => {
    const auth = await db('authorizations').where({ ticket_id: ctx.id, type: 'trabajo_adicional' }).first();
    const r = await ctx.clientAgent.form(`/mi-ticket/autorizaciones/${auth.id}/decidir`, { decision: 'aprobar', signer_name: 'Lucía Gómez', signer_doc: '30123456', accept: 'on' });
    expectOk(r, 'autorizar adicional');
    assert.equal((await db('authorizations').where({ id: auth.id }).first()).status, 'aprobada');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'en_reparacion');
    const wo = await db('work_orders').where({ ticket_id: ctx.id }).first();
    assert.equal(JSON.parse(wo.authorized_scope).length, 4, 'el adicional se suma al alcance de la OT');
    const r2 = await tech.form(`/panel/tickets/${ctx.id}/tareas`, { description: 'Reemplazo de ventilador trasero 120 mm', minutes: '20' });
    expectOk(r2, 'tarea adicional');
    await tech.form(`/panel/tickets/${ctx.id}/repuestos`, { description: 'Ventilador 120 mm', quantity: '1', origin: 'compra' });
  });

  await t.test('14-15. el técnico registra el control de calidad y finaliza el trabajo', async () => {
    const checks = { encendido: '1', temperaturas: '1', estres: '1', ventilacion: '1', puertos: '1', sistema: '1', limpieza: '1', inventario: '1' };
    let r = await tech.multipart(`/panel/tickets/${ctx.id}/calidad`, { result: 'aprobado', checks, max_cpu_temp: '72 °C', max_gpu_temp: '68 °C', stress_minutes: '30', notes: 'Temperaturas normales. Sin ruidos.' }, [{ buffer: await jpeg('#0a0'), name: 'cinebench.jpg' }]);
    expectOk(r, 'QC');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'control_calidad');
    r = await tech.form(`/panel/tickets/${ctx.id}/finalizar`);
    expectOk(r, 'finalizar');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'listo_entrega');
    const informe = await db('documents').where({ ticket_id: ctx.id, type: 'informe_tecnico' }).first();
    const content = JSON.parse(informe.content_json);
    assert.equal(content.report.total_minutes, 135);
    assert.equal(content.report.tasks.length, 3);
    assert.equal(content.report.qc.result, 'aprobado');
  });

  await t.test('16. administración registra el pago (no admite exceder el saldo)', async () => {
    const r1 = await admin.form(`/panel/tickets/${ctx.id}/pagos`, { amount: '70000', method: 'efectivo' });
    assert.equal(r1.status, 400, 'supera el saldo de $64.000');
    let r = await admin.form(`/panel/tickets/${ctx.id}/pagos`, { amount: '30.000', method: 'transferencia', reference: 'TRF-123' });
    expectOk(r, 'pago 1');
    // no se puede emitir la devolución con saldo sin autorizar
    r = await admin.form(`/panel/tickets/${ctx.id}/devolucion`, { modality: 'mostrador' });
    assert.equal(r.status, 409);
    r = await admin.form(`/panel/tickets/${ctx.id}/pagos`, { amount: '34.000', method: 'mercadopago', reference: 'MP-555' });
    expectOk(r, 'pago 2');
  });

  await t.test('17. administración emite el acta de devolución', async () => {
    const r = await admin.form(`/panel/tickets/${ctx.id}/devolucion`, { modality: 'mostrador', scheduled_at: '2026-12-20T11:00', notes: 'Se entrega con cable de alimentación.' });
    expectOk(r, 'devolución');
    ctx.actaDevolucion = await db('documents').where({ ticket_id: ctx.id, type: 'acta_devolucion' }).first();
    const c = JSON.parse(ctx.actaDevolucion.content_json);
    assert.equal(c.return.totals.balance, 0);
    assert.equal(c.return.totals.additional, 900000);
    assert.equal(c.return.items_returned.length, 5);
  });

  await t.test('18. el cliente confirma la recepción del equipo (firma del acta de devolución)', async () => {
    const r = await ctx.clientAgent.form(`/mi-ticket/firmar/${ctx.actaDevolucion.id}`, { signer_name: 'Lucía Gómez', signer_doc: '30123456', accept: 'on', signature_data: sig });
    expectOk(r, 'confirmación');
    assert.equal((await db('tickets').where({ id: ctx.id }).first()).status, 'entregado');
    assert.equal((await db('deliveries').where({ ticket_id: ctx.id, direction: 'egreso' }).first()).status, 'completado');
  });

  await t.test('19. administración cierra el ticket', async () => {
    const r = await admin.form(`/panel/tickets/${ctx.id}/cerrar`, { notes: '¡Gracias por elegirnos!' });
    expectOk(r, 'cierre');
    const tk = await db('tickets').where({ id: ctx.id }).first();
    assert.equal(tk.status, 'cerrado');
    assert.ok(tk.closed_at);
  });

  await t.test('toda la información queda vinculada al mismo ticket', async () => {
    const count = async (table, where = {}) => Number((await db(table).where({ ticket_id: ctx.id, ...where }).count({ c: '*' }).first()).c);
    assert.equal(await count('quotes'), 1);
    assert.equal(await count('authorizations'), 2);
    assert.equal(await count('documents'), 6, 'presupuesto, autorización, acta recepción, OT, informe, acta devolución');
    assert.equal(await count('signatures'), 4);
    assert.equal(await count('diagnoses'), 1);
    assert.equal(await count('work_orders'), 1);
    assert.equal(await count('work_tasks'), 3);
    assert.equal(await count('parts_used'), 2);
    assert.equal(await count('quality_checks'), 1);
    assert.equal(await count('payments'), 2);
    assert.equal(await count('deliveries'), 2);
    assert.equal(await count('attachments'), 7);
    assert.ok(await count('status_history') >= 15);
    assert.ok(await count('audit_log') >= 15);
    const types = (await db('documents').where({ ticket_id: ctx.id }).pluck('type')).sort();
    assert.deepEqual(types, ['acta_devolucion', 'acta_recepcion', 'autorizacion_adicional', 'informe_tecnico', 'orden_trabajo', 'presupuesto']);
    for (const d of await db('documents').where({ ticket_id: ctx.id })) {
      const r = await admin.get(`/panel/tickets/${ctx.id}/documentos/${d.id}.pdf`);
      assert.equal(r.status, 200, d.code);
      assert.equal(r.body.slice(0, 5).toString(), '%PDF-', d.code);
    }
    // línea de tiempo: fecha, hora, estado, responsable y observaciones
    const h = await db('status_history').where({ ticket_id: ctx.id }).orderBy('id');
    assert.deepEqual([...new Set(h.map((x) => x.to_status))], ['solicitud', 'presupuestado', 'aceptado', 'retiro_programado', 'recibido', 'en_diagnostico', 'en_reparacion', 'esperando_autorizacion', 'control_calidad', 'listo_entrega', 'entregado', 'cerrado']);
    assert.ok(h.every((x) => x.created_at && x.actor_label));
    // las páginas principales renderizan con todos los datos
    const page = await admin.get(`/panel/tickets/${ctx.id}`);
    assert.equal(page.status, 200);
    const portal = await ctx.clientAgent.get('/mi-ticket');
    assert.match(portal.text, /Cerrado/);
    const ot = await db('documents').where({ ticket_id: ctx.id, type: 'orden_trabajo' }).first();
    assert.ok(!portal.text.includes(`/mi-ticket/documentos/${ot.id}.pdf`), 'la OT interna no se lista al cliente');
    assert.equal((await ctx.clientAgent.get(`/mi-ticket/documentos/${ot.id}.pdf`)).status, 404, 'ni se puede descargar');
  });
});
