'use strict';
/**
 * Carga DATOS DE DEMOSTRACIÓN claramente identificados:
 *  - usuarios *.demo (marcados is_demo, banda roja en el panel)
 *  - clientes con apellido "[DEMO]" y emails @example.com
 *  - tickets marcados is_demo (insignia DEMO; los PDF llevan marca de agua "DEMOSTRACIÓN")
 * Los tickets se generan recorriendo los servicios reales del circuito, por lo que son coherentes.
 * NO ejecutar en una base de producción con datos reales.
 */
const sharp = require('sharp');
const config = require('../src/config');
const db = require('../src/db/knex');
const users = require('../src/services/users');
const tickets = require('../src/services/tickets');
const quotes = require('../src/services/quotes');
const reception = require('../src/services/reception');
const technical = require('../src/services/technical');
const billing = require('../src/services/billing');

async function photo(label, color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="100%" height="100%" fill="${color}"/><text x="50%" y="46%" font-family="Arial" font-size="54" fill="#fff" text-anchor="middle" font-weight="bold">FOTO DEMO</text><text x="50%" y="58%" font-family="Arial" font-size="30" fill="#eee" text-anchor="middle">${label}</text></svg>`;
  return { originalname: `${label.replace(/\s+/g, '-').toLowerCase()}.jpg`, size: 1, buffer: await sharp(Buffer.from(svg)).jpeg().toBuffer() };
}
async function signature() {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="150"><path d="M20 100 C 80 20, 120 140, 180 60 S 300 120, 380 40" stroke="#111" stroke-width="4" fill="none"/></svg>';
  return `data:image/png;base64,${(await sharp(Buffer.from(svg)).png().toBuffer()).toString('base64')}`;
}

(async () => {
  await db.migrate.latest();
  if (config.isProd) throw new Error('No se cargan datos demo con NODE_ENV=production.');
  if (await db('users').where({ username: 'admin.demo' }).first()) {
    if (await db('products').where({ is_demo: true }).first()) console.log('Los datos de demostración ya estaban cargados. Nada para hacer.');
    else await seedShop(); // base demo de la etapa 1: agrega solo la tienda
    return db.destroy();
  }
  const pwd = config.demoPassword;
  const mk = (username, full_name, role) => users.createUser({ username, full_name, role, password: pwd, email: `${username}@example.com` }, null, { isDemo: true, skipPolicy: true });
  const u = {
    admin: await mk('admin.demo', 'Administración Demo', 'admin'),
    tech: await mk('tecnico.demo', 'Técnico Demo', 'tecnico'),
    s1: await mk('vendedor1.demo', 'Vendedor Uno Demo', 'comercial'),
    s2: await mk('vendedor2.demo', 'Vendedor Dos Demo', 'comercial'),
  };
  const staff = async (id) => { const x = await db('users').where({ id }).first(); return { userId: x.id, type: 'staff', label: `${x.full_name} (${x.role})`, name: x.full_name, ip: '127.0.0.1', ua: 'seed-demo' }; };
  const A = await staff(u.admin); const T = await staff(u.tech); const S1 = await staff(u.s1);
  const web = { type: 'anonimo', label: 'Visitante web', name: 'Cliente (web)', ip: '127.0.0.1', ua: 'seed-demo' };
  const portal = { type: 'cliente', label: 'Cliente (portal)', name: 'Cliente', ip: '127.0.0.1', ua: 'seed-demo' };
  const sig = await signature();
  const codes = [];
  const item = (t, d, p) => ({ item_type: t, description: d, quantity: '1', unit_price: p });

  // 1) Solicitud web recién ingresada
  let r = await tickets.createRequest({
    service_type: 'limpieza_mantenimiento', problem_description: 'La PC gamer se calienta mucho jugando y hace ruido. (Solicitud de demostración)',
    equipment: { type: 'pc_gamer', cpu: 'Intel Core i5-12400F', gpu: 'RTX 3060 12 GB', ram: '16 GB DDR4' },
    client: { first_name: 'Martina', last_name: 'Ríos [DEMO]', phone: '11 0000-0001', email: 'martina.demo@example.com', doc_number: '' },
    pickup_requested: true, pickup_address: 'Calle Falsa 123, CABA (demo)', privacy_consent: 'on',
  }, web, { channel: 'web', files: [await photo('PC gamer frente', '#3a3a3a')], isDemo: true });
  codes.push([r.number, r.accessCode, 'Solicitud recibida']);

  // 2) Presupuesto enviado (captado por vendedor 1)
  r = await tickets.createRequest({
    service_type: 'reparacion_hardware', problem_description: 'Notebook con bisagra derecha rota y pantalla que parpadea. (Demo)',
    equipment: { type: 'notebook', brand: 'Lenovo', model: 'IdeaPad 3 15', operating_system: 'Windows 11' },
    client: { first_name: 'Julián', last_name: 'Paz [DEMO]', phone: '11 0000-0002', email: 'julian.demo@example.com', doc_number: '20000002' },
  }, S1, { channel: 'comercial', sellerId: u.s1, isDemo: true });
  await quotes.saveDraft(r.ticketId, { items: [item('repuesto', 'Bisagra derecha compatible', '28000'), item('mano_obra', 'Cambio de bisagra y revisión de flex de video', '22000')], valid_days: '7', estimated_time: '72 h hábiles', warranty: '90 días' }, S1);
  await quotes.sendQuote(r.ticketId, S1);
  codes.push([r.number, r.accessCode, 'Presupuesto enviado']);

  // 3) En reparación (acta firmada, diagnóstico y OT)
  r = await tickets.createRequest({
    service_type: 'limpieza_mantenimiento', problem_description: 'PC de escritorio lenta, se apaga sola con carga. (Demo)',
    equipment: { type: 'pc_escritorio', cpu: 'Ryzen 5 3600', gpu: 'GTX 1660 Super', ram: '16 GB', storage: 'SSD 480 GB', psu: '550 W' },
    client: { first_name: 'Sofía', last_name: 'Luna [DEMO]', phone: '11 0000-0003', email: 'sofia.demo@example.com', doc_number: '20000003' },
  }, A, { channel: 'admin', isDemo: true });
  const id3 = r.ticketId;
  await quotes.saveDraft(id3, { items: [item('servicio', 'Limpieza y mantenimiento preventivo', '35000'), item('repuesto', 'Pasta térmica', '8500')], valid_days: '7', warranty: '90 días' }, A);
  await quotes.sendQuote(id3, A);
  let q = await db('quotes').where({ ticket_id: id3, status: 'enviado' }).first();
  await quotes.decideQuote(id3, q.id, 'aceptado', { signer_name: 'Sofía Luna', signer_doc: '20000003', accept: 'on' }, portal, 'portal');
  const recInput = (eq) => ({
    modality: 'mostrador', technician_id: String(u.tech), equipment: eq,
    components: [{ category: 'Procesador', description: eq.cpu || 'CPU', condition: 'bueno' }, { category: 'Placa de video', description: eq.gpu || 'GPU', condition: 'bueno' }, { category: 'Fuente', description: eq.psu || 'Fuente', condition: 'regular' }],
    accessories: [{ category: 'Cargador / Cable de alimentación', description: 'Cable interlock', condition: 'bueno' }],
    physical: { carcasa: 'marcas', panel_lateral: 'ok' }, physical_condition: 'Marcas de uso en el frente.',
  });
  let doc = await reception.registerReception(id3, recInput({ type: 'pc_escritorio', cpu: 'Ryzen 5 3600', gpu: 'GTX 1660 Super', psu: '550 W' }), [await photo('Ingreso lateral', '#444'), await photo('Ingreso frente', '#555')], A);
  await reception.signActa(id3, doc.id, { signer_name: 'Sofía Luna', signer_doc: '20000003', accept: 'on', signature_data: sig }, A, 'presencial');
  await technical.startDiagnosis(id3, T);
  await technical.saveDiagnosis(id3, { findings: 'Disipador obstruido por polvo; la CPU llega a 95 °C y el equipo se apaga por protección térmica.', recommendation: 'Limpieza completa y cambio de pasta térmica.' }, [], T);
  await technical.createWorkOrder(id3, { technician_id: String(u.tech), instructions: 'Registrar temperaturas antes y después.' }, A);
  await technical.addTask(id3, { description: 'Desarme y limpieza de disipador y filtros', minutes: '50' }, [], T);
  codes.push([r.number, r.accessCode, 'En reparación']);

  // 4) Listo para entregar
  r = await tickets.createRequest({
    service_type: 'software', problem_description: 'Reinstalación de Windows y respaldo de documentos. (Demo)',
    equipment: { type: 'notebook', brand: 'HP', model: 'Pavilion 14' },
    client: { first_name: 'Tomás', last_name: 'Vera [DEMO]', phone: '11 0000-0004', email: 'tomas.demo@example.com', doc_number: '20000004' },
  }, S1, { channel: 'comercial', sellerId: u.s1, isDemo: true });
  const id4 = r.ticketId;
  await quotes.saveDraft(id4, { items: [item('servicio', 'Respaldo + reinstalación de Windows 11 y drivers', '30000')], valid_days: '7', warranty: '30 días' }, S1);
  await quotes.sendQuote(id4, S1);
  q = await db('quotes').where({ ticket_id: id4, status: 'enviado' }).first();
  await quotes.decideQuote(id4, q.id, 'aceptado', { signer_name: 'Tomás Vera', signer_doc: '20000004', accept: 'on' }, portal, 'portal');
  doc = await reception.registerReception(id4, recInput({ type: 'notebook', brand: 'HP', model: 'Pavilion 14', cpu: 'Core i5-1135G7', gpu: 'Iris Xe', psu: 'Cargador 65 W' }), [await photo('Notebook ingreso', '#505050')], A);
  await reception.signActa(id4, doc.id, { signer_name: 'Tomás Vera', signer_doc: '20000004', accept: 'on', signature_data: sig }, portal, 'portal');
  await technical.startDiagnosis(id4, T);
  await technical.saveDiagnosis(id4, { findings: 'Sistema con archivos corruptos; disco en buen estado (SMART OK).' }, [], T);
  await technical.createWorkOrder(id4, {}, A);
  await technical.addTask(id4, { description: 'Respaldo de documentos del usuario', minutes: '40' }, [], T);
  await technical.addTask(id4, { description: 'Instalación de Windows 11, drivers y actualizaciones', minutes: '90' }, [], T);
  const checks = { encendido: 1, temperaturas: 1, estres: 1, ventilacion: 1, puertos: 1, sistema: 1, limpieza: 1, inventario: 1 };
  await technical.saveQualityCheck(id4, { result: 'aprobado', checks, notes: 'Sistema estable.' }, [], T);
  await technical.finishWork(id4, T);
  await billing.registerPayment(id4, { amount: '15000', method: 'transferencia', reference: 'DEMO-001' }, A);
  codes.push([r.number, r.accessCode, 'Listo para entregar (saldo $15.000)']);

  console.log('\n=== DATOS DE DEMOSTRACIÓN CARGADOS ===');
  console.log(`Usuarios (contraseña: DEMO_PASSWORD = "${pwd}"): admin.demo · tecnico.demo · vendedor1.demo · vendedor2.demo`);
  console.log('Tickets demo (portal /seguimiento):');
  for (const [n, c, s] of codes) console.log(`  ${n}  código ${c}  → ${s}`);
  await seedShop();
  await db.destroy();
})().catch(async (e) => { console.error(e); await db.destroy(); process.exit(1); });

/**
 * Tienda demo: productos propios, una consignación vendida y liquidada, otra publicada, una PC armada y consultas.
 * Todo marcado is_demo, con "[DEMO]" en el nombre y fotos que dicen "FOTO DEMO". Las fichas técnicas son
 * ilustrativas y lo aclaran: no describen equipos reales en venta.
 */
async function seedShop() {
  const products = require('../src/services/shop/products');
  const consignments = require('../src/services/shop/consignments');
  const builds = require('../src/services/shop/builds');
  const sales = require('../src/services/shop/sales');
  const inquiries = require('../src/services/shop/inquiries');
  const userRow = (username) => db('users').where({ username }).first();
  const asActor = (x) => ({ userId: x.id, type: 'staff', label: `${x.full_name} (${x.role})`, name: x.full_name, ip: '127.0.0.1', ua: 'seed-demo' });
  const admin = await userRow('admin.demo'); const tech = await userRow('tecnico.demo'); const s1 = await userRow('vendedor1.demo');
  const A = asActor(admin); const T = asActor(tech); const S1 = asActor(s1);
  const web = { type: 'anonimo', label: 'Visitante web', ip: '127.0.0.1', ua: 'seed-demo' };
  const note = 'Publicación de DEMOSTRACIÓN: no es un producto real en venta.';
  const deadline = new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10);
  const own = async (input, label, color) => {
    const r = await products.createProduct({ warranty: '3 meses', description: note, ...input }, [await photo(label, color)], A, { isDemo: true });
    return r.id;
  };
  const cpu = await own({ category: 'procesadores', title: 'Procesador AMD Ryzen 5 5600 [DEMO]', brand: 'AMD', model: 'Ryzen 5 5600', condition: 'nuevo', origin: 'compra_reventa', stock_qty: '4', cost: '150000', price: '195000', supplier: 'Proveedor demo', warranty: '12 meses (fabricante)', featured: 'on', specs: { 0: { label: 'Núcleos / hilos', value: '6 / 12' }, 1: { label: 'Zócalo', value: 'AM4' } } }, 'Ryzen 5 5600', '#7a1010');
  const ram = await own({ category: 'memorias_ram', title: 'Memoria RAM 16 GB (2x8) DDR4 3200 [DEMO]', brand: 'Kingston', model: 'Fury Beast', condition: 'nuevo', origin: 'compra_reventa', stock_qty: '6', cost: '42000', price: '58000', supplier: 'Proveedor demo', warranty: '12 meses' }, 'RAM DDR4', '#333');
  const ssd = await own({ category: 'ssd', title: 'SSD NVMe 1 TB usado [DEMO]', brand: 'WD', model: 'SN570', condition: 'usado', usage_time: '1 año aprox.', origin: 'compra_usado', cost: '35000', price: '52000', warranty: '30 días' }, 'SSD NVMe', '#2b2b2b');
  await products.addTest(ssd, { test_name: 'Lectura SMART (CrystalDiskInfo)', result: 'ok', details: 'Salud 96 % (dato de demostración)' }, T);
  const mon = await own({ category: 'monitores', title: 'Monitor 24" 144 Hz reacondicionado [DEMO]', brand: 'LG', model: '24GN600', condition: 'reacondicionado', origin: 'reacondicionado', cost: '120000', price: '185000', warranty: '90 días por el taller' }, 'Monitor 24', '#1f1f1f');
  await products.addTest(mon, { test_name: 'Prueba de píxeles muertos', result: 'observacion', details: 'Sin píxeles muertos; leve marca en el marco inferior (demo)' }, T);
  for (const id of [cpu, ram, ssd, mon]) await products.publish(id, A);

  // PC armada con componentes del inventario
  const pc = await builds.createBuild({
    category: 'pc_gamer', title: 'PC Gamer Ryzen 5 + RX 6600 [DEMO]', condition: 'nuevo', warranty: '12 meses por armado', description: note, featured: 'on',
    parts: { 0: { slot: 'cpu', product_id: cpu }, 1: { slot: 'ram', product_id: ram }, 2: { slot: 'gpu', description: 'Radeon RX 6600 8 GB (demo)', quantity: '1', cost: '280000' }, 3: { slot: 'motherboard', description: 'Placa madre B550M (demo)', quantity: '1', cost: '110000' }, 4: { slot: 'psu', description: 'Fuente 650 W 80+ Bronze (demo)', quantity: '1', cost: '60000' } },
    labor: '40000', other_costs: '8000', other_costs_detail: 'Cables y pasta térmica', price: '900000',
  }, [await photo('PC Gamer armada', '#8b0000')], A, { isDemo: true });
  await products.publish(pc.id, A);

  // Consignación 1: recibida, publicada, vendida, cobrada y liquidada
  const owner = { first_name: 'Propietario', last_name: 'Uno [DEMO]', phone: '11 0000-0101', doc_number: '20000101', email: 'propietario1.demo@example.com' };
  const c1 = await consignments.receive({
    owner, owner_consent: 'on', category: 'placas_video', title: 'Placa de video RTX 3060 Ti usada [DEMO]', brand: 'ASUS', model: 'DUAL 3060 Ti', condition: 'usado', usage_time: '2 años',
    physical_condition: 'Buen estado general (demo).', warranty: '30 días', description: note,
    tests: { 0: { test_name: 'FurMark 30 min', result: 'ok', details: 'Sin artefactos (demo)' } },
    agreed_price: '250000', list_price: '300000', commission_type: 'porcentaje', commission_rate: '15', deadline_at: deadline,
  }, [await photo('RTX 3060 Ti', '#202020')], A, { isDemo: true });
  await consignments.transition(c1.id, 'pendiente_revision', A);
  await consignments.transition(c1.id, 'aprobado', A);
  const c1row = await db('consignments').where({ id: c1.id }).first();
  await products.publish(c1row.product_id, A);
  const q = await inquiries.createPublic(c1row.product_id, { name: 'Interesado [DEMO]', phone: '11 0000-0202', message: '¿Sigue disponible? (consulta de demostración)', privacy_consent: 'on' }, web);
  const sale = await sales.createSale({
    inquiry_id: String(q), client: { first_name: 'Comprador', last_name: 'Uno [DEMO]', phone: '11 0000-0202', email: 'comprador1.demo@example.com' }, client_consent: 'on',
    items: { 0: { product_id: String(c1row.product_id), discount: '20000' } }, payment_method: 'transferencia', paid_now: '280000', payment_reference: 'DEMO-VT-1', delivered_now: 'on',
  }, S1, s1, { isDemo: true });
  await consignments.settle(c1.id, { method: 'transferencia', reference: 'DEMO-LQ-1' }, A);

  // Consignación 2: recibida y pendiente de revisión (sin condiciones: no se puede publicar)
  const c2 = await consignments.receive({
    owner: { first_name: 'Propietaria', last_name: 'Dos [DEMO]', phone: '11 0000-0303', doc_number: '20000303' }, owner_consent: 'on',
    category: 'fuentes', title: 'Fuente 750 W 80+ Gold usada [DEMO]', brand: 'Corsair', model: 'RM750', condition: 'usado', physical_condition: 'Sin cables originales (demo).', warranty: '30 días', description: note,
  }, [await photo('Fuente 750 W', '#404040')], A, { isDemo: true });
  await consignments.transition(c2.id, 'pendiente_revision', A);

  // Venta de un producto propio con pago parcial
  const sale2 = await sales.createSale({
    client: { first_name: 'Comprador', last_name: 'Dos [DEMO]', phone: '11 0000-0404' }, client_consent: 'on',
    items: { 0: { product_id: String(ram), quantity: '2' } }, payment_method: 'efectivo', paid_now: '50000',
  }, S1, s1, { isDemo: true });
  await inquiries.createInternal({ product_id: String(pc.id), name: 'Consulta telefónica [DEMO]', phone: '11 0000-0505', message: 'Pregunta si acepta tarjeta en cuotas (demo).', channel: 'telefono' }, S1, s1);

  console.log('\n=== TIENDA DEMO ===');
  console.log(`Consignación ${c1.number} (liquidada) · código propietario ${c1.accessCode}`);
  console.log(`Consignación ${c2.number} (pendiente de revisión) · código propietario ${c2.accessCode}`);
  console.log(`Venta ${sale.number} · código comprador ${sale.accessCode}`);
  console.log(`Venta ${sale2.number} (pago parcial) · código comprador ${sale2.accessCode}`);
  console.log('Tienda pública: /tienda · Panel: /inventario');
}
