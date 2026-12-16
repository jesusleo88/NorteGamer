'use strict';
const router = require('express').Router();
const db = require('../db/knex');
const { ah } = require('../lib/http');
const { requireStaff } = require('../middleware/auth');
const { actorFromReq } = require('../lib/audit');
const users = require('../services/users');
const { STATUSES, OPEN_STATUSES } = require('../lib/catalog');

router.use(requireStaff('admin'));

function monthStartIso() { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); }

router.get('/', ah(async (req, res) => {
  const counts = Object.fromEntries((await db('tickets').select('status').count({ c: '*' }).groupBy('status')).map((r) => [r.status, Number(r.c)]));
  const monthStart = monthStartIso();
  const [paidMonth, newMonth, pendingSign, recent, ready, awaitingClient] = await Promise.all([
    db('payments').where({ status: 'registrado' }).where('paid_at', '>=', monthStart).sum({ s: 'amount_cents' }).first(),
    db('tickets').where('created_at', '>=', monthStart).count({ c: '*' }).first(),
    db('documents').where({ status: 'pendiente_firma' }).count({ c: '*' }).first(),
    db('status_history').join('tickets', 'tickets.id', 'status_history.ticket_id').select('status_history.*', 'tickets.number').orderBy('status_history.id', 'desc').limit(12),
    db('tickets').join('clients', 'clients.id', 'tickets.client_id').where('tickets.status', 'listo_entrega').select('tickets.*', 'clients.first_name', 'clients.last_name').limit(10),
    db('tickets').join('clients', 'clients.id', 'tickets.client_id').whereIn('tickets.status', ['solicitud', 'rechazado', 'aceptado', 'retiro_programado']).select('tickets.*', 'clients.first_name', 'clients.last_name').orderBy('tickets.id').limit(10),
  ]);
  const open = OPEN_STATUSES.reduce((a, s) => a + (counts[s] || 0), 0);
  const c = (q) => q.count({ c: '*' }).first().then((r) => Number(r.c));
  const shop = {
    published: await c(db('products').whereIn('status', ['publicado', 'reservado'])),
    inquiries: await c(db('inquiries').where({ status: 'nueva' })),
    toReview: await c(db('consignments').whereIn('status', ['recibido', 'pendiente_revision', 'aprobado'])),
    toSettle: await c(db('consignments').where({ status: 'pendiente_liquidacion' })),
    unpaid: await c(db('shop_sales').where({ status: 'confirmada' }).whereNot('payment_status', 'pagado')),
  };
  res.render('admin/dashboard', { shop, title: 'Panel de administración', counts, open, paidMonth: Number(paidMonth.s || 0), newMonth: Number(newMonth.c), pendingSign: Number(pendingSign.c), recent, ready, awaitingClient, STATUSES });
}));

router.get('/ordenes', ah(async (req, res) => {
  const list = await db('work_orders').join('tickets', 'tickets.id', 'work_orders.ticket_id').leftJoin('users', 'users.id', 'work_orders.technician_id')
    .leftJoin('equipment', 'equipment.ticket_id', 'tickets.id')
    .select('work_orders.*', 'tickets.number as ticket_number', 'tickets.status as ticket_status', 'users.full_name as tech_name', 'equipment.type as eq_type', 'equipment.model as eq_model')
    .select(db.raw('(select coalesce(sum(minutes),0) from work_tasks where work_tasks.work_order_id = work_orders.id) as minutes'))
    .orderBy('work_orders.id', 'desc').limit(300);
  res.render('admin/work-orders', { title: 'Órdenes de trabajo', list });
}));

router.get('/pagos', ah(async (req, res) => {
  const list = await db('payments').join('tickets', 'tickets.id', 'payments.ticket_id').join('clients', 'clients.id', 'tickets.client_id').leftJoin('users', 'users.id', 'payments.received_by_user_id')
    .select('payments.*', 'tickets.number', 'clients.first_name', 'clients.last_name', 'users.full_name as received_by').orderBy('payments.paid_at', 'desc').limit(500);
  const total = list.filter((p) => p.status === 'registrado').reduce((a, p) => a + Number(p.amount_cents), 0);
  res.render('admin/payments', { title: 'Pagos', list, total });
}));

router.get('/usuarios', ah(async (req, res) => {
  const list = await db('users').orderBy('role').orderBy('full_name');
  res.render('admin/users', { title: 'Usuarios', list, rule: users.PASSWORD_RULE });
}));
router.post('/usuarios', ah(async (req, res) => {
  await users.createUser(req.body, actorFromReq(req));
  req.flash('success', 'Usuario creado.');
  res.redirect(303, '/admin/usuarios');
}));
router.post('/usuarios/:uid/clave', ah(async (req, res) => {
  await users.setPassword(Number(req.params.uid), req.body.password, actorFromReq(req));
  req.flash('success', 'Contraseña actualizada.');
  res.redirect(303, '/admin/usuarios');
}));
router.post('/usuarios/:uid/estado', ah(async (req, res) => {
  await users.setActive(Number(req.params.uid), req.body.active === '1', actorFromReq(req));
  req.flash('success', 'Usuario actualizado.');
  res.redirect(303, '/admin/usuarios');
}));

router.get('/auditoria', ah(async (req, res) => {
  const q = db('audit_log').leftJoin('tickets', 'tickets.id', 'audit_log.ticket_id').select('audit_log.*', 'tickets.number').orderBy('audit_log.id', 'desc').limit(400);
  if (req.query.ticket) q.where('tickets.number', String(req.query.ticket).toUpperCase());
  if (req.query.accion) q.where('audit_log.action', 'like', `${req.query.accion}%`);
  res.render('admin/audit', { title: 'Auditoría', list: await q, filters: req.query });
}));

router.get('/notificaciones', ah(async (req, res) => {
  const list = await db('notifications').leftJoin('tickets', 'tickets.id', 'notifications.ticket_id').select('notifications.*', 'tickets.number').orderBy('notifications.id', 'desc').limit(200);
  const cfg = require('../config').notify;
  const devices = await db('push_subscriptions').count({ c: '*' }).first();
  const channels = { whatsapp: require('../lib/notifier').whatsappEnabled(), push: cfg.push.enabled, pushDevices: Number(devices.c), email: cfg.driver === 'smtp' };
  res.render('admin/notifications', { title: 'Notificaciones', list, channels });
}));

module.exports = router;
