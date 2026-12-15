'use strict';
/** Panel de tienda: inventario, productos, consignaciones, PC armadas, ventas, consultas y reportes. */
const router = require('express').Router();
const db = require('../db/knex');
const { ah } = require('../lib/http');
const { requireStaff } = require('../middleware/auth');
const { uploadFiles } = require('../middleware/upload');
const { can } = require('../lib/access');
const { forbidden, notFound } = require('../lib/errors');
const { actorFromReq } = require('../lib/audit');
const products = require('../services/shop/products');
const consignments = require('../services/shop/consignments');
const sales = require('../services/shop/sales');
const builds = require('../services/shop/builds');
const inquiries = require('../services/shop/inquiries');
const reports = require('../services/shop/reports');
const { getShopDoc } = require('../services/shop/documents');
const { renderShopDocument } = require('../lib/shopPdf');
const clientsSvc = require('../services/clients');

router.use(requireStaff('admin', 'comercial', 'tecnico'));
const perm = (p) => (req, res, next) => (can(req.user, p) ? next() : next(forbidden()));
const ok = (req, res, msg, to) => { req.flash('success', msg); res.redirect(303, to); };
const actor = actorFromReq;
const pid = (req) => Number(req.params.id);

// ── Inventario y productos ────────────────────────────────
router.get('/', perm('shop.view'), ah(async (req, res) => {
  const f = { q: req.query.q || '', categoria: req.query.categoria || '', estado: req.query.estado || '', propiedad: req.query.propiedad || '', vista: req.query.vista || '' };
  const list = await products.listInternal(f);
  const totals = await db('products').whereIn('status', ['borrador', 'publicado', 'reservado']).select('ownership').sum({ units: 'stock_qty' }).count({ c: '*' }).groupBy('ownership');
  res.render('inventory/index', { title: 'Inventario', list, f, totals });
}));

router.get('/productos/nuevo', perm('product.manage'), (req, res) => res.render('inventory/product-form', { title: 'Nuevo producto', p: null }));
router.post('/productos', perm('product.manage'), ...uploadFiles('files', 10), ah(async (req, res) => {
  const r = await products.createProduct(req.body, req.files, actor(req));
  ok(req, res, `Producto ${r.code} cargado. Revisá los datos y publicalo cuando esté listo.`, `/inventario/productos/${r.id}`);
}));

router.get('/productos/:id', perm('shop.view'), ah(async (req, res) => {
  const data = await products.getProduct(pid(req));
  const build = data.build ? await builds.getBuild(data.p.id) : null;
  const sellableParts = build && data.p.status === 'borrador' ? await partCandidates() : [];
  res.render('inventory/product', { title: `${data.p.code} · ${data.p.title}`, ...data, buildData: build, sellableParts });
}));
router.get('/productos/:id/editar', perm('product.manage'), ah(async (req, res) => {
  const data = await products.getProduct(pid(req));
  res.render('inventory/product-form', { title: `Editar ${data.p.code}`, p: data.p });
}));
router.post('/productos/:id', perm('product.manage'), ah(async (req, res) => { await products.updateProduct(pid(req), req.body, actor(req)); ok(req, res, 'Producto actualizado.', `/inventario/productos/${pid(req)}`); }));
router.post('/productos/:id/fotos', perm('product.manage'), ...uploadFiles('files', 10), ah(async (req, res) => { await products.addPhotos(pid(req), req.files, actor(req)); ok(req, res, 'Fotos agregadas.', `/inventario/productos/${pid(req)}#fotos`); }));
router.post('/productos/:id/fotos/:fid/eliminar', perm('product.manage'), ah(async (req, res) => { await products.deletePhoto(pid(req), Number(req.params.fid), actor(req)); ok(req, res, 'Foto eliminada.', `/inventario/productos/${pid(req)}#fotos`); }));
router.post('/productos/:id/fotos/:fid/portada', perm('product.manage'), ah(async (req, res) => { await products.setCover(pid(req), Number(req.params.fid), actor(req)); ok(req, res, 'Foto principal actualizada.', `/inventario/productos/${pid(req)}#fotos`); }));
router.post('/productos/:id/pruebas', perm('product.test'), ah(async (req, res) => { await products.addTest(pid(req), req.body, actor(req)); ok(req, res, 'Prueba registrada.', `/inventario/productos/${pid(req)}#pruebas`); }));
router.post('/productos/:id/stock', perm('product.manage'), ah(async (req, res) => { await products.adjustStock(pid(req), req.body, actor(req)); ok(req, res, 'Stock ajustado.', `/inventario/productos/${pid(req)}#stock`); }));
router.post('/productos/:id/compras', perm('purchase.manage'), ah(async (req, res) => { await products.registerPurchase(pid(req), req.body, actor(req)); ok(req, res, 'Compra registrada y stock actualizado.', `/inventario/productos/${pid(req)}#stock`); }));
router.post('/productos/:id/publicar', perm('product.manage'), ah(async (req, res) => { await products.publish(pid(req), actor(req)); ok(req, res, 'Publicado en la tienda.', `/inventario/productos/${pid(req)}`); }));
router.post('/productos/:id/pausar', perm('product.manage'), ah(async (req, res) => { await products.unpublish(pid(req), actor(req)); ok(req, res, 'Publicación pausada (ya no se ve en la tienda).', `/inventario/productos/${pid(req)}`); }));
router.post('/productos/:id/desactivar', perm('product.manage'), ah(async (req, res) => { await products.deactivate(pid(req), actor(req)); ok(req, res, 'Producto desactivado.', `/inventario/productos/${pid(req)}`); }));
router.post('/productos/:id/reactivar', perm('product.manage'), ah(async (req, res) => { await products.reactivate(pid(req), actor(req)); ok(req, res, 'Producto reactivado (sin publicar).', `/inventario/productos/${pid(req)}`); }));
router.post('/productos/:id/eliminar', perm('product.manage'), ah(async (req, res) => { await products.remove(pid(req), actor(req)); ok(req, res, 'Producto eliminado.', '/inventario'); }));
router.post('/productos/:id/reservar', perm('shopsale.create'), ah(async (req, res) => { await products.reserve(pid(req), req.body, actor(req)); ok(req, res, 'Producto reservado.', `/inventario/productos/${pid(req)}`); }));
router.post('/productos/:id/liberar', perm('shopsale.create'), ah(async (req, res) => { await products.releaseReservation(pid(req), actor(req)); ok(req, res, 'Reserva liberada.', `/inventario/productos/${pid(req)}`); }));

router.get('/movimientos', perm('product.manage'), ah(async (req, res) => {
  const q = db('inventory_movements').join('products', 'products.id', 'inventory_movements.product_id').leftJoin('users', 'users.id', 'inventory_movements.user_id')
    .select('inventory_movements.*', 'products.code', 'products.title', 'users.full_name as by_name').orderBy('inventory_movements.id', 'desc').limit(500);
  if (req.query.tipo) q.where('inventory_movements.type', req.query.tipo);
  res.render('inventory/movements', { title: 'Movimientos de inventario', list: await q, tipo: req.query.tipo || '' });
}));
router.get('/compras', perm('purchase.manage'), ah(async (req, res) => {
  const list = await db('purchases').join('products', 'products.id', 'purchases.product_id').leftJoin('users', 'users.id', 'purchases.user_id')
    .select('purchases.*', 'products.code', 'products.title', 'products.is_unique', 'users.full_name as by_name').orderBy('purchases.purchased_at', 'desc').limit(500);
  const restock = await db('products').where({ ownership: 'propio', is_unique: false }).whereNotIn('status', ['inactivo']).select('id', 'code', 'title', 'stock_qty').orderBy('title');
  res.render('inventory/purchases', { title: 'Compras', list, restock });
}));
router.post('/compras', perm('purchase.manage'), ah(async (req, res) => {
  const id = Number(req.body.product_id);
  if (!id) { req.flash('error', 'Elegí el producto que repusiste. Si es un producto nuevo, cargalo desde "Nuevo producto".'); return res.redirect(303, '/inventario/compras'); }
  await products.registerPurchase(id, req.body, actor(req));
  ok(req, res, 'Compra registrada y stock actualizado.', '/inventario/compras');
}));

// ── PC armadas ─────────────────────────────────────────────
async function partCandidates() {
  return db('products').where({ ownership: 'propio' }).whereNot('kind', 'pc_armada').whereIn('status', ['borrador', 'publicado', 'agotado']).where('stock_qty', '>', 0)
    .select('id', 'code', 'title', 'brand', 'model', 'category', 'cost_cents', 'stock_qty', 'is_unique').orderBy('category').orderBy('title');
}
router.get('/pc-armadas/nueva', perm('build.manage'), ah(async (req, res) => res.render('inventory/build-form', { title: 'Nueva PC armada', candidates: await partCandidates() })));
router.post('/pc-armadas', perm('build.manage'), ...uploadFiles('files', 10), ah(async (req, res) => {
  const r = await builds.createBuild(req.body, req.files, actor(req));
  ok(req, res, `PC armada ${r.code} cargada. Revisá costos y margen, y publicala cuando esté lista.`, `/inventario/productos/${r.id}`);
}));
router.post('/productos/:id/armado/componentes', perm('build.manage'), ah(async (req, res) => { await builds.addPart(pid(req), req.body, actor(req)); ok(req, res, 'Componente agregado.', `/inventario/productos/${pid(req)}#armado`); }));
router.post('/productos/:id/armado/componentes/:partId/quitar', perm('build.manage'), ah(async (req, res) => { await builds.removePart(pid(req), Number(req.params.partId), actor(req)); ok(req, res, 'Componente quitado (si era del inventario, volvió al stock).', `/inventario/productos/${pid(req)}#armado`); }));
router.post('/productos/:id/armado/costos', perm('build.manage'), ah(async (req, res) => { await builds.updateCosts(pid(req), req.body, actor(req)); ok(req, res, 'Costos actualizados.', `/inventario/productos/${pid(req)}#armado`); }));

// ── Consignaciones ─────────────────────────────────────────
router.get('/consignaciones', perm('consignment.manage'), ah(async (req, res) => {
  const f = { q: req.query.q || '', estado: req.query.estado || '', vista: req.query.vista || '' };
  res.render('inventory/consignments', { title: 'Consignaciones', list: await consignments.list(f), f });
}));
router.get('/consignaciones/nueva', perm('consignment.manage'), ah(async (req, res) => {
  const owners = await db('clients').select('id', 'first_name', 'last_name', 'doc_number', 'phone').orderBy('last_name').limit(1000);
  res.render('inventory/consignment-form', { title: 'Recibir producto en consignación', owners });
}));
router.post('/consignaciones', perm('consignment.manage'), ...uploadFiles('files', 10), ah(async (req, res) => {
  const r = await consignments.receive(req.body, req.files, actor(req));
  req.session.flash = [{ type: 'code', msg: `Consignación ${r.number} registrada (producto ${r.code}). Código de acceso del propietario: ${r.accessCode}. Entregáselo junto con el comprobante: con el número y el código puede seguir el estado en /seguimiento. No se volverá a mostrar.` }];
  res.redirect(303, `/inventario/consignaciones/${r.id}`);
}));
router.get('/consignaciones/:id', perm('consignment.manage'), ah(async (req, res) => {
  const data = await consignments.getConsignment(pid(req));
  res.render('inventory/consignment', { title: `Consignación ${data.c.number}`, ...data });
}));
router.post('/consignaciones/:id/condiciones', perm('consignment.manage'), ah(async (req, res) => { await consignments.setTerms(pid(req), req.body, actor(req)); ok(req, res, 'Condiciones registradas. Se emitió una nueva versión del comprobante de recepción.', `/inventario/consignaciones/${pid(req)}`); }));
router.post('/consignaciones/:id/estado', perm('consignment.manage'), ah(async (req, res) => { await consignments.transition(pid(req), String(req.body.to || ''), actor(req), req.body.notes); ok(req, res, 'Estado actualizado.', `/inventario/consignaciones/${pid(req)}`); }));
router.post('/consignaciones/:id/retiro', perm('consignment.manage'), ah(async (req, res) => { await consignments.withdraw(pid(req), req.body, actor(req)); ok(req, res, 'Retiro registrado. El producto salió del inventario.', `/inventario/consignaciones/${pid(req)}`); }));
router.post('/consignaciones/:id/liquidar', perm('consignment.manage'), ah(async (req, res) => { const r = await consignments.settle(pid(req), req.body, actor(req)); ok(req, res, `Liquidación ${r.number} registrada. Descargá el comprobante para el propietario.`, `/inventario/consignaciones/${pid(req)}`); }));
router.post('/consignaciones/:id/codigo', perm('consignment.manage'), ah(async (req, res) => {
  const code = await consignments.regenerateAccessCode(pid(req), actor(req));
  req.session.flash = [{ type: 'code', msg: `Nuevo código de acceso del propietario: ${code}. El código anterior dejó de funcionar.` }];
  res.redirect(303, `/inventario/consignaciones/${pid(req)}`);
}));
router.get('/consignaciones/:id/documentos/:docId.pdf', perm('consignment.manage'), ah(async (req, res) => {
  const d = await getShopDoc('consignacion', pid(req), Number(req.params.docId));
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${d.code}.pdf"`).send(await renderShopDocument(d));
}));

// ── Ventas ─────────────────────────────────────────────────
router.get('/ventas', perm('shopsale.create'), ah(async (req, res) => {
  const f = { q: req.query.q || '', pago: req.query.pago || '', entrega: req.query.entrega || '' };
  res.render('inventory/sales', { title: req.user.role === 'comercial' ? 'Mis ventas de tienda' : 'Ventas de tienda', list: await sales.list(req.user, f), f });
}));
router.get('/ventas/nueva', perm('shopsale.create'), ah(async (req, res) => {
  const available = await db('products').whereIn('products.status', ['publicado', 'reservado', 'borrador']).where('products.stock_qty', '>', 0)
    .leftJoin('consignments', 'consignments.product_id', 'products.id')
    .where((w) => w.where('products.ownership', 'propio').orWhereIn('consignments.status', ['aprobado', 'publicado', 'reservado']))
    .select('products.id', 'products.code', 'products.title', 'products.price_cents', 'products.stock_qty', 'products.is_unique', 'products.status', 'products.ownership', 'products.reserved_for', 'consignments.agreed_price_cents')
    .orderBy('products.title');
  const myClients = await clientsSvc.listClients(req.user);
  const sellers = req.user.role === 'admin' ? await db('users').whereIn('role', ['admin', 'comercial']).where({ active: true }).orderBy('full_name') : [];
  const inquiry = req.query.consulta ? await db('inquiries').where({ id: Number(req.query.consulta) }).first() : null;
  res.render('inventory/sale-form', { title: 'Registrar venta', available, myClients, sellers, preset: Number(req.query.producto) || (inquiry && inquiry.product_id) || null, inquiry });
}));
router.post('/ventas', perm('shopsale.create'), ah(async (req, res) => {
  const r = await sales.createSale(req.body, actor(req), req.user);
  req.session.flash = [{ type: 'code', msg: `Venta ${r.number} registrada. Código de acceso del comprador: ${r.accessCode} (con el número y el código puede ver su compra y su comprobante en /seguimiento). No se volverá a mostrar.` }];
  res.redirect(303, `/inventario/ventas/${r.id}`);
}));
router.get('/ventas/:id', perm('shopsale.create'), ah(async (req, res) => {
  const data = await sales.getSale(pid(req), req.user);
  res.render('inventory/sale', { title: `Venta ${data.s.number}`, ...data });
}));
router.post('/ventas/:id/pagos', perm('shopsale.payment'), ah(async (req, res) => { await sales.addPayment(pid(req), req.body, actor(req), req.user); ok(req, res, 'Pago registrado.', `/inventario/ventas/${pid(req)}`); }));
router.post('/ventas/:id/pagos/:payId/anular', perm('shopsale.cancel'), ah(async (req, res) => { await sales.voidPayment(pid(req), Number(req.params.payId), req.body.reason, actor(req)); ok(req, res, 'Pago anulado.', `/inventario/ventas/${pid(req)}`); }));
router.post('/ventas/:id/entrega', perm('shopsale.create'), ah(async (req, res) => { await sales.markDelivered(pid(req), req.body, actor(req), req.user); ok(req, res, 'Entrega registrada.', `/inventario/ventas/${pid(req)}`); }));
router.post('/ventas/:id/anular', perm('shopsale.cancel'), ah(async (req, res) => { await sales.cancelSale(pid(req), req.body.reason, actor(req)); ok(req, res, 'Venta anulada y stock repuesto.', `/inventario/ventas/${pid(req)}`); }));
router.post('/ventas/:id/codigo', perm('shopsale.create'), ah(async (req, res) => {
  const code = await sales.regenerateAccessCode(pid(req), actor(req), req.user);
  req.session.flash = [{ type: 'code', msg: `Nuevo código de acceso del comprador: ${code}. El anterior dejó de funcionar.` }];
  res.redirect(303, `/inventario/ventas/${pid(req)}`);
}));
router.get('/ventas/:id/documentos/:docId.pdf', perm('shopsale.create'), ah(async (req, res) => {
  await sales.getSale(pid(req), req.user); // verifica alcance
  const d = await getShopDoc('venta', pid(req), Number(req.params.docId));
  res.type('application/pdf').set('Content-Disposition', `inline; filename="${d.code}.pdf"`).send(await renderShopDocument(d));
}));

// ── Consultas ──────────────────────────────────────────────
router.get('/consultas', perm('inquiry.manage'), ah(async (req, res) => {
  const f = { estado: req.query.estado || '', vista: req.query.vista || '' };
  const productsList = await db('products').whereIn('status', ['publicado', 'reservado']).select('id', 'code', 'title').orderBy('title');
  res.render('inventory/inquiries', { title: 'Consultas de la tienda', list: await inquiries.list(req.user, f), f, productsList });
}));
router.post('/consultas', perm('inquiry.manage'), ah(async (req, res) => { await inquiries.createInternal(req.body, actor(req), req.user); ok(req, res, 'Consulta registrada.', '/inventario/consultas'); }));
router.post('/consultas/:id', perm('inquiry.manage'), ah(async (req, res) => { await inquiries.update(pid(req), req.body, actor(req), req.user); ok(req, res, 'Consulta actualizada.', '/inventario/consultas'); }));

// ── Reportes ───────────────────────────────────────────────
router.get('/reportes', perm('shop.reports'), ah(async (req, res) => {
  const r = await reports.summary(req.query.mes);
  res.render('inventory/reports', { title: 'Reportes de la tienda', r });
}));

router.use((req, res, next) => next(notFound()));
module.exports = router;
