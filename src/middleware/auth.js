'use strict';
const db = require('../db/knex');
const { forbidden } = require('../lib/errors');

async function loadUser(req, res, next) {
  try {
    req.user = null;
    if (req.session && req.session.userId) {
      const user = await db('users').where({ id: req.session.userId, active: true }).first();
      if (user) { delete user.password_hash; req.user = user; } else { delete req.session.userId; }
    }
    res.locals.user = req.user;
    next();
  } catch (e) { next(e); }
}

/** Exige sesión de personal interno y (opcionalmente) uno de los roles indicados. */
function requireStaff(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      if (req.method === 'GET') { req.session.returnTo = req.originalUrl; return res.redirect('/acceso'); }
      return next(forbidden('Tu sesión expiró. Ingresá nuevamente.'));
    }
    if (roles.length && !roles.includes(req.user.role)) return next(forbidden());
    next();
  };
}

function requireClient(req, res, next) {
  if (!req.session || !req.session.clientTicketId) {
    if (req.method === 'GET') return res.redirect('/seguimiento');
    return next(forbidden('Tu sesión expiró. Ingresá nuevamente con tu ticket y código.'));
  }
  next();
}
const homeFor = (role) => ({ admin: '/admin', tecnico: '/tecnico', comercial: '/comercial' }[role] || '/');

module.exports = { loadUser, requireStaff, requireClient, homeFor };
