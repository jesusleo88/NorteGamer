'use strict';
/** Tienda pública: catálogo, fichas, consultas, WhatsApp, fotos y ficha PDF. */
const router = require('express').Router();
const config = require('../config');
const db = require('../db/knex');
const storage = require('../lib/storage');
const { ah, limiter } = require('../lib/http');
const { notFound } = require('../lib/errors');
const { actorFromReq } = require('../lib/audit');
const { PUBLIC_STATUSES, SHOP_CATEGORIES, PRODUCT_CONDITIONS } = require('../lib/catalog');
const catalog = require('../services/shop/catalog');
const inquiries = require('../services/shop/inquiries');
const { idFromSlug } = require('../services/shop/core');
const { renderProductSheet } = require('../lib/shopPdf');

const inquiryLimiter = limiter(60, 15, 'Recibimos demasiadas consultas desde tu conexión. Intentá más tarde o escribinos por WhatsApp.');

router.get('/tienda', ah(async (req, res) => {
  const f = { q: String(req.query.q || '').slice(0, 80), categoria: req.query.categoria || '', marca: String(req.query.marca || '').slice(0, 80), condicion: req.query.condicion || '', min: req.query.min || '', max: req.query.max || '', orden: req.query.orden || '', vista: req.query.vista === 'vendidos' ? 'vendidos' : '' };
  const filtered = !!(f.q || f.categoria || f.marca || f.condicion || f.min || f.max || f.orden || f.vista);
  const [list, facets, home] = await Promise.all([catalog.search(f), catalog.facets(f.categoria), filtered ? null : catalog.home()]);
  const cat = SHOP_CATEGORIES[f.categoria];
  res.render('shop/index', { title: cat ? `${cat.label} · Tienda` : 'Tienda', bodyClass: 'public', f, list, facets, home, filtered });
}));

async function loadPublic(req) {
  const id = idFromSlug(req.params.slug);
  if (!id) throw notFound('La publicación no existe.');
  return id;
}

router.get('/tienda/p/:slug', ah(async (req, res) => {
  const id = await loadPublic(req);
  const data = await catalog.getPublic(id);
  if (req.params.slug !== data.p.slug) return res.redirect(301, `/tienda/p/${data.p.slug}`);
  res.render('shop/product', { title: data.p.title, bodyClass: 'public', ...data, sent: req.query.consulta === 'enviada', wa: config.brand.whatsapp });
}));

router.post('/tienda/p/:slug/consulta', inquiryLimiter, ah(async (req, res) => {
  const id = await loadPublic(req);
  if (req.body.website) return res.redirect(303, `/tienda/p/${req.params.slug}?consulta=enviada`); // honeypot
  await inquiries.createPublic(id, req.body, actorFromReq(req));
  res.redirect(303, `/tienda/p/${req.params.slug}?consulta=enviada#consulta`);
}));

/** Registra el clic (para "más consultados") y abre WhatsApp con un mensaje que identifica el producto. */
router.get('/tienda/p/:slug/whatsapp', ah(async (req, res) => {
  const id = await loadPublic(req);
  if (!config.brand.whatsapp) throw notFound();
  const p = await db('products').where({ id }).whereIn('status', PUBLIC_STATUSES).first();
  if (!p) throw notFound();
  await inquiries.whatsappClick(p.id);
  const text = `Hola ${config.brand.name}, quiero consultar por "${p.title}" (código ${p.code}). ${config.appUrl}/tienda/p/${req.params.slug}`;
  res.redirect(302, `https://wa.me/${config.brand.whatsapp}?text=${encodeURIComponent(text)}`);
}));

router.get('/tienda/p/:slug/ficha.pdf', ah(async (req, res) => {
  const id = await loadPublic(req);
  const data = await catalog.getPublic(id, { countView: false });
  const p = { ...data.p, conditionLabel: (PRODUCT_CONDITIONS[data.p.condition] || {}).label };
  const pdf = await renderProductSheet({ p, photos: data.photos, tests: data.tests, build: data.build, parts: data.parts, brand: config.brand, url: `${config.appUrl}/tienda/p/${data.p.slug}` });
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${data.p.code}.pdf"`).send(pdf);
}));

/** Fotos: públicas si la publicación está visible; el personal puede ver todas. */
router.get('/tienda/fotos/:id', ah(async (req, res) => {
  const ph = await db('product_photos').join('products', 'products.id', 'product_photos.product_id').where('product_photos.id', Number(req.params.id)).select('product_photos.*', 'products.status').first();
  if (!ph || (!PUBLIC_STATUSES.includes(ph.status) && !req.user)) throw notFound();
  const buf = await storage.get(req.query.thumb === '1' && ph.thumb_key ? ph.thumb_key : ph.storage_key);
  res.type('image/jpeg').set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': PUBLIC_STATUSES.includes(ph.status) ? 'public, max-age=86400' : 'private, no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" }).send(buf);
}));

module.exports = router;
