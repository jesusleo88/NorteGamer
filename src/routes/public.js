'use strict';
const router = require('express').Router();
const { ah, requestLimiter } = require('../lib/http');
const { uploadFiles } = require('../middleware/upload');
const tickets = require('../services/tickets');
const { actorFromReq } = require('../lib/audit');
const { badRequest } = require('../lib/errors');

router.get('/', (req, res) => res.render('public/home', { title: 'Servicio técnico de computadoras', bodyClass: 'public' }));
router.get('/servicios', (req, res) => res.redirect('/#servicios'));
router.get('/privacidad', (req, res) => res.render('public/privacy', { title: 'Política de privacidad', bodyClass: 'public' }));

router.get('/solicitar', (req, res) => res.render('public/request', { title: 'Solicitar presupuesto', bodyClass: 'public', preset: req.query.servicio || '' }));

router.post('/solicitar', requestLimiter, ...uploadFiles('files', 10), ah(async (req, res) => {
  if (req.body.website) throw badRequest('Solicitud inválida.'); // honeypot anti-spam
  if (req.body.privacy_consent !== 'on') throw badRequest('Debés aceptar la política de privacidad para enviar la solicitud.');
  const result = await tickets.createRequest(req.body, actorFromReq(req), { channel: 'web', files: req.files });
  await new Promise((r, j) => req.session.regenerate((e) => (e ? j(e) : r())));
  req.session.clientTicketId = result.ticketId;
  req.session.lastRequest = { number: result.number, code: result.accessCode };
  res.redirect(303, '/solicitud/confirmacion');
}));

router.get('/solicitud/confirmacion', (req, res) => {
  const data = req.session.lastRequest;
  if (!data) return res.redirect('/seguimiento');
  delete req.session.lastRequest; // el código se muestra una sola vez
  res.render('public/confirmation', { title: 'Solicitud registrada', bodyClass: 'public', data });
});

module.exports = router;
