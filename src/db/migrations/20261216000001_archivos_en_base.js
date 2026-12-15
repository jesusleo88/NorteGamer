'use strict';
/** Archivos guardados en la base (driver STORAGE_DRIVER=db), para hostings sin disco persistente. */
exports.up = (knex) => knex.schema.createTable('file_blobs', (t) => {
  t.string('key', 300).primary();
  t.binary('data').notNullable();
  t.integer('size').notNullable();
  t.string('created_at', 40).notNullable();
});
exports.down = (knex) => knex.schema.dropTableIfExists('file_blobs');
