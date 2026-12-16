'use strict';
const router = require('express').Router();
const { ah, portalLimiter } = require('../lib/http');
const { requireClient } = require('../middleware/auth');
const { uploadFiles } = require('../middleware/upload');
const tickets = require('../services/tickets');
const quotes = require('../services/quotes');
const reception = require('../services/reception');
const technical = require('../services/technical');
const { prepareFiles, persistFiles } = require('../services/files');
const { getDocumentForTicket } = require('../services/documents');
const { renderDocument } = require('../lib/pdf');
const storage = require('../lib/storage');
const db = require('../db/knex');
const config = require('../config');
const { audit, actorFromReq } = require('../lib/audit');
const { notFound, conflict, badRequest } = require('../lib/errors');
const { addHistory } = require('../services/workflow');
const { DECLARATIONS } = require('../services/documents');
const consignments = require('../services/shop/consignments');
const shopSales = require('../services/shop/sales');
const { getShopDoc } = require('../services/shop/documents');
const { renderShopDocument } = require('../lib/shopPdf');

router.get('/seguimiento', (req, res) => {
  if (req.session.clientTicketId) return res.redirect('/mi-ticket');
  if (req.session.clientOp) return res.redirect('/mi-operacion');
  res.render('portal/login', { title: 'Seguí tu reparación', bodyClass: 'public', number: req.query.ticket || '' });
});

router.post('/seguimiento', portalLimiter, ah(async (req, res) => {
  // Operaciones de la tienda: consignaciones (CS-) y compras (VT-)
  const opNumber = String(req.body.number || '').trim().toUpperCase();
  if (/^(CS|VT)-/.test(opNumber)) {
    const type = opNumber.startsWith('CS') ? 'consignacion' : 'venta';
    const op = type === 'consignacion' ? await consignments.verifyOwnerAccess(opNumber, req.body.access_code) : await shopSales.verifyBuyerAccess(opNumber, req.body.access_code);
    if (!op) {
      await audit({ type: 'anonimo', label: 'Portal', ip: req.ip }, 'portal.acceso_fallido', { details: { number: opNumber.slice(0, 20) } });
      req.flash('error', 'El número de operación o el código de acceso no son correctos.');
      return res.redirect(303, '/seguimiento');
    }
    await new Promise((r, j) => req.session.regenerate((e) => (e ? j(e) : r())));
    req.session.clientOp = { type, id: op.id };
    req.session.cookie.maxAge = 2 * 3600 * 1000;
    await audit({ type: 'cliente', label: type === 'consignacion' ? 'Propietario (portal)' : 'Comprador (portal)', ip: req.ip }, 'portal.acceso_operacion', { entity: type === 'consignacion' ? 'consignment' : 'shop_sale', entityId: op.id });
    return res.redirect(303, '/mi-operacion');
  }
  const t = await tickets.verifyClientAccess(req.body.number, req.body.access_code);
  if (!t) {
    await audit({ type: 'anonimo', label: 'Portal', ip: req.ip }, 'portal.acceso_fallido', { details: { number: String(req.body.number || '').slice(0, 20) } });
    req.flash('error', 'El número de ticket o el código de acceso no son correctos.');
    return res.redirect(303, '/seguimiento');
  }
  await new Promise((r, j) => req.session.regenerate((e) => (e ? j(e) : r())));
  req.session.clientTicketId = t.id;
  req.session.cookie.maxAge = 2 * 3600 * 1000;
  await audit({ type: 'cliente', label: 'Cliente (portal)', ip: req.ip }, 'portal.acceso', { ticketId: t.id });
  res.redirect(303, '/mi-ticket');
}));

// ── Operaciones de la tienda (propietario de una consignación o comprador) ──
router.post('/mi-operacion/salir', (req, res) => req.session.destroy(() => res.redirect(303, '/seguimiento')));
function requireOp(req, res, next) {
  if (!req.session.clientOp) return req.method === 'GET' ? res.redirect('/seguimiento') : next(notFound());
  next();
}
router.get('/mi-operacion', requireOp, ah(async (req, res) => {
  const op = req.session.clientOp;
  if (op.type === 'consignacion') {
    const d = await consignments.getConsignment(op.id);
    const docs = d.docs.filter((x) => x.status === 'emitido');
    return res.render('portal/consignment', { title: `Consignación ${d.c.number}`, bodyClass: 'public', c: d.c, product: d.product, productSlug: require('../services/shop/core').productSlug(d.product), events: d.events.filter((e) => e.visible_to_owner), docs, settlement: d.settlement });
  }
  const d = await shopSales.getSale(op.id);
  res.render('portal/purchase', { title: `Compra ${d.s.number}`, bodyClass: 'public', s: d.s, items: d.items, payments: d.payments.filter((p) => p.status === 'registrado'), docs: d.docs.filter((x) => x.status === 'emitido') });
}));
router.get('/mi-operacion/documentos/:docId.pdf', requireOp, ah(async (req, res) => {
  const op = req.session.clientOp;
  const d = await getShopDoc(op.type, op.id, Number(req.params.docId));
  if (d.status !== 'emitido') throw notFound();
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${d.code}.pdf"`).send(await renderShopDocument(d));
}));

router.post('/mi-ticket/salir', (req, res) => req.session.destroy(() => res.redirect(303, '/seguimiento')));

router.use('/mi-ticket', requireClient);
const tid = (req) => req.session.clientTicketId;

router.get('/mi-ticket', ah(async (req, res) => {
  const data = await tickets.getTicketFull(tid(req), { forClient: true });
  res.render('portal/ticket', { title: `Ticket ${data.ticket.number}`, bodyClass: 'public', d: data, DECLARATIONS });
}));

// ── Avisos al celular (notificaciones push) ──
const push = require('../lib/push');
router.get('/mi-ticket/avisos/clave', ah(async (req, res) => {
  if (!config.notify.push.enabled) return res.status(404).json({ error: 'Avisos desactivados.' });
  res.json({ publicKey: (await push.getVapid()).publicKey });
}));
router.post('/mi-ticket/avisos', ah(async (req, res) => {
  const t = await db('tickets').where({ id: tid(req) }).first();
  const ok = await push.saveSubscription({ clientId: t.client_id, ticketId: t.id, userAgent: req.get('user-agent'),
    subscription: { endpoint: req.body.endpoint, keys: { p256dh: req.body.p256dh, auth: req.body.auth } } });
  if (!ok) return res.status(400).json({ error: 'No se pudo activar los avisos en este dispositivo.' });
  await audit(actorFromReq(req), 'portal.avisos_activados', { ticketId: t.id });
  res.json({ ok: true });
}));
router.post('/mi-ticket/avisos/baja', ah(async (req, res) => {
  const t = await db('tickets').where({ id: tid(req) }).first();
  await db('push_subscriptions').where({ endpoint: String(req.body.endpoint || ''), client_id: t.client_id }).del();
  res.json({ ok: true });
}));

router.post('/mi-ticket/presupuestos/:qid/decidir', ah(async (req, res) => {
  const decision = req.body.decision === 'aceptar' ? 'aceptado' : req.body.decision === 'rechazar' ? 'rechazado' : null;
  await quotes.decideQuote(tid(req), Number(req.params.qid), decision, req.body, actorFromReq(req), 'portal');
  req.flash('success', decision === 'aceptado' ? '¡Gracias! Registramos la aceptación del presupuesto.' : 'Registramos el rechazo del presupuesto.');
  res.redirect(303, '/mi-ticket');
}));

router.post('/mi-ticket/autorizaciones/:aid/decidir', ah(async (req, res) => {
  const decision = req.body.decision === 'aprobar' ? 'aprobada' : req.body.decision === 'rechazar' ? 'rechazada' : null;
  await technical.decideAdditional(tid(req), Number(req.params.aid), decision, req.body, actorFromReq(req), 'portal');
  req.flash('success', 'Registramos tu respuesta. El técnico ya fue notificado.');
  res.redirect(303, '/mi-ticket');
}));

router.get('/mi-ticket/firmar/:docId', ah(async (req, res) => {
  const doc = await getDocumentForTicket(tid(req), Number(req.params.docId));
  if (!['acta_recepcion', 'acta_devolucion'].includes(doc.type)) throw notFound();
  if (doc.status !== 'pendiente_firma') { req.flash('info', 'Este documento ya no está pendiente de firma.'); return res.redirect('/mi-ticket'); }
  const ticket = await tickets.getTicket(tid(req));
  res.render('portal/sign', { title: doc.content.document.label, bodyClass: 'public', doc, ticket, declaration: DECLARATIONS[doc.type], action: `/mi-ticket/firmar/${doc.id}`, pdfUrl: `/mi-ticket/documentos/${doc.id}.pdf`, backUrl: '/mi-ticket' });
}));

router.post('/mi-ticket/firmar/:docId', ah(async (req, res) => {
  await reception.signActa(tid(req), Number(req.params.docId), req.body, actorFromReq(req), 'portal');
  req.flash('success', 'Documento firmado correctamente. Podés descargar tu copia en PDF.');
  res.redirect(303, '/mi-ticket');
}));

router.post('/mi-ticket/archivos', ...uploadFiles('files', 10), ah(async (req, res) => {
  const ticket = await tickets.getTicket(tid(req));
  if (['cerrado', 'cancelado', 'entregado'].includes(ticket.status)) throw conflict('El ticket ya no admite archivos.');
  const prepared = await prepareFiles(req.files);
  if (!prepared.length) throw badRequest('Seleccioná al menos un archivo.');
  const actor = actorFromReq(req);
  await db.transaction(async (trx) => {
    await persistFiles(trx, ticket.id, prepared, { category: 'solicitud', actor });
    await addHistory(trx, ticket.id, { from: ticket.status, to: ticket.status, event: 'archivos_cliente', actor, notes: `El cliente adjuntó ${prepared.length} archivo(s).` });
    await audit(actor, 'archivo.subir', { ticketId: ticket.id, details: { count: prepared.length } }, trx);
  });
  req.flash('success', 'Archivos adjuntados.');
  res.redirect(303, '/mi-ticket#archivos');
}));

router.get('/mi-ticket/archivos/:fid', ah(async (req, res) => {
  const a = await db('attachments').where({ id: Number(req.params.fid), ticket_id: tid(req), visible_to_client: true }).first();
  if (!a) throw notFound();
  await sendAttachment(res, a, req.query.thumb === '1');
}));

router.get('/mi-ticket/documentos/:docId.pdf', ah(async (req, res) => {
  const doc = await getDocumentForTicket(tid(req), Number(req.params.docId));
  if (doc.type === 'orden_trabajo' || doc.status === 'anulado') throw notFound();
  const pdf = await renderDocument(doc, doc.content);
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${doc.code}.pdf"`).send(pdf);
}));

async function sendAttachment(res, a, thumb) {
  const key = thumb && a.thumb_key ? a.thumb_key : a.storage_key;
  const buf = await storage.get(key);
  res.set('X-Content-Type-Options', 'nosniff');
  if (a.is_image || a.mime === 'application/pdf') {
    res.type(a.is_image ? 'image/jpeg' : 'application/pdf').set('Content-Disposition', `inline; filename="${encodeURIComponent(a.original_name)}"`);
  } else {
    res.type('application/octet-stream').set('Content-Disposition', `attachment; filename="${encodeURIComponent(a.original_name)}"`);
  }
  res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.send(buf);
}

router.sendAttachment = sendAttachment;
module.exports = router;
