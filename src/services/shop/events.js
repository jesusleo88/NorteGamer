'use strict';
const { nowIso } = require('../../lib/format');
const { conflict } = require('../../lib/errors');
const { CONSIGNMENT_STATUSES } = require('../../lib/catalog');

/** Transiciones válidas de una consignación. */
const CONSIGNMENT_TRANSITIONS = {
  recibido: ['pendiente_revision', 'retirado'],
  pendiente_revision: ['aprobado', 'recibido', 'retirado'],
  aprobado: ['publicado', 'pendiente_revision', 'vendido', 'retirado'],
  publicado: ['aprobado', 'reservado', 'vendido', 'retirado'],
  reservado: ['publicado', 'vendido'],
  vendido: ['pendiente_liquidacion', 'publicado'],
  pendiente_liquidacion: ['liquidado', 'publicado', 'vendido'],
  liquidado: [],
  retirado: [],
};

async function consignmentEvent(trx, c, { to, event, actor, notes = null, visible = true }) {
  await trx('consignment_events').insert({
    consignment_id: c.id, from_status: c.status, to_status: to, event, user_id: actor && actor.userId || null,
    actor_label: actor ? actor.label : 'Sistema', notes, visible_to_owner: visible, created_at: nowIso(),
  });
}

/** Cambia el estado validando la transición y deja registro en la línea de tiempo. */
async function setConsignmentStatus(trx, consignmentId, to, { actor, event = 'cambio_estado', notes = null, extra = {} } = {}) {
  const c = await trx('consignments').where({ id: consignmentId }).first();
  if (c.status === to) return c;
  if (!(CONSIGNMENT_TRANSITIONS[c.status] || []).includes(to)) {
    throw conflict(`La consignación ${c.number} está "${CONSIGNMENT_STATUSES[c.status].label}" y no puede pasar a "${CONSIGNMENT_STATUSES[to].label}".`);
  }
  await trx('consignments').where({ id: c.id }).update({ status: to, updated_at: nowIso(), closed_at: ['liquidado', 'retirado'].includes(to) ? nowIso() : null, ...extra });
  await consignmentEvent(trx, c, { to, event, actor, notes });
  return { ...c, status: to };
}

module.exports = { CONSIGNMENT_TRANSITIONS, consignmentEvent, setConsignmentStatus };
