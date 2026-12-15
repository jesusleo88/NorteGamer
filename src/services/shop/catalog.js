'use strict';
/** Consultas del catálogo público. Solo expone datos públicos: nunca costos, procedencia ni datos de propietarios. */
const db = require('../../db/knex');
const { parseMoney } = require('../../lib/format');
const { notFound } = require('../../lib/errors');
const { SHOP_CATEGORIES, PRODUCT_CONDITIONS, PUBLIC_STATUSES } = require('../../lib/catalog');
const { productSlug } = require('./core');

const PUBLIC_COLS = ['products.id', 'products.code', 'products.kind', 'products.category', 'products.title', 'products.brand', 'products.model', 'products.condition',
  'products.usage_time', 'products.price_cents', 'products.status', 'products.stock_qty', 'products.is_unique', 'products.featured', 'products.published_at', 'products.sold_at', 'products.is_demo', 'products.warranty'];
const withCover = (q) => q.select(db.raw('(select id from product_photos where product_photos.product_id = products.id order by position, id limit 1) as photo_id'));
const decorate = (p) => ({ ...p, slug: productSlug(p), available: p.status === 'publicado' && Number(p.stock_qty) > 0 });

const AVAILABLE = (q) => q.whereIn('products.status', ['publicado', 'reservado']);
const SOLD = (q) => q.whereIn('products.status', ['vendido', 'agotado']);

/** Listado con buscador, filtros y orden. vista: disponibles (por defecto) | vendidos. */
async function search(f = {}) {
  const q = withCover(db('products').select(PUBLIC_COLS)).limit(120);
  if (f.vista === 'vendidos') SOLD(q); else AVAILABLE(q);
  if (f.categoria && SHOP_CATEGORIES[f.categoria]) q.where('products.category', f.categoria);
  if (f.condicion && PRODUCT_CONDITIONS[f.condicion]) q.where('products.condition', f.condicion);
  if (f.marca) q.whereRaw('lower(products.brand) = ?', [String(f.marca).toLowerCase()]);
  const min = parseMoney(f.min); const max = parseMoney(f.max);
  if (Number.isFinite(min) && min > 0) q.where('products.price_cents', '>=', min);
  if (Number.isFinite(max) && max > 0) q.where('products.price_cents', '<=', max);
  if (f.q) {
    for (const word of String(f.q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6)) {
      const like = `%${word}%`;
      q.where((w) => w.whereRaw('lower(products.title) like ?', [like]).orWhereRaw('lower(products.brand) like ?', [like]).orWhereRaw('lower(products.model) like ?', [like]).orWhereRaw('lower(products.specs_json) like ?', [like]));
    }
  }
  if (f.orden === 'precio_asc') q.orderBy('products.price_cents', 'asc');
  else if (f.orden === 'precio_desc') q.orderBy('products.price_cents', 'desc');
  else if (f.vista === 'vendidos') q.orderBy('products.sold_at', 'desc');
  else q.orderBy('products.featured', 'desc').orderBy('products.published_at', 'desc');
  q.orderBy('products.id', 'desc');
  return (await q).map(decorate);
}

async function facets(categoria) {
  const base = () => AVAILABLE(db('products'));
  const [cats, brands, soldCount] = await Promise.all([
    base().select('category').count({ c: '*' }).groupBy('category'),
    base().modify((q) => { if (categoria && SHOP_CATEGORIES[categoria]) q.where('category', categoria); }).whereNotNull('brand').where('brand', '<>', '').select('brand').count({ c: '*' }).groupBy('brand').orderBy('brand'),
    SOLD(db('products')).count({ c: '*' }).first(),
  ]);
  return { cats: Object.fromEntries(cats.map((r) => [r.category, Number(r.c)])), brands: brands.map((b) => ({ name: b.brand, count: Number(b.c) })), soldCount: Number(soldCount.c) };
}

async function home() {
  const [featured, recent, sold] = await Promise.all([
    withCover(AVAILABLE(db('products')).select(PUBLIC_COLS)).where('products.featured', true).orderBy('products.published_at', 'desc').limit(8),
    withCover(AVAILABLE(db('products')).select(PUBLIC_COLS)).orderBy('products.published_at', 'desc').orderBy('products.id', 'desc').limit(8),
    withCover(SOLD(db('products')).select(PUBLIC_COLS)).orderBy('products.sold_at', 'desc').limit(4),
  ]);
  return { featured: featured.map(decorate), recent: recent.map(decorate), sold: sold.map(decorate) };
}

/** Ficha pública. Suma una visita. */
async function getPublic(id, { countView = true } = {}) {
  const p = await db('products').where({ id }).whereIn('status', PUBLIC_STATUSES).first();
  if (!p) throw notFound('La publicación no existe o ya no está disponible.');
  if (countView) await db('products').where({ id }).increment('views_count', 1);
  const [photos, tests, build] = await Promise.all([
    db('product_photos').where({ product_id: id }).orderBy('position').orderBy('id').select('id', 'sha256', 'thumb_key', 'storage_key'),
    db('product_tests').where({ product_id: id }).orderBy('performed_at', 'desc').select('test_name', 'result', 'details', 'performed_at'),
    db('pc_builds').where({ product_id: id }).first(),
  ]);
  const parts = build ? await db('pc_build_parts').where({ build_id: build.id }).orderBy('position').select('slot', 'description', 'quantity') : [];
  const related = (await withCover(AVAILABLE(db('products')).select(PUBLIC_COLS)).where('products.category', p.category).whereNot('products.id', p.id).orderBy('products.published_at', 'desc').limit(4)).map(decorate);
  const pub = {}; for (const k of PUBLIC_COLS.map((c) => c.split('.')[1])) pub[k] = p[k];
  Object.assign(pub, { description: p.description, sale_conditions: p.sale_conditions, warranty: p.warranty, specs: JSON.parse(p.specs_json || '[]'), reserved: p.status === 'reservado' });
  return { p: decorate(pub), photos, tests, build: !!build, parts, related };
}

module.exports = { search, facets, home, getPublic };
