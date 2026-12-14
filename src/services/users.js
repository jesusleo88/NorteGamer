'use strict';
const db = require('../db/knex');
const { hashSecret, verifySecret } = require('../lib/security');
const { parse, z, reqStr, email, optStr } = require('../lib/validation');
const { ROLES } = require('../lib/catalog');
const { nowIso } = require('../lib/format');
const { conflict, badRequest } = require('../lib/errors');
const { audit } = require('../lib/audit');

const PASSWORD_RULE = 'La contraseña debe tener al menos 10 caracteres e incluir letras y números.';
const strongPassword = (p) => typeof p === 'string' && p.length >= 10 && /[A-Za-z]/.test(p) && /\d/.test(p);

const userSchema = z.object({
  username: z.preprocess((v) => String(v ?? '').trim().toLowerCase(), z.string().regex(/^[a-z0-9._-]{3,60}$/, 'Usuario: 3 a 60 caracteres (letras, números, punto, guion).')),
  full_name: reqStr(3, 120, 'Ingresá el nombre completo'),
  role: z.enum(Object.keys(ROLES), { error: 'Rol inválido.' }),
  email: email(false), phone: optStr(40), password: z.string().optional(),
});

async function createUser(input, actor, { isDemo = false, skipPolicy = false } = {}) {
  const d = parse(userSchema, input);
  if (!skipPolicy && !strongPassword(d.password)) throw badRequest(PASSWORD_RULE);
  if (await db('users').where({ username: d.username }).first()) throw conflict('Ese nombre de usuario ya existe.');
  const id = await db.insertId('users', { username: d.username, full_name: d.full_name, role: d.role, email: d.email || null, phone: d.phone || null, password_hash: await hashSecret(d.password), active: true, is_demo: isDemo, created_at: nowIso(), updated_at: nowIso() });
  if (actor) await audit(actor, 'usuario.crear', { entity: 'user', entityId: id, details: { username: d.username, role: d.role } });
  return id;
}

async function setPassword(userId, password, actor) {
  if (!strongPassword(password)) throw badRequest(PASSWORD_RULE);
  await db('users').where({ id: userId }).update({ password_hash: await hashSecret(password), updated_at: nowIso() });
  if (actor) await audit(actor, 'usuario.cambiar_clave', { entity: 'user', entityId: userId });
}

async function setActive(userId, active, actor) {
  if (actor.userId === userId) throw badRequest('No podés desactivar tu propio usuario.');
  await db('users').where({ id: userId }).update({ active, updated_at: nowIso() });
  if (!active) await db('sessions').where('sess', 'like', `%"userId":${userId},%`).del();
  await audit(actor, active ? 'usuario.activar' : 'usuario.desactivar', { entity: 'user', entityId: userId });
}

/** Login con tiempo constante aproximado (evita enumerar usuarios). */
async function authenticate(username, password) {
  const u = await db('users').where({ username: String(username || '').trim().toLowerCase() }).first();
  const ok = await verifySecret(password, u ? u.password_hash : '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5nXnYhQ0X0sYb6d2rQd5Qq6zj3mQ3mW');
  if (!u || !ok || !u.active) return null;
  await db('users').where({ id: u.id }).update({ last_login_at: nowIso() });
  return u;
}

module.exports = { createUser, setPassword, setActive, authenticate, strongPassword, PASSWORD_RULE };
