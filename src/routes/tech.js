'use strict';
const router = require('express').Router();
const db = require('../db/knex');
const { ah } = require('../lib/http');
const { requireStaff } = require('../middleware/auth');

router.use(requireStaff('tecnico'));

router.get('/', ah(async (req, res) => {
  const base = () => db('tickets').join('equipment', 'equipment.ticket_id', 'tickets.id').join('clients', 'clients.id', 'tickets.client_id')
    .where('tickets.technician_id', req.user.id).select('tickets.*', 'equipment.type as eq_type', 'equipment.brand as eq_brand', 'equipment.model as eq_model', 'clients.first_name', 'clients.last_name').orderBy('tickets.updated_at');
  const [pending, working, waiting, qc, ready, weekMin, finishedMonth] = await Promise.all([
    base().whereIn('tickets.status', ['recibido', 'en_diagnostico']),
    base().where('tickets.status', 'en_reparacion'),
    base().where('tickets.status', 'esperando_autorizacion'),
    base().where('tickets.status', 'control_calidad'),
    base().where('tickets.status', 'listo_entrega').limit(8),
    db('work_tasks').where({ technician_id: req.user.id }).where('performed_at', '>=', new Date(Date.now() - 7 * 86400000).toISOString()).sum({ s: 'minutes' }).first(),
    db('work_orders').where({ technician_id: req.user.id, status: 'completada' }).count({ c: '*' }).first(),
  ]);
  const unsigned = await db('documents').whereIn('ticket_id', pending.map((t) => t.id)).where({ type: 'acta_recepcion', status: 'firmado' }).select('ticket_id');
  const signedSet = new Set(unsigned.map((r) => r.ticket_id));
  res.render('tech/dashboard', { title: 'Panel técnico', pending, working, waiting, qc, ready, weekMin: Number(weekMin.s || 0), finished: Number(finishedMonth.c), signedSet });
}));

module.exports = router;
