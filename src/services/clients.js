'use strict';
const db = require('../db/knex');
const { parse, clientSchema, z, reqStr, optStr } = require('../lib/validation');
const { nowIso, parseMoney, localInputToIso } = require('../lib/format');
const { CONTACT_CHANNELS } = require('../lib/catalog');
const { badRequest, conflict, notFound, forbidden } = require('../lib/errors');
const { canViewClient } = require('../lib/access');
const { audit } = require('../lib/audit');

async function createClient(input, actor, user) {
  const d = parse(clientSchema, input);
  if (d.doc_number) {
    const dup = await db('clients').where({ doc_number: d.doc_number }).first();
    if (dup && input.confirm_duplicate !== 'on') throw conflict(`Ya existe un cliente con el DNI/CUIT ${d.doc_number}. Si es otra persona, marcá "Registrar de todos modos".`);
  }
  const id = await db.insertId('clients', {
    ...d, doc_number: d.doc_number || null, email: d.email || null, address: d.address || null, city: d.city || null, notes: d.notes || null,
    source: user.role === 'comercial' ? 'comercial' : 'admin', captured_by_user_id: user.role === 'comercial' ? user.id : (Number(input.captured_by_user_id) || null),
    created_by_user_id: user.id, privacy_consent: input.privacy_consent === 'on', privacy_consent_at: input.privacy_consent === 'on' ? nowIso() : null,
    created_at: nowIso(), updated_at: nowIso(),
  });
  await audit(actor, 'cliente.crear', { entity: 'client', entityId: id });
  return id;
}

async function updateClient(id, input, actor, user) {
  const c = await getClientFor(id, user);
  const d = parse(clientSchema, input);
  await db('clients').where({ id: c.id }).update({ ...d, doc_number: d.doc_number || null, email: d.email || null, address: d.address || null, city: d.city || null, notes: d.notes || null, updated_at: nowIso() });
  await audit(actor, 'cliente.actualizar', { entity: 'client', entityId: c.id });
}

async function getClientFor(id, user) {
  const c = await db('clients').where({ id }).first();
  if (!c) throw notFound('Cliente inexistente.');
  if (!canViewClient(user, c)) throw forbidden();
  return c;
}

async function listClients(user, { q = '' } = {}) {
  const query = db('clients').select('clients.*', 'users.full_name as seller_name')
    .leftJoin('users', 'users.id', 'clients.captured_by_user_id')
    .select(db.raw('(select count(*) from tickets where tickets.client_id = clients.id) as tickets_count'))
    .orderBy('clients.id', 'desc').limit(300);
  if (user.role === 'comercial') query.where('clients.captured_by_user_id', user.id);
  if (q) {
    const like = `%${q.toLowerCase()}%`;
    query.where((w) => w.whereRaw('lower(clients.first_name) like ?', [like]).orWhereRaw('lower(clients.last_name) like ?', [like])
      .orWhere('clients.doc_number', 'like', `%${q.replace(/\D/g, '') || '¬'}%`).orWhereRaw('lower(clients.email) like ?', [like]).orWhere('clients.phone', 'like', `%${q}%`));
  }
  return query;
}

const saleSchema = z.object({ client_id: z.preprocess(Number, z.number().int().positive('Seleccioná el cliente.')), concept: reqStr(3, 200, 'Indicá el concepto de la venta'), amount: reqStr(1, 30, 'Indicá el importe'), notes: optStr(1000), ticket_id: optStr(20), sold_at: optStr(20) });

async function createSale(input, actor, user) {
  const d = parse(saleSchema, input);
  const amount = parseMoney(d.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('Importe inválido.');
  const client = await getClientFor(d.client_id, user);
  let ticketId = null;
  if (d.ticket_id) {
    const t = await db('tickets').where({ id: Number(d.ticket_id), client_id: client.id }).first();
    if (!t) throw badRequest('El ticket no corresponde al cliente.');
    ticketId = t.id;
  }
  const id = await db.insertId('sales', { seller_id: user.id, client_id: client.id, ticket_id: ticketId, concept: d.concept, amount_cents: amount, notes: d.notes || null, sold_at: localInputToIso(d.sold_at) || nowIso(), created_at: nowIso() });
  await audit(actor, 'venta.registrar', { entity: 'sale', entityId: id, ticketId, details: { amount } });
  return id;
}

const followSchema = z.object({ contact_channel: z.enum(Object.keys(CONTACT_CHANNELS), { error: 'Seleccioná el canal.' }), notes: reqStr(3, 2000, 'Escribí el detalle del seguimiento'), next_contact_at: optStr(20) });

async function addFollowup(ticketId, input, actor, user) {
  const d = parse(followSchema, input);
  const t = await db('tickets').where({ id: ticketId }).first();
  const id = await db.insertId('followups', { ticket_id: t.id, client_id: t.client_id, user_id: user.id, contact_channel: d.contact_channel, notes: d.notes, next_contact_at: localInputToIso(d.next_contact_at), created_at: nowIso() });
  await audit(actor, 'seguimiento.registrar', { entity: 'followup', entityId: id, ticketId });
}

module.exports = { createClient, updateClient, getClientFor, listClients, createSale, addFollowup };
