'use strict';
/** PDF de los documentos de la tienda (comprobantes de consignación y venta) y ficha comercial de productos. */
const db = require('../db/knex');
const storage = require('./storage');
const { money, dateTime, date } = require('./format');
const { helpers: H } = require('./pdf');
const { TEST_RESULTS, BUILD_SLOTS } = require('./catalog');

const { C, M } = H;

async function productPhotos(doc, photos, title = 'Fotografías') {
  if (!photos || !photos.length) return;
  const rows = await db('product_photos').whereIn('id', photos.map((p) => p.id));
  const list = photos.map((p) => rows.find((r) => r.id === p.id && (!p.sha256 || r.sha256 === p.sha256))).filter(Boolean).slice(0, 9);
  if (!list.length) return;
  H.sectionTitle(doc, title);
  const size = (H.W(doc) - 20) / 3; const h = size * 0.75;
  for (let i = 0; i < list.length; i++) {
    let buf; try { buf = await storage.get(list[i].thumb_key || list[i].storage_key); } catch { continue; }
    if (i % 3 === 0) H.ensure(doc, h + 14);
    const col = i % 3; const x = M + col * (size + 10); const y = doc.y;
    doc.rect(x, y, size, h).fill(C.light);
    try { doc.image(buf, x, y, { fit: [size, h], align: 'center', valign: 'center' }); } catch { /* no embebible */ }
    if (col === 2 || i === list.length - 1) { doc.y = y + h + 10; doc.x = M; } else doc.y = y;
  }
  doc.x = M;
}

function productBlock(doc, p, title = 'Producto') {
  H.sectionTitle(doc, title);
  H.keyValues(doc, [['Código interno', p.code], ['Descripción', p.title], ['Categoría', p.category], ['Marca', p.brand], ['Modelo', p.model], ['N.º de serie', p.serial || '—'], ['Estado', p.condition], ['Tiempo de uso', p.usage_time]], 3);
  if (p.specs && p.specs.length) H.table(doc, [{ key: 'label', label: 'Característica', w: 180 }, { key: 'value', label: 'Detalle', w: 320 }], p.specs);
}
function personBlock(doc, title, o) {
  H.sectionTitle(doc, title);
  H.keyValues(doc, [['Nombre y apellido', o.name], ['DNI / CUIT', o.doc || '—'], ['Teléfono', o.phone], ['Email', o.email], ['Domicilio', o.address]], 3);
}
function signLines(doc, left, right) {
  H.ensure(doc, 90);
  doc.moveDown(2.2);
  const y = doc.y + 30; const w = (H.W(doc) - 40) / 2;
  doc.moveTo(M, y).lineTo(M + w, y).strokeColor(C.gray).lineWidth(0.6).stroke();
  doc.moveTo(M + w + 40, y).lineTo(M + 2 * w + 40, y).stroke();
  doc.font('Helvetica').fontSize(8.5).fillColor(C.dark).text(left, M, y + 5, { width: w, align: 'center' });
  doc.text(right, M + w + 40, y + 5, { width: w, align: 'center' });
  doc.y = y + 30; doc.x = M;
}
function termsBlock(doc, t) {
  if (!t) { H.paragraph(doc, 'Condiciones comerciales: PENDIENTES de acordar. El producto no se publicará hasta registrarlas.', { bold: true, color: C.amber }); return; }
  const commission = t.commission_type === 'fijo' ? money(t.fixed) : `${(t.rate_bp / 100).toLocaleString('es-AR')} % del precio de venta`;
  H.keyValues(doc, [['Precio mínimo acordado', money(t.agreed)], ['Precio de publicación', money(t.list)], ['Comisión del negocio', commission], ['Fecha límite del acuerdo', date(`${t.deadline}T12:00:00Z`)]], 4);
  if (t.expected) H.totalsBox(doc, [['Venta al precio publicado', money(t.list)], ['Comisión del negocio', money(t.expected.business)], ['PARA EL PROPIETARIO', money(t.expected.owner), true]]);
  if (t.notes) H.paragraph(doc, `Notas: ${t.notes}`);
}

const RENDER = {
  async consignacion_recepcion(doc, c) {
    personBlock(doc, 'Propietario', c.owner);
    productBlock(doc, c.product, 'Producto recibido');
    H.sectionTitle(doc, 'Recepción');
    H.keyValues(doc, [['Fecha de recepción', dateTime(c.consignment.received_at)], ['Recibido por', c.consignment.received_by], ['Accesorios', c.consignment.accessories || 'Ninguno']], 3);
    H.paragraph(doc, `Estado físico: ${c.consignment.physical_condition}`);
    H.sectionTitle(doc, 'Pruebas realizadas');
    H.table(doc, [{ key: 'at', label: 'Fecha', w: 85 }, { key: 'name', label: 'Prueba', w: 170 }, { key: 'result', label: 'Resultado', w: 80 }, { key: 'details', label: 'Detalle', w: 165 }],
      c.tests.map((t) => ({ at: dateTime(t.at), name: t.name, result: (TEST_RESULTS[t.result] || {}).label || t.result, details: [t.details, t.by && `(${t.by})`].filter(Boolean).join(' ') })), { empty: 'Sin pruebas registradas al momento de emitir este comprobante.' });
    H.sectionTitle(doc, 'Condiciones acordadas');
    termsBlock(doc, c.consignment.terms);
    await productPhotos(doc, c.photos, 'Registro fotográfico');
    H.sectionTitle(doc, 'Condiciones generales');
    c.clauses.forEach((t, i) => H.paragraph(doc, `${i + 1}. ${t}`, { size: 8.5 }));
    signLines(doc, `Firma y aclaración del propietario\n${c.owner.name}`, `Por ${c.brand.name}`);
  },
  async consignacion_liquidacion(doc, c) {
    personBlock(doc, 'Propietario', c.owner);
    productBlock(doc, c.product, 'Producto vendido');
    H.sectionTitle(doc, `Venta ${c.sale.number}`);
    H.keyValues(doc, [['Fecha de venta', dateTime(c.sale.sold_at)], ['Liquidación', c.settlement.number], ['Fecha de pago al propietario', dateTime(c.settlement.paid_at)]], 3);
    H.table(doc, [{ key: 'at', label: 'Cobro al comprador', w: 200 }, { key: 'method', label: 'Medio', w: 160 }, { key: 'amount', label: 'Importe', w: 140, align: 'right' }], c.sale.payments.map((x) => ({ at: dateTime(x.at), method: x.method, amount: money(x.amount) })));
    H.sectionTitle(doc, 'Liquidación');
    const t = c.terms;
    if (t) H.paragraph(doc, `Comisión pactada: ${t.commission_type === 'fijo' ? `monto fijo de ${money(t.fixed)}` : `${(t.rate_bp / 100).toLocaleString('es-AR')} % del precio de venta`}.`, { size: 9 });
    H.totalsBox(doc, [['Precio de venta', money(c.settlement.sale_price)], ['Comisión del negocio', `− ${money(c.settlement.commission)}`], ['PAGADO AL PROPIETARIO', money(c.settlement.owner_amount), true]]);
    H.keyValues(doc, [['Medio de pago', c.settlement.method], ['Referencia', c.settlement.reference || '—']], 2);
    if (c.settlement.notes) H.paragraph(doc, c.settlement.notes);
    signLines(doc, `Recibí conforme\n${c.owner.name}`, `Por ${c.brand.name}`);
  },
  async venta_comprobante(doc, c) {
    personBlock(doc, 'Cliente', c.client);
    const s = c.sale;
    H.sectionTitle(doc, 'Detalle');
    H.keyValues(doc, [['Fecha', dateTime(s.sold_at)], ['Vendedor', s.seller], ['Medio de pago', s.payment_method]], 3);
    H.table(doc, [{ key: 'desc', label: 'Producto', w: 230 }, { key: 'qty', label: 'Cant.', w: 40, align: 'right' }, { key: 'unit', label: 'Precio', w: 80, align: 'right' }, { key: 'disc', label: 'Desc.', w: 70, align: 'right' }, { key: 'total', label: 'Subtotal', w: 80, align: 'right', bold: true }],
      s.items.map((i) => ({ desc: `${i.description}\n${i.code} · ${i.condition}${i.serial ? ` · S/N ${i.serial}` : ''}${i.warranty ? `\nGarantía: ${i.warranty}` : ''}`, qty: i.qty, unit: money(i.unit), disc: i.discount ? `− ${money(i.discount)}` : '', total: money(i.total) })));
    const lines = [['Subtotal', money(s.subtotal)]];
    if (s.discount) lines.push(['Descuentos', `− ${money(s.discount)}`]);
    lines.push(['TOTAL', money(s.total), true], ['Pagado', money(s.paid)], ['Saldo', money(s.balance)]);
    H.totalsBox(doc, lines);
    if (s.status === 'anulada') H.paragraph(doc, 'OPERACIÓN ANULADA', { bold: true, color: C.red });
    H.paragraph(doc, c.note, { size: 8, color: C.gray });
  },
};

async function renderShopDocument(meta) {
  const doc = H.createDoc();
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  const c = meta.content;
  doc.info.Title = `${c.document.label} ${c.document.code}`;
  H.header(doc, c);
  if (c.is_demo) H.paragraph(doc, 'DOCUMENTO DE DEMOSTRACIÓN – datos ficticios, sin validez.', { bold: true, color: C.red, size: 9 });
  if (meta.status === 'reemplazado') H.paragraph(doc, 'Versión reemplazada por una posterior.', { bold: true, color: C.amber, size: 9 });
  await RENDER[meta.type](doc, c);
  H.footer(doc, meta, c);
  doc.end();
  return done;
}

/** Ficha comercial descargable de una publicación (se arma en el momento con los datos publicados). */
async function renderProductSheet({ p, photos, tests, build, parts, brand, url }) {
  const doc = H.createDoc();
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  const c = { brand, ticket: null, ref_label: p.code, is_demo: p.is_demo, document: { label: build ? 'Ficha PC armada' : 'Ficha de producto', code: p.code, issued_at: new Date().toISOString() } };
  H.header(doc, c);
  if (p.is_demo) H.paragraph(doc, 'PUBLICACIÓN DE DEMOSTRACIÓN – no es un producto real.', { bold: true, color: C.red, size: 9 });
  doc.font('Helvetica-Bold').fontSize(20).fillColor(C.black).text(p.title, M, doc.y + 4, { width: H.W(doc) });
  doc.font('Helvetica').fontSize(10).fillColor(C.gray).text([p.brand, p.model, p.conditionLabel].filter(Boolean).join(' · '));
  doc.moveDown(0.4);
  if (p.price_cents && p.status === 'publicado') doc.font('Helvetica-Bold').fontSize(24).fillColor(C.red).text(money(p.price_cents));
  await productPhotos(doc, photos.slice(0, 3), 'Fotos');
  if (build) {
    H.sectionTitle(doc, 'Componentes');
    H.table(doc, [{ key: 'slot', label: 'Componente', w: 140 }, { key: 'desc', label: 'Modelo', w: 360 }], parts.map((x) => ({ slot: (BUILD_SLOTS[x.slot] || {}).label || x.slot, desc: `${x.quantity > 1 ? `${x.quantity} × ` : ''}${x.description}` })));
  }
  if (p.specs.length) { H.sectionTitle(doc, 'Características técnicas'); H.table(doc, [{ key: 'label', label: 'Característica', w: 180 }, { key: 'value', label: 'Detalle', w: 320 }], p.specs); }
  H.sectionTitle(doc, 'Pruebas realizadas');
  H.table(doc, [{ key: 'at', label: 'Fecha', w: 90 }, { key: 'name', label: 'Prueba', w: 200 }, { key: 'result', label: 'Resultado', w: 90 }, { key: 'details', label: 'Detalle', w: 120 }],
    tests.map((t) => ({ at: date(t.performed_at), name: t.test_name, result: (TEST_RESULTS[t.result] || {}).label, details: t.details || '' })), { empty: 'Este producto no tiene pruebas registradas.' });
  H.sectionTitle(doc, 'Condiciones');
  H.keyValues(doc, [['Estado', p.conditionLabel], ['Tiempo de uso', p.usage_time], ['Garantía', p.warranty]], 3);
  if (p.description) H.paragraph(doc, p.description);
  if (p.sale_conditions) H.paragraph(doc, p.sale_conditions, { size: 8.5, color: C.gray });
  H.paragraph(doc, `Ver publicación: ${url}`, { size: 8.5, color: C.gray });
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i); doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7).fillColor(C.gray).text(`${brand.name} · ${p.code} · Precio y disponibilidad sujetos a cambios. Generado ${dateTime(new Date())}`, M, doc.page.height - 45, { width: H.W(doc), lineBreak: false });
  }
  doc.end();
  return done;
}

module.exports = { renderShopDocument, renderProductSheet };
