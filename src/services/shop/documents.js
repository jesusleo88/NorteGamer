'use strict';
/**
 * Documentos de la tienda: snapshot JSON inmutable + SHA-256 + versión (mismo criterio que los documentos de tickets).
 * El PDF se genera siempre desde el snapshot guardado.
 */
const db = require('../../db/knex');
const config = require('../../config');
const { sha256, canonicalJson } = require('../../lib/security');
const { nowIso } = require('../../lib/format');
const { notFound } = require('../../lib/errors');
const { SHOP_DOC_TYPES, SHOP_CATEGORIES, PRODUCT_CONDITIONS, PAYMENT_METHODS, COMMISSION_TYPES } = require('../../lib/catalog');

/** TEXTO MODELO: revisar con un asesor legal antes de usar con clientes reales. */
const CONSIGNMENT_CLAUSES = [
  'El propietario declara ser titular del producto, que tiene origen lícito y que puede disponer de él.',
  'El negocio custodia y exhibe el producto para su venta al precio de publicación acordado. No se venderá por debajo del precio mínimo acordado sin autorización expresa del propietario.',
  'Concretada y cobrada la venta, el negocio retiene la comisión pactada y liquida el importe restante al propietario, entregándole el comprobante de liquidación.',
  'El propietario puede retirar el producto mientras no esté reservado ni vendido. Vencida la fecha límite sin venta, podrá retirarlo o renovar el acuerdo.',
  'El estado y las pruebas consignados en este comprobante son los verificados al momento de la recepción.',
];
const SALE_NOTE = 'Comprobante interno de la operación. No válido como factura.';

const brandSnap = () => ({ name: config.brand.name, phone: config.brand.phone, email: config.brand.email, address: config.brand.address });
const personSnap = (c) => ({ name: `${c.first_name} ${c.last_name}`, doc: c.doc_number || '', phone: c.phone || '', email: c.email || '', address: [c.address, c.city].filter(Boolean).join(', ') });
const productSnap = (p) => ({
  code: p.code, title: p.title, category: (SHOP_CATEGORIES[p.category] || {}).label || p.category, brand: p.brand || '', model: p.model || '',
  serial: p.serial_number || '', condition: (PRODUCT_CONDITIONS[p.condition] || {}).label || p.condition, usage_time: p.usage_time || '',
  warranty: p.warranty || '', specs: JSON.parse(p.specs_json || '[]'),
});
const termsSnap = (c) => (c.commission_type ? {
  agreed: Number(c.agreed_price_cents), list: Number(c.list_price_cents), type: COMMISSION_TYPES[c.commission_type], commission_type: c.commission_type,
  rate_bp: c.commission_rate_bp, fixed: c.commission_fixed_cents === null ? null : Number(c.commission_fixed_cents), deadline: c.deadline_at, notes: c.terms_notes || '',
} : null);

async function createShopDoc(trx, { type, entityType, entityId, refNumber, refLabel, content, actor, isDemo }) {
  const last = await trx('shop_documents').where({ type, entity_type: entityType, entity_id: entityId }).max({ v: 'version' }).first();
  const version = Number(last.v || 0) + 1;
  const code = `${refNumber}-${SHOP_DOC_TYPES[type].short}-v${version}`;
  const payload = { ...content, brand: brandSnap(), ticket: null, ref_label: refLabel, is_demo: !!isDemo,
    document: { type, label: SHOP_DOC_TYPES[type].label, code, version, issued_at: nowIso(), issued_by: actor ? actor.name : 'Sistema' } };
  const json = canonicalJson(payload);
  await trx('shop_documents').where({ type, entity_type: entityType, entity_id: entityId, status: 'emitido' }).update({ status: 'reemplazado' });
  const id = await db.insertId('shop_documents', { type, code, version, entity_type: entityType, entity_id: entityId, content_json: json, content_hash: sha256(json), status: 'emitido', created_by_user_id: actor && actor.userId || null, created_at: nowIso() }, trx);
  return { id, code, version };
}

async function getShopDoc(entityType, entityId, docId) {
  const d = await db('shop_documents').where({ id: docId, entity_type: entityType, entity_id: entityId }).first();
  if (!d) throw notFound('Documento inexistente.');
  d.content = JSON.parse(d.content_json);
  return d;
}
const listShopDocs = (entityType, entityId) => db('shop_documents').where({ entity_type: entityType, entity_id: entityId }).orderBy('id', 'desc');

/** Comprobante de recepción de una consignación (nueva versión cada vez que cambian las condiciones). */
async function issueConsignmentReceipt(trx, consignmentId, actor) {
  const c = await trx('consignments').where({ id: consignmentId }).first();
  const [p, owner, tests, photos, by] = await Promise.all([
    trx('products').where({ id: c.product_id }).first(), trx('clients').where({ id: c.owner_client_id }).first(),
    trx('product_tests').leftJoin('users', 'users.id', 'product_tests.performed_by_user_id').where({ product_id: c.product_id }).select('product_tests.*', 'users.full_name as by_name').orderBy('product_tests.id'),
    trx('product_photos').where({ product_id: c.product_id }).orderBy('position').orderBy('id'), trx('users').where({ id: c.received_by_user_id }).first(),
  ]);
  const { splitConsignment } = require('./core');
  const terms = termsSnap(c);
  if (terms) terms.expected = splitConsignment(terms.list, c);
  return createShopDoc(trx, {
    type: 'consignacion_recepcion', entityType: 'consignacion', entityId: c.id, refNumber: c.number, refLabel: `Consignación ${c.number}`, actor, isDemo: c.is_demo,
    content: {
      owner: personSnap(owner), product: productSnap(p),
      consignment: { number: c.number, received_at: c.received_at, received_by: by ? by.full_name : '', physical_condition: c.physical_condition, accessories: c.accessories || '', terms },
      tests: tests.map((t) => ({ name: t.test_name, result: t.result, details: t.details || '', at: t.performed_at, by: t.by_name || '' })),
      photos: photos.map((ph) => ({ id: ph.id, sha256: ph.sha256 })), clauses: CONSIGNMENT_CLAUSES,
    },
  });
}

async function issueSettlementDoc(trx, settlementId, actor) {
  const s = await trx('consignment_settlements').where({ id: settlementId }).first();
  const c = await trx('consignments').where({ id: s.consignment_id }).first();
  const [p, owner, sale, payments] = await Promise.all([
    trx('products').where({ id: c.product_id }).first(), trx('clients').where({ id: c.owner_client_id }).first(),
    trx('shop_sales').where({ id: s.sale_id }).first(), trx('shop_payments').where({ sale_id: s.sale_id, status: 'registrado' }).orderBy('paid_at'),
  ]);
  return createShopDoc(trx, {
    type: 'consignacion_liquidacion', entityType: 'consignacion', entityId: c.id, refNumber: c.number, refLabel: `Consignación ${c.number}`, actor, isDemo: c.is_demo,
    content: {
      owner: personSnap(owner), product: productSnap(p), terms: termsSnap(c),
      sale: { number: sale.number, sold_at: sale.sold_at, payments: payments.map((x) => ({ at: x.paid_at, method: PAYMENT_METHODS[x.method] || x.method, amount: Number(x.amount_cents) })) },
      settlement: { number: s.number, sale_price: Number(s.sale_price_cents), commission: Number(s.commission_cents), owner_amount: Number(s.owner_amount_cents), method: PAYMENT_METHODS[s.method] || s.method, reference: s.reference || '', paid_at: s.paid_at, notes: s.notes || '' },
    },
  });
}

async function issueSaleReceipt(trx, saleId, actor) {
  const sale = await trx('shop_sales').where({ id: saleId }).first();
  const [client, seller, items, payments] = await Promise.all([
    trx('clients').where({ id: sale.client_id }).first(), trx('users').where({ id: sale.seller_id }).first(),
    trx('shop_sale_items').join('products', 'products.id', 'shop_sale_items.product_id').where('shop_sale_items.sale_id', saleId).select('shop_sale_items.*', 'products.code', 'products.condition', 'products.warranty', 'products.serial_number'),
    trx('shop_payments').where({ sale_id: saleId, status: 'registrado' }).orderBy('paid_at'),
  ]);
  const paid = payments.reduce((a, x) => a + Number(x.amount_cents), 0);
  return createShopDoc(trx, {
    type: 'venta_comprobante', entityType: 'venta', entityId: sale.id, refNumber: sale.number, refLabel: `Venta ${sale.number}`, actor, isDemo: sale.is_demo,
    content: {
      client: personSnap(client), note: SALE_NOTE,
      sale: {
        number: sale.number, sold_at: sale.sold_at, seller: seller.full_name, payment_method: PAYMENT_METHODS[sale.payment_method] || sale.payment_method,
        items: items.map((i) => ({ code: i.code, description: i.description, condition: (PRODUCT_CONDITIONS[i.condition] || {}).label || '', serial: i.serial_number || '', qty: i.quantity, unit: Number(i.unit_price_cents), discount: Number(i.discount_cents), total: Number(i.line_total_cents), warranty: i.warranty || '' })),
        subtotal: Number(sale.subtotal_cents), discount: Number(sale.discount_cents), total: Number(sale.total_cents), paid, balance: Number(sale.total_cents) - paid,
        payments: payments.map((x) => ({ at: x.paid_at, method: PAYMENT_METHODS[x.method] || x.method, amount: Number(x.amount_cents) })),
        delivery: sale.delivery_status, delivered_at: sale.delivered_at, status: sale.status,
      },
    },
  });
}

module.exports = { createShopDoc, getShopDoc, listShopDocs, issueConsignmentReceipt, issueSettlementDoc, issueSaleReceipt, CONSIGNMENT_CLAUSES, SALE_NOTE };
