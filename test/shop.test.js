'use strict';
/**
 * PRUEBAS OBLIGATORIAS DE LA ETAPA 2 (tienda, inventario y consignaciones)
 *  1. Una placa de video de un tercero recorre todo el circuito de consignación: recepción, condiciones,
 *     aprobación, publicación, consulta del cliente, venta, pago, stock, comisión, importe del propietario
 *     y comprobante de liquidación.
 *  2. Una PC armada por el negocio se arma con componentes del inventario, se publica y se vende.
 *  3. Permisos, doble venta y bloqueos de publicación.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, agent, jpeg, expectOk, db } = require('./helpers');
const { splitConsignment } = require('../src/services/shop/core');
const { productSlug } = require('../src/services/shop/core');
const builds = require('../src/services/shop/builds');

let app; let ids;
const ctx = {};
const CODE_RE = /([A-Z0-9]{5}-[A-Z0-9]{5})/;
const inAMonth = () => new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

test.before(async () => { ({ app, ids } = await setup()); });
test.after(async () => { await db.destroy(); });

test('reparto de consignación (unidad)', () => {
  assert.deepEqual(splitConsignment(30000000, { commission_type: 'porcentaje', commission_rate_bp: 1500 }), { business: 4500000, owner: 25500000 });
  assert.deepEqual(splitConsignment(30000000, { commission_type: 'fijo', commission_fixed_cents: 2500000 }), { business: 2500000, owner: 27500000 });
  assert.deepEqual(splitConsignment(100, { commission_type: 'fijo', commission_fixed_cents: 500 }), { business: 100, owner: 0 });
  const c = builds.calc([{ cost_cents: 1000, quantity: 2 }, { cost_cents: 500, quantity: 1 }], 300, 200, 4000);
  assert.equal(c.partsCost, 2500); assert.equal(c.totalCost, 3000); assert.equal(c.profit, 1000); assert.equal(c.marginBp, 2500);
});

test('circuito de consignación de una placa de video', async (t) => {
  const admin = await agent(app, 'admin.test');
  const seller = await agent(app, 'vendedor1.test');
  const tech = await agent(app, 'tecnico.test');
  const visitor = await agent(app);

  await t.test('1. se registra el propietario y se recibe la placa con fotos y pruebas (sin condiciones todavía)', async () => {
    await admin.refresh('/inventario/consignaciones/nueva');
    const res = await admin.multipart('/inventario/consignaciones', {
      owner: { first_name: 'Martín', last_name: 'Propietario', phone: '11 4444-0000', doc_number: '28.555.666', email: 'martin@example.com' }, owner_consent: 'on',
      category: 'placas_video', title: 'Placa de video NVIDIA GeForce RTX 3060 Ti 8 GB', brand: 'ASUS', model: 'DUAL RTX 3060 Ti OC', serial_number: 'SN-3060TI-001',
      condition: 'usado', usage_time: '2 años de uso hogareño', physical_condition: 'Muy buen estado, sin golpes. Ventiladores sin ruido.', accessories: 'Caja original',
      warranty: '30 días por el negocio', specs: { 0: { label: 'Memoria', value: '8 GB GDDR6' }, 1: { label: 'Conectores', value: '3 DP + 1 HDMI' } },
      tests: { 0: { test_name: 'Prueba de estrés FurMark 30 min', result: 'ok', details: 'Máx. 72 °C, sin artefactos' } },
    }, [{ buffer: await jpeg('#111'), name: 'gpu-frente.jpg' }, { buffer: await jpeg('#333'), name: 'gpu-dorso.jpg' }]);
    expectOk(res, 'recepción consignación');
    const page = await admin.refresh(res.headers.location);
    ctx.ownerCode = CODE_RE.exec(page.text)[1];
    const c = await db('consignments').orderBy('id', 'desc').first();
    Object.assign(ctx, { cid: c.id, cnum: c.number, pid: c.product_id });
    assert.match(c.number, /^CS-\d{4}-0001$/);
    assert.equal(c.status, 'recibido');
    const p = await db('products').where({ id: c.product_id }).first();
    assert.equal(p.ownership, 'consignacion'); assert.equal(p.status, 'borrador'); assert.equal(Number(p.stock_qty), 1); assert.ok(p.is_unique);
    assert.match(p.code, /^GPU-\d{4}$/);
    assert.equal(Number((await db('product_photos').where({ product_id: p.id }).count({ n: '*' }).first()).n), 2);
    assert.equal((await db('product_tests').where({ product_id: p.id }).first()).result, 'ok');
    const owner = await db('clients').where({ id: c.owner_client_id }).first();
    assert.equal(owner.doc_number, '28555666');
    const docs = await db('shop_documents').where({ entity_type: 'consignacion', entity_id: c.id });
    assert.equal(docs.length, 1, 'se emite el comprobante de recepción');
    const pdf = await admin.get(`/inventario/consignaciones/${c.id}/documentos/${docs[0].id}.pdf`);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
  });

  await t.test('2. sin condiciones registradas no se puede aprobar ni publicar', async () => {
    let r = await admin.form(`/inventario/consignaciones/${ctx.cid}/estado`, { to: 'aprobado' });
    assert.equal(r.status, 409);
    r = await admin.form(`/inventario/productos/${ctx.pid}/publicar`);
    assert.equal(r.status, 409);
    assert.match(JSON.stringify(r.body), /condiciones/i);
    const pub = await visitor.get(`/tienda/p/x-${ctx.pid}`);
    assert.equal(pub.status, 404, 'un borrador no es visible al público');
  });

  await t.test('3. se registran precio de publicación y comisión; el sistema calcula el reparto', async () => {
    let r = await admin.form(`/inventario/consignaciones/${ctx.cid}/condiciones`, { agreed_price: '250.000', list_price: '200.000', commission_type: 'porcentaje', commission_rate: '15', deadline_at: inAMonth() });
    assert.equal(r.status, 400, 'publicación menor al mínimo acordado: rechazado');
    r = await admin.form(`/inventario/consignaciones/${ctx.cid}/condiciones`, { agreed_price: '250.000', list_price: '300.000', commission_type: 'porcentaje', commission_rate: '15', deadline_at: inAMonth(), terms_notes: 'Comisión sobre el precio final de venta.' });
    expectOk(r, 'condiciones');
    const c = await db('consignments').where({ id: ctx.cid }).first();
    assert.equal(Number(c.agreed_price_cents), 25000000); assert.equal(Number(c.list_price_cents), 30000000); assert.equal(Number(c.commission_rate_bp), 1500);
    assert.equal(Number((await db('products').where({ id: ctx.pid }).first()).price_cents), 30000000);
    const page = await admin.get(`/inventario/consignaciones/${ctx.cid}`);
    assert.match(page.text, /\$\s?45\.000/); assert.match(page.text, /\$\s?255\.000/);
    assert.equal((await db('shop_documents').where({ entity_type: 'consignacion', entity_id: ctx.cid })).length, 2, 'nueva versión del comprobante de recepción');
  });

  await t.test('4. revisión, aprobación y publicación', async () => {
    expectOk(await admin.form(`/inventario/consignaciones/${ctx.cid}/estado`, { to: 'pendiente_revision' }), 'revisión');
    expectOk(await admin.form(`/inventario/consignaciones/${ctx.cid}/estado`, { to: 'aprobado' }), 'aprobación');
    expectOk(await admin.form(`/inventario/productos/${ctx.pid}/publicar`), 'publicar');
    assert.equal((await db('consignments').where({ id: ctx.cid }).first()).status, 'publicado');
    const p = await db('products').where({ id: ctx.pid }).first();
    assert.equal(p.status, 'publicado');
    ctx.slug = productSlug(p);
    const list = await visitor.get('/tienda?categoria=placas_video');
    assert.match(list.text, /RTX 3060 Ti/);
    const sheet = await visitor.get(`/tienda/p/${ctx.slug}`);
    assert.equal(sheet.status, 200);
    assert.match(sheet.text, /Usado/); assert.match(sheet.text, /FurMark/); assert.match(sheet.text, /300\.000/);
    assert.doesNotMatch(sheet.text, /250\.000|Propietario|SN-3060TI/, 'el público no ve el mínimo acordado, el propietario ni el n.º de serie');
    const pdf = await visitor.get(`/tienda/p/${ctx.slug}/ficha.pdf`);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
  });

  await t.test('5. un cliente consulta por la placa desde la tienda', async () => {
    await visitor.refresh(`/tienda/p/${ctx.slug}`);
    let r = await visitor.form(`/tienda/p/${ctx.slug}/consulta`, { name: 'Carla Compradora', phone: '11 3333-2222', message: '¿Sigue disponible? ¿Puedo pasar a verla?' });
    assert.equal(r.status, 400, 'sin consentimiento no se guarda');
    r = await visitor.form(`/tienda/p/${ctx.slug}/consulta`, { name: 'Carla Compradora', phone: '11 3333-2222', message: '¿Sigue disponible? ¿Puedo pasar a verla?', privacy_consent: 'on' });
    expectOk(r, 'consulta');
    const q = await db('inquiries').orderBy('id', 'desc').first();
    assert.equal(q.status, 'nueva'); assert.equal(q.product_id, ctx.pid); assert.equal(q.channel, 'web');
    ctx.inquiryId = q.id;
    const panel = await seller.get('/inventario/consultas');
    assert.match(panel.text, /Carla Compradora/, 'el vendedor ve la consulta sin asignar');
  });

  await t.test('6. permisos: el vendedor no ve costos ni consignaciones; el técnico solo registra pruebas', async () => {
    assert.equal((await seller.get('/inventario/consignaciones')).status, 403);
    assert.equal((await seller.get('/inventario/reportes')).status, 403);
    const sp = await seller.get(`/inventario/productos/${ctx.pid}`);
    assert.equal(sp.status, 200);
    assert.doesNotMatch(sp.text, /250\.000/, 'el vendedor no ve el mínimo acordado');
    await seller.refresh('/inventario');
    assert.equal((await seller.form(`/inventario/productos/${ctx.pid}/publicar`)).status, 403);
    await tech.refresh('/inventario');
    assert.equal((await tech.form(`/inventario/productos/${ctx.pid}/pausar`)).status, 403);
    expectOk(await tech.form(`/inventario/productos/${ctx.pid}/pruebas`, { test_name: 'Prueba en juego 1 h (Cyberpunk 2077)', result: 'ok', details: 'Estable, 68 °C' }), 'prueba técnica');
    assert.equal((await tech.get('/inventario/ventas')).status, 403);
  });

  await t.test('7. el vendedor registra la venta desde la consulta: baja el stock y se calcula el reparto', async () => {
    await seller.refresh(`/inventario/ventas/nueva?consulta=${ctx.inquiryId}`);
    let r = await seller.form('/inventario/ventas', {
      inquiry_id: String(ctx.inquiryId), 'client[first_name]': 'Carla', 'client[last_name]': 'Compradora', 'client[phone]': '11 3333-2222', client_consent: 'on',
      'items[0][product_id]': String(ctx.pid), 'items[0][unit_price]': '300.000', 'items[0][discount]': '60.000', payment_method: 'transferencia',
    });
    assert.equal(r.status, 409, 'por debajo del mínimo acordado sin autorización del propietario: rechazado');
    r = await seller.form('/inventario/ventas', {
      inquiry_id: String(ctx.inquiryId), 'client[first_name]': 'Carla', 'client[last_name]': 'Compradora', 'client[phone]': '11 3333-2222', client_consent: 'on',
      'items[0][product_id]': String(ctx.pid), 'items[0][discount]': '20.000', payment_method: 'transferencia', paid_now: '100.000', payment_reference: 'Transf. 0001',
    });
    expectOk(r, 'venta');
    const page = await seller.refresh(r.headers.location);
    ctx.buyerCode = CODE_RE.exec(page.text)[1];
    const s = await db('shop_sales').orderBy('id', 'desc').first();
    Object.assign(ctx, { sid: s.id, snum: s.number });
    assert.match(s.number, /^VT-\d{4}-0001$/);
    assert.equal(Number(s.total_cents), 28000000); assert.equal(s.payment_status, 'parcial'); assert.equal(s.seller_id, ids.sales1);
    const item = await db('shop_sale_items').where({ sale_id: s.id }).first();
    assert.equal(Number(item.commission_cents), 4200000, '15 % de $280.000');
    assert.equal(Number(item.owner_amount_cents), 23800000);
    const p = await db('products').where({ id: ctx.pid }).first();
    assert.equal(Number(p.stock_qty), 0); assert.equal(p.status, 'vendido');
    const mv = await db('inventory_movements').where({ product_id: ctx.pid, type: 'venta' }).first();
    assert.equal(Number(mv.quantity), -1); assert.equal(Number(mv.stock_after), 0);
    const c = await db('consignments').where({ id: ctx.cid }).first();
    assert.equal(c.status, 'vendido'); assert.equal(Number(c.owner_amount_cents), 23800000); assert.equal(Number(c.commission_cents), 4200000);
    assert.equal((await db('inquiries').where({ id: ctx.inquiryId }).first()).status, 'vendida');
    assert.equal((await db('shop_documents').where({ entity_type: 'venta', entity_id: s.id })).length, 1);
    const sold = await visitor.get('/tienda?vista=vendidos');
    assert.match(sold.text, /RTX 3060 Ti/, 'figura en "vendidos"');
  });

  await t.test('8. la misma unidad no se puede vender dos veces', async () => {
    await admin.refresh('/inventario/ventas/nueva');
    const r = await admin.form('/inventario/ventas', { 'client[first_name]': 'Otro', 'client[last_name]': 'Cliente', 'client[phone]': '11 2222-1111', 'items[0][product_id]': String(ctx.pid), payment_method: 'efectivo' });
    assert.equal(r.status, 409);
    assert.equal(Number((await db('shop_sales').count({ n: '*' }).first()).n), 1);
  });

  await t.test('9. no se liquida antes de cobrar todo; con el pago completo pasa a pendiente de liquidación', async () => {
    await admin.refresh(`/inventario/consignaciones/${ctx.cid}`);
    assert.equal((await admin.form(`/inventario/consignaciones/${ctx.cid}/liquidar`, { method: 'transferencia' })).status, 409);
    await seller.refresh(`/inventario/ventas/${ctx.sid}`);
    assert.equal((await seller.form(`/inventario/ventas/${ctx.sid}/pagos`, { amount: '200.000', method: 'efectivo' })).status, 400, 'no se cobra más que el saldo');
    expectOk(await seller.form(`/inventario/ventas/${ctx.sid}/pagos`, { amount: '180.000', method: 'efectivo' }), 'pago final');
    const s = await db('shop_sales').where({ id: ctx.sid }).first();
    assert.equal(s.payment_status, 'pagado'); assert.equal(Number(s.paid_cents), 28000000);
    assert.equal((await db('consignments').where({ id: ctx.cid }).first()).status, 'pendiente_liquidacion');
    expectOk(await seller.form(`/inventario/ventas/${ctx.sid}/entrega`, { delivery_notes: 'Retiró en el local' }), 'entrega');
  });

  await t.test('10. se liquida al propietario y se genera el comprobante de liquidación', async () => {
    const r = await admin.form(`/inventario/consignaciones/${ctx.cid}/liquidar`, { method: 'transferencia', reference: 'CBU ...1234' });
    expectOk(r, 'liquidación');
    const c = await db('consignments').where({ id: ctx.cid }).first();
    assert.equal(c.status, 'liquidado'); assert.ok(c.closed_at);
    const st = await db('consignment_settlements').where({ consignment_id: ctx.cid }).first();
    assert.match(st.number, /^LQ-\d{4}-0001$/);
    assert.equal(Number(st.owner_amount_cents), 23800000); assert.equal(Number(st.commission_cents), 4200000); assert.equal(Number(st.sale_price_cents), 28000000);
    const doc = await db('shop_documents').where({ entity_type: 'consignacion', entity_id: ctx.cid, type: 'consignacion_liquidacion' }).first();
    assert.ok(doc, 'comprobante de liquidación emitido');
    const content = JSON.parse(doc.content_json);
    assert.match(JSON.stringify(content), /238\.000|23800000/);
    const pdf = await admin.get(`/inventario/consignaciones/${ctx.cid}/documentos/${doc.id}.pdf`);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.ok(pdf.body.length > 1000);
    assert.equal((await admin.form(`/inventario/consignaciones/${ctx.cid}/liquidar`, { method: 'efectivo' })).status, 409, 'no se liquida dos veces');
  });

  await t.test('11. reportes reflejan la venta, la comisión y la liquidación', async () => {
    const r = await admin.get('/inventario/reportes');
    assert.equal(r.status, 200);
    const reports = require('../src/services/shop/reports');
    const s = await reports.summary();
    assert.equal(s.p.sales, 1); assert.equal(s.p.gross, 28000000);
    assert.equal(s.p.commissions, 4200000); assert.equal(s.p.income, 4200000, 'el importe del propietario no es ingreso propio');
    assert.equal(s.settledOwner, 23800000); assert.equal(s.pendingOwner, 0);
    assert.equal(s.shopPaid, 28000000);
    assert.equal(s.topConsulted[0].id, ctx.pid);
  });

  await t.test('12. propietario y comprador ven solo su operación en el portal', async () => {
    const owner = await agent(app);
    let r = await owner.form('/seguimiento', { number: ctx.cnum, access_code: 'AAAAA-BBBBB' });
    assert.equal(r.headers.location, '/seguimiento');
    r = await owner.form('/seguimiento', { number: ctx.cnum, access_code: ctx.ownerCode });
    assert.equal(r.headers.location, '/mi-operacion');
    let page = await owner.get('/mi-operacion');
    assert.match(page.text, /Liquidado/); assert.match(page.text, /238\.000/);
    assert.doesNotMatch(page.text, /Carla/, 'el propietario no ve los datos del comprador');
    const buyer = await agent(app);
    r = await buyer.form('/seguimiento', { number: ctx.snum, access_code: ctx.buyerCode });
    assert.equal(r.headers.location, '/mi-operacion');
    page = await buyer.get('/mi-operacion');
    assert.match(page.text, /280\.000/);
    assert.doesNotMatch(page.text, /Martín|238\.000|42\.000/, 'el comprador no ve al propietario ni el reparto');
    const docs = await db('shop_documents').where({ entity_type: 'venta', entity_id: ctx.sid }).orderBy('version');
    assert.equal(docs.length, 3, 'una versión por cada cambio de pago');
    assert.equal((await buyer.get(`/mi-operacion/documentos/${docs[2].id}.pdf`)).status, 200);
    assert.equal((await buyer.get(`/mi-operacion/documentos/${docs[0].id}.pdf`)).status, 404, 'las versiones reemplazadas no se publican');
    const other = await db('shop_documents').where({ entity_type: 'consignacion', entity_id: ctx.cid }).first();
    assert.equal((await buyer.get(`/mi-operacion/documentos/${other.id}.pdf`)).status, 404, 'no accede a documentos ajenos');
  });
});

test('PC armada: componentes del inventario, costos, publicación y venta', async (t) => {
  const admin = await agent(app, 'admin.test');
  const seller2 = await agent(app, 'vendedor2.test');
  const visitor = await agent(app);
  const parts = {};

  await t.test('1. se cargan componentes propios (con costo) al inventario', async () => {
    await admin.refresh('/inventario/productos/nuevo');
    const mk = async (category, title, cost, extra = {}) => {
      const r = await admin.multipart('/inventario/productos', { category, title, condition: 'nuevo', origin: 'compra_reventa', cost, price: String(Math.round(Number(cost) * 1.3)), stock_qty: '3', supplier: 'Mayorista de prueba', warranty: '6 meses', ...extra }, [{ buffer: await jpeg('#444'), name: 'f.jpg' }]);
      expectOk(r, `alta ${title}`);
      return Number(r.headers.location.split('/').pop());
    };
    parts.cpu = await mk('procesadores', 'AMD Ryzen 5 5600', '150000');
    parts.ram = await mk('memorias_ram', 'Kit 16 GB DDR4 3200', '45000');
    const cpu = await db('products').where({ id: parts.cpu }).first();
    assert.equal(Number(cpu.stock_qty), 3); assert.equal(cpu.ownership, 'propio'); assert.ok(!cpu.is_unique);
    assert.equal((await db('purchases').where({ product_id: parts.cpu })).length, 1);
    const seen = await seller2.get(`/inventario/productos/${parts.cpu}`);
    assert.doesNotMatch(seen.text, /150\.000/, 'el vendedor no ve el costo');
  });

  await t.test('2. se arma la PC: descuenta componentes y calcula costo, ganancia y margen', async () => {
    await admin.refresh('/inventario/pc-armadas/nueva');
    const r = await admin.multipart('/inventario/pc-armadas', {
      category: 'pc_gamer', title: 'PC Gamer Ryzen 5 5600 + 16 GB', condition: 'nuevo', warranty: '12 meses por armado y componentes',
      parts: {
        0: { slot: 'cpu', product_id: parts.cpu },
        1: { slot: 'ram', product_id: parts.ram },
        2: { slot: 'gpu', description: 'Radeon RX 6600 8 GB', quantity: '1', cost: '280000' },
      },
      labor: '40000', other_costs: '10000', other_costs_detail: 'Cables y pasta térmica', price: '700000',
    }, [{ buffer: await jpeg('#900'), name: 'pc.jpg' }]);
    expectOk(r, 'alta PC armada');
    ctx.pcId = Number(r.headers.location.split('/').pop());
    const pc = await db('products').where({ id: ctx.pcId }).first();
    assert.equal(pc.kind, 'pc_armada'); assert.equal(pc.origin, 'armado'); assert.match(pc.code, /^PCG-/);
    assert.equal(Number(pc.cost_cents), 52500000, '150.000 + 45.000 + 280.000 + 40.000 + 10.000');
    assert.equal(Number((await db('products').where({ id: parts.cpu }).first()).stock_qty), 2, 'el procesador salió del stock');
    assert.ok(await db('inventory_movements').where({ product_id: parts.cpu, type: 'uso_en_armado' }).first());
    const page = await admin.get(`/inventario/productos/${ctx.pcId}`);
    assert.match(page.text, /175\.000/, 'ganancia estimada'); assert.match(page.text, /25,0\s?%/, 'margen sobre precio');
  });

  await t.test('3. se publica y se ve como ficha comercial', async () => {
    expectOk(await admin.form(`/inventario/productos/${ctx.pcId}/publicar`), 'publicar PC');
    const p = await db('products').where({ id: ctx.pcId }).first();
    const sheet = await visitor.get(`/tienda/p/${productSlug(p)}`);
    assert.equal(sheet.status, 200);
    assert.match(sheet.text, /Radeon RX 6600/); assert.match(sheet.text, /Ryzen 5 5600/); assert.match(sheet.text, /700\.000/);
    assert.doesNotMatch(sheet.text, /525\.000|175\.000|Mayorista/, 'el público no ve costos ni proveedores');
    const pdf = await visitor.get(`/tienda/p/${productSlug(p)}/ficha.pdf`);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    const home = await visitor.get('/tienda?categoria=pc_gamer');
    assert.match(home.text, /PC Gamer Ryzen 5 5600/);
  });

  await t.test('4. se vende con pago total y entrega; el margen queda en reportes', async () => {
    await seller2.refresh(`/inventario/ventas/nueva?producto=${ctx.pcId}`);
    const r = await seller2.form('/inventario/ventas', { 'client[first_name]': 'Pedro', 'client[last_name]': 'Gamer', 'client[phone]': '11 7777-8888', client_consent: 'on', 'items[0][product_id]': String(ctx.pcId), payment_method: 'efectivo', paid_now: '700.000', delivered_now: 'on' });
    expectOk(r, 'venta PC');
    const s = await db('shop_sales').orderBy('id', 'desc').first();
    assert.equal(s.payment_status, 'pagado'); assert.equal(s.delivery_status, 'entregado'); assert.equal(s.seller_id, ids.sales2);
    const p = await db('products').where({ id: ctx.pcId }).first();
    assert.equal(p.status, 'vendido'); assert.equal(Number(p.stock_qty), 0);
    const item = await db('shop_sale_items').where({ sale_id: s.id }).first();
    assert.equal(Number(item.unit_cost_cents), 52500000);
    const reports = require('../src/services/shop/reports');
    const sum = await reports.summary();
    assert.equal(sum.p.ownRevenue, 70000000); assert.equal(sum.p.cost, 52500000);
    assert.equal(sum.p.margin, 4200000 + 70000000 - 52500000);
    // el vendedor 1 no ve la venta del vendedor 2
    const v1 = await agent(app, 'vendedor1.test');
    assert.equal((await v1.get(`/inventario/ventas/${s.id}`)).status, 403);
  });

  await t.test('5. páginas del panel responden sin errores', async () => {
    for (const url of ['/inventario', '/inventario/consignaciones', '/inventario/ventas', '/inventario/consultas', '/inventario/compras', '/inventario/movimientos', '/inventario/reportes', '/inventario/productos/nuevo', '/inventario/consignaciones/nueva', '/inventario/pc-armadas/nueva', '/inventario/ventas/nueva', `/inventario/ventas/${ctx.sid}`, `/inventario/consignaciones/${ctx.cid}`, `/inventario/productos/${ctx.pcId}`, `/inventario/productos/${ctx.pid}`]) {
      const r = await admin.get(url);
      assert.equal(r.status, 200, `${url} → ${r.status}`);
    }
    for (const url of ['/tienda', '/tienda?vista=vendidos', '/tienda?orden=precio_desc&min=1000', '/tienda?q=ryzen']) assert.equal((await visitor.get(url)).status, 200, url);
  });
});
