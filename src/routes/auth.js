'use strict';
const router = require('express').Router();
const { ah, loginLimiter } = require('../lib/http');
const users = require('../services/users');
const { homeFor } = require('../middleware/auth');
const { audit } = require('../lib/audit');

router.get('/acceso', (req, res) => {
  if (req.user) return res.redirect(homeFor(req.user.role));
  res.render('auth/login', { title: 'Acceso del personal', bodyClass: 'auth', layout: 'layouts/bare' });
});

router.post('/acceso', loginLimiter, ah(async (req, res) => {
  const u = await users.authenticate(req.body.username, req.body.password);
  const actorBase = { ip: req.ip, ua: req.get('user-agent') };
  if (!u) {
    await audit({ ...actorBase, type: 'anonimo', label: `Intento: ${String(req.body.username || '').slice(0, 60)}` }, 'auth.login_fallido');
    req.flash('error', 'Usuario o contraseña incorrectos.');
    return res.redirect(303, '/acceso');
  }
  const returnTo = req.session.returnTo;
  await new Promise((r, j) => req.session.regenerate((e) => (e ? j(e) : r())));
  req.session.userId = u.id;
  await audit({ ...actorBase, userId: u.id, type: 'staff', label: `${u.full_name} (${u.role})` }, 'auth.login');
  res.redirect(303, returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : homeFor(u.role));
}));

router.post('/salir', ah(async (req, res) => {
  if (req.user) await audit({ userId: req.user.id, type: 'staff', label: req.user.full_name, ip: req.ip }, 'auth.logout');
  req.session.destroy(() => res.redirect(303, '/acceso'));
}));

module.exports = router;
