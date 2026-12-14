'use strict';
const db = require('../db/knex');
const { parse, z, optStr, reqStr, checkbox } = require('../lib/validation');
const { nowIso, parseMoney, money, localInputToIso, dateTime } = require('../lib/format');
const { PAYMENT_METHODS, STATUSES, QC_CHECKS } = require('../lib/catalog');
const { badRequest, conflict, notFound } = require('../lib/errors');
const { transition, addHistory, assertStatus, getBalance } = require('./workflow');
const { createDocument, loadBase } = require('./documents');
const { audit } = require('../lib/audit');
const { notifySafe } = require('../lib/notifier');

const paymentSchema = z.object({
  amount: reqStr(1, 30, 'Indicá el importe'),
  method: z.enum(Object.keys(PAYMENT_METHODS), { error: 'Seleccioná el medio de pago.' }),
  reference: optStr(120), notes: optStr(1000), paid_at: optStr(20),
});

async function registerPayment(ticketId, input, actor) {
  const d = parse(paymentSchema, input);
  const amount = parseMoney(d.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('Importe inválido.');
  return db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    if (['cerrado', 'cancelado', 'solicitud', 'presupuestado', 'rechazado'].includes(ticket.status)) throw conflict('Los pagos se registran sobre un presupuesto aceptado y con el ticket abierto.');
    const { balance } = await getBalance(ticketId, trx);
    if (amount > balance) throw badRequest(`El importe supera el saldo pendiente (${money(balance)}).`);
    const id = await db.insertId('payments', { ticket_id: ticketId, amount_cents: amount, method: d.method, reference: d.reference || null, notes: d.notes || null, received_by_user_id: actor.userId, status: 'registrado', paid_at: localInputToIso(d.paid_at) || nowIso(), created_at: nowIso() }, trx);
    const after = balance - amount;
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'pago_registrado', actor, notes: `Pago registrado: ${money(amount)} (${PAYMENT_METHODS[d.method]}). Saldo: ${money(after)}.` });
    await audit(actor, 'pago.registrar', { entity: 'payment', entityId: id, ticketId, details: { amount, method: d.method, reference: d.reference } }, trx);
    return id;
  });
}

async function voidPayment(ticketId, paymentId, reason, actor) {
  const r = String(reason || '').trim();
  if (r.length < 5) throw badRequest('Indicá el motivo de la anulación.');
  await db.transaction(async (trx) => {
    const p = await trx('payments').where({ id: paymentId, ticket_id: ticketId }).first();
    if (!p) throw notFound('Pago inexistente.');
    if (p.status !== 'registrado') throw conflict('El pago ya está anulado.');
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    if (['cerrado', 'entregado'].includes(ticket.status)) throw conflict('No se pueden anular pagos de un ticket entregado o cerrado.');
    await trx('payments').where({ id: p.id }).update({ status: 'anulado', void_reason: r.slice(0, 500) });
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'pago_anulado', actor, notes: `Pago de ${money(p.amount_cents)} anulado. Motivo: ${r}`, visible: true });
    await audit(actor, 'pago.anular', { entity: 'payment', entityId: p.id, ticketId, details: { reason: r } }, trx);
  });
}

const returnSchema = z.object({
  modality: z.enum(['mostrador', 'domicilio'], { error: 'Indicá la modalidad de entrega.' }),
  scheduled_at: optStr(20), address: optStr(200), notes: optStr(1000),
  allow_pending_balance: checkbox, pending_reason: optStr(500),
});

/** Prepara la devolución: valida saldo, programa la entrega y emite el acta de devolución para firmar. */
async function prepareReturn(ticketId, input, actor) {
  const d = parse(returnSchema, input);
  if (d.modality === 'domicilio' && d.address.length < 5) throw badRequest('Indicá la dirección de entrega.');
  const out = await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['listo_entrega'], 'El equipo debe estar listo para entregar.');
    const bal = await getBalance(ticketId, trx);
    if (bal.balance > 0) {
      if (!d.allow_pending_balance || d.pending_reason.length < 5) throw conflict(`Hay un saldo pendiente de ${money(bal.balance)}. Registrá el pago o autorizá la entrega con saldo indicando el motivo.`);
      await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'saldo_pendiente_autorizado', actor, notes: `Entrega autorizada con saldo pendiente de ${money(bal.balance)}. Motivo: ${d.pending_reason}`, visible: false });
    }
    await trx('deliveries').where({ ticket_id: ticketId, direction: 'egreso', status: 'programado' }).update({ status: 'cancelado' });
    await trx('deliveries').insert({ ticket_id: ticketId, direction: 'egreso', modality: d.modality, status: 'programado', scheduled_at: localInputToIso(d.scheduled_at), address: d.modality === 'domicilio' ? d.address : null, notes: d.notes || null, performed_by_user_id: actor.userId, created_at: nowIso() });
    const [accessories, tasks, qc, payments, quote, extras] = await Promise.all([
      trx('components').where({ ticket_id: ticketId, stage: 'recepcion' }).orderBy('id'),
      trx('work_tasks').where({ ticket_id: ticketId }).orderBy('performed_at'),
      trx('quality_checks').where({ ticket_id: ticketId }).orderBy('id', 'desc').first(),
      trx('payments').where({ ticket_id: ticketId, status: 'registrado' }).orderBy('paid_at'),
      trx('quotes').where({ ticket_id: ticketId, status: 'aceptado' }).first(),
      trx('authorizations').where({ ticket_id: ticketId, type: 'trabajo_adicional', status: 'aprobada' }),
    ]);
    const { base, client } = await loadBase(trx, ticketId);
    const doc = await createDocument(trx, ticketId, 'acta_devolucion', {
      ...base,
      return: {
        modality: d.modality === 'domicilio' ? `Entrega a domicilio (${d.address})` : 'Retiro en mostrador',
        scheduled_at: localInputToIso(d.scheduled_at) || '',
        items_returned: accessories.map((c) => ({ kind: c.kind === 'accesorio' ? 'Accesorio' : 'Componente', category: c.category, description: c.description, serial: c.serial || '' })),
        work_summary: tasks.map((t) => t.description),
        qc: qc ? { result: qc.result, checks: Object.entries(JSON.parse(qc.checklist_json)).filter(([, v]) => v).map(([k]) => QC_CHECKS[k]) } : null,
        warranty: quote && quote.warranty ? quote.warranty : '',
        totals: { quote: quote ? Number(quote.total_cents) : 0, additional: extras.reduce((a, e) => a + Number(e.amount_cents), 0), paid: bal.paid, balance: bal.balance },
        payments: payments.map((p) => ({ at: p.paid_at, amount: Number(p.amount_cents), method: PAYMENT_METHODS[p.method] })),
        notes: d.notes || '',
      },
    }, { requiresSignature: true, actor });
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'devolucion_preparada', actor, notes: `Acta de devolución ${doc.code} emitida, pendiente de conformidad del cliente.${d.scheduled_at ? ' Entrega: ' + dateTime(localInputToIso(d.scheduled_at)) + '.' : ''}` });
    await audit(actor, 'devolucion.preparar', { entity: 'document', entityId: doc.id, ticketId, details: { code: doc.code, modality: d.modality, balance: bal.balance } }, trx);
    return { client, number: ticket.number };
  });
  notifySafe({ ticketId, recipient: out.client.email, template: 'firma_pendiente', payload: { number: out.number, name: out.client.first_name, doc: 'Acta de devolución' } });
}

async function closeTicket(ticketId, notes, actor) {
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    await transition(trx, ticket, 'cerrado', { actor, event: 'ticket_cerrado', notes: String(notes || '').trim().slice(0, 1000) || 'Ticket cerrado. ¡Gracias por elegirnos!' });
    await audit(actor, 'ticket.cerrar', { entity: 'ticket', entityId: ticketId, ticketId }, trx);
  });
}

const manualSchema = z.object({ to_status: reqStr(3, 30, 'Seleccioná el nuevo estado'), notes: reqStr(5, 1000, 'Indicá el motivo del cambio (mínimo 5 caracteres)'), visible: checkbox });

/** Cambio de estado manual por administración (solo transiciones permitidas, con motivo obligatorio). */
async function manualStatus(ticketId, input, actor) {
  const d = parse(manualSchema, input);
  if (!STATUSES[d.to_status]) throw badRequest('Estado inválido.');
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    await transition(trx, ticket, d.to_status, { actor, event: 'cambio_manual', notes: d.notes, visible: d.visible, manual: true });
    if (d.to_status === 'aceptado') await trx('deliveries').where({ ticket_id: ticketId, direction: 'ingreso', status: 'programado' }).update({ status: 'cancelado' });
    await audit(actor, 'ticket.cambio_estado_manual', { entity: 'ticket', entityId: ticketId, ticketId, details: { to: d.to_status, notes: d.notes } }, trx);
  });
}

async function addNote(ticketId, input, actor) {
  const notes = String(input.notes || '').trim();
  if (notes.length < 3) throw badRequest('Escribí la observación.');
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    const visible = input.visible === 'on';
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'observacion', actor, notes: notes.slice(0, 2000), visible });
    await audit(actor, 'ticket.observacion', { entity: 'ticket', entityId: ticketId, ticketId, details: { visible } }, trx);
  });
}

module.exports = { registerPayment, voidPayment, prepareReturn, closeTicket, manualStatus, addNote };
