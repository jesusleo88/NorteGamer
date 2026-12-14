'use strict';
const db = require('../db/knex');
const { parse, rows, z, optStr, reqStr, equipmentSchema } = require('../lib/validation');
const { nowIso, localInputToIso, dateTime } = require('../lib/format');
const { CONDITIONS, PHYSICAL_CHECKS, PHYSICAL_STATES, COMPONENT_CATEGORIES, ACCESSORY_CATEGORIES } = require('../lib/catalog');
const { badRequest, conflict, notFound } = require('../lib/errors');
const { transition, addHistory, assertStatus } = require('./workflow');
const { createDocument, recordSignature, loadBase, DECLARATIONS, RECEPTION_TERMS } = require('./documents');
const { prepareFiles, persistFiles } = require('./files');
const { audit } = require('../lib/audit');
const { notifySafe } = require('../lib/notifier');

const pickupSchema = z.object({
  scheduled_at: reqStr(10, 20, 'Indicá fecha y hora del retiro'),
  address: reqStr(5, 200, 'Indicá la dirección de retiro'),
  contact_name: optStr(160), notes: optStr(1000),
});

async function schedulePickup(ticketId, input, actor) {
  const d = parse(pickupSchema, input);
  const when = localInputToIso(d.scheduled_at);
  if (!when) throw badRequest('Fecha y hora inválidas.');
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['aceptado'], 'El retiro se programa una vez aceptado el presupuesto.');
    await trx('deliveries').insert({ ticket_id: ticketId, direction: 'ingreso', modality: 'domicilio', status: 'programado', scheduled_at: when, address: d.address, contact_name: d.contact_name || null, notes: d.notes || null, performed_by_user_id: actor.userId, created_at: nowIso() });
    await transition(trx, ticket, 'retiro_programado', { actor, event: 'retiro_programado', notes: `Retiro programado para el ${dateTime(when)} en ${d.address}.` });
    await audit(actor, 'retiro.programar', { entity: 'ticket', entityId: ticketId, ticketId, details: { when, address: d.address } }, trx);
  });
}

function parseInventory(list, kind) {
  const cats = kind === 'componente' ? COMPONENT_CATEGORIES : ACCESSORY_CATEGORIES;
  return rows(list, 'description').map((r, i) => {
    if (!cats.includes(r.category)) throw badRequest(`${kind === 'componente' ? 'Componente' : 'Accesorio'} ${i + 1}: seleccioná una categoría.`);
    if (r.condition && !CONDITIONS[r.condition]) throw badRequest('Condición inválida.');
    return { kind, category: r.category, description: String(r.description).trim().slice(0, 200), serial: String(r.serial || '').trim().slice(0, 120) || null, condition: r.condition || 'no_verificado', notes: String(r.notes || '').trim().slice(0, 500) || null };
  });
}

const receptionSchema = z.object({
  modality: z.enum(['mostrador', 'domicilio'], { error: 'Indicá cómo ingresó el equipo.' }),
  physical_condition: optStr(2000),
  observations: optStr(2000),
  technician_id: z.preprocess((v) => (v ? Number(v) : null), z.number().int().positive().nullable()),
});

/** Registra el ingreso físico del equipo: datos, inventario, estado, fotos y genera el acta (pendiente de firma). */
async function registerReception(ticketId, input, files, actor) {
  const d = parse(receptionSchema, input);
  const eq = parse(equipmentSchema, input.equipment || {});
  const components = parseInventory(input.components, 'componente');
  const accessories = parseInventory(input.accessories, 'accesorio');
  if (!components.length) throw badRequest('Registrá al menos un componente en el inventario.');
  const checklist = {};
  for (const k of Object.keys(PHYSICAL_CHECKS)) {
    const v = input.physical && input.physical[k];
    checklist[k] = PHYSICAL_STATES[v] ? v : 'no_aplica';
  }
  const prepared = await prepareFiles(files, { allowDocs: false });
  if (!prepared.length) throw badRequest('Cargá al menos una fotografía del equipo al ingreso.');

  const result = await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['aceptado', 'retiro_programado'], 'La recepción se registra con el presupuesto aceptado.');
    if (d.technician_id) {
      const tech = await trx('users').where({ id: d.technician_id, role: 'tecnico', active: true }).first();
      if (!tech) throw badRequest('Técnico inválido.');
      await trx('tickets').where({ id: ticketId }).update({ technician_id: tech.id });
    }
    const equipment = await trx('equipment').where({ ticket_id: ticketId }).first();
    const eqPatch = {};
    for (const [k, v] of Object.entries(eq)) eqPatch[k] = v === '' ? null : v;
    await trx('equipment').where({ id: equipment.id }).update({ ...eqPatch, physical_condition: d.physical_condition || null, physical_checklist: JSON.stringify(checklist), updated_at: nowIso() });
    await trx('components').where({ ticket_id: ticketId, stage: 'recepcion' }).del();
    for (const c of [...components, ...accessories]) {
      await trx('components').insert({ ...c, ticket_id: ticketId, equipment_id: equipment.id, stage: 'recepcion', created_by_user_id: actor.userId, created_at: nowIso() });
    }
    const photoIds = await persistFiles(trx, ticketId, prepared, { category: 'recepcion', actor });
    const pickup = await trx('deliveries').where({ ticket_id: ticketId, direction: 'ingreso', status: 'programado' }).first();
    if (pickup) await trx('deliveries').where({ id: pickup.id }).update({ status: 'completado', completed_at: nowIso(), performed_by_user_id: actor.userId });
    else await trx('deliveries').insert({ ticket_id: ticketId, direction: 'ingreso', modality: d.modality, status: 'completado', completed_at: nowIso(), performed_by_user_id: actor.userId, created_at: nowIso() });

    const { base } = await loadBase(trx, ticketId);
    const photos = await trx('attachments').whereIn('id', photoIds);
    const content = {
      ...base,
      reception: {
        modality: d.modality === 'domicilio' ? 'Retiro a domicilio' : 'Entrega en mostrador', received_at: nowIso(), received_by: actor.name,
        components: components.map((c) => ({ category: c.category, description: c.description, serial: c.serial || '', condition: CONDITIONS[c.condition] })),
        accessories: accessories.map((c) => ({ category: c.category, description: c.description, serial: c.serial || '', condition: CONDITIONS[c.condition] })),
        physical: Object.entries(checklist).map(([k, v]) => ({ item: PHYSICAL_CHECKS[k], state: PHYSICAL_STATES[v] })),
        physical_condition: d.physical_condition || '', observations: d.observations || '',
        photos: photos.map((p) => ({ id: p.id, sha256: p.sha256, name: p.original_name })),
        terms: RECEPTION_TERMS,
      },
    };
    const doc = await createDocument(trx, ticketId, 'acta_recepcion', content, { requiresSignature: true, actor });
    await transition(trx, ticket, 'recibido', { actor, event: 'equipo_recibido', notes: `Equipo ingresado (${content.reception.modality}). Acta ${doc.code} pendiente de firma.` });
    await audit(actor, 'recepcion.registrar', { entity: 'document', entityId: doc.id, ticketId, details: { code: doc.code, components: components.length, accessories: accessories.length, photos: photoIds.length } }, trx);
    const client = await trx('clients').where({ id: ticket.client_id }).first();
    return { doc, client, number: ticket.number };
  });
  notifySafe({ ticketId, recipient: result.client.email, template: 'firma_pendiente', payload: { number: result.number, name: result.client.first_name, doc: 'Acta de recepción' } });
  return result.doc;
}

/**
 * Firma de actas (recepción / devolución) por el cliente, desde el portal o presencialmente.
 * La firma del acta de devolución confirma la recepción del equipo y pasa el ticket a "Entregado".
 */
async function signActa(ticketId, docId, input, actor, channel) {
  return db.transaction(async (trx) => {
    const doc = await trx('documents').where({ id: docId, ticket_id: ticketId }).first();
    if (!doc || !['acta_recepcion', 'acta_devolucion'].includes(doc.type)) throw notFound('Documento inexistente.');
    if (doc.status !== 'pendiente_firma') throw conflict('Este documento ya fue firmado o fue anulado.');
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    if (doc.type === 'acta_devolucion') assertStatus(ticket, ['listo_entrega']);
    const sig = await recordSignature(trx, doc, { input, actor, channel, declaration: DECLARATIONS[doc.type], requireDrawing: true });
    const who = { ...actor, label: `${sig.signer_name} (cliente)` };
    if (doc.type === 'acta_recepcion') {
      await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'acta_recepcion_firmada', actor: who, notes: `Acta ${doc.code} firmada por ${sig.signer_name} (${channel}).` });
    } else {
      await trx('deliveries').where({ ticket_id: ticketId, direction: 'egreso', status: 'programado' }).update({ status: 'completado', completed_at: nowIso(), performed_by_user_id: actor.userId || null });
      await transition(trx, ticket, 'entregado', { actor: who, event: 'equipo_entregado', notes: `${sig.signer_name} confirmó la recepción del equipo (acta ${doc.code}, ${channel}).` });
    }
    await audit(actor, `firma.${doc.type}`, { entity: 'document', entityId: doc.id, ticketId, details: { code: doc.code, hash: doc.content_hash, channel, signer: sig.signer_name } }, trx);
  });
}

module.exports = { schedulePickup, registerReception, signActa, parseInventory };
