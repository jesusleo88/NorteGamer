'use strict';
/**
 * Etapa 2 – Tienda online, inventario, consignaciones, PC armadas, consultas y ventas.
 * Reutiliza `users` (vendedores, administradores, técnicos) y `clients` (compradores y propietarios).
 * Importes en centavos; porcentajes en puntos básicos (1500 = 15 %).
 */
exports.up = async function up(knex) {
  const ts = (t, name, nullable = true) => {
    const c = t.timestamp(name, { useTz: true });
    return nullable ? c.nullable() : c.notNullable().defaultTo(knex.fn.now());
  };
  const user = (t, name) => t.integer(name).unsigned().references('users.id').onDelete('SET NULL');

  // Numeración correlativa genérica (códigos internos, consignaciones, ventas, liquidaciones)
  await knex.schema.createTable('sequences', (t) => {
    t.string('key', 40).primary();
    t.integer('last_value').notNullable().defaultTo(0);
  });

  await knex.schema.createTable('products', (t) => {
    t.increments('id');
    t.string('code', 20).notNullable().unique(); // GPU-0001
    t.string('kind', 20).notNullable().defaultTo('componente'); // componente | pc_armada | equipo
    t.string('category', 30).notNullable();
    t.string('title', 160).notNullable();
    t.string('brand', 80);
    t.string('model', 120);
    t.string('serial_number', 120);
    t.string('condition', 20).notNullable(); // nuevo | usado | reacondicionado
    t.string('usage_time', 120); // tiempo de uso, si se conoce
    t.text('specs_json'); // [{ label, value }] — solo lo cargado por el personal
    t.text('description'); // observaciones públicas
    t.text('internal_notes');
    t.string('warranty', 200);
    t.text('sale_conditions');
    t.string('ownership', 20).notNullable(); // propio | consignacion
    t.string('origin', 30).notNullable(); // compra_reventa | compra_usado | reacondicionado | armado | consignacion
    t.boolean('is_unique').notNullable().defaultTo(true); // unidad única (usados, consignación, PC armadas)
    t.integer('stock_qty').notNullable().defaultTo(0);
    t.bigInteger('cost_cents'); // costo de adquisición unitario (propio); null en consignación
    t.bigInteger('price_cents'); // precio de venta / publicación
    t.string('location', 120); // ubicación física
    ts(t, 'received_at');
    t.string('status', 20).notNullable().defaultTo('borrador');
    t.boolean('featured').notNullable().defaultTo(false);
    ts(t, 'published_at');
    ts(t, 'sold_at');
    t.string('reserved_for', 160);
    ts(t, 'reserved_until');
    user(t, 'reserved_by_user_id');
    t.integer('views_count').notNullable().defaultTo(0);
    t.integer('whatsapp_clicks').notNullable().defaultTo(0);
    t.boolean('is_demo').notNullable().defaultTo(false);
    user(t, 'created_by_user_id');
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    t.index(['status']);
    t.index(['category']);
    t.index(['ownership']);
  });

  await knex.schema.createTable('product_photos', (t) => {
    t.increments('id');
    t.integer('product_id').unsigned().notNullable().references('products.id').onDelete('CASCADE');
    t.string('storage_key', 200).notNullable();
    t.string('thumb_key', 200);
    t.string('original_name', 200).notNullable();
    t.string('sha256', 64).notNullable();
    t.integer('size_bytes').notNullable();
    t.integer('position').notNullable().defaultTo(0);
    user(t, 'uploaded_by_user_id');
    ts(t, 'created_at', false);
    t.index(['product_id']);
  });

  // Pruebas realizadas: solo lo registrado acá se muestra como "probado"
  await knex.schema.createTable('product_tests', (t) => {
    t.increments('id');
    t.integer('product_id').unsigned().notNullable().references('products.id').onDelete('CASCADE');
    t.string('test_name', 160).notNullable();
    t.string('result', 20).notNullable(); // ok | observacion | falla
    t.text('details');
    user(t, 'performed_by_user_id');
    ts(t, 'performed_at', false);
    ts(t, 'created_at', false);
    t.index(['product_id']);
  });

  await knex.schema.createTable('inventory_movements', (t) => {
    t.increments('id');
    t.integer('product_id').unsigned().notNullable().references('products.id').onDelete('CASCADE');
    t.string('type', 30).notNullable();
    t.integer('quantity').notNullable(); // con signo
    t.integer('stock_after').notNullable();
    t.bigInteger('unit_cost_cents');
    t.string('reference_type', 30); // compra | venta | consignacion | armado
    t.integer('reference_id');
    t.text('notes');
    user(t, 'user_id');
    ts(t, 'created_at', false);
    t.index(['product_id']);
    t.index(['created_at']);
  });

  await knex.schema.createTable('purchases', (t) => {
    t.increments('id');
    t.integer('product_id').unsigned().notNullable().references('products.id').onDelete('RESTRICT');
    t.string('supplier', 160).notNullable();
    t.string('supplier_doc', 20);
    t.integer('quantity').notNullable();
    t.bigInteger('unit_cost_cents').notNullable();
    t.bigInteger('total_cents').notNullable();
    t.string('invoice_ref', 80);
    t.text('notes');
    ts(t, 'purchased_at', false);
    user(t, 'user_id');
    ts(t, 'created_at', false);
    t.index(['product_id']);
  });

  await knex.schema.createTable('consignments', (t) => {
    t.increments('id');
    t.string('number', 20).notNullable().unique(); // CS-2026-0001
    t.integer('product_id').unsigned().notNullable().unique().references('products.id').onDelete('RESTRICT');
    t.integer('owner_client_id').unsigned().notNullable().references('clients.id').onDelete('RESTRICT');
    t.string('access_code_hash', 100).notNullable();
    t.text('physical_condition').notNullable();
    t.text('accessories');
    ts(t, 'received_at', false);
    // Condiciones acordadas (obligatorias para aprobar y publicar)
    t.bigInteger('agreed_price_cents'); // precio mínimo de venta acordado con el propietario
    t.bigInteger('list_price_cents'); // precio de publicación
    t.string('commission_type', 20); // porcentaje | fijo
    t.integer('commission_rate_bp'); // 1500 = 15 %
    t.bigInteger('commission_fixed_cents');
    t.date('deadline_at'); // fecha límite del acuerdo
    t.text('terms_notes');
    ts(t, 'terms_set_at');
    t.string('status', 30).notNullable().defaultTo('recibido');
    // Resultado de la venta (se completa al vender)
    t.integer('sale_id');
    t.bigInteger('sale_price_cents');
    t.bigInteger('commission_cents');
    t.bigInteger('owner_amount_cents');
    user(t, 'received_by_user_id');
    t.boolean('is_demo').notNullable().defaultTo(false);
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    ts(t, 'closed_at');
    t.index(['status']);
    t.index(['owner_client_id']);
  });

  await knex.schema.createTable('consignment_events', (t) => {
    t.increments('id');
    t.integer('consignment_id').unsigned().notNullable().references('consignments.id').onDelete('CASCADE');
    t.string('from_status', 30);
    t.string('to_status', 30).notNullable();
    t.string('event', 60).notNullable();
    user(t, 'user_id');
    t.string('actor_label', 160).notNullable();
    t.text('notes');
    t.boolean('visible_to_owner').notNullable().defaultTo(true);
    ts(t, 'created_at', false);
    t.index(['consignment_id']);
  });

  await knex.schema.createTable('consignment_settlements', (t) => {
    t.increments('id');
    t.string('number', 20).notNullable().unique(); // LQ-2026-0001
    t.integer('consignment_id').unsigned().notNullable().unique().references('consignments.id').onDelete('RESTRICT');
    t.integer('sale_id').notNullable();
    t.bigInteger('sale_price_cents').notNullable();
    t.bigInteger('commission_cents').notNullable();
    t.bigInteger('owner_amount_cents').notNullable();
    t.string('method', 30).notNullable();
    t.string('reference', 120);
    t.text('notes');
    ts(t, 'paid_at', false);
    user(t, 'user_id');
    ts(t, 'created_at', false);
  });

  // Documentos de la tienda (snapshot inmutable + hash, igual que los documentos de tickets)
  await knex.schema.createTable('shop_documents', (t) => {
    t.increments('id');
    t.string('type', 40).notNullable(); // consignacion_recepcion | consignacion_liquidacion | venta_comprobante
    t.string('code', 40).notNullable().unique();
    t.integer('version').notNullable();
    t.string('entity_type', 20).notNullable(); // consignacion | venta
    t.integer('entity_id').notNullable();
    t.text('content_json').notNullable();
    t.string('content_hash', 64).notNullable();
    t.string('status', 20).notNullable().defaultTo('emitido'); // emitido | reemplazado | anulado
    user(t, 'created_by_user_id');
    ts(t, 'created_at', false);
    t.index(['entity_type', 'entity_id']);
  });

  await knex.schema.createTable('pc_builds', (t) => {
    t.increments('id');
    t.integer('product_id').unsigned().notNullable().unique().references('products.id').onDelete('CASCADE');
    t.bigInteger('labor_cents').notNullable().defaultTo(0);
    t.bigInteger('other_costs_cents').notNullable().defaultTo(0);
    t.string('other_costs_detail', 300);
    t.text('notes');
    user(t, 'created_by_user_id');
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
  });

  await knex.schema.createTable('pc_build_parts', (t) => {
    t.increments('id');
    t.integer('build_id').unsigned().notNullable().references('pc_builds.id').onDelete('CASCADE');
    t.string('slot', 20).notNullable();
    t.string('description', 200).notNullable();
    t.string('source', 20).notNullable(); // inventario | externo
    t.integer('source_product_id').unsigned().references('products.id').onDelete('SET NULL');
    t.integer('quantity').notNullable().defaultTo(1);
    t.bigInteger('cost_cents').notNullable().defaultTo(0); // costo unitario
    t.integer('position').notNullable().defaultTo(0);
    t.index(['build_id']);
  });

  await knex.schema.createTable('inquiries', (t) => {
    t.increments('id');
    t.integer('product_id').unsigned().references('products.id').onDelete('SET NULL');
    t.string('name', 120).notNullable();
    t.string('phone', 40);
    t.string('email', 160);
    t.text('message').notNullable();
    t.string('channel', 20).notNullable().defaultTo('web');
    t.string('status', 20).notNullable().defaultTo('nueva');
    user(t, 'assigned_user_id');
    t.integer('client_id').unsigned().references('clients.id').onDelete('SET NULL');
    t.text('response_notes');
    t.boolean('privacy_consent').notNullable().defaultTo(false);
    t.string('ip', 64);
    t.boolean('is_demo').notNullable().defaultTo(false);
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    t.index(['status']);
    t.index(['product_id']);
  });

  await knex.schema.createTable('shop_sales', (t) => {
    t.increments('id');
    t.string('number', 20).notNullable().unique(); // VT-2026-0001
    t.integer('client_id').unsigned().notNullable().references('clients.id').onDelete('RESTRICT');
    t.integer('seller_id').unsigned().notNullable().references('users.id').onDelete('RESTRICT');
    t.integer('inquiry_id').unsigned().references('inquiries.id').onDelete('SET NULL');
    t.string('access_code_hash', 100).notNullable();
    ts(t, 'sold_at', false);
    t.bigInteger('subtotal_cents').notNullable();
    t.bigInteger('discount_cents').notNullable().defaultTo(0);
    t.bigInteger('total_cents').notNullable();
    t.string('payment_method', 30).notNullable(); // medio de pago acordado
    t.string('payment_status', 20).notNullable().defaultTo('pendiente'); // pendiente | parcial | pagado
    t.bigInteger('paid_cents').notNullable().defaultTo(0);
    t.string('delivery_status', 20).notNullable().defaultTo('pendiente'); // pendiente | entregado
    ts(t, 'delivered_at');
    t.text('delivery_notes');
    t.string('status', 20).notNullable().defaultTo('confirmada'); // confirmada | anulada
    t.text('cancel_reason');
    ts(t, 'cancelled_at');
    t.text('notes');
    user(t, 'created_by_user_id');
    t.boolean('is_demo').notNullable().defaultTo(false);
    ts(t, 'created_at', false);
    ts(t, 'updated_at', false);
    t.index(['seller_id']);
    t.index(['sold_at']);
  });

  await knex.schema.createTable('shop_sale_items', (t) => {
    t.increments('id');
    t.integer('sale_id').unsigned().notNullable().references('shop_sales.id').onDelete('CASCADE');
    t.integer('product_id').unsigned().notNullable().references('products.id').onDelete('RESTRICT');
    t.string('description', 200).notNullable();
    t.integer('quantity').notNullable();
    t.bigInteger('unit_price_cents').notNullable();
    t.bigInteger('discount_cents').notNullable().defaultTo(0);
    t.bigInteger('line_total_cents').notNullable();
    t.bigInteger('unit_cost_cents'); // snapshot del costo (propio) para márgenes
    t.string('ownership', 20).notNullable();
    t.integer('consignment_id').unsigned().references('consignments.id').onDelete('SET NULL');
    t.bigInteger('commission_cents').notNullable().defaultTo(0); // ingreso del negocio si es consignación
    t.bigInteger('owner_amount_cents').notNullable().defaultTo(0); // importe del propietario
    t.text('owner_authorization'); // autorización del propietario para vender bajo el precio acordado
    t.index(['sale_id']);
    t.index(['product_id']);
  });

  await knex.schema.createTable('shop_payments', (t) => {
    t.increments('id');
    t.integer('sale_id').unsigned().notNullable().references('shop_sales.id').onDelete('RESTRICT');
    t.bigInteger('amount_cents').notNullable();
    t.string('method', 30).notNullable();
    t.string('reference', 120);
    t.text('notes');
    user(t, 'received_by_user_id');
    t.string('status', 20).notNullable().defaultTo('registrado'); // registrado | anulado
    t.text('void_reason');
    ts(t, 'paid_at', false);
    ts(t, 'created_at', false);
    t.index(['sale_id']);
  });
};

exports.down = async function down(knex) {
  for (const t of ['shop_payments', 'shop_sale_items', 'shop_sales', 'inquiries', 'pc_build_parts', 'pc_builds', 'shop_documents',
    'consignment_settlements', 'consignment_events', 'consignments', 'purchases', 'inventory_movements', 'product_tests',
    'product_photos', 'products', 'sequences']) await knex.schema.dropTableIfExists(t);
};
