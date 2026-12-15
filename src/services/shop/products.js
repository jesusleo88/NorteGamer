'use strict';
/**
 * Productos e inventario: alta, edición, fotos, pruebas, stock, compras, publicación y reservas.
 */
const { db, productCode, money, movement, parseSpecs, persistPhotos, termsComplete, productSlug } = require('./core');
const { setConsignmentStatus } = require('./events');
const storage = require('../../lib/storage');
const { prepareFiles } = require('../files');
const { parse, z, reqStr, optStr, checkbox, docNumber } = require('../../lib/validation');
const { nowIso, localInputToIso } = require('../../lib/format');
const { badRequest, conflict, notFound } = require('../../lib/errors');
const { audit } = require('../../lib/audit');
const { SHOP_CATEGORIES, PRODUCT_CONDITIONS, PRODUCT_ORIGINS, TEST_RESULTS, PUBLIC_STATUSES, PRODUCT_KINDS } = require('../../lib/catalog');

const SELLABLE = ['publicado', 'reservado', 'borrador'];

const dateOnly = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? new Date(`${v}T12:00:00-03:00`).toISOString() : null);

const productSchema = z.object({
  kind: z.enum(Object.keys(PRODUCT_KINDS), { error: 'Seleccioná el tipo de producto.' }).default('componente'),
  category: z.enum(Object.keys(SHOP_CATEGORIES), { error: 'Seleccioná la categoría.' }),
  title: reqStr(3, 160, 'Ingresá el nombre de la publicación'),
  brand: optStr(80), model: optStr(120), serial_number: optStr(120),
  condition: z.enum(Object.keys(PRODUCT_CONDITIONS), { error: 'Indicá si es nuevo, usado o reacondicionado.' }),
  usage_time: optStr(120), description: optStr(4000), internal_notes: optStr(4000),
  warranty: optStr(200), sale_conditions: optStr(2000), location: optStr(120),
  received_at: optStr(10), featured: checkbox,
});

function productFields(d) {
  return {
    kind: d.kind, category: d.category, title: d.title, brand: d.brand || null, model: d.model || null, serial_number: d.serial_number || null,
    condition: d.condition, usage_time: d.usage_time || null, description: d.description || null, internal_notes: d.internal_notes || null,
    warranty: d.warranty || null, sale_conditions: d.sale_conditions || null, location: d.location || null, featured: d.featured,
  };
}

/** Alta de un producto propio (compra para reventa, compra de usado o reacondicionado por el taller). */
async function createProduct(input, files, actor, { isDemo = false } = {}) {
  const d = parse(productSchema, input);
  const origin = String(input.origin || '');
  if (!PRODUCT_ORIGINS[origin] || ['consignacion', 'armado'].includes(origin)) throw badRequest('Indicá la procedencia (las consignaciones y las PC armadas se cargan desde su propio módulo).');
  const isUnique = input.is_unique === 'on' || input.is_unique === '1' || d.condition !== 'nuevo';
  const qty = isUnique ? 1 : Number.parseInt(input.stock_qty, 10);
  if (!Number.isInteger(qty) || qty < 0 || qty > 9999) throw badRequest('Stock inicial inválido.');
  const cost = money(input.cost, 'Costo de adquisición', { allowZero: true });
  const price = money(input.price, 'Precio de venta', { optional: true });
  const specs = parseSpecs(input.specs);
  const prepared = await prepareFiles(files, { allowDocs: false });
  const supplier = String(input.supplier || '').trim().slice(0, 160);

  return db.transaction(async (trx) => {
    const code = await productCode(trx, d.category);
    const id = await db.insertId('products', {
      ...productFields(d), code, ownership: 'propio', origin, is_unique: isUnique, stock_qty: qty, cost_cents: cost, price_cents: price,
      specs_json: JSON.stringify(specs), received_at: dateOnly(d.received_at) || nowIso(), status: 'borrador', is_demo: isDemo,
      created_by_user_id: actor.userId, created_at: nowIso(), updated_at: nowIso(),
    }, trx);
    let purchaseId = null;
    if (supplier && qty > 0) {
      purchaseId = await db.insertId('purchases', {
        product_id: id, supplier, supplier_doc: String(input.supplier_doc || '').replace(/\D/g, '').slice(0, 20) || null, quantity: qty, unit_cost_cents: cost,
        total_cents: cost * qty, invoice_ref: String(input.invoice_ref || '').slice(0, 80) || null, purchased_at: dateOnly(d.received_at) || nowIso(), user_id: actor.userId, created_at: nowIso(),
      }, trx);
    }
    await movement(trx, { id }, { type: purchaseId ? 'compra' : 'ingreso', quantity: qty, unitCost: cost, refType: purchaseId ? 'compra' : null, refId: purchaseId, notes: PRODUCT_ORIGINS[origin].label, userId: actor.userId });
    await persistPhotos(trx, id, prepared, actor.userId);
    await audit(actor, 'producto.crear', { entity: 'product', entityId: id, details: { code, origin, qty } }, trx);
    return { id, code };
  });
}

async function getProductRow(id, trx = db) {
  const p = await trx('products').where({ id }).first();
  if (!p) throw notFound('El producto no existe.');
  return p;
}

/** Edición de datos de la publicación. El precio de un producto en consignación nunca puede quedar por debajo del acordado. */
async function updateProduct(id, input, actor) {
  const p = await getProductRow(id);
  if (['vendido', 'devuelto', 'en_armado'].includes(p.status)) throw conflict('Este producto ya no se puede editar.');
  const d = parse(productSchema, { ...input, kind: input.kind || p.kind });
  const price = money(input.price, 'Precio de venta', { optional: true });
  const cost = p.ownership === 'propio' && input.cost !== undefined ? money(input.cost, 'Costo de adquisición', { allowZero: true }) : p.cost_cents;
  if (p.ownership === 'consignacion' && d.category !== p.category) throw badRequest('No se puede cambiar la categoría de una consignación.');
  await db.transaction(async (trx) => {
    if (p.ownership === 'consignacion') {
      const c = await trx('consignments').where({ product_id: p.id }).first();
      if (price !== null && c.agreed_price_cents && price < Number(c.agreed_price_cents)) throw badRequest('El precio de publicación no puede ser menor que el precio mínimo acordado con el propietario.');
      if (price !== null) await trx('consignments').where({ id: c.id }).update({ list_price_cents: price, updated_at: nowIso() });
    }
    if (p.status !== 'borrador' && price === null) throw badRequest('Un producto publicado debe tener precio.');
    await trx('products').where({ id: p.id }).update({ ...productFields(d), category: p.kind === 'pc_armada' ? p.category : d.category, price_cents: price, cost_cents: cost, specs_json: JSON.stringify(parseSpecs(input.specs)), received_at: dateOnly(d.received_at) || p.received_at, updated_at: nowIso() });
    await audit(actor, 'producto.editar', { entity: 'product', entityId: p.id, details: Number(p.price_cents) !== price ? { price_from: p.price_cents, price_to: price } : null }, trx);
  });
}

async function addPhotos(id, files, actor) {
  const p = await getProductRow(id);
  const prepared = await prepareFiles(files, { allowDocs: false });
  if (!prepared.length) throw badRequest('Seleccioná al menos una foto.');
  await db.transaction(async (trx) => {
    await persistPhotos(trx, p.id, prepared, actor.userId);
    await audit(actor, 'producto.fotos', { entity: 'product', entityId: p.id, details: { count: prepared.length } }, trx);
  });
}
async function deletePhoto(id, photoId, actor) {
  const ph = await db('product_photos').where({ id: photoId, product_id: id }).first();
  if (!ph) throw notFound('Foto inexistente.');
  const p = await getProductRow(id);
  const count = await db('product_photos').where({ product_id: id }).count({ c: '*' }).first();
  if (PUBLIC_STATUSES.includes(p.status) && Number(count.c) <= 1) throw conflict('Un producto publicado debe conservar al menos una foto.');
  await db('product_photos').where({ id: ph.id }).del();
  await storage.remove(ph.storage_key); if (ph.thumb_key) await storage.remove(ph.thumb_key);
  await audit(actor, 'producto.foto_eliminar', { entity: 'product', entityId: id });
}
async function setCover(id, photoId, actor) {
  const ph = await db('product_photos').where({ id: photoId, product_id: id }).first();
  if (!ph) throw notFound('Foto inexistente.');
  const min = await db('product_photos').where({ product_id: id }).min({ m: 'position' }).first();
  await db('product_photos').where({ id: ph.id }).update({ position: Number(min.m || 0) - 1 });
  await audit(actor, 'producto.foto_portada', { entity: 'product', entityId: id });
}

const testSchema = z.object({ test_name: reqStr(3, 160, 'Indicá qué prueba se realizó'), result: z.enum(Object.keys(TEST_RESULTS), { error: 'Indicá el resultado.' }), details: optStr(2000), performed_at: optStr(20) });
/** Prueba realizada: queda registrada con responsable, fecha y hora. Es la única fuente para mostrar "probado". */
async function addTest(id, input, actor) {
  const p = await getProductRow(id);
  const d = parse(testSchema, input);
  const tid = await db.insertId('product_tests', { product_id: p.id, test_name: d.test_name, result: d.result, details: d.details || null, performed_by_user_id: actor.userId, performed_at: localInputToIso(d.performed_at) || nowIso(), created_at: nowIso() });
  await audit(actor, 'producto.prueba', { entity: 'product', entityId: p.id, details: { test: d.test_name, result: d.result } });
  return tid;
}

/** Ajuste manual de stock (conteo, rotura, extravío). Siempre con motivo. */
async function adjustStock(id, input, actor) {
  const p = await getProductRow(id);
  const qty = Number.parseInt(input.new_qty, 10);
  const reason = String(input.reason || '').trim();
  if (!Number.isInteger(qty) || qty < 0 || qty > 9999) throw badRequest('Cantidad inválida.');
  if (reason.length < 3) throw badRequest('Indicá el motivo del ajuste.');
  if (p.ownership === 'consignacion') throw conflict('El stock de una consignación no se ajusta: usá "Retiro por el propietario".');
  if (p.is_unique && qty > 1) throw badRequest('Es una unidad única: el stock solo puede ser 0 o 1.');
  if (['vendido', 'en_armado'].includes(p.status)) throw conflict('El producto ya fue vendido o usado en una PC armada.');
  if (qty === Number(p.stock_qty)) throw badRequest('El stock ya tiene ese valor.');
  await db.transaction(async (trx) => {
    let status = p.status;
    if (qty === 0 && ['publicado', 'reservado'].includes(p.status)) status = 'agotado';
    if (qty > 0 && p.status === 'agotado') status = 'publicado';
    await trx('products').where({ id: p.id }).update({ stock_qty: qty, status, updated_at: nowIso() });
    await movement(trx, p, { type: 'ajuste', quantity: qty - Number(p.stock_qty), notes: reason, userId: actor.userId });
    await audit(actor, 'inventario.ajuste', { entity: 'product', entityId: p.id, details: { from: p.stock_qty, to: qty, reason } }, trx);
  });
}

const purchaseSchema = z.object({ supplier: reqStr(2, 160, 'Indicá el proveedor'), supplier_doc: docNumber(false), quantity: z.preprocess(Number, z.number().int().min(1, 'Cantidad inválida.').max(9999)), unit_cost: reqStr(1, 30, 'Indicá el costo unitario'), invoice_ref: optStr(80), purchased_at: optStr(10), notes: optStr(1000) });
/** Compra de reposición (productos con stock, no unidades únicas). Actualiza el costo promedio ponderado. */
async function registerPurchase(id, input, actor) {
  const p = await getProductRow(id);
  if (p.ownership !== 'propio') throw conflict('Las consignaciones no se compran.');
  if (p.is_unique) throw conflict('Es una unidad única: la compra se registra al cargarla. Para otra unidad, cargá un producto nuevo.');
  if (['inactivo', 'vendido'].includes(p.status)) throw conflict('Reactivá el producto antes de registrar una compra.');
  const d = parse(purchaseSchema, input);
  const unit = money(d.unit_cost, 'Costo unitario', { allowZero: true });
  return db.transaction(async (trx) => {
    const purchaseId = await db.insertId('purchases', { product_id: p.id, supplier: d.supplier, supplier_doc: d.supplier_doc || null, quantity: d.quantity, unit_cost_cents: unit, total_cents: unit * d.quantity, invoice_ref: d.invoice_ref || null, notes: d.notes || null, purchased_at: dateOnly(d.purchased_at) || nowIso(), user_id: actor.userId, created_at: nowIso() }, trx);
    const stock = Number(p.stock_qty);
    const avg = stock > 0 && p.cost_cents !== null ? Math.round((Number(p.cost_cents) * stock + unit * d.quantity) / (stock + d.quantity)) : unit;
    await trx('products').where({ id: p.id }).update({ stock_qty: stock + d.quantity, cost_cents: avg, status: p.status === 'agotado' ? 'publicado' : p.status, updated_at: nowIso() });
    await movement(trx, p, { type: 'compra', quantity: d.quantity, unitCost: unit, refType: 'compra', refId: purchaseId, notes: `Proveedor: ${d.supplier}`, userId: actor.userId });
    await audit(actor, 'inventario.compra', { entity: 'product', entityId: p.id, details: { purchaseId, qty: d.quantity, unit } }, trx);
    return purchaseId;
  });
}

/** Qué falta para poder publicar. Lista vacía = se puede publicar. */
async function publishBlockers(p, trx = db) {
  const out = [];
  if (!p.price_cents || Number(p.price_cents) <= 0) out.push('Cargá el precio de venta.');
  if (!p.warranty) out.push('Indicá la garantía ofrecida (si no tiene, escribí "Sin garantía").');
  if (Number(p.stock_qty) <= 0) out.push('No hay stock disponible.');
  const photos = await trx('product_photos').where({ product_id: p.id }).count({ c: '*' }).first();
  if (!Number(photos.c)) out.push('Subí al menos una fotografía real del producto.');
  if (p.ownership === 'consignacion') {
    const c = await trx('consignments').where({ product_id: p.id }).first();
    if (!termsComplete(c)) out.push('Registrá las condiciones acordadas con el propietario (precio acordado, precio de publicación, comisión y fecha límite).');
    else if (!['aprobado', 'publicado'].includes(c.status)) out.push('La consignación debe estar "Aprobada para publicar".');
  }
  if (!['borrador', 'agotado'].includes(p.status)) out.push('El producto no está en un estado publicable.');
  return out;
}

async function publish(id, actor) {
  return db.transaction(async (trx) => {
    const p = await getProductRow(id, trx);
    const blockers = await publishBlockers(p, trx);
    if (blockers.length) throw conflict(`No se puede publicar: ${blockers.join(' ')}`);
    await trx('products').where({ id: p.id }).update({ status: 'publicado', published_at: p.published_at || nowIso(), updated_at: nowIso() });
    if (p.ownership === 'consignacion') {
      const c = await trx('consignments').where({ product_id: p.id }).first();
      await setConsignmentStatus(trx, c.id, 'publicado', { actor, event: 'publicado', notes: 'Publicado en la tienda.' });
    }
    await audit(actor, 'producto.publicar', { entity: 'product', entityId: p.id }, trx);
  });
}

async function unpublish(id, actor) {
  return db.transaction(async (trx) => {
    const p = await getProductRow(id, trx);
    if (p.status !== 'publicado') throw conflict('Solo se puede pausar un producto publicado y no reservado.');
    await trx('products').where({ id: p.id }).update({ status: 'borrador', updated_at: nowIso() });
    if (p.ownership === 'consignacion') {
      const c = await trx('consignments').where({ product_id: p.id }).first();
      await setConsignmentStatus(trx, c.id, 'aprobado', { actor, event: 'despublicado', notes: 'Publicación pausada.' });
    }
    await audit(actor, 'producto.despublicar', { entity: 'product', entityId: p.id }, trx);
  });
}

/** Desactivar = sacar de la tienda sin borrar historia. Borrar solo es posible si nunca tuvo operaciones. */
async function deactivate(id, actor) {
  const p = await getProductRow(id);
  if (p.ownership === 'consignacion') throw conflict('Una consignación se cierra con "Retiro por el propietario".');
  if (!['borrador', 'publicado', 'agotado'].includes(p.status)) throw conflict('No se puede desactivar en el estado actual.');
  await db('products').where({ id: p.id }).update({ status: 'inactivo', updated_at: nowIso() });
  await audit(actor, 'producto.desactivar', { entity: 'product', entityId: p.id });
}
async function reactivate(id, actor) {
  const p = await getProductRow(id);
  if (p.status !== 'inactivo') throw conflict('El producto no está desactivado.');
  await db('products').where({ id: p.id }).update({ status: Number(p.stock_qty) > 0 ? 'borrador' : 'agotado', updated_at: nowIso() });
  await audit(actor, 'producto.reactivar', { entity: 'product', entityId: p.id });
}
async function remove(id, actor) {
  const p = await getProductRow(id);
  const used = await Promise.all([
    db('shop_sale_items').where({ product_id: id }).first(), db('consignments').where({ product_id: id }).first(),
    db('pc_build_parts').where({ source_product_id: id }).first(), db('pc_builds').where({ product_id: id }).first(), db('purchases').where({ product_id: id }).first(),
  ]);
  if (used.some(Boolean) || p.status !== 'borrador') throw conflict('El producto tiene operaciones registradas: desactivalo en lugar de eliminarlo.');
  const photos = await db('product_photos').where({ product_id: id });
  await db.transaction(async (trx) => {
    await trx('inventory_movements').where({ product_id: id }).del();
    await trx('inquiries').where({ product_id: id }).update({ product_id: null });
    await trx('products').where({ id }).del();
    await audit(actor, 'producto.eliminar', { entity: 'product', entityId: id, details: { code: p.code, title: p.title } }, trx);
  });
  for (const ph of photos) { await storage.remove(ph.storage_key); if (ph.thumb_key) await storage.remove(ph.thumb_key); }
}

const reserveSchema = z.object({ reserved_for: reqStr(3, 160, 'Indicá para quién es la reserva'), reserved_until: optStr(20) });
async function reserve(id, input, actor) {
  const d = parse(reserveSchema, input);
  return db.transaction(async (trx) => {
    const p = await getProductRow(id, trx);
    if (p.status !== 'publicado' || !p.is_unique) throw conflict('Solo se reservan unidades únicas publicadas.');
    await trx('products').where({ id: p.id }).update({ status: 'reservado', reserved_for: d.reserved_for, reserved_until: localInputToIso(d.reserved_until), reserved_by_user_id: actor.userId, updated_at: nowIso() });
    if (p.ownership === 'consignacion') {
      const c = await trx('consignments').where({ product_id: p.id }).first();
      await setConsignmentStatus(trx, c.id, 'reservado', { actor, event: 'reservado', notes: 'Un comprador reservó el producto.' });
    }
    await audit(actor, 'producto.reservar', { entity: 'product', entityId: p.id, details: { for: d.reserved_for } }, trx);
  });
}
async function releaseReservation(id, actor) {
  return db.transaction(async (trx) => {
    const p = await getProductRow(id, trx);
    if (p.status !== 'reservado') throw conflict('El producto no está reservado.');
    await trx('products').where({ id: p.id }).update({ status: 'publicado', reserved_for: null, reserved_until: null, reserved_by_user_id: null, updated_at: nowIso() });
    if (p.ownership === 'consignacion') {
      const c = await trx('consignments').where({ product_id: p.id }).first();
      await setConsignmentStatus(trx, c.id, 'publicado', { actor, event: 'reserva_liberada', notes: 'Reserva liberada; vuelve a estar disponible.' });
    }
    await audit(actor, 'producto.liberar_reserva', { entity: 'product', entityId: p.id }, trx);
  });
}

/** Ficha completa para el panel. */
async function getProduct(id) {
  const p = await getProductRow(id);
  const [photos, tests, movements, purchases, consignment, build, sales, inquiries] = await Promise.all([
    db('product_photos').where({ product_id: id }).orderBy('position').orderBy('id'),
    db('product_tests').leftJoin('users', 'users.id', 'product_tests.performed_by_user_id').where({ product_id: id }).select('product_tests.*', 'users.full_name as by_name').orderBy('product_tests.performed_at', 'desc'),
    db('inventory_movements').leftJoin('users', 'users.id', 'inventory_movements.user_id').where({ product_id: id }).select('inventory_movements.*', 'users.full_name as by_name').orderBy('inventory_movements.id', 'desc'),
    db('purchases').where({ product_id: id }).orderBy('id', 'desc'),
    db('consignments').where({ product_id: id }).first(),
    db('pc_builds').where({ product_id: id }).first(),
    db('shop_sale_items').join('shop_sales', 'shop_sales.id', 'shop_sale_items.sale_id').where('shop_sale_items.product_id', id).select('shop_sale_items.*', 'shop_sales.number', 'shop_sales.status as sale_status', 'shop_sales.sold_at', 'shop_sales.seller_id').orderBy('shop_sales.id', 'desc'),
    db('inquiries').where({ product_id: id }).orderBy('id', 'desc').limit(20),
  ]);
  const usedIn = await db('pc_build_parts').join('pc_builds', 'pc_builds.id', 'pc_build_parts.build_id').join('products', 'products.id', 'pc_builds.product_id').where('pc_build_parts.source_product_id', id).select('products.id', 'products.code', 'products.title').first();
  return { p: { ...p, specs: JSON.parse(p.specs_json || '[]'), slug: productSlug(p) }, photos, tests, movements, purchases, consignment, build, sales, inquiries, usedIn, blockers: await publishBlockers(p) };
}

/** Listado interno con filtros. */
async function listInternal(f = {}) {
  const q = db('products').leftJoin('consignments', 'consignments.product_id', 'products.id')
    .select('products.*', 'consignments.number as consignment_number', 'consignments.status as consignment_status')
    .select(db.raw('(select thumb_key from product_photos where product_photos.product_id = products.id order by position, id limit 1) as thumb'))
    .select(db.raw('(select id from product_photos where product_photos.product_id = products.id order by position, id limit 1) as photo_id'))
    .orderBy('products.id', 'desc').limit(500);
  if (f.categoria && SHOP_CATEGORIES[f.categoria]) q.where('products.category', f.categoria);
  if (f.estado) q.where('products.status', f.estado);
  else if (f.vista !== 'todos') q.whereNotIn('products.status', ['vendido', 'devuelto', 'en_armado', 'inactivo']);
  if (f.propiedad === 'propio' || f.propiedad === 'consignacion') q.where('products.ownership', f.propiedad);
  if (f.q) {
    const like = `%${String(f.q).toLowerCase()}%`;
    q.where((w) => w.whereRaw('lower(products.title) like ?', [like]).orWhereRaw('lower(products.code) like ?', [like]).orWhereRaw('lower(products.brand) like ?', [like]).orWhereRaw('lower(products.model) like ?', [like]).orWhereRaw('lower(products.serial_number) like ?', [like]));
  }
  return q;
}

module.exports = {
  SELLABLE, productSchema, createProduct, updateProduct, addPhotos, deletePhoto, setCover, addTest, adjustStock, registerPurchase,
  publishBlockers, publish, unpublish, deactivate, reactivate, remove, reserve, releaseReservation, getProduct, getProductRow, listInternal, dateOnly,
};
