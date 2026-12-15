'use strict';
/**
 * PC armadas por el negocio. Los componentes pueden salir del inventario propio (se descuentan del stock con
 * movimiento "Usado en PC armada") o comprarse para el armado (externos, con su costo).
 * Costo total = componentes + mano de obra + otros costos. Ganancia = precio − costo total. Margen = ganancia / precio.
 */
const { db, productCode, money, movement, takeStock, parseSpecs, persistPhotos } = require('./core');
const { productSchema, dateOnly, getProductRow } = require('./products');
const { prepareFiles } = require('../files');
const { parse, rows } = require('../../lib/validation');
const { nowIso } = require('../../lib/format');
const { badRequest, conflict, notFound } = require('../../lib/errors');
const { audit } = require('../../lib/audit');
const { BUILD_SLOTS } = require('../../lib/catalog');

/** Cálculo de rentabilidad (todo en centavos; margen en puntos básicos sobre el precio). */
function calc(parts, labor, other, price) {
  const partsCost = parts.reduce((a, p) => a + Number(p.cost_cents) * Number(p.quantity || 1), 0);
  const totalCost = partsCost + Number(labor || 0) + Number(other || 0);
  const priceN = price === null || price === undefined ? null : Number(price);
  const profit = priceN === null ? null : priceN - totalCost;
  const marginBp = priceN ? Math.round((profit / priceN) * 10000) : null;
  const markupBp = priceN !== null && totalCost ? Math.round((profit / totalCost) * 10000) : null;
  return { partsCost, totalCost, profit, marginBp, markupBp };
}

const PART_FROM_STATUSES = ['borrador', 'publicado', 'agotado'];

/** Valida una fila de componente y, si viene del inventario, la reserva para el armado. */
async function takePart(trx, row, actor, buildRef) {
  const slot = BUILD_SLOTS[row.slot] ? row.slot : null;
  if (!slot) throw badRequest('Indicá el tipo de cada componente.');
  if (Number(row.product_id)) {
    const p = await trx('products').where({ id: Number(row.product_id) }).first();
    if (!p) throw badRequest('Componente de inventario inexistente.');
    if (p.ownership !== 'propio') throw conflict(`"${p.title}" está en consignación: no se puede usar en un armado propio.`);
    if (p.kind === 'pc_armada') throw conflict('No se puede usar una PC armada como componente.');
    const qty = p.is_unique ? 1 : Number.parseInt(row.quantity || '1', 10);
    if (!Number.isInteger(qty) || qty < 1) throw badRequest(`Cantidad inválida para "${p.title}".`);
    await takeStock(trx, p.id, qty, PART_FROM_STATUSES);
    const after = await trx('products').where({ id: p.id }).first();
    await trx('products').where({ id: p.id }).update({ status: p.is_unique ? 'en_armado' : (after.stock_qty === 0 ? 'agotado' : after.status), updated_at: nowIso() });
    await movement(trx, p, { type: 'uso_en_armado', quantity: -qty, unitCost: p.cost_cents, refType: 'armado', refId: buildRef, notes: 'Usado en PC armada', userId: actor.userId });
    return { slot, description: `${p.title}${p.brand || p.model ? ` – ${[p.brand, p.model].filter(Boolean).join(' ')}` : ''}`.slice(0, 200), source: 'inventario', source_product_id: p.id, quantity: qty, cost_cents: Number(p.cost_cents || 0) };
  }
  const description = String(row.description || '').trim();
  if (description.length < 2) throw badRequest('Describí cada componente comprado para el armado.');
  const qty = Number.parseInt(row.quantity || '1', 10);
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw badRequest(`Cantidad inválida para "${description}".`);
  return { slot, description: description.slice(0, 200), source: 'externo', source_product_id: null, quantity: qty, cost_cents: money(row.cost, `Costo de "${description}"`, { allowZero: true }) };
}

async function createBuild(input, files, actor, { isDemo = false } = {}) {
  const d = parse(productSchema, { ...input, kind: 'pc_armada', category: ['pc_gamer', 'equipos'].includes(input.category) ? input.category : 'pc_gamer' });
  const partRows = rows(input.parts, 'slot').filter((r) => Number(r.product_id) || String(r.description || '').trim());
  if (!partRows.length) throw badRequest('Agregá los componentes de la PC.');
  const labor = money(input.labor, 'Mano de obra', { allowZero: true, optional: true }) || 0;
  const other = money(input.other_costs, 'Otros costos', { allowZero: true, optional: true }) || 0;
  const price = money(input.price, 'Precio de venta', { optional: true });
  const prepared = await prepareFiles(files, { allowDocs: false });
  return db.transaction(async (trx) => {
    const code = await productCode(trx, d.category);
    const productId = await db.insertId('products', {
      kind: 'pc_armada', category: d.category, title: d.title, brand: d.brand || null, model: d.model || null, serial_number: d.serial_number || null, condition: d.condition,
      usage_time: d.usage_time || null, description: d.description || null, internal_notes: d.internal_notes || null, warranty: d.warranty || null, sale_conditions: d.sale_conditions || null,
      location: d.location || null, featured: d.featured, code, ownership: 'propio', origin: 'armado', is_unique: true, stock_qty: 1, cost_cents: 0, price_cents: price,
      specs_json: JSON.stringify(parseSpecs(input.specs)), received_at: dateOnly(d.received_at) || nowIso(), status: 'borrador', is_demo: isDemo, created_by_user_id: actor.userId, created_at: nowIso(), updated_at: nowIso(),
    }, trx);
    const buildId = await db.insertId('pc_builds', { product_id: productId, labor_cents: labor, other_costs_cents: other, other_costs_detail: String(input.other_costs_detail || '').trim().slice(0, 300) || null, notes: null, created_by_user_id: actor.userId, created_at: nowIso(), updated_at: nowIso() }, trx);
    const parts = [];
    let pos = 0;
    for (const r of partRows) {
      const part = await takePart(trx, r, actor, buildId);
      await trx('pc_build_parts').insert({ build_id: buildId, ...part, position: pos++ });
      parts.push(part);
    }
    const k = calc(parts, labor, other, price);
    await trx('products').where({ id: productId }).update({ cost_cents: k.totalCost });
    await movement(trx, { id: productId }, { type: 'ingreso', quantity: 1, unitCost: k.totalCost, refType: 'armado', refId: buildId, notes: 'PC armada por el negocio', userId: actor.userId });
    await persistPhotos(trx, productId, prepared, actor.userId);
    await audit(actor, 'armado.crear', { entity: 'product', entityId: productId, details: { code, parts: parts.length, cost: k.totalCost, price } }, trx);
    return { id: productId, code };
  });
}

async function loadBuild(trx, productId) {
  const p = await getProductRow(productId, trx);
  const b = await trx('pc_builds').where({ product_id: p.id }).first();
  if (!b) throw notFound('No es una PC armada.');
  return { p, b };
}
async function recost(trx, p, b) {
  const parts = await trx('pc_build_parts').where({ build_id: b.id });
  const fresh = await trx('pc_builds').where({ id: b.id }).first();
  const k = calc(parts, fresh.labor_cents, fresh.other_costs_cents, p.price_cents);
  await trx('products').where({ id: p.id }).update({ cost_cents: k.totalCost, updated_at: nowIso() });
}

/** Los componentes solo se modifican mientras la PC no está publicada. */
async function addPart(productId, input, actor) {
  return db.transaction(async (trx) => {
    const { p, b } = await loadBuild(trx, productId);
    if (p.status !== 'borrador') throw conflict('Pausá la publicación para modificar los componentes.');
    const part = await takePart(trx, input, actor, b.id);
    const last = await trx('pc_build_parts').where({ build_id: b.id }).max({ m: 'position' }).first();
    await trx('pc_build_parts').insert({ build_id: b.id, ...part, position: Number(last.m || 0) + 1 });
    await recost(trx, p, b);
    await audit(actor, 'armado.componente_agregar', { entity: 'product', entityId: p.id, details: part }, trx);
  });
}
async function removePart(productId, partId, actor) {
  return db.transaction(async (trx) => {
    const { p, b } = await loadBuild(trx, productId);
    if (p.status !== 'borrador') throw conflict('Pausá la publicación para modificar los componentes.');
    const part = await trx('pc_build_parts').where({ id: partId, build_id: b.id }).first();
    if (!part) throw notFound('Componente inexistente.');
    if (part.source_product_id) {
      const src = await trx('products').where({ id: part.source_product_id }).first();
      await trx('products').where({ id: src.id }).update({ stock_qty: Number(src.stock_qty) + Number(part.quantity), status: src.is_unique || src.status === 'agotado' ? 'borrador' : src.status, updated_at: nowIso() });
      await movement(trx, src, { type: 'liberado_armado', quantity: Number(part.quantity), unitCost: src.cost_cents, refType: 'armado', refId: b.id, notes: `Liberado de ${p.code}`, userId: actor.userId });
    }
    await trx('pc_build_parts').where({ id: part.id }).del();
    await recost(trx, p, b);
    await audit(actor, 'armado.componente_quitar', { entity: 'product', entityId: p.id, details: { partId } }, trx);
  });
}
async function updateCosts(productId, input, actor) {
  const labor = money(input.labor, 'Mano de obra', { allowZero: true, optional: true }) || 0;
  const other = money(input.other_costs, 'Otros costos', { allowZero: true, optional: true }) || 0;
  return db.transaction(async (trx) => {
    const { p, b } = await loadBuild(trx, productId);
    if (['vendido'].includes(p.status)) throw conflict('La PC ya fue vendida.');
    await trx('pc_builds').where({ id: b.id }).update({ labor_cents: labor, other_costs_cents: other, other_costs_detail: String(input.other_costs_detail || '').trim().slice(0, 300) || null, updated_at: nowIso() });
    await recost(trx, p, b);
    await audit(actor, 'armado.costos', { entity: 'product', entityId: p.id, details: { labor, other } }, trx);
  });
}

async function getBuild(productId) {
  const b = await db('pc_builds').where({ product_id: productId }).first();
  if (!b) return null;
  const parts = await db('pc_build_parts').leftJoin('products', 'products.id', 'pc_build_parts.source_product_id').where({ build_id: b.id })
    .select('pc_build_parts.*', 'products.code as source_code').orderBy('pc_build_parts.position');
  const p = await db('products').where({ id: productId }).first();
  return { b, parts, k: calc(parts, b.labor_cents, b.other_costs_cents, p.price_cents) };
}

module.exports = { calc, createBuild, addPart, removePart, updateCosts, getBuild };
