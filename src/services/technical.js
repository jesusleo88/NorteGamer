'use strict';
const db = require('../db/knex');
const { parse, z, optStr, reqStr } = require('../lib/validation');
const { nowIso, parseMoney, money, localInputToIso, minutesLabel } = require('../lib/format');
const { QC_CHECKS, CONDITIONS, ITEM_TYPES } = require('../lib/catalog');
const { badRequest, conflict, notFound } = require('../lib/errors');
const { transition, addHistory, assertStatus } = require('./workflow');
const { createDocument, recordSignature, loadBase, DECLARATIONS } = require('./documents');
const { prepareFiles, persistFiles } = require('./files');
const { parseInventory } = require('./reception');
const { audit } = require('../lib/audit');
const { notifySafe } = require('../lib/notifier');

async function assignTechnician(ticketId, technicianId, actor) {
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    if (['cerrado', 'cancelado', 'entregado'].includes(ticket.status)) throw conflict('El ticket ya no admite cambios de técnico.');
    const tech = await trx('users').where({ id: technicianId, role: 'tecnico', active: true }).first();
    if (!tech) throw badRequest('Seleccioná un técnico válido.');
    await trx('tickets').where({ id: ticketId }).update({ technician_id: tech.id, updated_at: nowIso() });
    await trx('work_orders').where({ ticket_id: ticketId }).update({ technician_id: tech.id });
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'tecnico_asignado', actor, notes: `Técnico asignado: ${tech.full_name}.`, visible: false });
    await audit(actor, 'ticket.asignar_tecnico', { entity: 'ticket', entityId: ticketId, ticketId, details: { technician: tech.username } }, trx);
  });
}

async function startDiagnosis(ticketId, actor) {
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    await transition(trx, ticket, 'en_diagnostico', { actor, event: 'diagnostico_iniciado', notes: 'Comenzó el diagnóstico técnico.' });
    await audit(actor, 'diagnostico.iniciar', { entity: 'ticket', entityId: ticketId, ticketId }, trx);
  });
}

const diagnosisSchema = z.object({
  findings: reqStr(10, 4000, 'Describí el diagnóstico (mínimo 10 caracteres)'),
  problems_found: optStr(4000), recommendation: optStr(2000), test_results: optStr(500),
});

async function saveDiagnosis(ticketId, input, files, actor) {
  const d = parse(diagnosisSchema, input);
  const detected = parseInventory(input.components, 'componente');
  const prepared = await prepareFiles(files);
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['en_diagnostico', 'en_reparacion'], 'El diagnóstico se registra con el equipo en diagnóstico o reparación.');
    const eq = await trx('equipment').where({ ticket_id: ticketId }).first();
    const id = await db.insertId('diagnoses', { ticket_id: ticketId, technician_id: actor.userId, findings: d.findings, problems_found: d.problems_found || null, recommendation: d.recommendation || null, test_results: d.test_results || null, created_at: nowIso() }, trx);
    for (const c of detected) await trx('components').insert({ ...c, ticket_id: ticketId, equipment_id: eq.id, stage: 'diagnostico', created_by_user_id: actor.userId, created_at: nowIso() });
    await persistFiles(trx, ticketId, prepared, { category: 'diagnostico', actor });
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'diagnostico_registrado', actor, notes: 'Diagnóstico técnico registrado.' });
    await audit(actor, 'diagnostico.registrar', { entity: 'diagnosis', entityId: id, ticketId, details: { components: detected.length, files: prepared.length } }, trx);
  });
}

async function authorizedScope(trx, ticketId) {
  const quote = await trx('quotes').where({ ticket_id: ticketId, status: 'aceptado' }).first();
  const items = quote ? await trx('quote_items').where({ quote_id: quote.id }).orderBy('position') : [];
  const extras = await trx('authorizations').where({ ticket_id: ticketId, type: 'trabajo_adicional', status: 'aprobada' }).orderBy('id');
  return [
    ...items.map((i) => ({ origin: `Presupuesto v${quote.version}`, type: ITEM_TYPES[i.item_type], description: i.description, quantity: Number(i.quantity) })),
    ...extras.map((a) => ({ origin: 'Trabajo adicional autorizado', type: 'Adicional', description: a.description, quantity: 1 })),
  ];
}

const woSchema = z.object({ instructions: optStr(3000), technician_id: z.preprocess((v) => (v ? Number(v) : null), z.number().int().positive().nullable()) });

/** Genera la orden de trabajo a partir de lo autorizado por el cliente + diagnóstico. */
async function createWorkOrder(ticketId, input, actor) {
  const d = parse(woSchema, input);
  return db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['en_diagnostico'], 'La orden de trabajo se genera con el equipo diagnosticado.');
    if (await trx('work_orders').where({ ticket_id: ticketId }).first()) throw conflict('El ticket ya tiene orden de trabajo.');
    const diag = await trx('diagnoses').where({ ticket_id: ticketId }).orderBy('id', 'desc').first();
    if (!diag) throw conflict('El técnico debe registrar el diagnóstico antes de generar la orden de trabajo.');
    const techId = d.technician_id || ticket.technician_id;
    const tech = techId ? await trx('users').where({ id: techId, role: 'tecnico', active: true }).first() : null;
    if (!tech) throw badRequest('Asigná un técnico a la orden de trabajo.');
    const scope = await authorizedScope(trx, ticketId);
    const number = `OT-${ticket.number}`;
    const woId = await db.insertId('work_orders', { ticket_id: ticketId, number, technician_id: tech.id, instructions: d.instructions || null, authorized_scope: JSON.stringify(scope), status: 'abierta', created_by_user_id: actor.userId, created_at: nowIso() }, trx);
    await trx('tickets').where({ id: ticketId }).update({ technician_id: tech.id });
    const { base } = await loadBase(trx, ticketId);
    const doc = await createDocument(trx, ticketId, 'orden_trabajo', {
      ...base, work_order: { number, technician: tech.full_name, instructions: d.instructions || '', scope, diagnosis: { findings: diag.findings, problems: diag.problems_found || '', recommendation: diag.recommendation || '' } },
    }, { actor, relatedId: woId });
    await transition(trx, ticket, 'en_reparacion', { actor, event: 'orden_trabajo_emitida', notes: `Orden de trabajo ${number} emitida. Técnico: ${tech.full_name}.` });
    await audit(actor, 'orden_trabajo.crear', { entity: 'work_order', entityId: woId, ticketId, details: { number, document: doc.code } }, trx);
    return woId;
  });
}

const taskSchema = z.object({
  description: reqStr(3, 300, 'Describí la tarea realizada'),
  minutes: z.preprocess((v) => Number(v), z.number({ error: 'Indicá los minutos trabajados.' }).int('Minutos: número entero.').min(1, 'Los minutos deben ser mayores a 0.').max(1440, 'Máximo 1440 minutos por registro.')),
  notes: optStr(1000), performed_at: optStr(20),
});

async function addTask(ticketId, input, files, actor) {
  const d = parse(taskSchema, input);
  const prepared = await prepareFiles(files);
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['en_reparacion'], 'Las tareas se registran con el equipo en reparación.');
    const wo = await trx('work_orders').where({ ticket_id: ticketId }).first();
    const id = await db.insertId('work_tasks', { ticket_id: ticketId, work_order_id: wo.id, technician_id: actor.userId, description: d.description, minutes: d.minutes, notes: d.notes || null, performed_at: localInputToIso(d.performed_at) || nowIso(), created_at: nowIso() }, trx);
    if (wo.status === 'abierta') await trx('work_orders').where({ id: wo.id }).update({ status: 'en_curso' });
    await persistFiles(trx, ticketId, prepared, { category: 'reparacion', actor });
    await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'tarea_registrada', actor, notes: `${d.description} (${minutesLabel(d.minutes)}).` });
    await audit(actor, 'tarea.registrar', { entity: 'work_task', entityId: id, ticketId, details: { minutes: d.minutes } }, trx);
  });
}

const partSchema = z.object({
  description: reqStr(3, 200, 'Describí el repuesto'), serial: optStr(120),
  quantity: z.preprocess((v) => Number(String(v || '1').replace(',', '.')), z.number().positive('Cantidad inválida.').max(1000)),
  origin: z.enum(['stock', 'compra', 'cliente'], { error: 'Origen inválido.' }),
});

async function addPart(ticketId, input, actor) {
  const d = parse(partSchema, input);
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['en_reparacion', 'en_diagnostico', 'esperando_autorizacion']);
    const wo = await trx('work_orders').where({ ticket_id: ticketId }).first();
    const id = await db.insertId('parts_used', { ticket_id: ticketId, work_order_id: wo ? wo.id : null, description: d.description, serial: d.serial || null, quantity: d.quantity, origin: d.origin, technician_id: actor.userId, created_at: nowIso() }, trx);
    await audit(actor, 'repuesto.registrar', { entity: 'part', entityId: id, ticketId, details: d }, trx);
  });
}

const additionalSchema = z.object({ description: reqStr(10, 2000, 'Describí el trabajo adicional (mínimo 10 caracteres)'), amount: z.preprocess((v) => v ?? '', z.string()) });

/** El técnico solicita autorización al cliente para un trabajo no presupuestado. */
async function requestAdditional(ticketId, input, actor) {
  const d = parse(additionalSchema, input);
  const amount = parseMoney(d.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw badRequest('Indicá el importe del trabajo adicional.');
  const out = await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['en_diagnostico', 'en_reparacion'], 'Solo se solicitan autorizaciones durante el diagnóstico o la reparación.');
    const authId = await db.insertId('authorizations', { ticket_id: ticketId, type: 'trabajo_adicional', description: d.description, amount_cents: amount, status: 'pendiente', requested_by_user_id: actor.userId, created_at: nowIso() }, trx);
    const { base, client } = await loadBase(trx, ticketId);
    const doc = await createDocument(trx, ticketId, 'autorizacion_adicional', { ...base, additional: { description: d.description, amount, requested_by: actor.name } }, { requiresSignature: true, relatedId: authId, actor });
    await trx('authorizations').where({ id: authId }).update({ document_id: doc.id });
    await transition(trx, ticket, 'esperando_autorizacion', { actor, event: 'autorizacion_solicitada', notes: `Se solicita autorización para: ${d.description} (${money(amount)}).` });
    await audit(actor, 'adicional.solicitar', { entity: 'authorization', entityId: authId, ticketId, details: { amount, document: doc.code } }, trx);
    return { client, number: ticket.number };
  });
  notifySafe({ ticketId, recipient: out.client.email, template: 'autorizacion_requerida', payload: { number: out.number, name: out.client.first_name } });
}

async function decideAdditional(ticketId, authId, decision, input, actor, channel) {
  if (!['aprobada', 'rechazada'].includes(decision)) throw badRequest('Decisión inválida.');
  await db.transaction(async (trx) => {
    const auth = await trx('authorizations').where({ id: authId, ticket_id: ticketId, type: 'trabajo_adicional' }).first();
    if (!auth) throw notFound('Autorización inexistente.');
    if (auth.status !== 'pendiente') throw conflict('Esta autorización ya fue respondida.');
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    const doc = await trx('documents').where({ id: auth.document_id }).first();
    const declaration = decision === 'aprobada' ? DECLARATIONS.adicional_aprobada(doc.code, money(auth.amount_cents)) : DECLARATIONS.adicional_rechazada(doc.code);
    const sig = await recordSignature(trx, doc, { input, actor, channel, decision: decision === 'aprobada' ? 'aceptado' : 'rechazado', declaration, requireDrawing: false });
    await trx('authorizations').where({ id: authId }).update({ status: decision, decided_by_name: sig.signer_name, decided_at: sig.signedAt, decision_notes: String(input.decision_notes || '').slice(0, 1000) || null });
    const wo = await trx('work_orders').where({ ticket_id: ticketId }).first();
    if (wo && decision === 'aprobada') await trx('work_orders').where({ id: wo.id }).update({ authorized_scope: JSON.stringify(await authorizedScope(trx, ticketId)) });
    const pendingOthers = await trx('authorizations').where({ ticket_id: ticketId, status: 'pendiente' }).first();
    const who = { ...actor, label: `${sig.signer_name} (cliente)` };
    const note = `Trabajo adicional ${decision === 'aprobada' ? 'AUTORIZADO' : 'NO autorizado'} por ${sig.signer_name}: ${auth.description} (${money(auth.amount_cents)}).`;
    if (!pendingOthers && ticket.status === 'esperando_autorizacion') {
      await transition(trx, ticket, wo ? 'en_reparacion' : 'en_diagnostico', { actor: who, event: `adicional_${decision}`, notes: note });
    } else {
      await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: `adicional_${decision}`, actor: who, notes: note });
    }
    await audit(actor, `adicional.${decision}`, { entity: 'authorization', entityId: authId, ticketId, details: { document: doc.code, channel } }, trx);
  });
}

const qcSchema = z.object({
  result: z.enum(['aprobado', 'rechazado'], { error: 'Indicá el resultado del control.' }),
  max_cpu_temp: optStr(20), max_gpu_temp: optStr(20), stress_minutes: optStr(20), notes: optStr(2000),
});

/** Control de calidad: aprobado deja el ticket en "Control de calidad" listo para finalizar; rechazado vuelve a reparación. */
async function saveQualityCheck(ticketId, input, files, actor) {
  const d = parse(qcSchema, input);
  const checks = {};
  for (const k of Object.keys(QC_CHECKS)) checks[k] = !!(input.checks && input.checks[k]);
  if (d.result === 'aprobado' && Object.values(checks).some((v) => !v)) throw badRequest('Para aprobar el control de calidad deben verificarse todos los puntos del checklist.');
  const prepared = await prepareFiles(files);
  await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['en_reparacion', 'control_calidad'], 'El control de calidad se realiza al terminar la reparación.');
    if (ticket.status === 'en_reparacion') await transition(trx, ticket, 'control_calidad', { actor, event: 'control_calidad_iniciado', notes: 'Trabajo terminado, comienza el control de calidad.' });
    const id = await db.insertId('quality_checks', { ticket_id: ticketId, technician_id: actor.userId, checklist_json: JSON.stringify(checks), result: d.result, max_cpu_temp: d.max_cpu_temp || null, max_gpu_temp: d.max_gpu_temp || null, stress_minutes: d.stress_minutes || null, notes: d.notes || null, created_at: nowIso() }, trx);
    await persistFiles(trx, ticketId, prepared, { category: 'calidad', actor });
    if (d.result === 'rechazado') await transition(trx, ticket, 'en_reparacion', { actor, event: 'control_calidad_rechazado', notes: `Control de calidad no superado. ${d.notes || ''}`.trim() });
    else await addHistory(trx, ticketId, { from: ticket.status, to: ticket.status, event: 'control_calidad_aprobado', actor, notes: 'Control de calidad aprobado.' });
    await audit(actor, 'calidad.registrar', { entity: 'quality_check', entityId: id, ticketId, details: { result: d.result } }, trx);
  });
}

/** El técnico marca el trabajo como terminado: emite el informe técnico y deja el equipo listo para entregar. */
async function finishWork(ticketId, actor) {
  const out = await db.transaction(async (trx) => {
    const ticket = await trx('tickets').where({ id: ticketId }).first();
    assertStatus(ticket, ['control_calidad'], 'Primero completá y aprobá el control de calidad.');
    const [diags, tasks, parts, qc, wo, photos, comps] = await Promise.all([
      trx('diagnoses').where({ ticket_id: ticketId }).orderBy('id'),
      trx('work_tasks').where({ ticket_id: ticketId }).orderBy('performed_at'),
      trx('parts_used').where({ ticket_id: ticketId }).orderBy('id'),
      trx('quality_checks').where({ ticket_id: ticketId }).orderBy('id', 'desc').first(),
      trx('work_orders').where({ ticket_id: ticketId }).first(),
      trx('attachments').where({ ticket_id: ticketId, is_image: true }).whereIn('category', ['diagnostico', 'reparacion', 'calidad']).orderBy('id'),
      trx('components').where({ ticket_id: ticketId, stage: 'diagnostico' }),
    ]);
    const users = Object.fromEntries((await trx('users').select('id', 'full_name')).map((u) => [u.id, u.full_name]));
    await transition(trx, ticket, 'listo_entrega', { actor, event: 'trabajo_finalizado', notes: 'Trabajo finalizado y aprobado por control de calidad. Equipo listo para entregar.' });
    await trx('work_orders').where({ id: wo.id }).update({ status: 'completada', completed_at: nowIso() });
    const { base, client } = await loadBase(trx, ticketId);
    const totalMin = tasks.reduce((a, t) => a + Number(t.minutes), 0);
    const doc = await createDocument(trx, ticketId, 'informe_tecnico', {
      ...base,
      report: {
        work_order: wo.number, technician: users[wo.technician_id] || '',
        diagnoses: diags.map((g) => ({ at: g.created_at, by: users[g.technician_id] || '', findings: g.findings, problems: g.problems_found || '', recommendation: g.recommendation || '', tests: g.test_results || '' })),
        detected_components: comps.map((c) => ({ category: c.category, description: c.description, condition: CONDITIONS[c.condition] || '' })),
        tasks: tasks.map((t) => ({ at: t.performed_at, by: users[t.technician_id] || '', description: t.description, minutes: t.minutes })),
        total_minutes: totalMin,
        parts: parts.map((p) => ({ description: p.description, quantity: Number(p.quantity), serial: p.serial || '', origin: p.origin })),
        qc: { result: qc.result, checks: Object.entries(JSON.parse(qc.checklist_json)).map(([k, v]) => ({ item: QC_CHECKS[k], ok: v })), cpu: qc.max_cpu_temp || '', gpu: qc.max_gpu_temp || '', stress: qc.stress_minutes || '', notes: qc.notes || '' },
        photos: photos.map((p) => ({ id: p.id, sha256: p.sha256, name: p.original_name, category: p.category })),
      },
    }, { actor, relatedId: wo.id });
    await audit(actor, 'trabajo.finalizar', { entity: 'document', entityId: doc.id, ticketId, details: { code: doc.code } }, trx);
    return { client, number: ticket.number };
  });
  notifySafe({ ticketId, recipient: out.client.email, template: 'estado_actualizado', payload: { number: out.number, name: out.client.first_name, status: 'Listo para entregar' } });
}

module.exports = { assignTechnician, startDiagnosis, saveDiagnosis, createWorkOrder, addTask, addPart, requestAdditional, decideAdditional, saveQualityCheck, finishWork };
