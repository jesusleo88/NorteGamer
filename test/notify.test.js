'use strict';
/**
 * Avisos al celular del cliente: WhatsApp (API de Meta simulada con un servidor local),
 * notificaciones push del portal y un aviso por cada movimiento visible del ticket.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { setup, agent, expectOk, db } = require('./helpers');
const config = require('../src/config');
const webpush = require('web-push');
const { toWhatsApp } = require('../src/lib/phone');

let app; let server;
const waSent = [];
const pushSent = [];
const ctx = {};

async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('Tiempo de espera agotado');
    await new Promise((r) => setTimeout(r, 25));
  }
}

test.before(async () => {
  ({ app } = await setup());
  // API de WhatsApp simulada
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      waSent.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ messages: [{ id: 'wamid.TEST' + waSent.length }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  Object.assign(config.notify.whatsapp, { token: 'token-de-prueba', phoneNumberId: '1234567890', apiUrl: `http://127.0.0.1:${server.address().port}/v21.0` });
  // Servicio push simulado
  webpush.sendNotification = async (sub, payload) => { pushSent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }); return { statusCode: 201 }; };
});
test.after(async () => {
  Object.assign(config.notify.whatsapp, { token: '', phoneNumberId: '' });
  await new Promise((r) => server.close(r));
  await new Promise((r) => setTimeout(r, 100));
  await db.destroy();
});

test('normalización de teléfonos argentinos para WhatsApp', () => {
  assert.equal(toWhatsApp('11 5555-1234'), '5491155551234');
  assert.equal(toWhatsApp('011 15 5555-1234'), '5491155551234');
  assert.equal(toWhatsApp('(351) 15 512-3456'), '5493515123456');
  assert.equal(toWhatsApp('3874 15 12-3456'), '5493874123456');
  assert.equal(toWhatsApp('+54 9 11 5555-1234'), '5491155551234');
  assert.equal(toWhatsApp('+54 11 5555-1234'), '5491155551234');
  assert.equal(toWhatsApp('5491155551234'), '5491155551234');
  assert.equal(toWhatsApp('1234'), null);
  assert.equal(toWhatsApp(''), null);
});

test('el cliente recibe avisos en el celular por cada movimiento', async (t) => {
  let client = await agent(app);
  const admin = await agent(app, 'admin.test');

  await t.test('al registrar la solicitud llega un WhatsApp de confirmación', async () => {
    const res = await client.multipart('/solicitar', {
      service_type: 'diagnostico', problem_description: 'La notebook no enciende desde ayer, el cargador muestra luz.',
      equipment: { type: 'notebook', brand: 'Lenovo', model: 'IdeaPad 3' },
      client: { first_name: 'Martín', last_name: 'Ríos', phone: '011 15 5555-1234', email: 'martin.rios@example.com', doc_number: '28.111.222', city: 'CABA' },
      privacy_consent: 'on',
    });
    expectOk(res, 'solicitud');
    const conf = await client.get('/solicitud/confirmacion');
    ctx.number = /PC-\d{4}-\d{4}/.exec(conf.text)[0];
    ctx.code = /<div class="code">([A-Z0-9]{5}-[A-Z0-9]{5})<\/div>/.exec(conf.text)[1];
    ctx.id = (await db('tickets').where({ number: ctx.number }).first()).id;
    await until(() => waSent.length >= 1);
    const m = waSent[0];
    assert.equal(m.url, '/v21.0/1234567890/messages');
    assert.equal(m.auth, 'Bearer token-de-prueba');
    assert.equal(m.body.to, '5491155551234');
    assert.equal(m.body.type, 'template');
    assert.equal(m.body.template.name, 'novedad_ticket');
    assert.equal(m.body.template.language.code, 'es_AR');
    const params = m.body.template.components[0].parameters.map((p) => p.text);
    assert.deepEqual(params.slice(0, 2), ['Martín', ctx.number]);
    assert.match(params[2], /Registramos tu solicitud/);
    const n = await until(() => db('notifications').where({ ticket_id: ctx.id, channel: 'whatsapp', status: 'enviado' }).first());
    assert.equal(n.template, 'ticket_creado');
  });

  await t.test('el cliente activa los avisos push desde su portal', async () => {
    client = await agent(app);
    let r = await client.form('/seguimiento', { number: ctx.number, access_code: ctx.code });
    assert.equal(r.headers.location, '/mi-ticket');
    const page = await client.refresh('/mi-ticket');
    assert.match(page.text, /Avisos en tu celular/);
    r = await client.get('/mi-ticket/avisos/clave');
    assert.equal(r.status, 200);
    assert.match(r.body.publicKey, /^[A-Za-z0-9_-]{80,}$/);
    // datos inválidos se rechazan
    r = await client.form('/mi-ticket/avisos', { endpoint: 'http://inseguro.example.com/x', p256dh: 'a', auth: 'b' });
    assert.equal(r.status, 400);
    r = await client.form('/mi-ticket/avisos', { endpoint: 'https://push.example.com/sub/abc', p256dh: 'BCLAVE', auth: 'AUTH' });
    assert.equal(r.status, 200);
    // repetir la suscripción no la duplica
    r = await client.form('/mi-ticket/avisos', { endpoint: 'https://push.example.com/sub/abc', p256dh: 'BCLAVE', auth: 'AUTH' });
    assert.equal(r.status, 200);
    assert.equal((await db('push_subscriptions')).length, 1);
    // sin sesión de cliente no se puede suscribir
    const anon = await agent(app);
    r = await anon.form('/mi-ticket/avisos', { endpoint: 'https://push.example.com/sub/otro', p256dh: 'x', auth: 'y' });
    assert.equal(r.status, 403);
  });

  await t.test('al enviar el presupuesto llega por WhatsApp y como notificación en el celular', async () => {
    const before = waSent.length;
    const r = await admin.form(`/panel/tickets/${ctx.id}/presupuesto`, {
      'items[0][item_type]': 'servicio', 'items[0][description]': 'Diagnóstico de placa', 'items[0][quantity]': '1', 'items[0][unit_price]': '25.000',
      valid_days: '10', estimated_time: '72 h', warranty: '90 días', and_send: '1',
    });
    expectOk(r, 'enviar presupuesto');
    await until(() => waSent.length > before && pushSent.length >= 1);
    const params = waSent[waSent.length - 1].body.template.components[0].parameters.map((p) => p.text);
    assert.match(params[2], /Ya tenés el presupuesto/);
    assert.match(params[2], /25\.000/);
    assert.ok(!/\n/.test(params[2]), 'los parámetros de WhatsApp van en una sola línea');
    const p = pushSent[pushSent.length - 1];
    assert.equal(p.endpoint, 'https://push.example.com/sub/abc');
    assert.match(p.payload.title, new RegExp(ctx.number));
    assert.match(p.payload.body, /presupuesto/);
    assert.equal(p.payload.url, `/seguimiento?ticket=${ctx.number}`);
    await until(() => db('notifications').where({ ticket_id: ctx.id, channel: 'push', template: 'presupuesto_enviado', status: 'enviado' }).first());
  });

  await t.test('cada movimiento visible genera un aviso; las notas internas no', async () => {
    const waBefore = waSent.length;
    let r = await admin.form(`/panel/tickets/${ctx.id}/observaciones`, { notes: 'Nota interna: revisar stock de placas.' });
    expectOk(r, 'nota interna');
    r = await admin.form(`/panel/tickets/${ctx.id}/observaciones`, { notes: 'Te llamamos para coordinar el retiro.', visible: 'on' });
    expectOk(r, 'nota visible');
    await until(() => waSent.length === waBefore + 1);
    await new Promise((res) => setTimeout(res, 150));
    assert.equal(waSent.length, waBefore + 1, 'solo la observación visible se avisa');
    const params = waSent[waSent.length - 1].body.template.components[0].parameters.map((x) => x.text);
    assert.match(params[2], /coordinar el retiro/);
    assert.ok(!(await db('notifications').where({ ticket_id: ctx.id }).whereRaw('payload_json like ?', ['%Nota interna%']).first()));
  });

  await t.test('si WhatsApp falla queda registrado el error y el flujo sigue', async () => {
    const saved = config.notify.whatsapp.apiUrl;
    config.notify.whatsapp.apiUrl = 'http://127.0.0.1:1/v21.0';
    const r = await admin.form(`/panel/tickets/${ctx.id}/observaciones`, { notes: 'Seguimos revisando el equipo.', visible: 'on' });
    expectOk(r, 'observación con WhatsApp caído');
    const n = await until(() => db('notifications').where({ ticket_id: ctx.id, channel: 'whatsapp', status: 'error' }).first());
    assert.ok(n.error);
    config.notify.whatsapp.apiUrl = saved;
  });

  await t.test('el panel de notificaciones muestra los canales y los envíos', async () => {
    const r = await admin.get('/admin/notificaciones');
    assert.equal(r.status, 200);
    assert.match(r.text, /WhatsApp/);
    assert.match(r.text, /Push celular/);
    assert.match(r.text, /1 celular\(es\) suscripto\(s\)/);
  });

  await t.test('los tickets DEMO nunca envían mensajes reales', async () => {
    await db('tickets').where({ id: ctx.id }).update({ is_demo: true });
    const waBefore = waSent.length; const pushBefore = pushSent.length;
    const r = await admin.form(`/panel/tickets/${ctx.id}/observaciones`, { notes: 'Mensaje de un ticket demo.', visible: 'on' });
    expectOk(r, 'observación demo');
    const n = await until(() => db('notifications').where({ ticket_id: ctx.id, channel: 'whatsapp' }).whereRaw('payload_json like ?', ['%ticket demo%']).first());
    assert.equal(n.status, 'registrado');
    assert.equal(waSent.length, waBefore);
    assert.equal(pushSent.length, pushBefore);
  });

  await t.test('el cliente puede desactivar los avisos', async () => {
    const r = await client.form('/mi-ticket/avisos/baja', { endpoint: 'https://push.example.com/sub/abc' });
    assert.equal(r.status, 200);
    assert.equal((await db('push_subscriptions')).length, 0);
  });
});
