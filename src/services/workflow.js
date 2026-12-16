'use strict';
/**
 * Máquina de estados del ticket. Cada transición se valida contra TRANSITIONS y contra
 * reglas de negocio (guards) que garantizan que la documentación exigida exista.
 */
const db = require('../db/knex');
const { STATUSES } = require('../lib/catalog');
const { conflict } = require('../lib/errors');
const { nowIso } = require('../lib/format');
const { notifyTicketEvent } = require('../lib/notifier');

const TRANSITIONS = {
  solicitud: ['presupuestado', 'cancelado'],
  presupuestado: ['aceptado', 'rechazado', 'cancelado'],
  rechazado: ['presupuestado', 'cancelado'],
  aceptado: ['retiro_programado', 'recibido', 'cancelado'],
  retiro_programado: ['recibido', 'aceptado', 'cancelado'],
  recibido: ['en_diagnostico'],
  en_diagnostico: ['en_reparacion', 'esperando_autorizacion'],
  en_reparacion: ['esperando_autorizacion', 'control_calidad'],
  esperando_autorizacion: ['en_diagnostico', 'en_reparacion'],
  control_calidad: ['en_reparacion', 'listo_entrega'],
  listo_entrega: ['entregado'],
  entregado: ['cerrado'],
  cerrado: [],
  cancelado: [],
};

/** Transiciones que el administrador puede forzar manualmente desde "Actualizar estado". */
const MANUAL = {
  aceptado: ['cancelado'], solicitud: ['cancelado'], presupuestado: ['cancelado'], rechazado: ['cancelado'],
  retiro_programado: ['aceptado', 'cancelado'], recibido: ['en_diagnostico'], control_calidad: ['en_reparacion'],
};

async function signedDoc(trx, ticketId, type) {
  return trx('documents').where({ ticket_id: ticketId, type, status: 'firmado' }).first();
}

const GUARDS = {
  async aceptado(trx, t) { if (!(await trx('quotes').where({ ticket_id: t.id, status: 'aceptado' }).first())) return 'No hay un presupuesto aceptado por el cliente.'; },
  async recibido(trx, t) { if (!(await trx('documents').where({ ticket_id: t.id, type: 'acta_recepcion' }).whereNot('status', 'anulado').first())) return 'Primero registrá la recepción del equipo (acta de recepción).'; },
  async en_diagnostico(trx, t) { if (!(await signedDoc(trx, t.id, 'acta_recepcion'))) return 'El acta de recepción debe estar firmada por el cliente antes de iniciar el diagnóstico.'; },
  async en_reparacion(trx, t) {
    if (!(await trx('work_orders').where({ ticket_id: t.id }).first())) return 'Falta generar la orden de trabajo.';
    if (await trx('authorizations').where({ ticket_id: t.id, status: 'pendiente' }).first()) return 'Hay una autorización pendiente del cliente.';
  },
  async control_calidad(trx, t) {
    const n = await trx('work_tasks').where({ ticket_id: t.id }).count({ c: '*' }).first();
    if (!Number(n.c)) return 'Registrá al menos una tarea realizada antes del control de calidad.';
    if (await trx('authorizations').where({ ticket_id: t.id, status: 'pendiente' }).first()) return 'Hay una autorización pendiente del cliente.';
  },
  async listo_entrega(trx, t) {
    const qc = await trx('quality_checks').where({ ticket_id: t.id }).orderBy('id', 'desc').first();
    if (!qc || qc.result !== 'aprobado') return 'El control de calidad debe estar aprobado.';
  },
  async entregado(trx, t) { if (!(await signedDoc(trx, t.id, 'acta_devolucion'))) return 'El acta de devolución debe estar firmada.'; },
  async cerrado(trx, t) {
    const { balance } = await getBalance(t.id, trx);
    const override = await trx('status_history').where({ ticket_id: t.id, event: 'saldo_pendiente_autorizado' }).first();
    if (balance > 0 && !override) return 'El ticket tiene saldo pendiente de pago.';
  },
};

async function getBalance(ticketId, trx = db) {
  const quote = await trx('quotes').where({ ticket_id: ticketId, status: 'aceptado' }).first();
  const extra = await trx('authorizations').where({ ticket_id: ticketId, type: 'trabajo_adicional', status: 'aprobada' }).sum({ s: 'amount_cents' }).first();
  const paid = await trx('payments').where({ ticket_id: ticketId, status: 'registrado' }).sum({ s: 'amount_cents' }).first();
  const due = Number(quote ? quote.total_cents : 0) + Number(extra.s || 0);
  const paidN = Number(paid.s || 0);
  return { due, paid: paidN, balance: due - paidN };
}

async function addHistory(trx, ticketId, { from = null, to, event, actor, notes = null, visible = true }) {
  await trx('status_history').insert({
    ticket_id: ticketId, from_status: from, to_status: to, event,
    user_id: actor && actor.userId || null,
    actor_label: actor ? (actor.type === 'staff' ? actor.name : actor.label) : 'Sistema',
    notes, visible_to_client: visible, created_at: nowIso(),
  });
  // Cada movimiento visible para el cliente le llega como aviso al celular (una vez confirmada la transacción).
  if (visible) afterCommit(trx, () => notifyTicketEvent(ticketId, { event, from, to, notes }));
}

/** Ejecuta fn cuando la transacción se confirma (o enseguida si no hay transacción). Nunca si se revierte. */
function afterCommit(trx, fn) {
  if (trx && trx.isTransaction && trx.executionPromise) trx.executionPromise.then(() => setImmediate(fn), () => {});
  else setImmediate(fn);
}

/** Cambia el estado validando transición y reglas. Debe llamarse dentro de una transacción. */
async function transition(trx, ticket, to, { actor, event = 'cambio_estado', notes = null, visible = true, manual = false }) {
  const allowed = (manual ? MANUAL : TRANSITIONS)[ticket.status] || [];
  if (!allowed.includes(to)) {
    throw conflict(`No se puede pasar de "${STATUSES[ticket.status].label}" a "${STATUSES[to] ? STATUSES[to].label : to}".`);
  }
  if (GUARDS[to]) {
    const problem = await GUARDS[to](trx, ticket);
    if (problem) throw conflict(problem);
  }
  const patch = { status: to, updated_at: nowIso() };
  if (to === 'cerrado' || to === 'cancelado') patch.closed_at = nowIso();
  const n = await trx('tickets').where({ id: ticket.id, status: ticket.status }).update(patch);
  if (!n) throw conflict('El ticket fue modificado por otra persona. Recargá la página.');
  await addHistory(trx, ticket.id, { from: ticket.status, to, event, actor, notes, visible });
  ticket.status = to;
  return ticket;
}

/** Valida que el ticket esté en alguno de los estados indicados. */
function assertStatus(ticket, statuses, msg) {
  if (!statuses.includes(ticket.status)) throw conflict(msg || `Acción no disponible en el estado "${STATUSES[ticket.status].label}".`);
}

module.exports = { TRANSITIONS, MANUAL, transition, addHistory, getBalance, assertStatus };
