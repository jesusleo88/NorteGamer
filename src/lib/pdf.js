'use strict';
/**
 * Generación de PDFs a partir del snapshot inmutable de cada documento.
 * Cada página lleva código, versión y huella SHA-256; las firmas muestran fecha, hora, IP y declaración.
 */
const PDFDocument = require('pdfkit');
const db = require('../db/knex');
const storage = require('./storage');
const { money, dateTime, minutesLabel } = require('./format');
const { LEGAL_SIGNATURE_NOTE } = require('../services/documents');

const C = { red: '#D90429', black: '#0E0E10', dark: '#2B2D31', gray: '#6B6F76', light: '#F1F2F4', line: '#DADCE0', green: '#13854E', amber: '#B26A00' };
const M = 40;

function createDoc() {
  return new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 60, left: M, right: M }, bufferPages: true, info: { Producer: 'Sistema de servicio técnico' } });
}
const W = (doc) => doc.page.width - M * 2;
const bottom = (doc) => doc.page.height - 70;
function ensure(doc, h) { if (doc.y + h > bottom(doc)) doc.addPage(); }

function header(doc, c) {
  doc.rect(0, 0, doc.page.width, 78).fill(C.black);
  doc.rect(0, 78, doc.page.width, 4).fill(C.red);
  doc.save().translate(M, 22).rect(0, 0, 34, 34).fill(C.red).restore();
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(16).text('>_', M + 6, 31, { lineBreak: false });
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(15).text(c.brand.name, M + 46, 24, { width: 260 });
  doc.font('Helvetica').fontSize(8).fillColor('#C9CBD0').text([c.brand.address, c.brand.phone, c.brand.email].filter(Boolean).join('  ·  ') || 'Servicio técnico de computadoras', M + 46, 44, { width: 260 });
  doc.font('Helvetica-Bold').fontSize(13).fillColor('#fff').text(c.document.label.toUpperCase(), 300, 22, { width: doc.page.width - 300 - M, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor('#C9CBD0').text(`${c.document.code}  ·  Emitido ${dateTime(c.document.issued_at)}`, 300, 42, { width: doc.page.width - 300 - M, align: 'right' });
  doc.text(c.ticket ? `Ticket ${c.ticket.number}` : (c.ref_label || ''), 300, 55, { width: doc.page.width - 300 - M, align: 'right' });
  doc.y = 100; doc.x = M;
}

function sectionTitle(doc, title) {
  ensure(doc, 40);
  doc.moveDown(0.6);
  const y = doc.y;
  doc.rect(M, y, 3, 14).fill(C.red);
  doc.fillColor(C.black).font('Helvetica-Bold').fontSize(11).text(title.toUpperCase(), M + 10, y + 1, { characterSpacing: 0.5 });
  doc.moveDown(0.4); doc.x = M;
}

function keyValues(doc, pairs, cols = 2) {
  const colW = W(doc) / cols;
  const list = pairs.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
  for (let i = 0; i < list.length; i += cols) {
    const row = list.slice(i, i + cols);
    const h = Math.max(...row.map(([, v]) => doc.font('Helvetica').fontSize(9.5).heightOfString(String(v), { width: colW - 12 }))) + 14;
    ensure(doc, h);
    const y = doc.y;
    row.forEach(([k, v], j) => {
      doc.font('Helvetica').fontSize(7.5).fillColor(C.gray).text(k.toUpperCase(), M + j * colW, y, { width: colW - 12 });
      doc.font('Helvetica').fontSize(9.5).fillColor(C.black).text(String(v), M + j * colW, y + 10, { width: colW - 12 });
    });
    doc.y = y + h; doc.x = M;
  }
}

function paragraph(doc, text, opts = {}) {
  if (!text) return;
  ensure(doc, 30);
  doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size || 9.5).fillColor(opts.color || C.dark).text(String(text), M, doc.y, { width: W(doc), lineGap: 1.5 });
  doc.moveDown(0.3);
}

function table(doc, columns, rows, opts = {}) {
  const total = columns.reduce((a, c) => a + c.w, 0);
  const scale = W(doc) / total;
  const cols = columns.map((c) => ({ ...c, w: c.w * scale }));
  const drawHead = () => {
    ensure(doc, 24);
    const y = doc.y;
    doc.rect(M, y, W(doc), 18).fill(C.black);
    let x = M;
    for (const c of cols) { doc.font('Helvetica-Bold').fontSize(8).fillColor('#fff').text(c.label, x + 5, y + 5, { width: c.w - 10, align: c.align || 'left' }); x += c.w; }
    doc.y = y + 18;
  };
  drawHead();
  if (!rows.length) { doc.font('Helvetica-Oblique').fontSize(9).fillColor(C.gray).text(opts.empty || 'Sin registros.', M + 5, doc.y + 5); doc.moveDown(0.8); return; }
  rows.forEach((r, idx) => {
    const h = Math.max(...cols.map((c) => doc.font('Helvetica').fontSize(8.8).heightOfString(String(r[c.key] ?? ''), { width: c.w - 10 }))) + 10;
    if (doc.y + h > bottom(doc)) { doc.addPage(); drawHead(); }
    const y = doc.y;
    if (idx % 2) doc.rect(M, y, W(doc), h).fill(C.light);
    let x = M;
    for (const c of cols) { doc.font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.8).fillColor(C.black).text(String(r[c.key] ?? ''), x + 5, y + 5, { width: c.w - 10, align: c.align || 'left' }); x += c.w; }
    doc.moveTo(M, y + h).lineTo(M + W(doc), y + h).strokeColor(C.line).lineWidth(0.5).stroke();
    doc.y = y + h;
  });
  doc.x = M; doc.moveDown(0.5);
}

function totalsBox(doc, lines) {
  ensure(doc, lines.length * 18 + 10);
  const w = 220; const x = M + W(doc) - w;
  let y = doc.y;
  for (const [label, value, strong] of lines) {
    if (strong) doc.rect(x, y - 2, w, 20).fill(C.red);
    doc.font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(strong ? 11 : 9.5).fillColor(strong ? '#fff' : C.dark).text(label, x + 8, y + 3, { width: 110 });
    doc.text(value, x + 110, y + 3, { width: w - 118, align: 'right' });
    y += strong ? 22 : 16;
  }
  doc.y = y + 6; doc.x = M;
}

function partiesBlock(doc, c) {
  sectionTitle(doc, 'Cliente');
  keyValues(doc, [['Nombre y apellido', c.client.name], ['DNI / CUIT', c.client.doc || '—'], ['Teléfono', c.client.phone], ['Email', c.client.email], ['Domicilio', c.client.address]], 3);
  if (c.equipment) {
    sectionTitle(doc, 'Equipo');
    const e = c.equipment;
    keyValues(doc, [['Tipo', e.type], ['Marca / modelo', [e.brand, e.model].filter(Boolean).join(' ') || '—'], ['N.º de serie', e.serial || '—'], ['Procesador', e.cpu], ['Placa de video', e.gpu], ['Memoria RAM', e.ram], ['Almacenamiento', e.storage], ['Placa madre', e.motherboard], ['Fuente', e.psu], ['Gabinete', e.case], ['Sistema operativo', e.os], ['Otros datos', e.other]], 3);
  }
}

async function photoGrid(doc, photos, title = 'Registro fotográfico') {
  if (!photos || !photos.length) return;
  const rows = await db('attachments').whereIn('id', photos.map((p) => p.id));
  sectionTitle(doc, title);
  const size = (W(doc) - 20) / 3; const h = size * 0.75;
  let i = 0;
  for (const p of photos) {
    const a = rows.find((r) => r.id === p.id);
    if (!a || a.sha256 !== p.sha256) continue;
    let buf; try { buf = await storage.get(a.thumb_key || a.storage_key); } catch { continue; }
    if (i % 3 === 0) ensure(doc, h + 24);
    const col = i % 3; const x = M + col * (size + 10); const y = doc.y;
    doc.rect(x, y, size, h).fill(C.light);
    try { doc.image(buf, x, y, { fit: [size, h], align: 'center', valign: 'center' }); } catch { /* imagen no embebible */ }
    doc.font('Helvetica').fontSize(7).fillColor(C.gray).text(`#${a.id} · ${a.original_name}`.slice(0, 48), x, y + h + 3, { width: size });
    if (col === 2 || i === photos.length - 1) { doc.y = y + h + 16; doc.x = M; } else { doc.y = y; }
    i++;
  }
  doc.x = M; doc.moveDown(0.4);
}

async function signaturesBlock(doc, meta) {
  sectionTitle(doc, 'Conformidad del cliente');
  if (!meta.signatures.length) {
    ensure(doc, 70);
    const y = doc.y;
    doc.rect(M, y, W(doc), 56).dash(4, { space: 3 }).strokeColor(meta.status === 'anulado' ? C.gray : C.amber).stroke().undash();
    doc.font('Helvetica-Bold').fontSize(10).fillColor(meta.status === 'anulado' ? C.gray : C.amber)
      .text(meta.status === 'anulado' ? 'DOCUMENTO ANULADO (reemplazado por una versión posterior)' : meta.requires_signature ? 'PENDIENTE DE FIRMA DEL CLIENTE' : 'Documento informativo – no requiere firma', M + 12, y + 14, { width: W(doc) - 24 });
    doc.font('Helvetica').fontSize(8).fillColor(C.gray).text(meta.requires_signature ? 'El cliente puede firmar desde el portal de seguimiento o de forma presencial.' : '', M + 12, y + 32, { width: W(doc) - 24 });
    doc.y = y + 66; doc.x = M;
    return;
  }
  for (const s of meta.signatures) {
    ensure(doc, 150);
    const y = doc.y;
    doc.rect(M, y, W(doc), 135).strokeColor(C.line).lineWidth(1).stroke();
    const color = s.decision === 'rechazado' ? C.red : C.green;
    const label = { conforme: 'CONFORME', aceptado: 'ACEPTADO', rechazado: 'RECHAZADO' }[s.decision] || s.decision.toUpperCase();
    doc.rect(M, y, W(doc), 20).fill(color);
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#fff').text(`${label} · Firmado electrónicamente el ${dateTime(s.signed_at)} (${s.channel === 'presencial' ? 'presencial' : 'portal web'})`, M + 10, y + 6);
    if (s.signature_key) {
      try { const img = await storage.get(s.signature_key); doc.image(img, M + 10, y + 28, { fit: [170, 70] }); } catch { /* sin imagen */ }
    }
    doc.moveTo(M + 10, y + 102).lineTo(M + 180, y + 102).strokeColor(C.gray).lineWidth(0.5).stroke();
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.black).text(s.signer_name, M + 10, y + 106, { width: 170 });
    doc.font('Helvetica').fontSize(8).fillColor(C.gray).text(`DNI/CUIT ${s.signer_doc || '—'}`, M + 10, y + 118, { width: 170 });
    const rx = M + 195; const rw = W(doc) - 205;
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor(C.dark).text(`“${s.declaration}”`, rx, y + 28, { width: rw });
    doc.font('Helvetica').fontSize(7.5).fillColor(C.gray).text(`Versión firmada: v${s.document_version} · SHA-256: ${s.document_hash}\nIP: ${s.ip || '—'} · Dispositivo: ${(s.user_agent || '—').slice(0, 110)}`, rx, doc.y + 6, { width: rw });
    doc.y = y + 145; doc.x = M;
  }
  doc.font('Helvetica').fontSize(7).fillColor(C.gray).text(LEGAL_SIGNATURE_NOTE, M, doc.y, { width: W(doc) });
}

function footer(doc, meta, c) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const y = doc.page.height - 45;
    doc.page.margins.bottom = 0;
    doc.moveTo(M, y - 6).lineTo(doc.page.width - M, y - 6).strokeColor(C.line).lineWidth(0.5).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(C.gray)
      .text(`${meta.code} · Versión ${meta.version} · Huella SHA-256 del contenido: ${meta.content_hash}`, M, y, { width: W(doc) - 60, lineBreak: false });
    doc.text(`Página ${i + 1} de ${range.count}`, doc.page.width - M - 60, y, { width: 60, align: 'right', lineBreak: false });
    if ((c.ticket && c.ticket.is_demo) || c.is_demo) {
      doc.save().rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] }).font('Helvetica-Bold').fontSize(70).fillColor(C.red).opacity(0.08)
        .text('DEMOSTRACIÓN', 0, doc.page.height / 2 - 40, { width: doc.page.width, align: 'center', lineBreak: false }).restore();
    }
    if (meta.draft) {
      doc.save().rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] }).font('Helvetica-Bold').fontSize(90).fillColor(C.gray).opacity(0.1)
        .text('BORRADOR', 0, doc.page.height / 2 + 40, { width: doc.page.width, align: 'center', lineBreak: false }).restore();
    }
  }
}

const RENDER = {
  async presupuesto(doc, c) {
    partiesBlock(doc, c);
    sectionTitle(doc, 'Servicio solicitado');
    keyValues(doc, [['Servicio', c.ticket.service], ['Fecha de solicitud', dateTime(c.ticket.created_at)]]);
    paragraph(doc, c.ticket.problem);
    sectionTitle(doc, `Detalle del presupuesto (versión ${c.quote.version})`);
    table(doc, [{ key: 'type', label: 'Tipo', w: 80 }, { key: 'description', label: 'Descripción', w: 240 }, { key: 'qty', label: 'Cant.', w: 45, align: 'right' }, { key: 'unit', label: 'Precio unit.', w: 80, align: 'right' }, { key: 'total', label: 'Subtotal', w: 85, align: 'right', bold: true }],
      c.quote.items.map((i) => ({ type: i.type, description: i.description, qty: i.quantity, unit: money(i.unit), total: money(i.total) })));
    const lines = [['Subtotal', money(c.quote.subtotal)]];
    if (Number(c.quote.discount)) lines.push(['Descuento', `- ${money(c.quote.discount)}`]);
    lines.push(['TOTAL', money(c.quote.total), true]);
    totalsBox(doc, lines);
    keyValues(doc, [['Validez', `${c.quote.valid_days} días desde su emisión`], ['Tiempo estimado', c.quote.estimated_time], ['Garantía', c.quote.warranty]], 3);
    if (c.quote.notes) { sectionTitle(doc, 'Observaciones'); paragraph(doc, c.quote.notes); }
    paragraph(doc, 'Precios en pesos argentinos. Cualquier trabajo adicional que surja durante la reparación será informado y requerirá autorización previa del cliente.', { size: 8, color: C.gray });
  },
  async autorizacion_adicional(doc, c) {
    partiesBlock(doc, c);
    sectionTitle(doc, 'Trabajo adicional propuesto');
    paragraph(doc, c.additional.description);
    keyValues(doc, [['Solicitado por', c.additional.requested_by], ['Importe adicional', money(c.additional.amount)]]);
  },
  async acta_recepcion(doc, c) {
    const r = c.reception;
    sectionTitle(doc, 'Datos de la recepción');
    keyValues(doc, [['Modalidad de ingreso', r.modality], ['Fecha y hora', dateTime(r.received_at)], ['Recibido por', r.received_by], ['Servicio', c.ticket.service]], 4);
    partiesBlock(doc, c);
    sectionTitle(doc, 'Inventario de componentes');
    table(doc, [{ key: 'category', label: 'Categoría', w: 100 }, { key: 'description', label: 'Descripción', w: 210 }, { key: 'serial', label: 'N.º de serie', w: 110 }, { key: 'condition', label: 'Estado', w: 80 }], r.components);
    sectionTitle(doc, 'Registro de accesorios');
    table(doc, [{ key: 'category', label: 'Accesorio', w: 130 }, { key: 'description', label: 'Descripción', w: 210 }, { key: 'serial', label: 'N.º de serie', w: 80 }, { key: 'condition', label: 'Estado', w: 80 }], r.accessories, { empty: 'El equipo ingresó sin accesorios.' });
    sectionTitle(doc, 'Estado físico del equipo');
    table(doc, [{ key: 'item', label: 'Elemento', w: 250 }, { key: 'state', label: 'Estado verificado', w: 250 }], r.physical);
    if (r.physical_condition) paragraph(doc, `Detalle: ${r.physical_condition}`);
    if (r.observations) { sectionTitle(doc, 'Observaciones'); paragraph(doc, r.observations); }
    sectionTitle(doc, 'Motivo del ingreso');
    paragraph(doc, c.ticket.problem);
    sectionTitle(doc, 'Condiciones del servicio');
    r.terms.forEach((t, i) => paragraph(doc, `${i + 1}. ${t}`, { size: 8.5 }));
    await photoGrid(doc, r.photos, 'Fotografías al ingreso');
  },
  async orden_trabajo(doc, c) {
    const w = c.work_order;
    keyValues(doc, [['Orden de trabajo', w.number], ['Técnico asignado', w.technician], ['Servicio', c.ticket.service]], 3);
    partiesBlock(doc, c);
    sectionTitle(doc, 'Diagnóstico');
    paragraph(doc, w.diagnosis.findings);
    if (w.diagnosis.problems) paragraph(doc, `Problemas encontrados: ${w.diagnosis.problems}`);
    if (w.diagnosis.recommendation) paragraph(doc, `Recomendación: ${w.diagnosis.recommendation}`);
    sectionTitle(doc, 'Trabajos autorizados por el cliente');
    table(doc, [{ key: 'origin', label: 'Origen', w: 140 }, { key: 'type', label: 'Tipo', w: 90 }, { key: 'description', label: 'Trabajo', w: 220 }, { key: 'quantity', label: 'Cant.', w: 50, align: 'right' }], w.scope);
    if (w.instructions) { sectionTitle(doc, 'Instrucciones'); paragraph(doc, w.instructions); }
    paragraph(doc, 'Solo se ejecutan los trabajos autorizados. Cualquier tarea adicional requiere autorización previa del cliente a través del sistema.', { size: 8, color: C.gray });
  },
  async informe_tecnico(doc, c) {
    const r = c.report;
    keyValues(doc, [['Orden de trabajo', r.work_order], ['Técnico', r.technician], ['Tiempo total de trabajo', minutesLabel(r.total_minutes)]], 3);
    partiesBlock(doc, c);
    sectionTitle(doc, 'Diagnóstico');
    for (const d of r.diagnoses) {
      paragraph(doc, `${dateTime(d.at)} – ${d.by}`, { bold: true, size: 8.5 });
      paragraph(doc, d.findings);
      if (d.problems) paragraph(doc, `Problemas encontrados: ${d.problems}`);
      if (d.tests) paragraph(doc, `Pruebas: ${d.tests}`);
      if (d.recommendation) paragraph(doc, `Recomendación: ${d.recommendation}`);
    }
    if (r.detected_components.length) {
      sectionTitle(doc, 'Componentes verificados en diagnóstico');
      table(doc, [{ key: 'category', label: 'Categoría', w: 120 }, { key: 'description', label: 'Descripción', w: 280 }, { key: 'condition', label: 'Estado', w: 100 }], r.detected_components);
    }
    sectionTitle(doc, 'Tareas realizadas');
    table(doc, [{ key: 'at', label: 'Fecha', w: 85 }, { key: 'description', label: 'Tarea', w: 270 }, { key: 'by', label: 'Técnico', w: 90 }, { key: 'time', label: 'Tiempo', w: 55, align: 'right' }],
      r.tasks.map((t) => ({ at: dateTime(t.at), description: t.description, by: t.by, time: minutesLabel(t.minutes) })));
    sectionTitle(doc, 'Repuestos e insumos');
    table(doc, [{ key: 'description', label: 'Repuesto', w: 260 }, { key: 'quantity', label: 'Cant.', w: 50, align: 'right' }, { key: 'serial', label: 'N.º de serie', w: 110 }, { key: 'origin', label: 'Origen', w: 80 }], r.parts, { empty: 'No se utilizaron repuestos.' });
    sectionTitle(doc, `Control de calidad: ${r.qc.result === 'aprobado' ? 'APROBADO' : 'NO APROBADO'}`);
    table(doc, [{ key: 'item', label: 'Verificación', w: 420 }, { key: 'ok', label: 'Resultado', w: 80 }], r.qc.checks.map((q) => ({ item: q.item, ok: q.ok ? 'OK' : 'No' })));
    keyValues(doc, [['Temp. máx. CPU', r.qc.cpu], ['Temp. máx. GPU', r.qc.gpu], ['Prueba de estrés (min)', r.qc.stress]], 3);
    if (r.qc.notes) paragraph(doc, r.qc.notes);
    await photoGrid(doc, r.photos, 'Registro fotográfico del trabajo');
  },
  async acta_devolucion(doc, c) {
    const r = c.return;
    sectionTitle(doc, 'Datos de la entrega');
    keyValues(doc, [['Modalidad', r.modality], ['Fecha programada', r.scheduled_at ? dateTime(r.scheduled_at) : 'A coordinar'], ['Garantía', r.warranty || 'Según condiciones del servicio']], 3);
    partiesBlock(doc, c);
    sectionTitle(doc, 'Componentes y accesorios devueltos');
    table(doc, [{ key: 'kind', label: 'Tipo', w: 80 }, { key: 'category', label: 'Categoría', w: 130 }, { key: 'description', label: 'Descripción', w: 200 }, { key: 'serial', label: 'N.º de serie', w: 90 }], r.items_returned);
    sectionTitle(doc, 'Trabajos realizados');
    r.work_summary.forEach((t) => paragraph(doc, `•  ${t}`));
    if (r.qc) paragraph(doc, `Control de calidad ${r.qc.result === 'aprobado' ? 'aprobado' : 'no aprobado'}: ${r.qc.checks.join('; ')}.`, { size: 8.5, color: C.gray });
    sectionTitle(doc, 'Liquidación');
    table(doc, [{ key: 'at', label: 'Fecha de pago', w: 160 }, { key: 'method', label: 'Medio', w: 180 }, { key: 'amount', label: 'Importe', w: 160, align: 'right' }], r.payments.map((p) => ({ at: dateTime(p.at), method: p.method, amount: money(p.amount) })), { empty: 'Sin pagos registrados.' });
    const lines = [['Presupuesto aceptado', money(r.totals.quote)]];
    if (r.totals.additional) lines.push(['Trabajos adicionales', money(r.totals.additional)]);
    lines.push(['Pagado', money(r.totals.paid)]);
    lines.push(['SALDO', money(r.totals.balance), true]);
    totalsBox(doc, lines);
    if (r.notes) paragraph(doc, r.notes);
  },
};

/** Genera el PDF de un documento guardado. `meta` = fila de documents (+ signatures). */
async function renderDocument(meta, content, { draft = false } = {}) {
  const doc = createDoc();
  const chunks = [];
  doc.on('data', (b) => chunks.push(b));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  doc.info.Title = `${content.document.label} ${content.document.code}`;
  header(doc, content);
  if (content.ticket.is_demo) paragraph(doc, 'DOCUMENTO DE DEMOSTRACIÓN – datos ficticios, sin validez.', { bold: true, color: C.red, size: 9 });
  await RENDER[meta.type](doc, content);
  if (meta.requires_signature || (meta.signatures && meta.signatures.length)) await signaturesBlock(doc, { ...meta, signatures: meta.signatures || [] });
  footer(doc, { ...meta, draft }, content);
  doc.end();
  return done;
}

module.exports = { renderDocument, helpers: { createDoc, header, sectionTitle, keyValues, paragraph, table, totalsBox, footer, ensure, W, C, M } };
