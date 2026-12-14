'use strict';
const router = require('express').Router();
const db = require('../db/knex');
const { ah } = require('../lib/http');
const { requireStaff } = require('../middleware/auth');
const { actorFromReq } = require('../lib/audit');
const clients = require('../services/clients');

router.use(requireStaff('comercial'));

router.get('/', ah(async (req, res) => {
  const me = req.user.id;
  const monthStart = (() => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); })();
  const [clientsN, tickets, salesMonth, quotesSent, quotesAccepted, nextContacts] = await Promise.all([
    db('clients').where({ captured_by_user_id: me }).count({ c: '*' }).first(),
    db('tickets').join('clients', 'clients.id', 'tickets.client_id').where('tickets.seller_id', me).select('tickets.*', 'clients.first_name', 'clients.last_name').orderBy('tickets.id', 'desc').limit(50),
    db('sales').where({ seller_id: me }).where('sold_at', '>=', monthStart).sum({ s: 'amount_cents' }).first(),
    db('quotes').join('tickets', 'tickets.id', 'quotes.ticket_id').where('tickets.seller_id', me).whereIn('quotes.status', ['enviado', 'aceptado', 'rechazado', 'reemplazado']).countDistinct({ c: 'quotes.ticket_id' }).first(),
    db('quotes').join('tickets', 'tickets.id', 'quotes.ticket_id').where('tickets.seller_id', me).where('quotes.status', 'aceptado').countDistinct({ c: 'quotes.ticket_id' }).first(),
    db('followups').join('tickets', 'tickets.id', 'followups.ticket_id').where('followups.user_id', me).whereNotNull('followups.next_contact_at').where('followups.next_contact_at', '>=', new Date(Date.now() - 86400000).toISOString())
      .select('followups.*', 'tickets.number').orderBy('followups.next_contact_at').limit(10),
  ]);
  const sent = Number(quotesSent.c); const acc = Number(quotesAccepted.c);
  res.render('sales/dashboard', { title: 'Panel comercial', clientsN: Number(clientsN.c), tickets, salesMonth: Number(salesMonth.s || 0), conversion: sent ? Math.round((acc / sent) * 100) : null, sent, acc, nextContacts });
}));

router.get('/ventas', ah(async (req, res) => {
  const list = await db('sales').join('clients', 'clients.id', 'sales.client_id').leftJoin('tickets', 'tickets.id', 'sales.ticket_id').where('sales.seller_id', req.user.id)
    .select('sales.*', 'clients.first_name', 'clients.last_name', 'tickets.number').orderBy('sales.sold_at', 'desc');
  const myClients = await clients.listClients(req.user);
  const myTickets = await db('tickets').where({ seller_id: req.user.id }).select('id', 'number', 'client_id').orderBy('id', 'desc');
  const total = list.reduce((a, s) => a + Number(s.amount_cents), 0);
  res.render('sales/sales', { title: 'Mis ventas', list, myClients, myTickets, total });
}));
router.post('/ventas', ah(async (req, res) => {
  await clients.createSale(req.body, actorFromReq(req), req.user);
  req.flash('success', 'Venta registrada.');
  res.redirect(303, '/comercial/ventas');
}));

module.exports = router;
