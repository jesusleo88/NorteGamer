'use strict';
const config = require('./config');
const db = require('./db/knex');
const createApp = require('./app');

/** Si no hay ningún administrador y están ADMIN_USERNAME / ADMIN_PASSWORD, lo crea al arrancar (hostings sin terminal). */
async function bootstrapAdmin() {
  const { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_NAME, ADMIN_EMAIL } = process.env;
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD) return;
  if (await db('users').where({ role: 'admin', active: true }).first()) return;
  const users = require('./services/users');
  await users.createUser({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD, full_name: ADMIN_NAME || 'Administrador', email: ADMIN_EMAIL || '', role: 'admin' }, { type: 'sistema', label: 'arranque' });
  console.log(`Administrador inicial creado: ${ADMIN_USERNAME}. Ya podés borrar ADMIN_PASSWORD de las variables de entorno.`);
}

(async () => {
  await db.migrate.latest();
  await bootstrapAdmin();
  const app = createApp();
  app.listen(config.port, () => console.log(`[${config.brand.name}] servidor en ${config.appUrl} (puerto ${config.port}, base ${config.db.client})`));
})().catch((e) => { console.error(e); process.exit(1); });
