'use strict';
const router = require('express').Router();
const db = require('../db/knex');
const { ah } = require('../lib/http');
const { requireStaff, homeFor } = require('../middleware/auth');
const { uploadFiles } = require('../middleware/upload');
const { can, canViewTicket, scopeTickets } = require('../lib/access');
const { forbidden, notFound, badRequest, conflict } = require('../lib/errors');
const { actorFromReq, audit } = require('../lib/audit');
const { STATUSES, OPEN_STATUSES } = require('../lib/catalog');
const tickets = require('../services/tickets');
const quotes = require('../services/quotes');
const reception = require('../services/reception');
const technical = require('../services/technical');
const billing = require('../services/billing');
const clients = require('../services/clients');
const { MANUAL } = require('../services/workflow');
const { getDocumentForTicket, loadBase, DECLARATIONS } = require('../services/documents');
const { prepareFiles, persistFiles } = require('../services/files');
const { addHistory } = require('../services/workflow');
const { renderDocument } = require('../lib/pdf');
const { sendAttachment } = require('./portal');
const { nowIso } = require('../lib/format');

router.use(requireStaff());
router.get('/', (req, res) => res.redirect(homeFor(req.user.role)));

const perm = (p) => (req, res, next) => (can(req.user, p) ? next() : next(forbidden()));

/** Carga el ticket y verifica que el usuario tenga alcance sobre él. */
async function loadTicket(req, res, next) {
  try {
    const t = await db('tickets').where({ id: Number(req.params.id) }).first();
    if (!t) throw notFound('El ticket no existe.');
    if (!canViewTicket(req.user, t)) throw forbidden('Este ticket no está asignado a tu usuario.');
    req.ticket = t;
    next();
  } catch (e) { next(e); }
}
const back = (req, hash = '') => `/panel/tickets/${req.params.id}${hash}`;
const done = (msg, hash) => (req, res) => { req.flash('success', msg); res.redirect(303, back(req, hash)); };

// ── Listado y alta ─────────────────────────────────────────
router.get('/tickets', ah(async (req, res) => {
  const { q = '', estado = '', vista = 'abiertos' } = req.query;
  const query = db('tickets').join('clients', 'clients.id', 'tickets.client_id').leftJoin('equipment', 'equipment.ticket_id', 'tickets.id')
    .leftJoin('users as tech', 'tech.id', 'tickets.technician_id').leftJoin('users as seller', 'seller.id', 'tickets.seller_id')
    .select('tickets.*', 'clients.first_name', 'clients.last_name', 'equipment.type as eq_type', 'equipment.brand as eq_brand', 'equipment.model as eq_model', 'tech.full_name as tech_name', 'seller.full_name as seller_name')
    .orderBy('tickets.id', 'desc').limit(500);
  scopeTickets(query, req.user);
  if (estado && STATUSES[estado]) query.where('tickets.status', estado);
  else if (vista === 'abiertos') query.whereIn('tickets.status', OPEN_STATUSES);
  if (q) {
    const like = `%${q.toLowerCase()}%`;
    query.where((w) => w.whereRaw('lower(tickets.number) like ?', [like]).orWhereRaw('lower(clients.first_name) like ?', [like]).orWhereRaw('lower(clients.last_name) like ?', [like]).orWhereRaw('lower(equipment.model) like ?', [like]));
  }
  const list = await query;
  res.render('staff/tickets', { title: 'Tickets', list, q, estado, vista });
}));

router.get('/tickets/nuevo', perm('ticket.create'), ah(async (req, res) => {
  const clientList = await clients.listClients(req.user);
  const sellers = req.user.role === 'admin' ? await db('users').where({ role: 'comercial', active: true }) : [];
  res.render('staff/ticket-new', { title: 'Nueva solicitud', clientList, sellers, preClient: Number(req.query.cliente) || null });
}));

router.post('/tickets', perm('ticket.create'), ...uploadFiles('files', 10), ah(async (req, res) => {
  const isSeller = req.user.role === 'comercial';
  let clientId = null;
  if (req.body.client_mode === 'existente') {
    const c = await clients.getClientFor(Number(req.body.client_id), req.user);
    clientId = c.id;
  }
  let sellerId = isSeller ? req.user.id : (Number(req.body.seller_id) || null);
  if (sellerId && !isSeller && !(await db('users').where({ id: sellerId, role: 'comercial' }).first())) throw badRequest('Vendedor inválido.');
  if (!isSeller && !sellerId && clientId) { const c = await db('clients').where({ id: clientId }).first(); sellerId = c.captured_by_user_id || null; }
  const r = await tickets.createRequest(req.body, actorFromReq(req), { channel: isSeller ? 'comercial' : 'admin', sellerId, clientId, files: req.files });
  req.session.flash = [{ type: 'code', msg: `Ticket ${r.number} creado. Código de acceso del cliente: ${r.accessCode} (entregáselo al cliente; no se volverá a mostrar).` }];
  res.redirect(303, `/panel/tickets/${r.ticketId}`);
}));

// ── Ficha del ticket ───────────────────────────────────────
router.get('/tickets/:id', loadTicket, ah(async (req, res) => {
  const d = await tickets.getTicketFull(req.ticket.id);
  const technicians = await db('users').where({ role: 'tecnico', active: true }).orderBy('full_name');
  const followups = await db('followups').where({ ticket_id: req.ticket.id }).leftJoin('users', 'users.id', 'followups.user_id').select('followups.*', 'users.full_name').orderBy('followups.id', 'desc');
  res.render('staff/ticket', { title: `Ticket ${d.ticket.number}`, d, technicians, followups, manualTargets: MANUAL[d.ticket.status] || [], DECLARATIONS });
}));

// Presupuestos
router.post('/tickets/:id/presupuesto', perm('quote.manage'), loadTicket, ah(async (req, res) => {
  await quotes.saveDraft(req.ticket.id, req.body, actorFromReq(req));
  if (req.body.and_send === '1') { await quotes.sendQuote(req.ticket.id, actorFromReq(req)); req.flash('success', 'Presupuesto enviado al cliente.'); }
  else req.flash('success', 'Borrador de presupuesto guardado.');
  res.redirect(303, back(req, '#presupuestos'));
}));
router.post('/tickets/:id/presupuesto/enviar', perm('quote.manage'), loadTicket, ah(async (req, res, next) => {
  await quotes.sendQuote(req.ticket.id, actorFromReq(req)); done('Presupuesto enviado al cliente.', '#presupuestos')(req, res, next);
}));
router.get('/tickets/:id/presupuestos/:qid/vista-previa.pdf', perm('quote.view'), loadTicket, ah(async (req, res) => {
  const q = await db('quotes').where({ id: Number(req.params.qid), ticket_id: req.ticket.id }).first();
  if (!q) throw notFound();
  const items = await db('quote_items').where({ quote_id: q.id }).orderBy('position');
  const { base } = await loadBase(db, req.ticket.id);
  const content = { ...base, ...quotes.quoteSnapshot(q, items), document: { label: 'Presupuesto', code: `${req.ticket.number}-PR-v${q.version}`, version: q.version, issued_at: nowIso() } };
  const pdf = await renderDocument({ type: 'presupuesto', code: content.document.code, version: q.version, content_hash: 'borrador (sin emitir)', requires_signature: false, signatures: [] }, content, { draft: true });
  res.type('application/pdf').set('Content-Disposition', 'inline; filename="presupuesto-borrador.pdf"').send(pdf);
}));
router.post('/tickets/:id/presupuestos/:qid/decidir', perm('signature.presential'), loadTicket, ah(async (req, res, next) => {
  const decision = req.body.decision === 'aceptar' ? 'aceptado' : req.body.decision === 'rechazar' ? 'rechazado' : null;
  await quotes.decideQuote(req.ticket.id, Number(req.params.qid), decision, req.body, actorFromReq(req), 'presencial');
  done('Decisión del cliente registrada.', '#presupuestos')(req, res, next);
}));

// Retiro y recepción
router.post('/tickets/:id/retiro', perm('reception.manage'), loadTicket, ah(async (req, res, next) => {
  await reception.schedulePickup(req.ticket.id, req.body, actorFromReq(req)); done('Retiro programado.')(req, res, next);
}));
router.get('/tickets/:id/recepcion', perm('reception.manage'), loadTicket, ah(async (req, res) => {
  const d = await tickets.getTicketFull(req.ticket.id);
  if (!['aceptado', 'retiro_programado'].includes(d.ticket.status)) { req.flash('error', 'La recepción se registra con el presupuesto aceptado.'); return res.redirect(back(req)); }
  const technicians = await db('users').where({ role: 'tecnico', active: true });
  res.render('staff/reception', { title: `Recepción ${d.ticket.number}`, d, technicians });
}));
router.post('/tickets/:id/recepcion', perm('reception.manage'), loadTicket, ...uploadFiles('files', 12), ah(async (req, res) => {
  const doc = await reception.registerReception(req.ticket.id, req.body, req.files, actorFromReq(req));
  req.flash('success', `Recepción registrada. Acta ${doc.code} lista para la firma del cliente.`);
  res.redirect(303, back(req, '#documentos'));
}));

// Firma presencial de actas
router.get('/tickets/:id/firmar/:docId', perm('signature.presential'), loadTicket, ah(async (req, res) => {
  const doc = await getDocumentForTicket(req.ticket.id, Number(req.params.docId));
  if (!['acta_recepcion', 'acta_devolucion'].includes(doc.type) || doc.status !== 'pendiente_firma') { req.flash('error', 'El documento no está pendiente de firma.'); return res.redirect(back(req)); }
  res.render('portal/sign', { title: `Firma presencial – ${doc.content.document.label}`, doc, ticket: req.ticket, declaration: DECLARATIONS[doc.type], action: `/panel/tickets/${req.ticket.id}/firmar/${doc.id}`, pdfUrl: `/panel/tickets/${req.ticket.id}/documentos/${doc.id}.pdf`, backUrl: back(req), presential: true });
}));
router.post('/tickets/:id/firmar/:docId', perm('signature.presential'), loadTicket, ah(async (req, res, next) => {
  await reception.signActa(req.ticket.id, Number(req.params.docId), req.body, actorFromReq(req), 'presencial');
  done('Firma del cliente registrada.', '#documentos')(req, res, next);
}));

// Técnico
router.post('/tickets/:id/tecnico', perm('technician.assign'), loadTicket, ah(async (req, res, next) => {
  await technical.assignTechnician(req.ticket.id, Number(req.body.technician_id), actorFromReq(req)); done('Técnico asignado.')(req, res, next);
}));
router.post('/tickets/:id/diagnostico/iniciar', perm('diagnosis.write'), loadTicket, ah(async (req, res, next) => {
  await technical.startDiagnosis(req.ticket.id, actorFromReq(req)); done('Diagnóstico iniciado.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/diagnostico', perm('diagnosis.write'), loadTicket, ...uploadFiles('files', 10), ah(async (req, res, next) => {
  await technical.saveDiagnosis(req.ticket.id, req.body, req.files, actorFromReq(req)); done('Diagnóstico registrado.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/orden-trabajo', perm('workorder.create'), loadTicket, ah(async (req, res, next) => {
  await technical.createWorkOrder(req.ticket.id, req.body, actorFromReq(req)); done('Orden de trabajo emitida.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/tareas', perm('work.write'), loadTicket, ...uploadFiles('files', 10), ah(async (req, res, next) => {
  await technical.addTask(req.ticket.id, req.body, req.files, actorFromReq(req)); done('Tarea registrada.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/repuestos', perm('work.write'), loadTicket, ah(async (req, res, next) => {
  await technical.addPart(req.ticket.id, req.body, actorFromReq(req)); done('Repuesto registrado.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/adicionales', perm('additional.request'), loadTicket, ah(async (req, res, next) => {
  await technical.requestAdditional(req.ticket.id, req.body, actorFromReq(req)); done('Solicitud de autorización enviada al cliente.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/adicionales/:aid/decidir', perm('signature.presential'), loadTicket, ah(async (req, res, next) => {
  const decision = req.body.decision === 'aprobar' ? 'aprobada' : req.body.decision === 'rechazar' ? 'rechazada' : null;
  await technical.decideAdditional(req.ticket.id, Number(req.params.aid), decision, req.body, actorFromReq(req), 'presencial');
  done('Respuesta del cliente registrada.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/calidad', perm('qc.write'), loadTicket, ...uploadFiles('files', 10), ah(async (req, res, next) => {
  await technical.saveQualityCheck(req.ticket.id, req.body, req.files, actorFromReq(req));
  done(req.body.result === 'aprobado' ? 'Control de calidad aprobado. Ya podés marcar el trabajo como terminado.' : 'Control de calidad registrado como no aprobado: el equipo vuelve a reparación.', '#tecnico')(req, res, next);
}));
router.post('/tickets/:id/finalizar', perm('work.finish'), loadTicket, ah(async (req, res, next) => {
  await technical.finishWork(req.ticket.id, actorFromReq(req)); done('Trabajo finalizado. Informe técnico emitido.', '#tecnico')(req, res, next);
}));

// Pagos, devolución y cierre
router.post('/tickets/:id/pagos', perm('payment.manage'), loadTicket, ah(async (req, res, next) => {
  await billing.registerPayment(req.ticket.id, req.body, actorFromReq(req)); done('Pago registrado.', '#pagos')(req, res, next);
}));
router.post('/tickets/:id/pagos/:pid/anular', perm('payment.manage'), loadTicket, ah(async (req, res, next) => {
  await billing.voidPayment(req.ticket.id, Number(req.params.pid), req.body.reason, actorFromReq(req)); done('Pago anulado.', '#pagos')(req, res, next);
}));
router.post('/tickets/:id/devolucion', perm('delivery.manage'), loadTicket, ah(async (req, res, next) => {
  await billing.prepareReturn(req.ticket.id, req.body, actorFromReq(req)); done('Acta de devolución emitida. Pendiente de conformidad del cliente.', '#documentos')(req, res, next);
}));
router.post('/tickets/:id/cerrar', perm('ticket.close'), loadTicket, ah(async (req, res, next) => {
  await billing.closeTicket(req.ticket.id, req.body.notes, actorFromReq(req)); done('Ticket cerrado.')(req, res, next);
}));
router.post('/tickets/:id/estado', perm('status.manual'), loadTicket, ah(async (req, res, next) => {
  await billing.manualStatus(req.ticket.id, req.body, actorFromReq(req)); done('Estado actualizado.')(req, res, next);
}));
router.post('/tickets/:id/observaciones', loadTicket, ah(async (req, res, next) => {
  await billing.addNote(req.ticket.id, req.body, actorFromReq(req)); done('Observación agregada.', '#historial')(req, res, next);
}));
router.post('/tickets/:id/codigo', perm('access.regenerate'), loadTicket, ah(async (req, res) => {
  const code = await tickets.regenerateAccessCode(req.ticket.id, actorFromReq(req));
  req.session.flash = [{ type: 'code', msg: `Nuevo código de acceso para ${req.ticket.number}: ${code} (el anterior quedó invalidado).` }];
  res.redirect(303, back(req));
}));
router.post('/tickets/:id/seguimientos', perm('followup.write'), loadTicket, ah(async (req, res, next) => {
  await clients.addFollowup(req.ticket.id, req.body, actorFromReq(req), req.user); done('Seguimiento registrado.', '#comercial')(req, res, next);
}));

// Archivos y documentos
router.post('/tickets/:id/archivos', perm('files.upload'), loadTicket, ...uploadFiles('files', 10), ah(async (req, res, next) => {
  if (['cerrado', 'cancelado'].includes(req.ticket.status)) throw conflict('El ticket está cerrado.');
  const prepared = await prepareFiles(req.files);
  if (!prepared.length) throw badRequest('Seleccioná al menos un archivo.');
  const allowed = ['solicitud', 'recepcion', 'diagnostico', 'reparacion', 'calidad', 'devolucion', 'documento'];
  const category = allowed.includes(req.body.category) ? req.body.category : 'documento';
  const actor = actorFromReq(req);
  await db.transaction(async (trx) => {
    await persistFiles(trx, req.ticket.id, prepared, { category, actor, visibleToClient: req.body.visible_to_client === 'on', caption: String(req.body.caption || '').slice(0, 200) || null });
    await addHistory(trx, req.ticket.id, { from: req.ticket.status, to: req.ticket.status, event: 'archivos_cargados', actor, notes: `${prepared.length} archivo(s) cargado(s) (${category}).`, visible: req.body.visible_to_client === 'on' });
    await audit(actor, 'archivo.subir', { ticketId: req.ticket.id, details: { count: prepared.length, category } }, trx);
  });
  done('Archivos cargados.', '#archivos')(req, res, next);
}));
router.get('/tickets/:id/archivos/:fid', loadTicket, ah(async (req, res) => {
  const a = await db('attachments').where({ id: Number(req.params.fid), ticket_id: req.ticket.id }).first();
  if (!a) throw notFound();
  await sendAttachment(res, a, req.query.thumb === '1');
}));
router.get('/tickets/:id/documentos/:docId.pdf', loadTicket, ah(async (req, res) => {
  const doc = await getDocumentForTicket(req.ticket.id, Number(req.params.docId));
  const pdf = await renderDocument(doc, doc.content);
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${doc.code}.pdf"`).send(pdf);
}));

// ── Clientes (admin y comercial) ───────────────────────────
router.get('/clientes', perm('client.manage'), ah(async (req, res) => {
  const list = await clients.listClients(req.user, { q: req.query.q || '' });
  res.render('staff/clients', { title: 'Clientes', list, q: req.query.q || '' });
}));
router.get('/clientes/nuevo', perm('client.manage'), ah(async (req, res) => {
  const sellers = req.user.role === 'admin' ? await db('users').where({ role: 'comercial', active: true }) : [];
  res.render('staff/client-form', { title: 'Nuevo cliente', client: null, sellers });
}));
router.post('/clientes', perm('client.manage'), ah(async (req, res) => {
  const id = await clients.createClient(req.body, actorFromReq(req), req.user);
  req.flash('success', 'Cliente registrado.');
  res.redirect(303, `/panel/clientes/${id}`);
}));
router.get('/clientes/:cid', perm('client.manage'), ah(async (req, res) => {
  const client = await clients.getClientFor(Number(req.params.cid), req.user);
  const list = await scopeTickets(db('tickets').where({ client_id: client.id }).orderBy('id', 'desc'), req.user);
  const sales = await db('sales').where({ client_id: client.id }).modify((q) => { if (req.user.role === 'comercial') q.where({ seller_id: req.user.id }); }).orderBy('id', 'desc');
  const seller = client.captured_by_user_id ? await db('users').where({ id: client.captured_by_user_id }).first() : null;
  res.render('staff/client', { title: `${client.first_name} ${client.last_name}`, client, list, sales, seller });
}));
router.get('/clientes/:cid/editar', perm('client.manage'), ah(async (req, res) => {
  const client = await clients.getClientFor(Number(req.params.cid), req.user);
  res.render('staff/client-form', { title: 'Editar cliente', client, sellers: [] });
}));
router.post('/clientes/:cid', perm('client.manage'), ah(async (req, res) => {
  await clients.updateClient(Number(req.params.cid), req.body, actorFromReq(req), req.user);
  req.flash('success', 'Datos del cliente actualizados.');
  res.redirect(303, `/panel/clientes/${req.params.cid}`);
}));

module.exports = router;
