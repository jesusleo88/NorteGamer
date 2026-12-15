'use strict';
/**
 * Reglas comunes de la tienda: numeración, comisiones, stock atómico y movimientos de inventario.
 */
const db = require('../../db/knex');
const storage = require('../../lib/storage');
const { sha256, randomToken } = require('../../lib/security');
const { nowIso, parseMoney } = require('../../lib/format');
const { badRequest, conflict } = require('../../lib/errors');
const { SHOP_CATEGORIES } = require('../../lib/catalog');

/** Correlativo seguro ante concurrencia dentro de una transacción. */
async function nextSeq(trx, key) {
  await trx('sequences').insert({ key, last_value: 0 }).onConflict('key').ignore();
  await trx('sequences').where({ key }).increment('last_value', 1);
  const row = await trx('sequences').where({ key }).first();
  return row.last_value;
}
const yearNumber = async (trx, prefix) => {
  const year = new Date().getFullYear();
  const n = await nextSeq(trx, `${prefix}-${year}`);
  return `${prefix}-${year}-${String(n).padStart(4, '0')}`;
};
const productCode = async (trx, category) => {
  const prefix = (SHOP_CATEGORIES[category] || { prefix: 'PRD' }).prefix;
  const n = await nextSeq(trx, `prod-${prefix}`);
  return `${prefix}-${String(n).padStart(4, '0')}`;
};

/** Importe obligatorio > 0 en centavos. */
function money(v, label, { allowZero = false, optional = false } = {}) {
  if (optional && (v === undefined || v === null || String(v).trim() === '')) return null;
  const c = parseMoney(v);
  if (!Number.isFinite(c) || c < 0 || (!allowZero && c === 0)) throw badRequest(`${label}: ingresá un importe válido.`);
  return c;
}
/** "15" / "12,5" → puntos básicos (1500 / 1250). */
function percentBp(v, label = 'Comisión') {
  const s = String(v ?? '').trim().replace('%', '').replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) throw badRequest(`${label}: ingresá un porcentaje válido (por ejemplo 15 o 12,5).`);
  const bp = Math.round(parseFloat(s) * 100);
  if (bp <= 0 || bp >= 10000) throw badRequest(`${label}: el porcentaje debe ser mayor que 0 y menor que 100.`);
  return bp;
}

/**
 * Reparto de una venta en consignación entre el negocio y el propietario.
 * porcentaje: comisión = precio × tasa (redondeo al centavo). fijo: comisión = monto fijo (tope: el precio).
 */
function splitConsignment(priceCents, terms) {
  const price = Number(priceCents);
  let commission;
  if (terms.commission_type === 'fijo') commission = Math.min(Number(terms.commission_fixed_cents), price);
  else commission = Math.round((price * Number(terms.commission_rate_bp)) / 10000);
  return { business: commission, owner: price - commission };
}
const termsComplete = (c) => !!(c && c.agreed_price_cents > 0 && c.list_price_cents > 0 && c.deadline_at && c.commission_type
  && (c.commission_type === 'fijo' ? Number(c.commission_fixed_cents) > 0 : Number(c.commission_rate_bp) > 0));

/** Registra un movimiento y deja el stock resultante. */
async function movement(trx, product, { type, quantity, unitCost = null, refType = null, refId = null, notes = null, userId = null }) {
  const fresh = await trx('products').where({ id: product.id }).first();
  await trx('inventory_movements').insert({
    product_id: product.id, type, quantity, stock_after: fresh.stock_qty, unit_cost_cents: unitCost,
    reference_type: refType, reference_id: refId, notes, user_id: userId, created_at: nowIso(),
  });
}

/**
 * Descuenta stock de forma atómica: la actualización solo afecta la fila si todavía hay stock suficiente
 * y el producto está en un estado vendible. Si dos operaciones compiten, solo una lo logra (evita vender dos veces).
 */
async function takeStock(trx, productId, qty, allowed) {
  const n = await trx('products').where({ id: productId }).whereIn('status', allowed).where('stock_qty', '>=', qty)
    .update({ stock_qty: trx.raw('stock_qty - ?', [qty]), updated_at: nowIso() });
  if (!n) {
    const p = await trx('products').where({ id: productId }).first();
    throw conflict(`"${p ? p.title : 'Producto'}" ya no está disponible (${p ? (p.stock_qty > 0 ? 'estado no vendible' : 'sin stock') : 'inexistente'}).`);
  }
}

/** Especificaciones técnicas desde filas del formulario: solo lo que se cargó; nada se completa automáticamente. */
function parseSpecs(input) {
  const arr = Array.isArray(input) ? input : Object.keys(input || {}).sort((a, b) => a - b).map((k) => input[k]);
  return arr.filter((r) => r && String(r.label || '').trim() && String(r.value || '').trim())
    .slice(0, 40).map((r) => ({ label: String(r.label).trim().slice(0, 60), value: String(r.value).trim().slice(0, 200) }));
}

/** Guarda fotos ya preparadas (re-codificadas, sin EXIF) de un producto. */
async function persistPhotos(trx, productId, prepared, userId) {
  const last = await trx('product_photos').where({ product_id: productId }).max({ p: 'position' }).first();
  let pos = Number(last.p || 0);
  for (const p of prepared) {
    const base = `productos/${productId}/${Date.now()}-${randomToken(8)}`;
    await storage.put(`${base}.jpg`, p.buffer);
    await storage.put(`${base}-thumb.jpg`, p.thumb);
    await trx('product_photos').insert({ product_id: productId, storage_key: `${base}.jpg`, thumb_key: `${base}-thumb.jpg`, original_name: p.original, sha256: sha256(p.buffer), size_bytes: p.buffer.length, position: ++pos, uploaded_by_user_id: userId, created_at: nowIso() });
  }
}

const slugify = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70) || 'producto';
const productSlug = (p) => `${slugify(p.title)}-${p.id}`;
const idFromSlug = (slug) => { const m = /-(\d+)$/.exec(String(slug || '')) || /^(\d+)$/.exec(String(slug || '')); return m ? Number(m[1]) : null; };

module.exports = { db, nextSeq, yearNumber, productCode, money, percentBp, splitConsignment, termsComplete, movement, takeStock, parseSpecs, persistPhotos, slugify, productSlug, idFromSlug };
