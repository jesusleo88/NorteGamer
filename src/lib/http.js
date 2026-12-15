'use strict';
const { rateLimit } = require('express-rate-limit');
const config = require('../config');

const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function limiter(windowMin, max, message) {
  return rateLimit({
    windowMs: windowMin * 60 * 1000, limit: config.isTest ? 10000 : max, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => {
      const msg = message || 'Demasiados intentos. Esperá unos minutos e intentá nuevamente.';
      if ((req.get('accept') || '').includes('application/json')) return res.status(429).json({ error: msg });
      req.session.flash = [{ type: 'error', msg }];
      res.redirect(303, req.originalUrl);
    },
  });
}
const loginLimiter = limiter(15, 10, 'Demasiados intentos de ingreso. Esperá 15 minutos.');
const portalLimiter = limiter(15, 15, 'Demasiados intentos de acceso. Esperá 15 minutos.');
const requestLimiter = limiter(60, 20, 'Recibimos demasiadas solicitudes desde tu conexión. Intentá más tarde.');

module.exports = { ah, limiter, loginLimiter, portalLimiter, requestLimiter };
