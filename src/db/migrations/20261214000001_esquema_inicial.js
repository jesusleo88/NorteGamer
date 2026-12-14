'use strict';
/**
 * Esquema inicial – Etapa 1: circuito de reparación.
 * Importes monetarios en centavos (enteros) para evitar errores de redondeo.
 * Fechas en UTC (ISO 8601); la interfaz las muestra en hora de Argentina.
 */
exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => {
    const c = t.timestamp(name, { useTz: true });
    return nullable ? c.nullable() : c.notNullable().defaultTo(knex.fn.now());
  };

  await knex.schema.createTable('users', (t) => {
    t.increments('id');
    t.string('username', 60).notNullable().unique();
    t.string('password_hash', 100).notNullable();
    t.string('full_name', 120).notNullable();
    t.string('role', 20).notNullable(); // admin | tecnico | comercial
    t.string('email', 160);
    t.string('phone', 40);
    t.boolean('active').notNullable().defaultTo(true);
    t.boolean('is_demo').notNullable().defaultTo(false);
    ts(t, 'last_login_at');
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
  });

  await knex.schema.createTable('sessions', (t) => {
    t.string('sid', 128).primary();
    t.text('sess').notNullable();
    t.bigInteger('expires_at').notNullable().index();
  });

  await knex.schema.createTable('clients', (t) => {
    t.increments('id');
    t.string('first_name', 80).notNullable();
    t.string('last_name', 80).notNullable();
    t.string('doc_number', 20); // DNI o CUIT (solo dígitos)
    t.string('email', 160);
    t.string('phone', 40).notNullable();
    t.string('address', 200);
    t.string('city', 100);
    t.text('notes');
    t.string('source', 20).notNullable().defaultTo('web'); // web | comercial | admin
    t.integer('captured_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.integer('created_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.boolean('privacy_consent').notNullable().defaultTo(false);
    ts(t, 'privacy_consent_at');
    t.boolean('is_demo').notNullable().defaultTo(false);
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    t.index(['doc_number']);
    t.index(['captured_by_user_id']);
  });

  await knex.schema.createTable('ticket_sequences', (t) => {
    t.integer('year').primary();
    t.integer('last_value').notNullable().defaultTo(0);
  });

  await knex.schema.createTable('tickets', (t) => {
    t.increments('id');
    t.string('number', 20).notNullable().unique(); // PC-2026-0001
    t.integer('client_id').unsigned().notNullable().references('clients.id').onDelete('RESTRICT');
    t.string('service_type', 40).notNullable();
    t.text('problem_description').notNullable();
    t.string('status', 30).notNullable().defaultTo('solicitud');
    t.string('priority', 10).notNullable().defaultTo('normal');
    t.string('access_code_hash', 100).notNullable();
    t.boolean('pickup_requested').notNullable().defaultTo(false);
    t.string('pickup_address', 200);
    t.string('pickup_availability', 200);
    t.string('channel', 20).notNullable().defaultTo('web'); // web | comercial | admin
    t.integer('seller_id').unsigned().references('users.id').onDelete('SET NULL');
    t.integer('technician_id').unsigned().references('users.id').onDelete('SET NULL');
    t.integer('created_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.boolean('is_demo').notNullable().defaultTo(false);
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    ts(t, 'closed_at');
    t.index(['status']);
    t.index(['client_id']);
    t.index(['technician_id']);
    t.index(['seller_id']);
  });

  await knex.schema.createTable('equipment', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().unique().references('tickets.id').onDelete('CASCADE');
    t.integer('client_id').unsigned().notNullable().references('clients.id').onDelete('RESTRICT');
    t.string('type', 30).notNullable(); // pc_escritorio | pc_gamer | notebook | all_in_one | otro
    t.string('brand', 80);
    t.string('model', 120);
    t.string('serial_number', 120);
    t.string('operating_system', 80);
    t.string('cpu', 120);
    t.string('gpu', 120);
    t.string('ram', 120);
    t.string('storage', 160);
    t.string('motherboard', 120);
    t.string('psu', 120);
    t.string('case_desc', 120);
    t.text('other_specs');
    t.text('physical_condition'); // estado físico (texto, registrado en recepción)
    t.text('physical_checklist'); // JSON: { carcasa: 'ok'|'detalle'..., }
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
  });

  // Inventario: componentes y accesorios (recepción), problemas/componentes detectados (diagnóstico)
  await knex.schema.createTable('components', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.integer('equipment_id').unsigned().notNullable().references('equipment.id').onDelete('CASCADE');
    t.string('kind', 20).notNullable(); // componente | accesorio
    t.string('category', 60).notNullable();
    t.string('description', 200).notNullable();
    t.string('serial', 120);
    t.string('condition', 30); // bueno | regular | danado | no_verificado
    t.string('stage', 20).notNullable(); // recepcion | diagnostico
    t.text('notes');
    t.integer('created_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('attachments', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.string('category', 30).notNullable(); // solicitud | recepcion | diagnostico | reparacion | calidad | devolucion | informe_hardware | documento
    t.string('original_name', 200).notNullable();
    t.string('storage_key', 200).notNullable();
    t.string('thumb_key', 200);
    t.string('mime', 100).notNullable();
    t.integer('size_bytes').notNullable();
    t.string('sha256', 64).notNullable();
    t.boolean('is_image').notNullable().defaultTo(false);
    t.boolean('visible_to_client').notNullable().defaultTo(true);
    t.string('caption', 200);
    t.integer('uploaded_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.boolean('uploaded_by_client').notNullable().defaultTo(false);
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('quotes', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.integer('version').notNullable();
    t.string('status', 20).notNullable().defaultTo('borrador'); // borrador | enviado | aceptado | rechazado | reemplazado
    t.bigInteger('subtotal_cents').notNullable().defaultTo(0);
    t.bigInteger('discount_cents').notNullable().defaultTo(0);
    t.bigInteger('total_cents').notNullable().defaultTo(0);
    t.integer('valid_days').notNullable().defaultTo(7);
    t.string('estimated_time', 80);
    t.string('warranty', 120);
    t.text('notes');
    t.integer('created_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'sent_at');
    ts(t, 'decided_at');
    t.text('rejection_reason');
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    t.unique(['ticket_id', 'version']);
  });

  await knex.schema.createTable('quote_items', (t) => {
    t.increments('id');
    t.integer('quote_id').unsigned().notNullable().references('quotes.id').onDelete('CASCADE');
    t.string('item_type', 20).notNullable(); // mano_obra | repuesto | servicio
    t.string('description', 200).notNullable();
    t.decimal('quantity', 10, 2).notNullable().defaultTo(1);
    t.bigInteger('unit_price_cents').notNullable();
    t.bigInteger('line_total_cents').notNullable();
    t.integer('position').notNullable().defaultTo(0);
  });

  // Documentos versionados (snapshot inmutable + hash). Los PDF se generan desde el snapshot.
  await knex.schema.createTable('documents', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.string('type', 30).notNullable(); // presupuesto | autorizacion_adicional | acta_recepcion | orden_trabajo | informe_tecnico | acta_devolucion
    t.string('code', 40).notNullable(); // p.ej. PC-2026-0001-AR-v1
    t.integer('version').notNullable();
    t.text('content_json').notNullable();
    t.string('content_hash', 64).notNullable();
    t.string('status', 20).notNullable(); // emitido | pendiente_firma | firmado | anulado
    t.boolean('requires_signature').notNullable().defaultTo(false);
    t.integer('related_id'); // quote_id / authorization_id / work_order_id según tipo
    t.integer('created_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'created_at', false);
    t.unique(['ticket_id', 'type', 'version']);
  });

  await knex.schema.createTable('signatures', (t) => {
    t.increments('id');
    t.integer('document_id').unsigned().notNullable().references('documents.id').onDelete('CASCADE');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.string('signer_role', 20).notNullable(); // cliente | responsable
    t.string('signer_name', 160).notNullable();
    t.string('signer_doc', 20);
    t.string('decision', 20).notNullable().defaultTo('conforme'); // conforme | aceptado | rechazado
    t.string('channel', 20).notNullable(); // portal | presencial
    t.string('signature_key', 200); // imagen PNG del trazo
    t.text('declaration').notNullable(); // texto exacto aceptado
    t.integer('document_version').notNullable();
    t.string('document_hash', 64).notNullable();
    t.string('ip', 64);
    t.string('user_agent', 300);
    t.integer('captured_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'signed_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('authorizations', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.string('type', 30).notNullable(); // presupuesto | trabajo_adicional
    t.integer('quote_id').unsigned().references('quotes.id').onDelete('SET NULL');
    t.text('description').notNullable();
    t.bigInteger('amount_cents').notNullable().defaultTo(0);
    t.string('status', 20).notNullable().defaultTo('pendiente'); // pendiente | aprobada | rechazada
    t.integer('requested_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.integer('document_id').unsigned().references('documents.id').onDelete('SET NULL');
    t.string('decided_by_name', 160);
    t.text('decision_notes');
    ts(t, 'decided_at');
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('diagnoses', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.integer('technician_id').unsigned().references('users.id').onDelete('SET NULL');
    t.text('findings').notNullable();
    t.text('problems_found');
    t.text('recommendation');
    t.string('test_results', 500);
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('work_orders', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().unique().references('tickets.id').onDelete('CASCADE');
    t.string('number', 30).notNullable().unique(); // OT-PC-2026-0001
    t.integer('technician_id').unsigned().references('users.id').onDelete('SET NULL');
    t.text('instructions');
    t.text('authorized_scope').notNullable(); // JSON con ítems autorizados
    t.string('status', 20).notNullable().defaultTo('abierta'); // abierta | en_curso | completada
    t.integer('created_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'created_at', false);
    ts(t, 'completed_at');
  });

  await knex.schema.createTable('work_tasks', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.integer('work_order_id').unsigned().notNullable().references('work_orders.id').onDelete('CASCADE');
    t.integer('technician_id').unsigned().references('users.id').onDelete('SET NULL');
    t.string('description', 300).notNullable();
    t.integer('minutes').notNullable().defaultTo(0);
    t.text('notes');
    ts(t, 'performed_at', false);
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('parts_used', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.integer('work_order_id').unsigned().references('work_orders.id').onDelete('SET NULL');
    t.string('description', 200).notNullable();
    t.decimal('quantity', 10, 2).notNullable().defaultTo(1);
    t.string('serial', 120);
    t.string('origin', 30).notNullable().defaultTo('stock'); // stock | compra | cliente
    t.integer('technician_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('quality_checks', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.integer('technician_id').unsigned().references('users.id').onDelete('SET NULL');
    t.text('checklist_json').notNullable();
    t.string('result', 20).notNullable(); // aprobado | rechazado
    t.string('max_cpu_temp', 20);
    t.string('max_gpu_temp', 20);
    t.string('stress_minutes', 20);
    t.text('notes');
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('payments', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('RESTRICT');
    t.bigInteger('amount_cents').notNullable();
    t.string('method', 30).notNullable(); // efectivo | transferencia | debito | credito | mercadopago | otro
    t.string('reference', 120);
    t.text('notes');
    t.integer('received_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.string('status', 20).notNullable().defaultTo('registrado'); // registrado | anulado
    t.text('void_reason');
    ts(t, 'paid_at', false);
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  // Movimientos físicos del equipo: retiro/recepción (ingreso) y entrega (egreso)
  await knex.schema.createTable('deliveries', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.string('direction', 10).notNullable(); // ingreso | egreso
    t.string('modality', 20).notNullable(); // mostrador | domicilio
    t.string('status', 20).notNullable().defaultTo('programado'); // programado | completado | cancelado
    ts(t, 'scheduled_at');
    t.string('address', 200);
    t.string('contact_name', 160);
    t.integer('performed_by_user_id').unsigned().references('users.id').onDelete('SET NULL');
    ts(t, 'completed_at');
    t.text('notes');
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('status_history', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().notNullable().references('tickets.id').onDelete('CASCADE');
    t.string('from_status', 30);
    t.string('to_status', 30).notNullable();
    t.string('event', 60).notNullable();
    t.integer('user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.string('actor_label', 160).notNullable();
    t.text('notes');
    t.boolean('visible_to_client').notNullable().defaultTo(true);
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
  });

  await knex.schema.createTable('audit_log', (t) => {
    t.increments('id');
    t.integer('user_id').unsigned().references('users.id').onDelete('SET NULL');
    t.string('actor_type', 20).notNullable(); // staff | cliente | sistema | anonimo
    t.string('actor_label', 160);
    t.string('action', 80).notNullable();
    t.string('entity', 40);
    t.integer('entity_id');
    t.integer('ticket_id');
    t.string('ip', 64);
    t.text('details_json');
    ts(t, 'created_at', false);
    t.index(['ticket_id']);
    t.index(['created_at']);
  });

  // Panel comercial
  await knex.schema.createTable('sales', (t) => {
    t.increments('id');
    t.integer('seller_id').unsigned().notNullable().references('users.id').onDelete('RESTRICT');
    t.integer('client_id').unsigned().notNullable().references('clients.id').onDelete('RESTRICT');
    t.integer('ticket_id').unsigned().references('tickets.id').onDelete('SET NULL');
    t.string('concept', 200).notNullable();
    t.bigInteger('amount_cents').notNullable();
    t.text('notes');
    ts(t, 'sold_at', false);
    ts(t, 'created_at', false);
    t.index(['seller_id']);
  });

  await knex.schema.createTable('followups', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().references('tickets.id').onDelete('CASCADE');
    t.integer('client_id').unsigned().notNullable().references('clients.id').onDelete('CASCADE');
    t.integer('user_id').unsigned().notNullable().references('users.id').onDelete('RESTRICT');
    t.string('contact_channel', 20).notNullable(); // telefono | whatsapp | email | presencial
    t.text('notes').notNullable();
    ts(t, 'next_contact_at');
    ts(t, 'created_at', false);
  });

  // Cola de notificaciones (preparada para email / WhatsApp en etapas futuras)
  await knex.schema.createTable('notifications', (t) => {
    t.increments('id');
    t.integer('ticket_id').unsigned().references('tickets.id').onDelete('CASCADE');
    t.string('channel', 20).notNullable(); // email | whatsapp | log
    t.string('recipient', 160);
    t.string('template', 60).notNullable();
    t.text('payload_json');
    t.string('status', 20).notNullable().defaultTo('pendiente'); // pendiente | enviado | registrado | error
    t.text('error');
    ts(t, 'sent_at');
    ts(t, 'created_at', false);
  });
};

exports.down = async function down(knex) {
  const tables = ['notifications', 'followups', 'sales', 'audit_log', 'status_history', 'deliveries', 'payments',
    'quality_checks', 'parts_used', 'work_tasks', 'work_orders', 'diagnoses', 'authorizations', 'signatures',
    'documents', 'quote_items', 'quotes', 'attachments', 'components', 'equipment', 'tickets', 'ticket_sequences',
    'clients', 'sessions', 'users'];
  for (const t of tables) await knex.schema.dropTableIfExists(t);
};
