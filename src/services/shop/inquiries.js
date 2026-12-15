'use strict';
/** Consultas de productos: formulario web, clics en WhatsApp y consultas registradas por el personal. */
const db = require('../../db/knex');
const { parse, z, reqStr, optStr, email, checkbox } = require('../../lib/validation');
const { nowIso } = require('../../lib/format');
const { badRequest, notFound, forbidden } = require('../../lib/errors');
const { audit } = require('../../lib/audit');
const { PUBLIC_STATUSES, INQUIRY_STATUSES, INQUIRY_CHANNELS } = require('../../lib/catalog');

const PHONE_RE = /^[+\d][\d\s()-]{5,24}$/;
const inquirySchema = z.object({
  name: reqStr(2, 120, 'Ingresá tu nombre'), phone: optStr(40), email: email(false),
  message: reqStr(5, 2000, 'Escribí tu consulta'), privacy_consent: checkbox,
}).refine((d) => d.phone || d.email, { message: 'Dejanos un teléfono o un email para responderte.', path: ['phone'] })
  .refine((d) => !d.phone || PHONE_RE.test(d.phone), { message: 'Ingresá un teléfono válido.', path: ['phone'] });

async function createPublic(productId, input, actor) {
  const p = await db('products').where({ id: productId }).first();
  if (!p || !PUBLIC_STATUSES.includes(p.status)) throw notFound('La publicación no existe.');
  const d = parse(inquirySchema, input);
  if (!d.privacy_consent) throw badRequest('Necesitamos tu consentimiento para guardar tus datos y responderte.');
  const id = await db.insertId('inquiries', { product_id: p.id, name: d.name, phone: d.phone || null, email: d.email || null, message: d.message, channel: 'web', status: 'nueva', privacy_consent: true, ip: actor.ip ? String(actor.ip).slice(0, 64) : null, created_at: nowIso(), updated_at: nowIso() });
  await audit(actor, 'tienda.consulta', { entity: 'inquiry', entityId: id, details: { product: p.code } });
  return id;
}

const internalSchema = z.object({ product_id: optStr(12), name: reqStr(2, 120, 'Ingresá el nombre'), phone: optStr(40), email: email(false), message: reqStr(3, 2000, 'Escribí la consulta'), channel: z.enum(Object.keys(INQUIRY_CHANNELS), { error: 'Indicá el canal.' }) });
async function createInternal(input, actor, user) {
  const d = parse(internalSchema, input);
  const productId = Number(d.product_id) || null;
  if (productId && !(await db('products').where({ id: productId }).first())) throw badRequest('Producto inexistente.');
  const id = await db.insertId('inquiries', { product_id: productId, name: d.name, phone: d.phone || null, email: d.email || null, message: d.message, channel: d.channel, status: 'en_gestion', assigned_user_id: user.id, privacy_consent: false, created_at: nowIso(), updated_at: nowIso() });
  await audit(actor, 'tienda.consulta_registrar', { entity: 'inquiry', entityId: id });
  return id;
}

async function update(id, input, actor, user) {
  const q = await db('inquiries').where({ id }).first();
  if (!q) throw notFound('Consulta inexistente.');
  if (user.role === 'comercial' && q.assigned_user_id && q.assigned_user_id !== user.id) throw forbidden('La consulta la está gestionando otro vendedor.');
  const status = String(input.status || q.status);
  if (!INQUIRY_STATUSES[status]) throw badRequest('Estado inválido.');
  const notes = String(input.response_notes ?? q.response_notes ?? '').trim().slice(0, 2000) || null;
  await db('inquiries').where({ id }).update({ status, response_notes: notes, assigned_user_id: q.assigned_user_id || user.id, updated_at: nowIso() });
  await audit(actor, 'tienda.consulta_actualizar', { entity: 'inquiry', entityId: id, details: { status } });
}

async function list(user, f = {}) {
  const q = db('inquiries').leftJoin('products', 'products.id', 'inquiries.product_id').leftJoin('users', 'users.id', 'inquiries.assigned_user_id')
    .select('inquiries.*', 'products.title as product_title', 'products.code as product_code', 'products.status as product_status', 'users.full_name as assigned_name')
    .orderBy('inquiries.id', 'desc').limit(300);
  if (f.estado && INQUIRY_STATUSES[f.estado]) q.where('inquiries.status', f.estado);
  else if (f.vista !== 'todas') q.whereIn('inquiries.status', ['nueva', 'en_gestion']);
  if (user.role === 'comercial') q.where((w) => w.whereNull('inquiries.assigned_user_id').orWhere('inquiries.assigned_user_id', user.id));
  return q;
}

async function whatsappClick(productId) {
  await db('products').where({ id: productId }).increment('whatsapp_clicks', 1);
}

module.exports = { createPublic, createInternal, update, list, whatsappClick };
