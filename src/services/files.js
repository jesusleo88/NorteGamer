'use strict';
const path = require('path');
const sharp = require('sharp');
const storage = require('../lib/storage');
const db = require('../db/knex');
const { sha256, randomToken } = require('../lib/security');
const { badRequest } = require('../lib/errors');
const { nowIso } = require('../lib/format');

/** Detección por contenido (magic bytes), no por la extensión declarada. */
function sniff(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf.length >= 5 && buf.slice(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}
const TEXT_EXT = { '.txt': 'text/plain', '.csv': 'text/csv', '.log': 'text/plain', '.xml': 'application/xml', '.html': 'text/html', '.htm': 'text/html', '.json': 'application/json', '.nfo': 'text/plain' };

function looksLikeText(buf) {
  const sample = buf.slice(0, 4096);
  if (sample.includes(0) && !(sample[0] === 0xff && sample[1] === 0xfe) && !(sample[0] === 0xfe && sample[1] === 0xff)) return false;
  return true;
}

/**
 * Valida y prepara un archivo subido. Las imágenes se re-codifican a JPEG (máx. 2000 px) y se
 * eliminan los metadatos EXIF (ubicación GPS, etc.). Devuelve un objeto listo para persistir.
 */
async function prepareFile(file, { allowDocs = true } = {}) {
  const original = path.basename(String(file.originalname || 'archivo')).replace(/[^\w.\-() áéíóúñÁÉÍÓÚÑ]/g, '_').slice(0, 150);
  const kind = sniff(file.buffer);
  const ext = path.extname(original).toLowerCase();
  if (kind && kind.startsWith('image/')) {
    let img;
    try {
      img = await sharp(file.buffer, { failOn: 'error' }).rotate().resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
    } catch { throw badRequest(`La imagen "${original}" está dañada o no es válida.`); }
    const thumb = await sharp(img).resize({ width: 480, height: 480, fit: 'inside' }).jpeg({ quality: 72 }).toBuffer();
    return { original: original.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg', buffer: img, thumb, mime: 'image/jpeg', isImage: true, ext: '.jpg' };
  }
  if (!allowDocs) throw badRequest(`"${original}": solo se aceptan imágenes JPG, PNG o WEBP.`);
  if (kind === 'application/pdf') return { original, buffer: file.buffer, mime: 'application/pdf', isImage: false, ext: '.pdf' };
  if (TEXT_EXT[ext] && looksLikeText(file.buffer)) return { original, buffer: file.buffer, mime: TEXT_EXT[ext], isImage: false, ext };
  throw badRequest(`"${original}": formato no admitido. Imágenes (JPG, PNG, WEBP), PDF o informes de texto (TXT, CSV, HTML, XML, JSON).`);
}

async function prepareFiles(files, opts) {
  const out = [];
  for (const f of files || []) { if (f && f.size > 0) out.push(await prepareFile(f, opts)); }
  return out;
}

/** Guarda archivos ya preparados y crea los registros en `attachments`. */
async function persistFiles(trx, ticketId, prepared, { category, actor, visibleToClient = true, caption = null }) {
  const ids = [];
  for (const p of prepared) {
    const base = `tickets/${ticketId}/${Date.now()}-${randomToken(8)}`;
    const key = `${base}${p.ext}`;
    await storage.put(key, p.buffer);
    let thumbKey = null;
    if (p.thumb) { thumbKey = `${base}-thumb.jpg`; await storage.put(thumbKey, p.thumb); }
    const fileCategory = category === 'solicitud' && !p.isImage ? 'informe_hardware' : category;
    ids.push(await db.insertId('attachments', {
      ticket_id: ticketId, category: fileCategory, original_name: p.original, storage_key: key, thumb_key: thumbKey,
      mime: p.mime, size_bytes: p.buffer.length, sha256: sha256(p.buffer), is_image: p.isImage,
      visible_to_client: visibleToClient, caption,
      uploaded_by_user_id: actor && actor.userId || null, uploaded_by_client: !!actor && actor.type !== 'staff',
      created_at: nowIso(),
    }, trx));
  }
  return ids;
}

async function saveSignatureImage(ticketId, dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 200 || buf.length > 400 * 1024 || sniff(buf) !== 'image/png') throw badRequest('La firma dibujada no es válida.');
  const png = await sharp(buf).png().toBuffer();
  const key = `tickets/${ticketId}/firmas/${Date.now()}-${randomToken(6)}.png`;
  await storage.put(key, png);
  return key;
}

module.exports = { prepareFiles, persistFiles, saveSignatureImage, sniff };
