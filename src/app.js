'use strict';
const path = require('path');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const layouts = require('express-ejs-layouts');
const config = require('./config');
const db = require('./db/knex');
const KnexSessionStore = require('./lib/sessionStore');
const { csrfToken, csrfProtect } = require('./middleware/csrf');
const { loadUser } = require('./middleware/auth');
const fmt = require('./lib/format');
const catalog = require('./lib/catalog');
const { can } = require('./lib/access');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.use(layouts);
  app.set('layout', 'layouts/main');

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'], fontSrc: ["'self'"], connectSrc: ["'self'"], frameAncestors: ["'none'"],
        formAction: ["'self'"], objectSrc: ["'none'"], upgradeInsecureRequests: config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // Envía el origen dentro del mismo sitio: permite volver al formulario cuando hay un error.
    referrerPolicy: { policy: 'same-origin' },
  }));
  app.use('/static', express.static(path.join(__dirname, 'public'), { maxAge: config.isProd ? '7d' : 0 }));
  app.get('/favicon.ico', (req, res) => res.redirect(301, '/static/img/favicon.svg'));
  // Avisos al celular: service worker en la raíz (alcance de todo el sitio) y manifiesto para "Agregar a inicio".
  app.get('/sw.js', (req, res) => {
    res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' });
    res.type('application/javascript').sendFile(path.join(__dirname, 'public', 'js', 'sw.js'));
  });
  app.get('/manifest.webmanifest', (req, res) => {
    res.type('application/manifest+json').send(JSON.stringify({
      name: config.brand.name, short_name: config.brand.name, start_url: '/seguimiento', scope: '/', display: 'standalone',
      background_color: '#0b0b0d', theme_color: '#0b0b0d', lang: 'es-AR',
      icons: [{ src: '/static/img/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/static/img/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
    }));
  });

  app.use(express.urlencoded({ extended: true, limit: '1mb', parameterLimit: 2000 }));
  app.use(session({
    name: 'st.sid', secret: config.sessionSecret, store: new KnexSessionStore(db), resave: false, saveUninitialized: false, rolling: true,
    cookie: { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 8 * 3600 * 1000 },
  }));
  app.use(csrfToken);
  app.use(loadUser);
  app.use((req, res, next) => {
    req.flash = (type, msg) => { (req.session.flash = req.session.flash || []).push({ type, msg }); };
    res.locals.flash = req.session.flash || [];
    res.locals.old = req.session.oldInput || {};
    delete req.session.flash; delete req.session.oldInput;
    Object.assign(res.locals, { fmt, cat: catalog, eventLabel: catalog.eventLabel, brand: config.brand, can: (p) => can(req.user, p), path: req.path, isDemoEnv: !config.isProd, title: null, bodyClass: '' });
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(csrfProtect);

  app.use('/', require('./routes/public'));
  app.use('/', require('./routes/shop'));
  app.use('/', require('./routes/portal'));
  app.use('/', require('./routes/auth'));
  app.use('/panel', require('./routes/staff'));
  app.use('/admin', require('./routes/admin'));
  app.use('/tecnico', require('./routes/tech'));
  app.use('/comercial', require('./routes/sales'));
  app.use('/inventario', require('./routes/inventory'));
  app.get('/salud', async (req, res) => { await db.raw('select 1'); res.json({ ok: true }); });

  app.use((req, res) => res.status(404).render('error', { bodyClass: req.user ? '' : 'public', title: 'Página no encontrada', status: 404, message: 'La página que buscás no existe.' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    const message = err.expose ? err.message : 'Ocurrió un error inesperado. Intentá nuevamente.';
    const wantsJson = req.xhr || (req.get('accept') || '').includes('application/json');
    if (wantsJson) return res.status(status).json({ error: message, code: err.code || 'error' });
    if (req.method === 'POST' && status < 500) {
      req.session.flash = [{ type: 'error', msg: message }];
      const old = {};
      for (const [k, v] of Object.entries(req.body || {})) if (k !== '_csrf' && !/password|signature_data|access_code/.test(k)) old[k] = v;
      req.session.oldInput = old;
      const back = safeBack(req);
      return res.redirect(303, back);
    }
    res.status(status).render('error', { bodyClass: req.user ? '' : 'public', title: 'Error', status, message });
  });
  return app;
}

function safeBack(req) {
  const ref = req.get('referer');
  try {
    if (ref) { const u = new URL(ref); if (u.host === req.get('host')) return u.pathname + u.search + (u.hash || ''); }
  } catch { /* noop */ }
  // Sin referer: el mismo formulario (GET en la misma ruta) o la ruta padre.
  const url = req.originalUrl.split('?')[0];
  return ['/solicitar', '/seguimiento', '/acceso'].includes(url) ? url : (url.replace(/\/[^/]*$/, '') || '/');
}

module.exports = createApp;
