'use strict';
const db = require('../db/knex');
const { parse, rows, z, optStr } = require('../lib/validation');
const { parseMoney, nowIso, money } = require('../lib/format');
const { ITEM_TYPES } = require('../lib/catalog');
const { badRequest, conflict, notFound } = require('../lib/errors');
const { transition, addHistory, assertStatus } = require('./workflow');
const { createDocument, recordSignature, loadBase, DECLARATIONS } = require('./documents');
const { audit } = require('../lib/audit');
const { notifySafe } = require('../lib/notifier');

const metaSchema = z.object({
  valid_days: z.preprocess((v) => Number(v || 7), z.number().int().min(1, 'Validez mínima: 1 día.').max(90, 'Validez máxima: 90 días.')),
  estimated_time: optStr(80), warranty: optStr(120), notes: optStr(2000),
  discount: z.preprocess((v) => v ?? '', z.string()),
});

function parseItems(input) {
  const items = rows(input, 'description').map((r, i) => {
    const qty = Number(String(r.quantity || '1').replace(',', '.'));
    const unit = parseMoney(r.unit_price);
    if (!ITEM_TYPES[r.item_type]) throw badRequest(`Ítem ${i + 1}: tipo inválido.`);
    if (!(qty > 0 && qty <= 1000)) throw badRequest(`Ítem ${i + 1}: cantidad inválida.`);
    if (!Number.isFinite(unit) || unit < 0) throw badRequest(`Ítem ${i + 1}: precio inválido (usá por ejemplo 15000 o 15.000,50).`);
    const description = String(r.description).trim().slice(0, 200);
    return { item_type: r.item_type, description, quantity: qty, unit_price_cents: unit, line_total_cents: Math.round(qty * unit), position: i };
  });
  if (!items.length) throw badRequest('Agregá al menos un ítem al presupuesto.');
  return items;
}

function computeTotals(items, discountInput) {
  const subtotal = items.reduce((a, i) => a + i.line_total_cents, 0);
  const discount = discountInput ? parseMoney(discountInput) : 0;
  if (!Number.isFinite(discount) || discount < 0) throw badRequest('Descuento inválido.');
  if (discount > subtotal) throw badRequest('El descuento no puede superar el subtotal.');
  return { subtotal_cents: subtotal, discount_cents: discount, total_cents: subtotal - discount };
}

async function saveDraft(ticketId, input, actor) {
  const meta = parse(metaSchema, input);
  const items = parseItems(input.items);
  const totals = computeTotals(items, meta.discount);
  return db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['solicitud', 'presupuestado', 'rechazado'], 'Solo se pueden preparar presupuestos antes de que el cliente acepte uno.');
    let draft = await trx('quotes').where({ ticket_id: ticketId, status: 'borrador' }).first();
    const data = { ...totals, valid_days: meta.valid_days, estimated_time: meta.estimated_time || null, warranty: meta.warranty || null, notes: meta.notes || null, updated_at: nowIso() };
    if (draft) {
      await trx('quotes').where({ id: draft.id }).update(data);
      await trx('quote_items').where({ quote_id: draft.id }).del();
    } else {
      const last = await trx('quotes').where({ ticket_id: ticketId }).max({ v: 'version' }).first();
      const id = await db.insertId('quotes', { ...data, ticket_id: ticketId, version: Number(last.v || 0) + 1, status: 'borrador', created_by_user_id: actor.userId, created_at: nowIso() }, trx);
      draft = { id };
    }
    await trx('quote_items').insert(items.map((i) => ({ ...i, quote_id: draft.id })));
    await audit(actor, 'presupuesto.guardar_borrador', { entity: 'quote', entityId: draft.id, ticketId, details: { total: totals.total_cents } }, trx);
    return draft.id;
  });
}

function quoteSnapshot(quote, items) {
  return {
    quote: {
      version: quote.version, subtotal: quote.subtotal_cents, discount: quote.discount_cents, total: Number(quote.total_cents),
      valid_days: quote.valid_days, estimated_time: quote.estimated_time || '', warranty: quote.warranty || '', notes: quote.notes || '',
      items: items.map((i) => ({ type: ITEM_TYPES[i.item_type], description: i.description, quantity: Number(i.quantity), unit: Number(i.unit_price_cents), total: Number(i.line_total_cents) })),
    },
  };
}

/** Envía el borrador al cliente: genera el documento "presupuesto" y reemplaza versiones anteriores no decididas. */
async function sendQuote(ticketId, actor) {
  const out = await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['solicitud', 'presupuestado', 'rechazado']);
    const draft = await trx('quotes').where({ ticket_id: ticketId, status: 'borrador' }).first();
    if (!draft) throw conflict('No hay un borrador de presupuesto para enviar.');
    const items = await trx('quote_items').where({ quote_id: draft.id }).orderBy('position');
    if (!items.length) throw conflict('El presupuesto no tiene ítems.');
    const replaced = await trx('quotes').where({ ticket_id: ticketId, status: 'enviado' }).update({ status: 'reemplazado', updated_at: nowIso() });
    await trx('quotes').where({ id: draft.id }).update({ status: 'enviado', sent_at: nowIso(), updated_at: nowIso() });
    const { base, client } = await loadBase(trx, ticketId);
    const doc = await createDocument(trx, ticketId, 'presupuesto', { ...base, ...quoteSnapshot(draft, items) }, { requiresSignature: true, actor });
    await trx('documents').where({ ticket_id: ticketId, type: 'presupuesto', status: 'pendiente_firma' }).whereNot({ id: doc.id }).update({ status: 'anulado' });
    await trx('documents').where({ id: doc.id }).update({ related_id: draft.id });
    if (ticket.status === 'presupuestado') {
      await addHistory(trx, ticketId, { from: 'presupuestado', to: 'presupuestado', event: 'presupuesto_actualizado', actor, notes: `Nueva versión del presupuesto (v${draft.version}) por ${money(draft.total_cents)}.` });
    } else {
      await transition(trx, ticket, 'presupuestado', { actor, event: 'presupuesto_enviado', notes: `Presupuesto v${draft.version} por ${money(draft.total_cents)}.` });
    }
    await audit(actor, 'presupuesto.enviar', { entity: 'quote', entityId: draft.id, ticketId, details: { version: draft.version, replaced, document: doc.code } }, trx);
    return { client, number: ticket.number };
  });
  notifySafe({ ticketId, recipient: out.client.email, template: 'presupuesto_enviado', payload: { number: out.number, name: out.client.first_name } });
}

/** Aceptación o rechazo del presupuesto por el cliente (portal) o presencialmente. */
async function decideQuote(ticketId, quoteId, decision, input, actor, channel) {
  if (!['aceptado', 'rechazado'].includes(decision)) throw badRequest('Decisión inválida.');
  return db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    const quote = await trx('quotes').where({ id: quoteId, ticket_id: ticketId }).first();
    if (!quote) throw notFound('Presupuesto inexistente.');
    if (quote.status !== 'enviado') throw conflict('Este presupuesto ya no está disponible para decidir.');
    assertStatus(ticket, ['presupuestado']);
    const doc = await trx('documents').where({ ticket_id: ticketId, type: 'presupuesto', related_id: quote.id, status: 'pendiente_firma' }).first();
    if (!doc) throw conflict('El documento del presupuesto no está disponible.');
    const declaration = decision === 'aceptado' ? DECLARATIONS.presupuesto_aceptado(doc.code, money(quote.total_cents)) : DECLARATIONS.presupuesto_rechazado(doc.code);
    const sig = await recordSignature(trx, doc, { input, actor, channel, decision, declaration, requireDrawing: false });
    const reason = String(input.rejection_reason || '').trim().slice(0, 1000) || null;
    await trx('quotes').where({ id: quote.id }).update({ status: decision, decided_at: nowIso(), rejection_reason: decision === 'rechazado' ? reason : null, updated_at: nowIso() });
    if (decision === 'aceptado') await trx('quotes').where({ ticket_id: ticketId, status: 'borrador' }).del();
    await trx('authorizations').insert({
      ticket_id: ticketId, type: 'presupuesto', quote_id: quote.id, description: `Presupuesto ${doc.code}`, amount_cents: quote.total_cents,
      status: decision === 'aceptado' ? 'aprobada' : 'rechazada', document_id: doc.id, decided_by_name: sig.signer_name,
      decision_notes: reason, decided_at: sig.signedAt, created_at: nowIso(),
    });
    await transition(trx, ticket, decision, {
      actor: { ...actor, label: `${sig.signer_name} (cliente)` }, event: decision === 'aceptado' ? 'presupuesto_aceptado' : 'presupuesto_rechazado',
      notes: decision === 'aceptado' ? `Aceptado por ${sig.signer_name} (${money(quote.total_cents)}).` : `Rechazado por ${sig.signer_name}.${reason ? ' Motivo: ' + reason : ''}`,
    });
    await audit(actor, `presupuesto.${decision}`, { entity: 'quote', entityId: quote.id, ticketId, details: { document: doc.code, hash: doc.content_hash, channel } }, trx);
  });
}

module.exports = { saveDraft, sendQuote, decideQuote, parseItems, computeTotals, quoteSnapshot };
