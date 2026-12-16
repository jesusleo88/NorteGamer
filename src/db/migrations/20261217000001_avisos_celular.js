'use strict';
/** Avisos al celular del cliente: suscripciones a notificaciones push y ajustes internos (claves VAPID). */
exports.up = async (knex) => {
  await knex.schema.createTable('push_subscriptions', (t) => {
    t.increments('id');
    t.integer('client_id').unsigned().notNullable().references('clients.id').onDelete('CASCADE');
    t.integer('ticket_id').unsigned().references('tickets.id').onDelete('SET NULL');
    t.string('endpoint', 1000).notNullable().unique();
    t.text('keys_json').notNullable();
    t.string('user_agent', 300);
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.timestamp('last_success_at', { useTz: true }).nullable();
    t.index(['client_id']);
  });
  await knex.schema.createTable('app_settings', (t) => {
    t.string('key', 80).primary();
    t.text('value').notNullable();
  });
};
exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('push_subscriptions');
  await knex.schema.dropTableIfExists('app_settings');
};
