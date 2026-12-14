'use strict';
/** Crea el primer administrador real. Uso:
 *  ADMIN_USERNAME=juan ADMIN_PASSWORD='...' ADMIN_NAME='Juan Pérez' npm run create-admin */
const db = require('../src/db/knex');
const users = require('../src/services/users');
(async () => {
  await db.migrate.latest();
  const { ADMIN_USERNAME, ADMIN_PASSWORD, ADMIN_NAME, ADMIN_EMAIL } = process.env;
  if (!ADMIN_USERNAME || !ADMIN_PASSWORD || !ADMIN_NAME) {
    console.error('Definí ADMIN_USERNAME, ADMIN_PASSWORD y ADMIN_NAME como variables de entorno.');
    process.exit(1);
  }
  const id = await users.createUser({ username: ADMIN_USERNAME, password: ADMIN_PASSWORD, full_name: ADMIN_NAME, email: ADMIN_EMAIL || '', role: 'admin' }, { type: 'sistema', label: 'create-admin' });
  console.log(`Administrador creado (id ${id}): ${ADMIN_USERNAME}`);
  await db.destroy();
})().catch((e) => { console.error(e.message); process.exit(1); });
