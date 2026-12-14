'use strict';
/**
 * Documentos versionados: cada documento guarda un snapshot JSON inmutable + hash SHA-256.
 * Los PDF se generan desde ese snapshot, por lo que siempre reflejan exactamente lo firmado.
 * La firma es una FIRMA ELECTRÓNICA (Ley 25.506, art. 5): registro de aceptación con fecha,
 * hora, IP, dispositivo, versión y hash del documento. NO es firma digital certificada.
 */
const db = require('../db/knex');
const config = require('../config');
const { DOC_TYPES, SERVICES, EQUIPMENT_TYPES, STATUSES } = require('../lib/catalog');
const { sha256, canonicalJson } = require('../lib/security');
const { nowIso, money } = require('../lib/format');
const { conflict, badRequest, notFound } = require('../lib/errors');
const { saveSignatureImage } = require('./files');
const { reqStr, docNumber, checkbox, parse, z } = require('../lib/validation');

const LEGAL_SIGNATURE_NOTE = 'Firma electrónica en los términos del art. 5 de la Ley 25.506 (registro de aceptación con fecha, hora, IP, dispositivo y huella SHA-256 del documento). No constituye firma digital certificada.';

const RECEPTION_TERMS = [
  'El cliente declara ser titular o estar autorizado a disponer del equipo entregado.',
  'Se recomienda respaldar la información antes del ingreso. La empresa no se responsabiliza por pérdida de datos derivada de fallas preexistentes del equipo.',
  'Los componentes, accesorios y estado físico consignados en esta acta fueron verificados en presencia del cliente o al momento del retiro.',
  'Todo trabajo no incluido en el presupuesto aceptado requerirá autorización expresa del cliente antes de ejecutarse.',
  'Pasados 90 días corridos desde la notificación de equipo listo sin que sea retirado, podrán aplicarse cargos de guarda.',
];

const DECLARATIONS = {
  acta_recepcion: 'Declaro que entrego el equipo descripto en esta acta, que el inventario de componentes y accesorios y el estado físico consignados son correctos, y que acepto las condiciones del servicio.',
  acta_devolucion: 'Declaro haber recibido el equipo descripto junto con los accesorios detallados, conforme al trabajo realizado y al estado consignado en esta acta.',
  presupuesto_aceptado: (code, total) => `Acepto el presupuesto ${code} por un total de ${total} y autorizo la realización de los trabajos detallados en él.`,
  presupuesto_rechazado: (code) => `Rechazo el presupuesto ${code}. Entiendo que no se realizará el trabajo presupuestado.`,
  adicional_aprobada: (code, total) => `Autorizo el trabajo adicional detallado en ${code} por un importe de ${total}.`,
  adicional_rechazada: (code) => `No autorizo el trabajo adicional detallado en ${code}.`,
};

function baseSnapshot(ticket, client, equipment) {
  return {
    brand: { name: config.brand.name, phone: config.brand.phone, email: config.brand.email, address: config.brand.address },
    ticket: {
      number: ticket.number, service: SERVICES[ticket.service_type] ? SERVICES[ticket.service_type].label : ticket.service_type,
      problem: ticket.problem_description, created_at: ticket.created_at instanceof Date ? ticket.created_at.toISOString() : ticket.created_at,
      status: STATUSES[ticket.status].label, is_demo: !!ticket.is_demo,
    },
    client: { name: `${client.first_name} ${client.last_name}`, doc: client.doc_number || '', phone: client.phone, email: client.email || '', address: [client.address, client.city].filter(Boolean).join(', ') },
    equipment: equipment ? {
      type: EQUIPMENT_TYPES[equipment.type] || equipment.type, brand: equipment.brand || '', model: equipment.model || '', serial: equipment.serial_number || '',
      os: equipment.operating_system || '', cpu: equipment.cpu || '', gpu: equipment.gpu || '', ram: equipment.ram || '', storage: equipment.storage || '',
      motherboard: equipment.motherboard || '', psu: equipment.psu || '', case: equipment.case_desc || '', other: equipment.other_specs || '',
    } : null,
  };
}

async function loadBase(trx, ticketId) {
  const ticket = await trx('tickets').where({ id: ticketId }).first();
  const client = await trx('clients').where({ id: ticket.client_id }).first();
  const equipment = await trx('equipment').where({ ticket_id: ticketId }).first();
  return { ticket, client, equipment, base: baseSnapshot(ticket, client, equipment) };
}

/** Crea un documento versionado. Si existe uno pendiente del mismo tipo/relación, se anula. */
async function createDocument(trx, ticketId, type, content, { requiresSignature = false, relatedId = null, actor }) {
  const ticket = await trx('tickets').where({ id: ticketId }).first();
  const last = await trx('documents').where({ ticket_id: ticketId, type }).max({ v: 'version' }).first();
  const version = Number(last.v || 0) + 1;
  const code = `${ticket.number}-${DOC_TYPES[type].short}-v${version}`;
  const payload = { ...content, document: { type, label: DOC_TYPES[type].label, code, version, issued_at: nowIso(), issued_by: actor ? actor.name : 'Sistema' } };
  const json = canonicalJson(payload);
  const hash = sha256(json);
  await trx('documents').where({ ticket_id: ticketId, type, status: 'pendiente_firma' }).modify((q) => { if (relatedId) q.where({ related_id: relatedId }); }).update({ status: 'anulado' });
  const id = await db.insertId('documents', {
    ticket_id: ticketId, type, code, version, content_json: json, content_hash: hash,
    status: requiresSignature ? 'pendiente_firma' : 'emitido', requires_signature: requiresSignature, related_id: relatedId,
    created_by_user_id: actor && actor.userId || null, created_at: nowIso(),
  }, trx);
  return { id, code, version, hash };
}

const signerSchema = z.object({
  signer_name: reqStr(4, 160, 'Ingresá tu nombre y apellido completos'),
  signer_doc: docNumber(true),
  accept: checkbox.refine((v) => v === true, 'Debés marcar la casilla de conformidad.'),
  signature_data: z.preprocess((v) => v ?? '', z.string().max(600000)),
});

/** Registra una firma sobre un documento (dentro de una transacción). */
async function recordSignature(trx, doc, { input, actor, channel, decision = 'conforme', declaration, requireDrawing }) {
  const s = parse(signerSchema, input);
  if (requireDrawing && !s.signature_data) throw badRequest('Dibujá tu firma en el recuadro.');
  const sigKey = s.signature_data ? await saveSignatureImage(doc.ticket_id, s.signature_data) : null;
  const fresh = await trx('documents').where({ id: doc.id }).first();
  if (fresh.status !== 'pendiente_firma') throw conflict('Este documento ya no está pendiente de firma.');
  const signedAt = nowIso();
  await trx('signatures').insert({
    document_id: doc.id, ticket_id: doc.ticket_id, signer_role: 'cliente', signer_name: s.signer_name, signer_doc: s.signer_doc,
    decision, channel, signature_key: sigKey, declaration, document_version: fresh.version, document_hash: fresh.content_hash,
    ip: actor.ip ? String(actor.ip).slice(0, 64) : null, user_agent: actor.ua ? String(actor.ua).slice(0, 300) : null,
    captured_by_user_id: channel === 'presencial' ? actor.userId : null, signed_at: signedAt,
  });
  await trx('documents').where({ id: doc.id }).update({ status: 'firmado' });
  return { ...s, signedAt };
}

async function getDocumentForTicket(ticketId, docId) {
  const doc = await db('documents').where({ id: docId, ticket_id: ticketId }).first();
  if (!doc) throw notFound('Documento inexistente.');
  doc.content = JSON.parse(doc.content_json);
  doc.signatures = await db('signatures').where({ document_id: doc.id }).orderBy('id');
  return doc;
}

module.exports = { createDocument, recordSignature, loadBase, baseSnapshot, getDocumentForTicket, DECLARATIONS, RECEPTION_TERMS, LEGAL_SIGNATURE_NOTE, money };
