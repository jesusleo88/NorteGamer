'use strict';
const db = require('../db/knex');
const { generateAccessCode, hashSecret, verifySecret, normalizeAccessCode } = require('../lib/security');
const { parse, clientSchema, equipmentSchema, requestSchema } = require('../lib/validation');
const { prepareFiles, persistFiles } = require('./files');
const { addHistory, getBalance } = require('./workflow');
const { audit } = require('../lib/audit');
const { notifySafe } = require('../lib/notifier');
const { nowIso } = require('../lib/format');
const { notFound } = require('../lib/errors');

/** Número correlativo por año: PC-2026-0001. Seguro ante concurrencia (fila bloqueada en la transacción). */
async function nextTicketNumber(trx) {
  const year = new Date().getFullYear();
  await trx('ticket_sequences').insert({ year, last_value: 0 }).onConflict('year').ignore();
  await trx('ticket_sequences').where({ year }).increment('last_value', 1);
  const row = await trx('ticket_sequences').where({ year }).first();
  return `PC-${year}-${String(row.last_value).padStart(4, '0')}`;
}

/** Busca un cliente existente solo si coinciden DNI y email/teléfono (evita asociar datos ajenos). */
async function findOrCreateClient(trx, data, { source, capturedBy, createdBy, consent, isDemo = false }) {
  if (data.doc_number) {
    const existing = await trx('clients').where({ doc_number: data.doc_number })
      .andWhere((q) => { q.where('phone', data.phone); if (data.email) q.orWhere('email', data.email); }).first();
    if (existing) return existing.id;
  }
  return db.insertId('clients', {
    ...data, doc_number: data.doc_number || null, email: data.email || null, address: data.address || null, city: data.city || null, notes: data.notes || null,
    source, captured_by_user_id: capturedBy || null, created_by_user_id: createdBy || null,
    privacy_consent: !!consent, privacy_consent_at: consent ? nowIso() : null, is_demo: isDemo,
    created_at: nowIso(), updated_at: nowIso(),
  }, trx);
}

/**
 * Crea una solicitud de servicio completa: cliente + ticket + equipo + archivos + historial.
 * Devuelve el ticket y el código de acceso en texto plano (se muestra una única vez).
 */
async function createRequest(input, actor, { channel = 'web', sellerId = null, clientId = null, files = [], isDemo = false } = {}) {
  const req = parse(requestSchema, input);
  const equipment = parse(equipmentSchema, input.equipment || {});
  const prepared = await prepareFiles(files);
  let client = null;
  if (!clientId) client = parse(clientSchema, input.client || {});

  const accessCode = generateAccessCode();
  const accessHash = await hashSecret(accessCode);

  const result = await db.transaction(async (trx) => {
    let cid = clientId;
    if (!cid) {
      cid = await findOrCreateClient(trx, client, {
        source: channel, capturedBy: sellerId, createdBy: actor.userId, consent: input.privacy_consent === 'on' || input.privacy_consent === true || channel !== 'web', isDemo,
      });
    }
    const number = await nextTicketNumber(trx);
    const ticketId = await db.insertId('tickets', {
      number, client_id: cid, service_type: req.service_type, problem_description: req.problem_description,
      status: 'solicitud', access_code_hash: accessHash,
      pickup_requested: req.pickup_requested, pickup_address: req.pickup_requested ? req.pickup_address : null,
      pickup_availability: req.pickup_requested ? req.pickup_availability || null : null,
      channel, seller_id: sellerId, created_by_user_id: actor.userId || null, is_demo: isDemo,
      created_at: nowIso(), updated_at: nowIso(),
    }, trx);
    const eq = {};
    for (const [k, v] of Object.entries(equipment)) eq[k] = v === '' ? null : v;
    await trx('equipment').insert({ ...eq, ticket_id: ticketId, client_id: cid, created_at: nowIso(), updated_at: nowIso() });
    await persistFiles(trx, ticketId, prepared, { category: 'solicitud', actor });
    const channelLabel = { web: 'desde la web', comercial: 'por el área comercial', admin: 'por administración' }[channel];
    await addHistory(trx, ticketId, { to: 'solicitud', event: 'ticket_creado', actor, notes: `Solicitud registrada ${channelLabel}.${req.pickup_requested ? ' Solicita retiro a domicilio.' : ''}` });
    await audit(actor, 'ticket.crear', { entity: 'ticket', entityId: ticketId, ticketId, details: { number, channel, files: prepared.length } }, trx);
    return { ticketId, number, clientId: cid };
  });

  const c = await db('clients').where({ id: result.clientId }).first();
  notifySafe({ ticketId: result.ticketId, recipient: c.email, template: 'ticket_creado', payload: { number: result.number, name: c.first_name } });
  return { ...result, accessCode };
}

/** Verifica ticket + código privado (portal del cliente). */
async function verifyClientAccess(number, code) {
  const t = await db('tickets').where({ number: String(number || '').trim().toUpperCase() }).first();
  const ok = await verifySecret(normalizeAccessCode(code), t ? t.access_code_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
  return ok && t ? t : null;
}

async function regenerateAccessCode(ticketId, actor) {
  const code = generateAccessCode();
  await db('tickets').where({ id: ticketId }).update({ access_code_hash: await hashSecret(code), updated_at: nowIso() });
  await audit(actor, 'ticket.regenerar_codigo', { entity: 'ticket', entityId: ticketId, ticketId });
  return code;
}

async function getTicket(id) {
  const t = await db('tickets').where({ id }).first();
  if (!t) throw notFound('El ticket no existe.');
  return t;
}

/** Carga todo lo asociado a un ticket (vista 360°). */
async function getTicketFull(id, { forClient = false } = {}) {
  const ticket = await getTicket(id);
  const [client, equipment, components, attachments, quotes, quoteItems, authorizations, documents, signatures,
    diagnoses, workOrder, tasks, parts, qcs, payments, deliveries, history, users] = await Promise.all([
    db('clients').where({ id: ticket.client_id }).first(),
    db('equipment').where({ ticket_id: id }).first(),
    db('components').where({ ticket_id: id }).orderBy('id'),
    db('attachments').where({ ticket_id: id }).modify((q) => { if (forClient) q.where({ visible_to_client: true }); }).orderBy('id'),
    db('quotes').where({ ticket_id: id }).orderBy('version', 'desc'),
    db('quote_items').join('quotes', 'quotes.id', 'quote_items.quote_id').where('quotes.ticket_id', id).select('quote_items.*').orderBy('position'),
    db('authorizations').where({ ticket_id: id }).orderBy('id', 'desc'),
    db('documents').where({ ticket_id: id }).orderBy('id', 'desc'),
    db('signatures').where({ ticket_id: id }).orderBy('id'),
    db('diagnoses').where({ ticket_id: id }).orderBy('id', 'desc'),
    db('work_orders').where({ ticket_id: id }).first(),
    db('work_tasks').where({ ticket_id: id }).orderBy('performed_at'),
    db('parts_used').where({ ticket_id: id }).orderBy('id'),
    db('quality_checks').where({ ticket_id: id }).orderBy('id', 'desc'),
    db('payments').where({ ticket_id: id }).orderBy('paid_at'),
    db('deliveries').where({ ticket_id: id }).orderBy('id'),
    db('status_history').where({ ticket_id: id }).modify((q) => { if (forClient) q.where({ visible_to_client: true }); }).orderBy('id', 'desc'),
    db('users').select('id', 'full_name', 'role'),
  ]);
  for (const q of quotes) q.items = quoteItems.filter((i) => i.quote_id === q.id);
  for (const d of documents) d.signatures = signatures.filter((s) => s.document_id === d.id);
  const userMap = Object.fromEntries(users.map((u) => [u.id, u]));
  const balance = await getBalance(id);
  const totalMinutes = tasks.reduce((a, t) => a + Number(t.minutes || 0), 0);
  const visibleDocs = forClient ? documents.filter((d) => d.status !== 'anulado' && d.type !== 'orden_trabajo') : documents;
  return {
    ticket, client, equipment, components, attachments, quotes, authorizations, documents: visibleDocs, diagnoses, workOrder,
    tasks, parts, qcs, payments, deliveries, history, userMap, balance, totalMinutes,
    acceptedQuote: quotes.find((q) => q.status === 'aceptado') || null,
    pendingQuote: quotes.find((q) => q.status === 'enviado') || null,
    draftQuote: quotes.find((q) => q.status === 'borrador') || null,
    pendingAuthorizations: authorizations.filter((a) => a.status === 'pendiente' && a.type === 'trabajo_adicional'),
    pendingSignatureDocs: documents.filter((d) => d.status === 'pendiente_firma' && ['acta_recepcion', 'acta_devolucion'].includes(d.type)),
    seller: ticket.seller_id ? userMap[ticket.seller_id] : null,
    technician: ticket.technician_id ? userMap[ticket.technician_id] : null,
  };
}

module.exports = { createRequest, verifyClientAccess, regenerateAccessCode, getTicket, getTicketFull, nextTicketNumber, findOrCreateClient };
