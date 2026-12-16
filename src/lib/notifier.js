'use strict';
/**
 * Avisos al cliente por cada movimiento de su ticket. Cada intento queda registrado en `notifications`
 * (un registro por canal). Canales:
 *  - whatsapp: API oficial de WhatsApp Business (Meta). Se activa con WHATSAPP_TOKEN y WHATSAPP_PHONE_NUMBER_ID.
 *  - push:     notificación en el celular que activó los avisos desde el portal (gratis, sin cuentas externas).
 *  - email:    con NOTIFY_DRIVER=smtp.
 *  - log:      si no hay ningún canal disponible, el aviso queda solo registrado.
 * Los tickets DEMO nunca generan envíos reales.
 */
const db = require('../db/knex');
const config = require('../config');
const { nowIso } = require('./format');
const { toWhatsApp } = require('./phone');
const push = require('./push');

const link = () => `${config.appUrl}/seguimiento`;

/** Cada plantilla devuelve: subject (email), text (email) y short (WhatsApp / push, una sola línea). */
const TEMPLATES = {
  ticket_creado: (p) => ({ subject: `Recibimos tu solicitud ${p.number}`, short: 'Registramos tu solicitud. Te avisaremos cada novedad por este medio.', text: `Hola ${p.name}, registramos tu solicitud con el ticket ${p.number}. Podés seguirla en ${link()} con tu código privado.` }),
  presupuesto_enviado: (p) => ({ subject: `Presupuesto disponible – ${p.number}`, short: `Ya tenés el presupuesto.${p.detail ? ` ${p.detail}` : ''} Ingresá para aceptarlo o rechazarlo.`, text: `Hola ${p.name}, ya tenés el presupuesto de tu ticket ${p.number}.${p.detail ? ` ${p.detail}` : ''} Ingresá a ${link()} para aceptarlo o rechazarlo.` }),
  firma_pendiente: (p) => ({ subject: `Documento para firmar – ${p.number}`, short: `Tenés un documento para firmar: ${p.doc}.`, text: `Hola ${p.name}, hay un documento (${p.doc}) pendiente de tu conformidad en ${link()}.` }),
  autorizacion_requerida: (p) => ({ subject: `Autorización requerida – ${p.number}`, short: 'El técnico necesita tu autorización para un trabajo adicional.', text: `Hola ${p.name}, el técnico solicita autorización para un trabajo adicional en tu equipo (${p.number}). Respondé desde ${link()}.` }),
  estado_actualizado: (p) => ({ subject: `Novedades de tu ticket ${p.number}`, short: p.sameStatus && p.detail ? p.detail : `${p.status}.${p.detail ? ` ${p.detail}` : ''}`, text: `Hola ${p.name}, hay novedades en tu ticket ${p.number}: ${p.status}.${p.detail ? `\n\n${p.detail}` : ''}\n\nPodés ver el detalle en ${link()}.` }),
};

/** Movimientos del historial que tienen un aviso propio; el resto usa "estado_actualizado". */
const EVENT_TEMPLATES = {
  ticket_creado: () => ['ticket_creado', {}],
  presupuesto_enviado: () => ['presupuesto_enviado', {}],
  presupuesto_actualizado: () => ['presupuesto_enviado', {}],
  autorizacion_solicitada: () => ['autorizacion_requerida', {}],
  equipo_recibido: () => ['firma_pendiente', { doc: 'Acta de recepción' }],
  devolucion_preparada: () => ['firma_pendiente', { doc: 'Acta de devolución' }],
};
/** Movimientos que no se avisan (los hizo el propio cliente o son internos). */
const SILENT_EVENTS = new Set(['archivos_cliente', 'tecnico_asignado', 'saldo_pendiente_autorizado']);

/** Texto de una sola línea, apto para los parámetros de plantilla de WhatsApp (sin saltos ni tabs). */
const oneLine = (s, max) => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, max);

let transporter = null;
function getTransport() {
  if (!transporter) {
    const nodemailer = require('nodemailer');
    const s = config.notify.smtp;
    transporter = nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.pass } : undefined });
  }
  return transporter;
}

const whatsappEnabled = () => Boolean(config.notify.whatsapp.token && config.notify.whatsapp.phoneNumberId);

async function sendWhatsApp(to, { name, number, short }) {
  const w = config.notify.whatsapp;
  const res = await fetch(`${w.apiUrl}/${encodeURIComponent(w.phoneNumberId)}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp', to, type: 'template',
      template: {
        name: w.template, language: { code: w.lang },
        components: [{ type: 'body', parameters: [
          { type: 'text', text: oneLine(name, 60) || 'cliente' },
          { type: 'text', text: oneLine(number, 30) },
          { type: 'text', text: oneLine(short, 400) },
        ] }],
      },
    }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ? `${body.error.code || res.status}: ${body.error.message}` : `HTTP ${res.status}`);
  return body.messages && body.messages[0] && body.messages[0].id;
}

async function record(ticketId, channel, recipient, template, payload, msg) {
  return db.insertId('notifications', {
    ticket_id: ticketId, channel, recipient: recipient || null, template,
    payload_json: JSON.stringify({ ...payload, subject: msg.subject, text: msg.text, short: msg.short }),
    status: 'pendiente', created_at: nowIso(),
  });
}
const finish = (id, status, error) => db('notifications').where({ id }).update(
  status === 'enviado' ? { status, sent_at: nowIso() } : { status, error: error ? String(error).slice(0, 500) : null });

/**
 * Envía un aviso por todos los canales disponibles.
 * @param {{ticketId:number, template:string, payload:object, recipient?:string, client?:object, isDemo?:boolean}} args
 */
async function notify({ ticketId, recipient, template, payload, client, isDemo }) {
  const tpl = TEMPLATES[template];
  if (!tpl) throw new Error(`Plantilla de notificación desconocida: ${template}`);
  if (!client || isDemo === undefined) {
    const row = await db('tickets').join('clients', 'clients.id', 'tickets.client_id').where('tickets.id', ticketId)
      .select('clients.id as client_id', 'clients.first_name', 'clients.email', 'clients.phone', 'tickets.number', 'tickets.is_demo').first();
    if (!row) return;
    client = client || { id: row.client_id, first_name: row.first_name, email: row.email, phone: row.phone };
    if (isDemo === undefined) isDemo = Boolean(row.is_demo);
    payload = { number: row.number, name: row.first_name, ...payload };
  }
  const msg = tpl(payload);
  const email = recipient !== undefined ? recipient : client.email;
  let attempted = 0;

  // WhatsApp
  if (whatsappEnabled()) {
    const to = toWhatsApp(client.phone, config.notify.whatsapp.countryCode);
    const id = await record(ticketId, 'whatsapp', to || client.phone, template, payload, msg);
    attempted += 1;
    if (isDemo) await finish(id, 'registrado', 'Ticket DEMO: no se envía.');
    else if (!to) await finish(id, 'error', 'Teléfono inválido para WhatsApp.');
    else {
      try { await sendWhatsApp(to, { name: payload.name, number: payload.number, short: msg.short }); await finish(id, 'enviado'); }
      catch (err) { await finish(id, 'error', err.message); }
    }
  }

  // Push en el celular (si el cliente activó los avisos en el portal)
  if (config.notify.push.enabled && client.id && !isDemo) {
    const n = await db('push_subscriptions').where({ client_id: client.id }).count({ c: '*' }).first();
    if (Number(n.c)) {
      const id = await record(ticketId, 'push', `${Number(n.c)} dispositivo(s)`, template, payload, msg);
      attempted += 1;
      try {
        const r = await push.sendToClient(client.id, { title: `${config.brand.name} · Ticket ${payload.number}`, body: msg.short, url: '/seguimiento?ticket=' + encodeURIComponent(payload.number), tag: `ticket-${payload.number}` });
        if (r.sent) await finish(id, 'enviado');
        else await finish(id, 'error', r.errors.join(', ') || 'Sin dispositivos activos.');
      } catch (err) { await finish(id, 'error', err.message); }
    }
  }

  // Email
  if (config.notify.driver === 'smtp' && email) {
    const id = await record(ticketId, 'email', email, template, payload, msg);
    attempted += 1;
    if (isDemo) await finish(id, 'registrado', 'Ticket DEMO: no se envía.');
    else {
      try { await getTransport().sendMail({ from: config.notify.smtp.from, to: email, subject: msg.subject, text: msg.text }); await finish(id, 'enviado'); }
      catch (err) { await finish(id, 'error', err.message); }
    }
  }

  if (!attempted) {
    const id = await record(ticketId, 'log', email || client.phone, template, payload, msg);
    await finish(id, 'registrado');
  }
}

/** No bloquea ni rompe el flujo principal si la notificación falla. */
function notifySafe(args) {
  return notify(args).catch((e) => console.error('[notificaciones]', e.message));
}

/** Aviso automático para un movimiento del historial del ticket visible para el cliente. */
function notifyTicketEvent(ticketId, { event, from, to, notes }) {
  if (SILENT_EVENTS.has(event)) return Promise.resolve();
  const { STATUSES } = require('./catalog');
  const pick = EVENT_TEMPLATES[event];
  const [template, extra] = pick ? pick() : ['estado_actualizado', {}];
  const payload = { ...extra, status: STATUSES[to] ? STATUSES[to].label : to, detail: oneLine(notes, 300), sameStatus: from === to, event };
  return notifySafe({ ticketId, template, payload });
}

module.exports = { notify, notifySafe, notifyTicketEvent, TEMPLATES, whatsappEnabled };
