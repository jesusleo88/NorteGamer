'use strict';
/**
 * Notificaciones al cliente. Toda notificación queda registrada en la tabla `notifications`.
 * Drivers: log (sin envío, por defecto) | smtp (email real vía nodemailer).
 * WhatsApp: previsto para una etapa futura (canal 'whatsapp' en la misma tabla).
 */
const db = require('../db/knex');
const config = require('../config');
const { nowIso } = require('./format');

const TEMPLATES = {
  ticket_creado: (p) => ({ subject: `Recibimos tu solicitud ${p.number}`, text: `Hola ${p.name}, registramos tu solicitud con el ticket ${p.number}. Podés seguirla en ${config.appUrl}/seguimiento con tu código privado.` }),
  presupuesto_enviado: (p) => ({ subject: `Presupuesto disponible – ${p.number}`, text: `Hola ${p.name}, ya tenés el presupuesto de tu ticket ${p.number}. Ingresá a ${config.appUrl}/seguimiento para aceptarlo o rechazarlo.` }),
  firma_pendiente: (p) => ({ subject: `Documento para firmar – ${p.number}`, text: `Hola ${p.name}, hay un documento (${p.doc}) pendiente de tu conformidad en ${config.appUrl}/seguimiento.` }),
  autorizacion_requerida: (p) => ({ subject: `Autorización requerida – ${p.number}`, text: `Hola ${p.name}, el técnico solicita autorización para un trabajo adicional en tu equipo (${p.number}).` }),
  estado_actualizado: (p) => ({ subject: `Novedades de tu ticket ${p.number}`, text: `Hola ${p.name}, el estado de tu ticket ${p.number} cambió a: ${p.status}.` }),
};

let transporter = null;
function getTransport() {
  if (!transporter) {
    const nodemailer = require('nodemailer');
    const s = config.notify.smtp;
    transporter = nodemailer.createTransport({ host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.pass } : undefined });
  }
  return transporter;
}

async function notify({ ticketId, recipient, template, payload }) {
  const tpl = TEMPLATES[template];
  if (!tpl) throw new Error(`Plantilla de notificación desconocida: ${template}`);
  const msg = tpl(payload);
  const driver = config.notify.driver;
  const channel = driver === 'smtp' ? 'email' : 'log';
  const id = await db.insertId('notifications', {
    ticket_id: ticketId, channel, recipient: recipient || null, template,
    payload_json: JSON.stringify({ ...payload, subject: msg.subject, text: msg.text }),
    status: 'pendiente', created_at: nowIso(),
  });
  if (driver !== 'smtp' || !recipient) {
    await db('notifications').where({ id }).update({ status: 'registrado' });
    return;
  }
  try {
    await getTransport().sendMail({ from: config.notify.smtp.from, to: recipient, subject: msg.subject, text: msg.text });
    await db('notifications').where({ id }).update({ status: 'enviado', sent_at: nowIso() });
  } catch (err) {
    await db('notifications').where({ id }).update({ status: 'error', error: String(err.message).slice(0, 500) });
  }
}

/** No bloquea ni rompe el flujo principal si la notificación falla. */
function notifySafe(args) {
  notify(args).catch((e) => console.error('[notificaciones]', e.message));
}
module.exports = { notify, notifySafe, TEMPLATES };
