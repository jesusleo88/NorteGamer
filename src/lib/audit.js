'use strict';
const db = require('../db/knex');
const { nowIso } = require('./format');

/** Contexto del actor a partir del request (staff, cliente o anónimo). */
function actorFromReq(req) {
  if (req && req.user) return { userId: req.user.id, type: 'staff', label: `${req.user.full_name} (${req.user.role})`, name: req.user.full_name, ip: req.ip, ua: req.get && req.get('user-agent') };
  if (req && req.session && req.session.clientOp) return { userId: null, type: 'cliente', label: 'Cliente (portal)', name: 'Cliente', ip: req.ip, ua: req.get && req.get('user-agent') };
  if (req && req.session && req.session.clientTicketId) return { userId: null, type: 'cliente', label: 'Cliente (portal)', name: 'Cliente', ip: req.ip, ua: req.get && req.get('user-agent') };
  return { userId: null, type: req ? 'anonimo' : 'sistema', label: req ? 'Visitante web' : 'Sistema', name: req ? 'Cliente (web)' : 'Sistema', ip: req && req.ip, ua: req && req.get && req.get('user-agent') };
}

async function audit(actor, action, { entity = null, entityId = null, ticketId = null, details = null } = {}, trx) {
  await (trx || db)('audit_log').insert({
    user_id: actor && actor.userId || null,
    actor_type: actor ? actor.type : 'sistema',
    actor_label: actor ? actor.label : 'Sistema',
    action, entity, entity_id: entityId, ticket_id: ticketId,
    ip: actor && actor.ip ? String(actor.ip).slice(0, 64) : null,
    details_json: details ? JSON.stringify(details) : null,
    created_at: nowIso(),
  });
}
module.exports = { audit, actorFromReq };
