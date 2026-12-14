'use strict';
/**
 * Permisos por rol y alcance de datos.
 * - admin: todo.
 * - tecnico: solo tickets asignados a él.
 * - comercial: solo tickets/clientes que captó.
 * - cliente (portal): solo el ticket con el que inició sesión.
 */
const PERMISSIONS = {
  'ticket.create': ['admin', 'comercial'],
  'client.manage': ['admin', 'comercial'],
  'quote.manage': ['admin', 'comercial'],
  'quote.view': ['admin', 'comercial'],
  'reception.manage': ['admin'],
  'technician.assign': ['admin'],
  'workorder.create': ['admin'],
  'diagnosis.write': ['tecnico', 'admin'],
  'work.write': ['tecnico'],
  'additional.request': ['tecnico'],
  'qc.write': ['tecnico'],
  'work.finish': ['tecnico'],
  'payment.manage': ['admin'],
  'payment.view': ['admin', 'comercial'],
  'delivery.manage': ['admin'],
  'signature.presential': ['admin'],
  'status.manual': ['admin'],
  'ticket.close': ['admin'],
  'access.regenerate': ['admin'],
  'files.upload': ['admin', 'tecnico', 'comercial'],
  'client.contact.view': ['admin', 'comercial'],
  'followup.write': ['comercial', 'admin'],
  'sale.write': ['comercial'],
  'audit.view': ['admin'],
  'users.manage': ['admin'],
};

const can = (user, perm) => !!user && (PERMISSIONS[perm] || []).includes(user.role);

function canViewTicket(user, ticket) {
  if (!user || !ticket) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'tecnico') return ticket.technician_id === user.id;
  if (user.role === 'comercial') return ticket.seller_id === user.id;
  return false;
}
function canViewClient(user, client) {
  if (!user || !client) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'comercial') return client.captured_by_user_id === user.id;
  return false;
}
/** Restringe una consulta de tickets al alcance del usuario. */
function scopeTickets(query, user, alias = 'tickets') {
  if (user.role === 'tecnico') query.where(`${alias}.technician_id`, user.id);
  else if (user.role === 'comercial') query.where(`${alias}.seller_id`, user.id);
  return query;
}
module.exports = { PERMISSIONS, can, canViewTicket, canViewClient, scopeTickets };
