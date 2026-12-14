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
  if (await db('users').where({ username: 'admin.demo' }).first()) {
    console.log('Los datos de demostración ya estaban cargados. Nada para hacer.');
    return db.destroy();
  }
  if (config.isProd) throw new Error('No se cargan datos demo con NODE_ENV=production.');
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
  await db.destroy();
})().catch(async (e) => { console.error(e); await db.destroy(); process.exit(1); });
