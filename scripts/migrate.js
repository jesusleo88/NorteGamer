'use strict';
const db = require('../src/db/knex');
(async () => {
  const cmd = process.argv[2] || 'latest';
  const [batch, list] = cmd === 'rollback' ? await db.migrate.rollback() : await db.migrate.latest();
  console.log(`Migraciones (${cmd}) – lote ${batch}:`, list.length ? list.join(', ') : 'sin cambios');
  await db.destroy();
})().catch((e) => { console.error(e); process.exit(1); });
