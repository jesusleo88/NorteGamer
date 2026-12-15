'use strict';
/**
 * Consignaciones: productos de terceros vendidos a cambio de una comisión.
 * Reglas:
 *  - No se aprueba ni publica sin condiciones registradas (precio acordado, precio de publicación, comisión y fecha límite).
 *  - El precio de publicación no puede ser menor que el precio mínimo acordado.
 *  - La liquidación solo se hace con la venta cobrada en su totalidad; el reparto se calcula automáticamente.
 */
const { db, yearNumber, productCode, money, percentBp, splitConsignment, termsComplete, movement, parseSpecs, persistPhotos } = require('./core');
const { setConsignmentStatus, consignmentEvent } = require('./events');
const { productSchema, dateOnly } = require('./products');
const { issueConsignmentReceipt, issueSettlementDoc } = require('./documents');
const { prepareFiles } = require('../files');
const { parse, z, reqStr, optStr, clientSchema, rows } = require('../../lib/validation');
const { generateAccessCode, hashSecret, verifySecret, normalizeAccessCode } = require('../../lib/security');
const { nowIso, localInputToIso } = require('../../lib/format');
const { badRequest, conflict, notFound } = require('../../lib/errors');
const { audit } = require('../../lib/audit');
const { TEST_RESULTS, PAYMENT_METHODS, COMMISSION_TYPES, CONSIGNMENT_STATUSES } = require('../../lib/catalog');

const todayAr = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);

/** Valida las condiciones comerciales. Devuelve los campos listos para guardar. */
function parseTerms(input) {
  const agreed = money(input.agreed_price, 'Precio mínimo acordado con el propietario');
  const list = money(input.list_price, 'Precio de publicación');
  if (list < agreed) throw badRequest('El precio de publicación no puede ser menor que el precio mínimo acordado con el propietario.');
  const type = String(input.commission_type || '');
  if (!COMMISSION_TYPES[type]) throw badRequest('Indicá el tipo de comisión.');
  const out = { agreed_price_cents: agreed, list_price_cents: list, commission_type: type, commission_rate_bp: null, commission_fixed_cents: null };
  if (type === 'porcentaje') out.commission_rate_bp = percentBp(input.commission_rate, 'Comisión');
  else {
    out.commission_fixed_cents = money(input.commission_fixed, 'Comisión fija');
    if (out.commission_fixed_cents >= list) throw badRequest('La comisión fija debe ser menor que el precio de publicación.');
  }
  const deadline = String(input.deadline_at || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline)) throw badRequest('Indicá la fecha límite del acuerdo.');
  if (deadline < todayAr()) throw badRequest('La fecha límite no puede ser anterior a hoy.');
  out.deadline_at = deadline;
  out.terms_notes = String(input.terms_notes || '').trim().slice(0, 2000) || null;
  return out;
}
const hasTermsInput = (i) => ['agreed_price', 'list_price', 'commission_rate', 'commission_fixed', 'deadline_at'].some((k) => String(i[k] || '').trim());

const receiveSchema = z.object({ physical_condition: reqStr(5, 3000, 'Describí el estado físico del producto'), accessories: optStr(1000), received_at: optStr(10), owner_client_id: optStr(12) });

/** Recepción de un producto en consignación: propietario + producto + fotos + pruebas + (opcional) condiciones. */
async function receive(input, files, actor, { isDemo = false } = {}) {
  const r = parse(receiveSchema, input);
  const pd = parse(productSchema, { ...input, kind: input.kind || 'componente' });
  if (!['usado', 'reacondicionado', 'nuevo'].includes(pd.condition)) throw badRequest('Indicá el estado del producto.');
  const ownerId = Number(r.owner_client_id) || null;
  const owner = ownerId ? null : parse(clientSchema, input.owner || {});
  if (!ownerId && !owner.doc_number) throw badRequest('Ingresá el DNI/CUIT del propietario: se necesita para identificarlo en el comprobante y la liquidación.');
  const terms = hasTermsInput(input) ? parseTerms(input) : null;
  const tests = rows(input.tests, 'test_name').map((t) => {
    if (!TEST_RESULTS[t.result]) throw badRequest('Indicá el resultado de cada prueba.');
    return { test_name: String(t.test_name).trim().slice(0, 160), result: t.result, details: String(t.details || '').trim().slice(0, 2000) || null };
  });
  const prepared = await prepareFiles(files, { allowDocs: false });
  const accessCode = generateAccessCode();
  const accessHash = await hashSecret(accessCode);

  const result = await db.transaction(async (trx) => {
    let clientId = ownerId;
    if (clientId) { if (!(await trx('clients').where({ id: clientId }).first())) throw badRequest('El propietario seleccionado no existe.'); }
    else {
      const dup = await trx('clients').where({ doc_number: owner.doc_number }).first();
      if (dup) clientId = dup.id;
      else clientId = await db.insertId('clients', { ...owner, email: owner.email || null, address: owner.address || null, city: owner.city || null, notes: owner.notes || null, source: 'admin', created_by_user_id: actor.userId, privacy_consent: input.owner_consent === 'on', privacy_consent_at: input.owner_consent === 'on' ? nowIso() : null, is_demo: isDemo, created_at: nowIso(), updated_at: nowIso() }, trx);
    }
    const code = await productCode(trx, pd.category);
    const productId = await db.insertId('products', {
      kind: pd.kind, category: pd.category, title: pd.title, brand: pd.brand || null, model: pd.model || null, serial_number: pd.serial_number || null, condition: pd.condition,
      usage_time: pd.usage_time || null, description: pd.description || null, internal_notes: pd.internal_notes || null, warranty: pd.warranty || null, sale_conditions: pd.sale_conditions || null,
      location: pd.location || null, featured: pd.featured, code, ownership: 'consignacion', origin: 'consignacion', is_unique: true, stock_qty: 1, cost_cents: null,
      price_cents: terms ? terms.list_price_cents : null, specs_json: JSON.stringify(parseSpecs(input.specs)), received_at: dateOnly(r.received_at) || nowIso(),
      status: 'borrador', is_demo: isDemo, created_by_user_id: actor.userId, created_at: nowIso(), updated_at: nowIso(),
    }, trx);
    const number = await yearNumber(trx, 'CS');
    const id = await db.insertId('consignments', {
      number, product_id: productId, owner_client_id: clientId, access_code_hash: accessHash, physical_condition: r.physical_condition, accessories: r.accessories || null,
      received_at: dateOnly(r.received_at) || nowIso(), ...(terms || {}), terms_set_at: terms ? nowIso() : null, status: 'recibido', received_by_user_id: actor.userId, is_demo: isDemo, created_at: nowIso(), updated_at: nowIso(),
    }, trx);
    for (const t of tests) await trx('product_tests').insert({ product_id: productId, ...t, performed_by_user_id: actor.userId, performed_at: nowIso(), created_at: nowIso() });
    await persistPhotos(trx, productId, prepared, actor.userId);
    await movement(trx, { id: productId }, { type: 'ingreso', quantity: 1, refType: 'consignacion', refId: id, notes: `Consignación ${number}`, userId: actor.userId });
    await consignmentEvent(trx, { id, status: null }, { to: 'recibido', event: 'recibido', actor, notes: `Producto recibido en consignación (${code}).` });
    if (terms) await consignmentEvent(trx, { id, status: 'recibido' }, { to: 'recibido', event: 'condiciones_registradas', actor, notes: describeTerms(terms) });
    const doc = await issueConsignmentReceipt(trx, id, actor);
    await audit(actor, 'consignacion.recibir', { entity: 'consignment', entityId: id, details: { number, productId, terms: !!terms, doc: doc.code } }, trx);
    return { id, number, productId, code };
  });
  return { ...result, accessCode };
}

function describeTerms(t) {
  const com = t.commission_type === 'fijo' ? `comisión fija ${(t.commission_fixed_cents / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}` : `comisión ${(t.commission_rate_bp / 100).toLocaleString('es-AR')} %`;
  return `Condiciones: precio mínimo ${(t.agreed_price_cents / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}, publicación ${(t.list_price_cents / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}, ${com}, vence ${t.deadline_at.split('-').reverse().join('/')}.`;
}

async function getRow(id, trx = db) {
  const c = await trx('consignments').where({ id }).first();
  if (!c) throw notFound('La consignación no existe.');
  return c;
}

/** Registra o actualiza las condiciones. Emite una nueva versión del comprobante de recepción. */
async function setTerms(id, input, actor) {
  const t = parseTerms(input);
  return db.transaction(async (trx) => {
    const c = await getRow(id, trx);
    if (!['recibido', 'pendiente_revision', 'aprobado', 'publicado'].includes(c.status)) throw conflict(`No se pueden cambiar las condiciones con la consignación "${CONSIGNMENT_STATUSES[c.status].label}".`);
    await trx('consignments').where({ id: c.id }).update({ ...t, terms_set_at: nowIso(), updated_at: nowIso() });
    await trx('products').where({ id: c.product_id }).update({ price_cents: t.list_price_cents, updated_at: nowIso() });
    await consignmentEvent(trx, c, { to: c.status, event: 'condiciones_registradas', actor, notes: describeTerms(t) });
    const doc = await issueConsignmentReceipt(trx, c.id, actor);
    await audit(actor, 'consignacion.condiciones', { entity: 'consignment', entityId: c.id, details: { ...t, doc: doc.code } }, trx);
  });
}

async function transition(id, to, actor, notes) {
  return db.transaction(async (trx) => {
    const c = await getRow(id, trx);
    if (to === 'aprobado' && !termsComplete(c)) throw conflict('Para aprobar la publicación primero registrá las condiciones acordadas con el propietario.');
    if (to === 'aprobado') {
      const photos = await trx('product_photos').where({ product_id: c.product_id }).count({ c: '*' }).first();
      if (!Number(photos.c)) throw conflict('Subí al menos una foto del producto antes de aprobarlo.');
    }
    if (['publicado', 'reservado', 'vendido', 'pendiente_liquidacion', 'liquidado', 'retirado'].includes(to)) throw conflict('Ese estado se asigna automáticamente con la operación correspondiente.');
    await setConsignmentStatus(trx, c.id, to, { actor, event: to === 'pendiente_revision' ? 'revision_iniciada' : to === 'aprobado' ? 'aprobado' : 'cambio_estado', notes: notes || null });
    await audit(actor, 'consignacion.estado', { entity: 'consignment', entityId: c.id, details: { from: c.status, to } }, trx);
  });
}

/** El propietario retira el producto (sin venta). */
async function withdraw(id, input, actor) {
  const notes = String(input.notes || '').trim();
  if (notes.length < 3) throw badRequest('Indicá quién retira y en qué condiciones.');
  return db.transaction(async (trx) => {
    const c = await getRow(id, trx);
    if (!['recibido', 'pendiente_revision', 'aprobado', 'publicado'].includes(c.status)) throw conflict('El producto no se puede retirar en el estado actual (reservado, vendido o ya cerrado).');
    const p = await trx('products').where({ id: c.product_id }).first();
    await trx('products').where({ id: p.id }).update({ status: 'devuelto', stock_qty: 0, updated_at: nowIso() });
    await movement(trx, p, { type: 'devolucion_propietario', quantity: -Number(p.stock_qty), refType: 'consignacion', refId: c.id, notes, userId: actor.userId });
    await setConsignmentStatus(trx, c.id, 'retirado', { actor, event: 'retirado', notes });
    await audit(actor, 'consignacion.retiro', { entity: 'consignment', entityId: c.id }, trx);
  });
}

const settleSchema = z.object({ method: z.enum(Object.keys(PAYMENT_METHODS), { error: 'Indicá el medio de pago al propietario.' }), reference: optStr(120), paid_at: optStr(20), notes: optStr(1000) });
/** Liquidación al propietario: requiere la venta totalmente cobrada. Genera el comprobante LQ. */
async function settle(id, input, actor) {
  const d = parse(settleSchema, input);
  return db.transaction(async (trx) => {
    const c = await getRow(id, trx);
    if (c.status !== 'pendiente_liquidacion') throw conflict('Solo se liquidan consignaciones vendidas y cobradas en su totalidad.');
    const sale = await trx('shop_sales').where({ id: c.sale_id }).first();
    if (!sale || sale.status !== 'confirmada' || sale.payment_status !== 'pagado') throw conflict('La venta asociada no está cobrada en su totalidad.');
    const number = await yearNumber(trx, 'LQ');
    const sid = await db.insertId('consignment_settlements', {
      number, consignment_id: c.id, sale_id: sale.id, sale_price_cents: c.sale_price_cents, commission_cents: c.commission_cents, owner_amount_cents: c.owner_amount_cents,
      method: d.method, reference: d.reference || null, notes: d.notes || null, paid_at: localInputToIso(d.paid_at) || nowIso(), user_id: actor.userId, created_at: nowIso(),
    }, trx);
    await setConsignmentStatus(trx, c.id, 'liquidado', { actor, event: 'liquidado', notes: `Liquidación ${number}: ${(Number(c.owner_amount_cents) / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })} pagados al propietario.` });
    const doc = await issueSettlementDoc(trx, sid, actor);
    await audit(actor, 'consignacion.liquidar', { entity: 'consignment', entityId: c.id, details: { number, owner: c.owner_amount_cents, commission: c.commission_cents, doc: doc.code } }, trx);
    return { id: sid, number };
  });
}

async function regenerateAccessCode(id, actor) {
  const c = await getRow(id);
  const code = generateAccessCode();
  await db('consignments').where({ id: c.id }).update({ access_code_hash: await hashSecret(code), updated_at: nowIso() });
  await audit(actor, 'consignacion.codigo_regenerado', { entity: 'consignment', entityId: c.id });
  return code;
}

async function verifyOwnerAccess(number, code) {
  const c = await db('consignments').where({ number: String(number || '').trim().toUpperCase() }).first();
  const ok = await verifySecret(normalizeAccessCode(code), c ? c.access_code_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
  return ok && c ? c : null;
}

async function getConsignment(id) {
  const c = await getRow(id);
  const [product, owner, events, docs, settlement, sale, by] = await Promise.all([
    db('products').where({ id: c.product_id }).first(), db('clients').where({ id: c.owner_client_id }).first(),
    db('consignment_events').where({ consignment_id: id }).orderBy('id'), db('shop_documents').where({ entity_type: 'consignacion', entity_id: id }).orderBy('id', 'desc'),
    db('consignment_settlements').where({ consignment_id: id }).first(), c.sale_id ? db('shop_sales').where({ id: c.sale_id }).first() : null,
    db('users').where({ id: c.received_by_user_id }).first(),
  ]);
  const expected = termsComplete(c) ? splitConsignment(c.list_price_cents, c) : null;
  return { c: { ...c, terms_ok: termsComplete(c), expected, overdue: c.deadline_at && c.deadline_at < todayAr() && ['recibido', 'pendiente_revision', 'aprobado', 'publicado', 'reservado'].includes(c.status) }, product, owner, events, docs, settlement, sale, receivedBy: by };
}

async function list(f = {}) {
  const q = db('consignments').join('products', 'products.id', 'consignments.product_id').join('clients', 'clients.id', 'consignments.owner_client_id')
    .select('consignments.*', 'products.title', 'products.code', 'products.price_cents', 'clients.first_name', 'clients.last_name', 'clients.phone')
    .orderBy('consignments.id', 'desc').limit(500);
  if (f.estado && CONSIGNMENT_STATUSES[f.estado]) q.where('consignments.status', f.estado);
  else if (f.vista !== 'todas') q.whereNotIn('consignments.status', ['liquidado', 'retirado']);
  if (f.q) {
    const like = `%${String(f.q).toLowerCase()}%`;
    q.where((w) => w.whereRaw('lower(consignments.number) like ?', [like]).orWhereRaw('lower(products.title) like ?', [like]).orWhereRaw('lower(clients.last_name) like ?', [like]).orWhereRaw('lower(clients.first_name) like ?', [like]));
  }
  const rowsOut = await q;
  return rowsOut.map((c) => ({ ...c, overdue: c.deadline_at && c.deadline_at < todayAr() && ['recibido', 'pendiente_revision', 'aprobado', 'publicado', 'reservado'].includes(c.status) }));
}

module.exports = { receive, setTerms, transition, withdraw, settle, regenerateAccessCode, verifyOwnerAccess, getConsignment, list, parseTerms, todayAr };
