'use strict';
/**
 * Ventas de la tienda. Una venta confirmada descuenta stock (de forma atómica), registra el movimiento de
 * inventario, guarda costo y reparto de consignación para los reportes, y genera el comprobante de venta.
 */
const { db, yearNumber, money, splitConsignment, termsComplete, movement, takeStock } = require('./core');
const { setConsignmentStatus } = require('./events');
const { issueSaleReceipt } = require('./documents');
const { parse, z, optStr, clientSchema, rows } = require('../../lib/validation');
const { generateAccessCode, hashSecret, verifySecret, normalizeAccessCode } = require('../../lib/security');
const { nowIso, localInputToIso } = require('../../lib/format');
const { badRequest, conflict, notFound, forbidden } = require('../../lib/errors');
const { canViewClient, canViewShopSale } = require('../../lib/access');
const { audit } = require('../../lib/audit');
const { PAYMENT_METHODS } = require('../../lib/catalog');

const fmtArs = (c) => (Number(c) / 100).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' });
const paymentStatus = (paid, total) => (paid >= total ? 'pagado' : paid > 0 ? 'parcial' : 'pendiente');

const saleSchema = z.object({
  client_id: optStr(12), seller_id: optStr(12), inquiry_id: optStr(12), sold_at: optStr(20),
  payment_method: z.enum(Object.keys(PAYMENT_METHODS), { error: 'Indicá el medio de pago.' }),
  paid_now: optStr(30), payment_reference: optStr(120), notes: optStr(2000), delivered_now: optStr(5), delivery_notes: optStr(500),
});

async function resolveClient(trx, d, input, user, isDemo) {
  if (Number(d.client_id)) {
    const c = await trx('clients').where({ id: Number(d.client_id) }).first();
    if (!c) throw badRequest('El cliente seleccionado no existe.');
    if (!canViewClient(user, c)) throw forbidden('Ese cliente no está asignado a tu usuario.');
    return c.id;
  }
  const nc = parse(clientSchema, input.client || {});
  return db.insertId('clients', {
    ...nc, doc_number: nc.doc_number || null, email: nc.email || null, address: nc.address || null, city: nc.city || null, notes: nc.notes || null,
    source: user.role === 'comercial' ? 'comercial' : 'admin', captured_by_user_id: user.role === 'comercial' ? user.id : null, created_by_user_id: user.id,
    privacy_consent: input.client_consent === 'on', privacy_consent_at: input.client_consent === 'on' ? nowIso() : null, is_demo: isDemo, created_at: nowIso(), updated_at: nowIso(),
  }, trx);
}

/** Registra una venta. Devuelve número y código de acceso del comprador (se muestra una sola vez). */
async function createSale(input, actor, user, { isDemo = false } = {}) {
  const d = parse(saleSchema, input);
  const items = rows(input.items, 'product_id');
  if (!items.length) throw badRequest('Agregá al menos un producto.');
  const ids = items.map((i) => Number(i.product_id));
  if (new Set(ids).size !== ids.length) throw badRequest('Un mismo producto aparece dos veces: usá la cantidad.');
  let sellerId = user.id;
  if (user.role === 'admin' && Number(d.seller_id)) {
    const s = await db('users').where({ id: Number(d.seller_id), active: true }).whereIn('role', ['admin', 'comercial']).first();
    if (!s) throw badRequest('Vendedor inválido.');
    sellerId = s.id;
  }
  const accessCode = generateAccessCode();
  const accessHash = await hashSecret(accessCode);

  const result = await db.transaction(async (trx) => {
    const clientId = await resolveClient(trx, d, input, user, isDemo);
    const lines = [];
    for (const it of items) {
      const p = await trx('products').where({ id: Number(it.product_id) }).first();
      if (!p) throw badRequest('Producto inexistente.');
      const qty = p.is_unique ? 1 : Number.parseInt(it.quantity || '1', 10);
      if (!Number.isInteger(qty) || qty < 1) throw badRequest(`Cantidad inválida para "${p.title}".`);
      const unit = String(it.unit_price || '').trim() ? money(it.unit_price, `Precio de "${p.title}"`) : Number(p.price_cents || 0);
      if (!unit) throw badRequest(`"${p.title}" no tiene precio: indicá el precio de venta.`);
      const discount = money(it.discount, `Descuento de "${p.title}"`, { allowZero: true, optional: true }) || 0;
      const lineTotal = unit * qty - discount;
      if (lineTotal <= 0) throw badRequest(`El descuento de "${p.title}" no puede ser igual o mayor que el precio.`);
      const line = { p, qty, unit, discount, lineTotal, commission: 0, owner: 0, consignment: null, authorization: null };
      if (p.ownership === 'consignacion') {
        const c = await trx('consignments').where({ product_id: p.id }).first();
        if (!termsComplete(c) || !['aprobado', 'publicado', 'reservado'].includes(c.status)) throw conflict(`"${p.title}" es una consignación sin condiciones aprobadas: no se puede vender.`);
        if (lineTotal < Number(c.agreed_price_cents)) {
          const auth = String(it.owner_authorization || '').trim();
          if (auth.length < 5) throw conflict(`"${p.title}": el precio final (${fmtArs(lineTotal)}) es menor que el mínimo acordado con el propietario (${fmtArs(c.agreed_price_cents)}). Registrá la autorización del propietario.`);
          line.authorization = auth.slice(0, 500);
        }
        const split = splitConsignment(lineTotal, c);
        Object.assign(line, { commission: split.business, owner: split.owner, consignment: c });
      }
      // Descuento atómico de stock: si otra venta se llevó la unidad, esta falla y se revierte todo.
      await takeStock(trx, p.id, qty, ['publicado', 'reservado', 'borrador']);
      lines.push(line);
    }
    const subtotal = lines.reduce((a, l) => a + l.unit * l.qty, 0);
    const discount = lines.reduce((a, l) => a + l.discount, 0);
    const total = subtotal - discount;
    const paidNow = money(d.paid_now, 'Importe cobrado', { allowZero: true, optional: true }) || 0;
    if (paidNow > total) throw badRequest('El importe cobrado supera el total de la venta.');
    const number = await yearNumber(trx, 'VT');
    const soldAt = localInputToIso(d.sold_at) || nowIso();
    const delivered = d.delivered_now === 'on';
    const saleId = await db.insertId('shop_sales', {
      number, client_id: clientId, seller_id: sellerId, inquiry_id: Number(d.inquiry_id) || null, access_code_hash: accessHash, sold_at: soldAt,
      subtotal_cents: subtotal, discount_cents: discount, total_cents: total, payment_method: d.payment_method, payment_status: paymentStatus(paidNow, total), paid_cents: paidNow,
      delivery_status: delivered ? 'entregado' : 'pendiente', delivered_at: delivered ? nowIso() : null, delivery_notes: d.delivery_notes || null,
      status: 'confirmada', notes: d.notes || null, created_by_user_id: user.id, is_demo: isDemo, created_at: nowIso(), updated_at: nowIso(),
    }, trx);
    for (const l of lines) {
      await trx('shop_sale_items').insert({
        sale_id: saleId, product_id: l.p.id, description: `${l.p.title}${l.p.brand || l.p.model ? ` (${[l.p.brand, l.p.model].filter(Boolean).join(' ')})` : ''}`.slice(0, 200), quantity: l.qty,
        unit_price_cents: l.unit, discount_cents: l.discount, line_total_cents: l.lineTotal, unit_cost_cents: l.p.ownership === 'propio' ? l.p.cost_cents : null,
        ownership: l.p.ownership, consignment_id: l.consignment ? l.consignment.id : null, commission_cents: l.commission, owner_amount_cents: l.owner, owner_authorization: l.authorization,
      });
      const after = await trx('products').where({ id: l.p.id }).first();
      const status = l.p.is_unique || after.stock_qty === 0 ? (l.p.is_unique ? 'vendido' : 'agotado') : after.status;
      await trx('products').where({ id: l.p.id }).update({ status, sold_at: l.p.is_unique ? soldAt : l.p.sold_at, reserved_for: null, reserved_until: null, updated_at: nowIso() });
      await movement(trx, l.p, { type: 'venta', quantity: -l.qty, unitCost: l.p.ownership === 'propio' ? l.p.cost_cents : null, refType: 'venta', refId: saleId, notes: `Venta ${number}`, userId: user.id });
      if (l.consignment) {
        await setConsignmentStatus(trx, l.consignment.id, 'vendido', {
          actor, event: 'vendido', notes: `Vendido por ${fmtArs(l.lineTotal)} (venta ${number}). Comisión del negocio ${fmtArs(l.commission)} · para el propietario ${fmtArs(l.owner)}.${l.authorization ? ` Precio bajo el mínimo autorizado: ${l.authorization}` : ''}`,
          extra: { sale_id: saleId, sale_price_cents: l.lineTotal, commission_cents: l.commission, owner_amount_cents: l.owner },
        });
      }
    }
    if (paidNow > 0) await trx('shop_payments').insert({ sale_id: saleId, amount_cents: paidNow, method: d.payment_method, reference: d.payment_reference || null, received_by_user_id: user.id, status: 'registrado', paid_at: soldAt, created_at: nowIso() });
    if (paidNow >= total) await markConsignmentsCollected(trx, saleId, actor);
    if (Number(d.inquiry_id)) await trx('inquiries').where({ id: Number(d.inquiry_id) }).update({ status: 'vendida', client_id: clientId, updated_at: nowIso() });
    await issueSaleReceipt(trx, saleId, actor);
    await audit(actor, 'tienda.venta', { entity: 'shop_sale', entityId: saleId, details: { number, total, items: lines.map((l) => l.p.code) } }, trx);
    return { id: saleId, number };
  });
  return { ...result, accessCode };
}

/** Venta cobrada en su totalidad: las consignaciones pasan a "Pendiente de liquidación". */
async function markConsignmentsCollected(trx, saleId, actor) {
  const cons = await trx('shop_sale_items').where({ sale_id: saleId }).whereNotNull('consignment_id').select('consignment_id');
  for (const { consignment_id: cid } of cons) {
    const c = await trx('consignments').where({ id: cid }).first();
    if (c.status === 'vendido') await setConsignmentStatus(trx, cid, 'pendiente_liquidacion', { actor, event: 'cobrado', notes: 'Venta cobrada en su totalidad. Pendiente de pago al propietario.' });
  }
}

async function loadSale(trx, id, user) {
  const s = await trx('shop_sales').where({ id }).first();
  if (!s) throw notFound('La venta no existe.');
  if (user && !canViewShopSale(user, s)) throw forbidden('Esta venta no es tuya.');
  return s;
}

const paySchema = z.object({ amount: z.string().trim().min(1, 'Indicá el importe.'), method: z.enum(Object.keys(PAYMENT_METHODS), { error: 'Indicá el medio de pago.' }), reference: optStr(120), notes: optStr(500), paid_at: optStr(20) });
async function addPayment(id, input, actor, user) {
  const d = parse(paySchema, input);
  const amount = money(d.amount, 'Importe');
  return db.transaction(async (trx) => {
    const s = await loadSale(trx, id, user);
    if (s.status !== 'confirmada') throw conflict('La venta está anulada.');
    const balance = Number(s.total_cents) - Number(s.paid_cents);
    if (balance <= 0) throw conflict('La venta ya está cobrada en su totalidad.');
    if (amount > balance) throw badRequest(`El importe supera el saldo pendiente (${fmtArs(balance)}).`);
    await trx('shop_payments').insert({ sale_id: s.id, amount_cents: amount, method: d.method, reference: d.reference || null, notes: d.notes || null, received_by_user_id: user.id, status: 'registrado', paid_at: localInputToIso(d.paid_at) || nowIso(), created_at: nowIso() });
    const paid = Number(s.paid_cents) + amount;
    await trx('shop_sales').where({ id: s.id }).update({ paid_cents: paid, payment_status: paymentStatus(paid, Number(s.total_cents)), updated_at: nowIso() });
    if (paid >= Number(s.total_cents)) await markConsignmentsCollected(trx, s.id, actor);
    await issueSaleReceipt(trx, s.id, actor);
    await audit(actor, 'tienda.pago', { entity: 'shop_sale', entityId: s.id, details: { amount, method: d.method } }, trx);
  });
}

async function voidPayment(id, paymentId, reason, actor) {
  if (String(reason || '').trim().length < 5) throw badRequest('Indicá el motivo de la anulación.');
  return db.transaction(async (trx) => {
    const s = await loadSale(trx, id);
    const pay = await trx('shop_payments').where({ id: paymentId, sale_id: s.id, status: 'registrado' }).first();
    if (!pay) throw notFound('Pago inexistente o ya anulado.');
    const settled = await trx('consignment_settlements').where({ sale_id: s.id }).first();
    if (settled) throw conflict('Hay consignaciones ya liquidadas al propietario por esta venta: no se pueden anular sus pagos.');
    await trx('shop_payments').where({ id: pay.id }).update({ status: 'anulado', void_reason: String(reason).trim().slice(0, 500) });
    const paid = Number(s.paid_cents) - Number(pay.amount_cents);
    await trx('shop_sales').where({ id: s.id }).update({ paid_cents: paid, payment_status: paymentStatus(paid, Number(s.total_cents)), updated_at: nowIso() });
    const cons = await trx('shop_sale_items').where({ sale_id: s.id }).whereNotNull('consignment_id').select('consignment_id');
    for (const { consignment_id: cid } of cons) {
      const c = await trx('consignments').where({ id: cid }).first();
      if (c.status === 'pendiente_liquidacion') await setConsignmentStatus(trx, cid, 'vendido', { actor, event: 'pago_anulado', notes: 'Se anuló un cobro: la venta vuelve a tener saldo pendiente.' });
    }
    await issueSaleReceipt(trx, s.id, actor);
    await audit(actor, 'tienda.pago_anular', { entity: 'shop_sale', entityId: s.id, details: { paymentId: pay.id, reason } }, trx);
  });
}

async function markDelivered(id, input, actor, user) {
  return db.transaction(async (trx) => {
    const s = await loadSale(trx, id, user);
    if (s.status !== 'confirmada') throw conflict('La venta está anulada.');
    if (s.delivery_status === 'entregado') throw conflict('La venta ya figura como entregada.');
    await trx('shop_sales').where({ id: s.id }).update({ delivery_status: 'entregado', delivered_at: nowIso(), delivery_notes: String(input.delivery_notes || '').trim().slice(0, 500) || s.delivery_notes, updated_at: nowIso() });
    await issueSaleReceipt(trx, s.id, actor);
    await audit(actor, 'tienda.entrega', { entity: 'shop_sale', entityId: s.id }, trx);
  });
}

/** Anulación (solo administración): repone stock y devuelve las consignaciones a publicadas. Exige anular antes los cobros. */
async function cancelSale(id, reason, actor) {
  if (String(reason || '').trim().length < 5) throw badRequest('Indicá el motivo de la anulación.');
  return db.transaction(async (trx) => {
    const s = await loadSale(trx, id);
    if (s.status === 'anulada') throw conflict('La venta ya está anulada.');
    if (Number(s.paid_cents) > 0) throw conflict('Primero anulá los cobros registrados (y reintegrá el dinero al comprador).');
    const items = await trx('shop_sale_items').where({ sale_id: s.id });
    for (const it of items) {
      const p = await trx('products').where({ id: it.product_id }).first();
      const stock = Number(p.stock_qty) + Number(it.quantity);
      const status = p.published_at ? 'publicado' : 'borrador';
      await trx('products').where({ id: p.id }).update({ stock_qty: stock, status, sold_at: null, updated_at: nowIso() });
      await movement(trx, p, { type: 'anulacion_venta', quantity: Number(it.quantity), refType: 'venta', refId: s.id, notes: `Anulación de ${s.number}`, userId: actor.userId });
      if (it.consignment_id) {
        await setConsignmentStatus(trx, it.consignment_id, 'publicado', { actor, event: 'venta_anulada', notes: `Se anuló la venta ${s.number}. El producto vuelve a estar disponible.`, extra: { sale_id: null, sale_price_cents: null, commission_cents: null, owner_amount_cents: null } });
        if (status !== 'publicado') await trx('products').where({ id: p.id }).update({ status: 'publicado', published_at: nowIso() });
      }
    }
    await trx('shop_sales').where({ id: s.id }).update({ status: 'anulada', cancel_reason: String(reason).trim().slice(0, 1000), cancelled_at: nowIso(), updated_at: nowIso() });
    await issueSaleReceipt(trx, s.id, actor);
    await audit(actor, 'tienda.venta_anular', { entity: 'shop_sale', entityId: s.id, details: { reason } }, trx);
  });
}

async function regenerateAccessCode(id, actor, user) {
  const s = await loadSale(db, id, user);
  const code = generateAccessCode();
  await db('shop_sales').where({ id: s.id }).update({ access_code_hash: await hashSecret(code), updated_at: nowIso() });
  await audit(actor, 'tienda.codigo_regenerado', { entity: 'shop_sale', entityId: s.id });
  return code;
}

async function verifyBuyerAccess(number, code) {
  const s = await db('shop_sales').where({ number: String(number || '').trim().toUpperCase() }).first();
  const ok = await verifySecret(normalizeAccessCode(code), s ? s.access_code_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
  return ok && s ? s : null;
}

async function getSale(id, user) {
  const s = await loadSale(db, id, user);
  const [client, seller, items, payments, docs] = await Promise.all([
    db('clients').where({ id: s.client_id }).first(), db('users').where({ id: s.seller_id }).first(),
    db('shop_sale_items').join('products', 'products.id', 'shop_sale_items.product_id').leftJoin('consignments', 'consignments.id', 'shop_sale_items.consignment_id').where('shop_sale_items.sale_id', id)
      .select('shop_sale_items.*', 'products.code', 'products.condition', 'products.serial_number', 'products.warranty', 'consignments.number as consignment_number', 'consignments.status as consignment_status'),
    db('shop_payments').leftJoin('users', 'users.id', 'shop_payments.received_by_user_id').where({ sale_id: id }).select('shop_payments.*', 'users.full_name as by_name').orderBy('shop_payments.id'),
    db('shop_documents').where({ entity_type: 'venta', entity_id: id }).orderBy('id', 'desc'),
  ]);
  return { s, client, seller, items, payments, docs };
}

async function list(user, f = {}) {
  const q = db('shop_sales').join('clients', 'clients.id', 'shop_sales.client_id').join('users', 'users.id', 'shop_sales.seller_id')
    .select('shop_sales.*', 'clients.first_name', 'clients.last_name', 'users.full_name as seller_name')
    .select(db.raw('(select count(*) from shop_sale_items where shop_sale_items.sale_id = shop_sales.id) as items_count'))
    .orderBy('shop_sales.id', 'desc').limit(500);
  if (user.role === 'comercial') q.where('shop_sales.seller_id', user.id);
  if (f.pago) q.where('shop_sales.payment_status', f.pago);
  if (f.entrega) q.where('shop_sales.delivery_status', f.entrega);
  if (f.q) { const like = `%${String(f.q).toLowerCase()}%`; q.where((w) => w.whereRaw('lower(shop_sales.number) like ?', [like]).orWhereRaw('lower(clients.last_name) like ?', [like]).orWhereRaw('lower(clients.first_name) like ?', [like])); }
  return q;
}

module.exports = { createSale, addPayment, voidPayment, markDelivered, cancelSale, regenerateAccessCode, verifyBuyerAccess, getSale, list, paymentStatus };
