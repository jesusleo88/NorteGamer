'use strict';
/**
 * Reportes de la tienda. Criterio contable simple y explícito:
 *  - Ingreso propio = ventas de productos propios + comisiones de consignaciones.
 *  - El importe del propietario de una consignación NO es ingreso del negocio (es un saldo a liquidar).
 *  - Margen bruto = ingreso propio − costo de adquisición de lo vendido (costo registrado al momento de la venta).
 */
const db = require('../../db/knex');
const config = require('../../config');

const AR_OFFSET_H = 3; // Argentina: UTC−3 sin horario de verano
function monthRange(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  const now = new Date(Date.now() - AR_OFFSET_H * 3600 * 1000);
  const y = m ? Number(m[1]) : now.getUTCFullYear(); const mo = m ? Number(m[2]) - 1 : now.getUTCMonth();
  const start = new Date(Date.UTC(y, mo, 1, AR_OFFSET_H)); const end = new Date(Date.UTC(y, mo + 1, 1, AR_OFFSET_H));
  return { ym: `${y}-${String(mo + 1).padStart(2, '0')}`, start: start.toISOString(), end: end.toISOString(), label: new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: config.timezone }).format(new Date(Date.UTC(y, mo, 15))) };
}
const localYm = (iso) => { const d = new Date(new Date(String(iso).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso)) ? '' : 'Z')).getTime() - AR_OFFSET_H * 3600 * 1000); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const N = (v) => Number(v || 0);

/** Agrega ítems vendidos: totales, ingreso propio, costo y margen. */
function aggregate(items) {
  const r = { sales: new Set(), units: 0, gross: 0, ownRevenue: 0, consignmentGross: 0, commissions: 0, ownerAmounts: 0, cost: 0, withoutCost: 0 };
  for (const i of items) {
    r.sales.add(i.sale_id); r.units += N(i.quantity); r.gross += N(i.line_total_cents);
    if (i.ownership === 'consignacion') { r.consignmentGross += N(i.line_total_cents); r.commissions += N(i.commission_cents); r.ownerAmounts += N(i.owner_amount_cents); }
    else { r.ownRevenue += N(i.line_total_cents); if (i.unit_cost_cents === null || i.unit_cost_cents === undefined) r.withoutCost += 1; r.cost += N(i.unit_cost_cents) * N(i.quantity); }
  }
  const income = r.ownRevenue + r.commissions;
  const margin = income - r.cost;
  return { ...r, sales: r.sales.size, income, margin, marginBp: income ? Math.round((margin / income) * 10000) : null };
}

async function summary(ym) {
  const period = monthRange(ym);
  const saleItems = () => db('shop_sale_items').join('shop_sales', 'shop_sales.id', 'shop_sale_items.sale_id').where('shop_sales.status', 'confirmada')
    .select('shop_sale_items.*', 'shop_sales.sold_at', 'shop_sales.seller_id');
  const yearAgo = new Date(Date.parse(period.start) - 365 * 86400000).toISOString();
  const [periodItems, yearItems, stockRows, consStatus, pendingCons, settlements, shopPaid, servicePaid, topConsulted, sellers, productsByStatus] = await Promise.all([
    saleItems().where('shop_sales.sold_at', '>=', period.start).where('shop_sales.sold_at', '<', period.end),
    saleItems().where('shop_sales.sold_at', '>=', yearAgo).where('shop_sales.sold_at', '<', period.end),
    db('products').whereIn('status', ['borrador', 'publicado', 'reservado', 'agotado']).select('ownership', 'stock_qty', 'cost_cents', 'price_cents', 'category'),
    db('consignments').select('status').count({ c: '*' }).groupBy('status'),
    db('consignments').whereIn('consignments.status', ['vendido', 'pendiente_liquidacion']).join('products', 'products.id', 'consignments.product_id').join('clients', 'clients.id', 'consignments.owner_client_id')
      .select('consignments.*', 'products.title', 'clients.first_name', 'clients.last_name').orderBy('consignments.id'),
    db('consignment_settlements').join('consignments', 'consignments.id', 'consignment_settlements.consignment_id').join('clients', 'clients.id', 'consignments.owner_client_id').join('products', 'products.id', 'consignments.product_id')
      .where('consignment_settlements.paid_at', '>=', period.start).where('consignment_settlements.paid_at', '<', period.end)
      .select('consignment_settlements.*', 'consignments.number as consignment_number', 'consignments.id as cid', 'clients.first_name', 'clients.last_name', 'products.title').orderBy('consignment_settlements.paid_at', 'desc'),
    db('shop_payments').join('shop_sales', 'shop_sales.id', 'shop_payments.sale_id').where('shop_payments.status', 'registrado').where('shop_payments.paid_at', '>=', period.start).where('shop_payments.paid_at', '<', period.end).sum({ s: 'shop_payments.amount_cents' }).first(),
    db('payments').where({ status: 'registrado' }).where('paid_at', '>=', period.start).where('paid_at', '<', period.end).sum({ s: 'amount_cents' }).first(),
    db('products').select('products.id', 'products.code', 'products.title', 'products.status', 'products.whatsapp_clicks', 'products.views_count')
      .select(db.raw('(select count(*) from inquiries where inquiries.product_id = products.id) as inquiries_count'))
      .orderByRaw('(select count(*) from inquiries where inquiries.product_id = products.id) + products.whatsapp_clicks desc').limit(10),
    db('users').whereIn('role', ['admin', 'comercial']).select('id', 'full_name', 'role'),
    db('products').select('status').count({ c: '*' }).groupBy('status'),
  ]);

  const p = aggregate(periodItems);
  const stock = { units: 0, products: 0, ownCost: 0, ownRetail: 0, consignmentRetail: 0, consignmentUnits: 0 };
  for (const s of stockRows) {
    if (N(s.stock_qty) <= 0) continue;
    stock.products += 1; stock.units += N(s.stock_qty);
    if (s.ownership === 'propio') { stock.ownCost += N(s.cost_cents) * N(s.stock_qty); stock.ownRetail += N(s.price_cents) * N(s.stock_qty); }
    else { stock.consignmentRetail += N(s.price_cents); stock.consignmentUnits += 1; }
  }
  const months = {};
  for (let i = 11; i >= 0; i--) { const d = new Date(Date.parse(period.start) + 86400000); d.setUTCMonth(d.getUTCMonth() - i); months[`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`] = []; }
  for (const it of yearItems) { const k = localYm(it.sold_at); if (months[k]) months[k].push(it); }
  const monthly = Object.entries(months).map(([k, items]) => ({ ym: k, ...aggregate(items) }));
  const bySeller = sellers.map((u) => ({ ...u, ...aggregate(periodItems.filter((i) => i.seller_id === u.id)) })).filter((u) => u.sales > 0);
  const soldMap = {};
  for (const it of yearItems) { soldMap[it.product_id] = soldMap[it.product_id] || { product_id: it.product_id, description: it.description, units: 0, total: 0 }; soldMap[it.product_id].units += N(it.quantity); soldMap[it.product_id].total += N(it.line_total_cents); }
  const topSold = Object.values(soldMap).sort((a, b) => b.units - a.units || b.total - a.total).slice(0, 10);
  const statusCount = Object.fromEntries(productsByStatus.map((r) => [r.status, N(r.c)]));
  return {
    period, p, stock, monthly, bySeller, topSold, topConsulted: topConsulted.filter((t) => N(t.inquiries_count) + N(t.whatsapp_clicks) > 0),
    consStatus: Object.fromEntries(consStatus.map((r) => [r.status, N(r.c)])),
    pendingCons, pendingOwner: pendingCons.reduce((a, c) => a + N(c.owner_amount_cents), 0), pendingCommission: pendingCons.reduce((a, c) => a + N(c.commission_cents), 0),
    settlements, settledOwner: settlements.reduce((a, s) => a + N(s.owner_amount_cents), 0), settledCommission: settlements.reduce((a, s) => a + N(s.commission_cents), 0),
    shopPaid: N(shopPaid.s), servicePaid: N(servicePaid.s), published: N(statusCount.publicado) + N(statusCount.reservado), statusCount,
  };
}

module.exports = { summary, monthRange, aggregate };
