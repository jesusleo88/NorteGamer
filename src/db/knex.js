'use strict';
const knexLib = require('knex');
const knexConfig = require('./knexconfig');

const db = knexLib(knexConfig());
db.isPg = db.client.config.client === 'pg';

/** Inserta y devuelve el id numérico (compatible SQLite / PostgreSQL). */
db.insertId = async function insertId(table, data, trx) {
  const q = (trx || db)(table).insert(data).returning('id');
  const res = await q;
  const first = res[0];
  return typeof first === 'object' ? first.id : first;
};

module.exports = db;
