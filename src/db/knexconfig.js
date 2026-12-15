'use strict';
const fs = require('fs');
const path = require('path');
const config = require('../config');

function knexConfig() {
  const common = {
    migrations: { directory: path.join(__dirname, 'migrations'), tableName: 'knex_migrations' },
    seeds: { directory: path.join(__dirname, 'seeds') },
  };
  if (config.db.client === 'pg') {
    if (!config.db.url) throw new Error('DATABASE_URL es obligatorio cuando DB_CLIENT=pg');
    // Las columnas DATE se manejan como texto 'AAAA-MM-DD' (igual que en SQLite), sin conversión de zona horaria.
    require('pg').types.setTypeParser(1082, (v) => v);
    return { client: 'pg', connection: config.db.url, pool: { min: 0, max: 10 }, ...common };
  }
  const file = config.db.sqliteFile;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  return {
    client: 'better-sqlite3',
    connection: { filename: file },
    useNullAsDefault: true,
    pool: {
      afterCreate(conn, done) {
        conn.pragma('foreign_keys = ON');
        conn.pragma('journal_mode = WAL');
        done();
      },
    },
    ...common,
  };
}
module.exports = knexConfig;
