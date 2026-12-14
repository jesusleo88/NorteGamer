'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// Entorno aislado para pruebas (base y archivos temporales)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_CLIENT = process.env.TEST_DB_CLIENT || 'sqlite';
if (process.env.DB_CLIENT === 'pg') process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.SQLITE_FILENAME = path.join(tmp, 'test.sqlite');
process.env.STORAGE_DIR = path.join(tmp, 'storage');
process.env.BCRYPT_ROUNDS = '4';
process.env.NOTIFY_DRIVER = 'log';
process.env.DOTENV_PATH = path.join(tmp, 'none.env');

const request = require('supertest');
const sharp = require('sharp');
const db = require('../src/db/knex');
const createApp = require('../src/app');
const users = require('../src/services/users');

const PASSWORD = 'PruebaSegura123';

async function setup() {
  if (db.isPg) { await db.migrate.rollback(undefined, true); }
  await db.migrate.latest();
  const mk = (username, full_name, role) => users.createUser({ username, full_name, role, password: PASSWORD }, null);
  const ids = {
    admin: await mk('admin.test', 'Ana Administradora', 'admin'),
    tech: await mk('tecnico.test', 'Tomás Técnico', 'tecnico'),
    tech2: await mk('tecnico2.test', 'Teresa Técnica', 'tecnico'),
    sales1: await mk('vendedor1.test', 'Valeria Vendedora', 'comercial'),
    sales2: await mk('vendedor2.test', 'Víctor Vendedor', 'comercial'),
  };
  return { app: createApp(), ids };
}

function csrfFrom(html) {
  const m = /name="_csrf" value="([a-f0-9]+)"/.exec(html);
  if (!m) throw new Error('No se encontró token CSRF');
  return m[1];
}

/** Agente con sesión propia y token CSRF. */
async function agent(app, loginAs) {
  const a = request.agent(app);
  if (loginAs) {
    let r = await a.get('/acceso');
    r = await a.post('/acceso').type('form').send({ _csrf: csrfFrom(r.text), username: loginAs, password: PASSWORD });
    if (r.status !== 303 || r.headers.location === '/acceso') throw new Error(`Login falló para ${loginAs}`);
  }
  const page = await a.get(loginAs ? '/panel/tickets' : '/seguimiento');
  a.csrf = csrfFrom(page.text);
  a.refresh = async (url) => { const r = await a.get(url); a.csrf = csrfFrom(r.text); return r; };
  /** POST de formulario; devuelve la respuesta (303 = éxito, JSON con error si falla). */
  a.form = (url, data = {}) => a.post(url).set('Accept', 'application/json').type('form').send({ _csrf: a.csrf, ...data });
  a.multipart = (url, fields = {}, files = []) => {
    let r = a.post(url).set('Accept', 'application/json').field('_csrf', a.csrf);
    const add = (k, v) => { r = r.field(k, String(v)); };
    const walk = (prefix, v) => {
      if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => walk(prefix ? `${prefix}[${k}]` : k, x));
      else add(prefix, v);
    };
    walk('', fields);
    for (const f of files) r = r.attach(f.field || 'files', f.buffer, f.name);
    return r;
  };
  return a;
}

const jpeg = (color = '#c00') => sharp({ create: { width: 640, height: 480, channels: 3, background: color } }).jpeg().toBuffer();
async function signaturePng() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="150"><path d="M20 100 C 80 20, 120 140, 180 60 S 300 120, 380 40" stroke="#000" stroke-width="4" fill="none"/></svg>';
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return `data:image/png;base64,${buf.toString('base64')}`;
}
const expectOk = (res, msg) => {
  if (res.status !== 303) throw new Error(`${msg}: esperaba 303, obtuvo ${res.status} ${JSON.stringify(res.body || res.text).slice(0, 300)}`);
};

module.exports = { setup, agent, csrfFrom, jpeg, signaturePng, expectOk, db, PASSWORD, tmp };
