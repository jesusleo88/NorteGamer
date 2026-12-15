'use strict';
/** Catálogos de dominio: estados, tipos de equipo, servicios, etc. */

const STATUSES = {
  solicitud:              { label: 'Solicitud recibida',            color: 'slate',  step: 1, client: 'Recibimos tu solicitud. Estamos preparando el presupuesto.' },
  presupuestado:          { label: 'Presupuesto enviado',           color: 'amber',  step: 2, client: 'Tenés un presupuesto pendiente de respuesta.' },
  aceptado:               { label: 'Presupuesto aceptado',          color: 'blue',   step: 3, client: 'Presupuesto aceptado. Esperamos el ingreso del equipo.' },
  rechazado:              { label: 'Presupuesto rechazado',         color: 'red',    step: 3, client: 'Rechazaste el presupuesto. Podemos enviarte una nueva propuesta.' },
  retiro_programado:      { label: 'Retiro programado',             color: 'blue',   step: 4, client: 'Programamos el retiro de tu equipo a domicilio.' },
  recibido:               { label: 'Equipo recibido',               color: 'indigo', step: 5, client: 'Tu equipo ingresó al taller.' },
  en_diagnostico:         { label: 'En diagnóstico',                color: 'violet', step: 6, client: 'Un técnico está diagnosticando tu equipo.' },
  en_reparacion:          { label: 'En reparación',                 color: 'violet', step: 7, client: 'Estamos trabajando en tu equipo.' },
  esperando_autorizacion: { label: 'Esperando autorización',        color: 'amber',  step: 7, client: 'Necesitamos tu autorización para un trabajo adicional.' },
  control_calidad:        { label: 'Control de calidad',            color: 'cyan',   step: 8, client: 'El trabajo terminó y está en control de calidad.' },
  listo_entrega:          { label: 'Listo para entregar',           color: 'green',  step: 9, client: '¡Tu equipo está listo! Coordinemos la entrega.' },
  entregado:              { label: 'Entregado',                     color: 'green',  step: 10, client: 'Equipo entregado. ¡Gracias por confiar en nosotros!' },
  cerrado:                { label: 'Cerrado',                       color: 'dark',   step: 11, client: 'Ticket cerrado.' },
  cancelado:              { label: 'Cancelado',                     color: 'dark',   step: 11, client: 'Ticket cancelado.' },
};

/** Etapas visibles para la barra de progreso del cliente */
const PROGRESS = [
  { key: 1, label: 'Solicitud' }, { key: 2, label: 'Presupuesto' }, { key: 3, label: 'Aprobación' },
  { key: 5, label: 'Ingreso' }, { key: 6, label: 'Diagnóstico' }, { key: 7, label: 'Reparación' },
  { key: 8, label: 'Calidad' }, { key: 9, label: 'Listo' }, { key: 10, label: 'Entregado' },
];

const OPEN_STATUSES = Object.keys(STATUSES).filter((s) => !['cerrado', 'cancelado'].includes(s));

const EQUIPMENT_TYPES = {
  pc_gamer: 'PC Gamer', pc_escritorio: 'PC de escritorio', notebook: 'Notebook', all_in_one: 'All in One',
  workstation: 'Workstation / Servidor', otro: 'Otro',
};

const SERVICES = {
  limpieza_mantenimiento: { label: 'Limpieza y mantenimiento', desc: 'Limpieza interna profunda, cambio de pasta térmica, revisión de ventilación y temperaturas.', icon: 'fan' },
  diagnostico: { label: 'Diagnóstico de fallas', desc: 'Detectamos el origen del problema de hardware o software con pruebas profesionales.', icon: 'search' },
  reparacion_hardware: { label: 'Reparación de hardware', desc: 'Fuentes, placas, memorias, discos, puertos, bisagras y pantallas.', icon: 'chip' },
  armado_upgrade: { label: 'Armado y upgrades', desc: 'Armado de PC a medida, actualización de componentes y optimización de rendimiento.', icon: 'bolt' },
  software: { label: 'Software y sistema', desc: 'Instalación de sistema operativo, drivers, eliminación de malware y respaldo de datos.', icon: 'code' },
  recuperacion_datos: { label: 'Recuperación de datos', desc: 'Recuperación de información de discos y unidades con fallas lógicas.', icon: 'disk' },
  otro: { label: 'Otro servicio', desc: 'Contanos qué necesitás y te asesoramos.', icon: 'chat' },
};

const COMPONENT_CATEGORIES = ['Procesador', 'Placa madre', 'Memoria RAM', 'Placa de video', 'Almacenamiento', 'Fuente', 'Gabinete', 'Refrigeración', 'Pantalla', 'Batería', 'Teclado', 'Placa de red / WiFi', 'Otro'];
const ACCESSORY_CATEGORIES = ['Cargador / Cable de alimentación', 'Cable de video', 'Teclado', 'Mouse', 'Monitor', 'Funda / Bolso', 'Pendrive / Medio', 'Caja original', 'Otro'];
const CONDITIONS = { bueno: 'Bueno', regular: 'Regular', danado: 'Dañado', no_verificado: 'No verificado' };

const PHYSICAL_CHECKS = {
  carcasa: 'Carcasa / gabinete', panel_lateral: 'Panel lateral / vidrio', pantalla: 'Pantalla', teclado: 'Teclado',
  puertos: 'Puertos USB / video', botones: 'Botones de encendido', ventiladores: 'Ventiladores', iluminacion: 'Iluminación RGB',
};
const PHYSICAL_STATES = { ok: 'Sin observaciones', marcas: 'Marcas / rayones', danado: 'Dañado', no_aplica: 'No aplica' };

const QC_CHECKS = {
  encendido: 'Encendido y POST correctos',
  temperaturas: 'Temperaturas en reposo y carga dentro de rango',
  estres: 'Prueba de estrés sin errores',
  ventilacion: 'Ventiladores funcionando y sin ruidos',
  puertos: 'Puertos y periféricos verificados',
  sistema: 'Sistema operativo inicia correctamente',
  limpieza: 'Limpieza exterior final',
  inventario: 'Componentes y accesorios coinciden con el acta de recepción',
};

const PAYMENT_METHODS = { efectivo: 'Efectivo', transferencia: 'Transferencia', debito: 'Tarjeta de débito', credito: 'Tarjeta de crédito', mercadopago: 'Mercado Pago', otro: 'Otro' };
const ITEM_TYPES = { mano_obra: 'Mano de obra', repuesto: 'Repuesto', servicio: 'Servicio' };
const QUOTE_STATUSES = { borrador: { label: 'Borrador', color: 'slate' }, enviado: { label: 'Enviado', color: 'amber' }, aceptado: { label: 'Aceptado', color: 'green' }, rechazado: { label: 'Rechazado', color: 'red' }, reemplazado: { label: 'Reemplazado', color: 'dark' } };
const AUTH_STATUSES = { pendiente: { label: 'Pendiente', color: 'amber' }, aprobada: { label: 'Aprobada', color: 'green' }, rechazada: { label: 'Rechazada', color: 'red' } };
const DOC_TYPES = {
  presupuesto: { label: 'Presupuesto', short: 'PR' },
  autorizacion_adicional: { label: 'Autorización de trabajo adicional', short: 'TA' },
  acta_recepcion: { label: 'Acta de recepción', short: 'AR' },
  orden_trabajo: { label: 'Orden de trabajo', short: 'OT' },
  informe_tecnico: { label: 'Informe técnico', short: 'IT' },
  acta_devolucion: { label: 'Acta de devolución', short: 'AD' },
};
const ROLES = { admin: 'Administrador', tecnico: 'Técnico', comercial: 'Comercial' };
const CONTACT_CHANNELS = { telefono: 'Teléfono', whatsapp: 'WhatsApp', email: 'Email', presencial: 'Presencial' };

module.exports = {
  STATUSES, PROGRESS, OPEN_STATUSES, EQUIPMENT_TYPES, SERVICES, COMPONENT_CATEGORIES, ACCESSORY_CATEGORIES,
  CONDITIONS, PHYSICAL_CHECKS, PHYSICAL_STATES, QC_CHECKS, PAYMENT_METHODS, ITEM_TYPES, QUOTE_STATUSES,
  AUTH_STATUSES, DOC_TYPES, ROLES, CONTACT_CHANNELS,
};

const EVENTS = {
  ticket_creado: 'Solicitud registrada', presupuesto_enviado: 'Presupuesto enviado', presupuesto_actualizado: 'Presupuesto actualizado',
  presupuesto_aceptado: 'Presupuesto aceptado', presupuesto_rechazado: 'Presupuesto rechazado', retiro_programado: 'Retiro a domicilio programado',
  equipo_recibido: 'Equipo recibido en el taller', acta_recepcion_firmada: 'Acta de recepción firmada', tecnico_asignado: 'Técnico asignado',
  diagnostico_iniciado: 'Diagnóstico iniciado', diagnostico_registrado: 'Diagnóstico registrado', orden_trabajo_emitida: 'Orden de trabajo emitida',
  tarea_registrada: 'Tarea realizada', autorizacion_solicitada: 'Autorización solicitada', adicional_aprobada: 'Trabajo adicional autorizado',
  adicional_rechazada: 'Trabajo adicional no autorizado', control_calidad_iniciado: 'Control de calidad', control_calidad_aprobado: 'Control de calidad aprobado',
  control_calidad_rechazado: 'Control de calidad no superado', trabajo_finalizado: 'Trabajo finalizado', pago_registrado: 'Pago registrado',
  pago_anulado: 'Pago anulado', devolucion_preparada: 'Acta de devolución emitida', equipo_entregado: 'Equipo entregado',
  ticket_cerrado: 'Ticket cerrado', cambio_manual: 'Cambio de estado', observacion: 'Observación', archivos_cliente: 'Archivos del cliente',
  archivos_cargados: 'Archivos cargados', saldo_pendiente_autorizado: 'Entrega con saldo autorizada', cambio_estado: 'Cambio de estado',
};
module.exports.EVENTS = EVENTS;
module.exports.eventLabel = (h) => EVENTS[h.event] || (STATUSES[h.to_status] ? STATUSES[h.to_status].label : h.event);

// Etapa 2: tienda, inventario y consignaciones
Object.assign(module.exports, require('./shopCatalog'));
