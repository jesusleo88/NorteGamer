'use strict';
const config = require('./config');
const db = require('./db/knex');
const createApp = require('./app');

(async () => {
  await db.migrate.latest();
  const app = createApp();
  app.listen(config.port, () => console.log(`[${config.brand.name}] servidor en ${config.appUrl} (puerto ${config.port}, base ${config.db.client})`));
})().catch((e) => { console.error(e); process.exit(1); });
