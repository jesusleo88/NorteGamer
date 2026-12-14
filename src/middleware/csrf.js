'use strict';
const crypto = require('crypto');
const { randomToken } = require('../lib/security');
const { AppError } = require('../lib/errors');

/** Token sincronizado por sesión. Se valida en todo POST (campo _csrf o cabecera x-csrf-token). */
function csrfToken(req, res, next) {
  if (!req.session.csrf) req.session.csrf = randomToken(24);
  res.locals.csrfToken = req.session.csrf;
  next();
}
function isValid(req) {
  const sent = (req.body && req.body._csrf) || req.get('x-csrf-token') || '';
  const expected = req.session && req.session.csrf;
  if (!expected || !sent || sent.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
}
/** Middleware global: valida POST no-multipart. Los multipart se validan después de multer (ver upload.js). */
function csrfProtect(req, res, next) {
  if (req.method !== 'POST') return next();
  if (req.is('multipart/form-data')) return next();
  if (!isValid(req)) return next(new AppError('La sesión del formulario expiró. Recargá la página e intentá nuevamente.', 403, 'csrf'));
  next();
}
function csrfAfterUpload(req, res, next) {
  if (!isValid(req)) return next(new AppError('La sesión del formulario expiró. Recargá la página e intentá nuevamente.', 403, 'csrf'));
  next();
}
module.exports = { csrfToken, csrfProtect, csrfAfterUpload };
