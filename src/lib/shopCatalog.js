'use strict';
/** Catálogos de la tienda, el inventario y las consignaciones (Etapa 2). */

/** Categorías públicas de la tienda. `prefix` arma el código interno (GPU-0001). `specs` son solo sugerencias de rótulos: nunca se completan solas. */
const SHOP_CATEGORIES = {
  procesadores:   { label: 'Procesadores',      prefix: 'CPU', icon: 'cpu',   specs: ['Socket', 'Núcleos / hilos', 'Frecuencia base / turbo', 'TDP', 'Gráficos integrados'] },
  placas_video:   { label: 'Placas de video',   prefix: 'GPU', icon: 'chip',  specs: ['Chip gráfico', 'Memoria', 'Tipo de memoria', 'Salidas de video', 'Conectores de alimentación', 'Largo'] },
  memorias_ram:   { label: 'Memorias RAM',      prefix: 'RAM', icon: 'chip',  specs: ['Capacidad', 'Tipo', 'Frecuencia', 'Latencia', 'Formato (DIMM / SO-DIMM)'] },
  placas_madre:   { label: 'Placas madre',      prefix: 'MB',  icon: 'chip',  specs: ['Socket', 'Chipset', 'Formato', 'Ranuras de memoria', 'Ranuras M.2', 'Red / WiFi'] },
  fuentes:        { label: 'Fuentes',           prefix: 'PSU', icon: 'bolt',  specs: ['Potencia', 'Certificación', 'Modularidad', 'Conectores PCIe'] },
  gabinetes:      { label: 'Gabinetes',         prefix: 'GAB', icon: 'tower', specs: ['Formato', 'Ventiladores incluidos', 'Panel lateral', 'Puertos frontales'] },
  refrigeracion:  { label: 'Refrigeración',     prefix: 'REF', icon: 'fan',   specs: ['Tipo (aire / líquida)', 'Tamaño', 'Sockets compatibles', 'Ventiladores'] },
  ssd:            { label: 'SSD',               prefix: 'SSD', icon: 'disk',  specs: ['Capacidad', 'Interfaz', 'Formato', 'Lectura / escritura', 'Salud (%)', 'Horas de uso'] },
  discos_rigidos: { label: 'Discos rígidos',    prefix: 'HDD', icon: 'disk',  specs: ['Capacidad', 'RPM', 'Interfaz', 'Formato', 'Salud / SMART', 'Horas de uso'] },
  monitores:      { label: 'Monitores',         prefix: 'MON', icon: 'laptop', specs: ['Tamaño', 'Resolución', 'Frecuencia', 'Panel', 'Entradas'] },
  perifericos:    { label: 'Periféricos',       prefix: 'PER', icon: 'box',   specs: ['Tipo', 'Conexión', 'Compatibilidad'] },
  pc_gamer:       { label: 'PC Gamer completas', prefix: 'PCG', icon: 'tower', specs: ['Procesador', 'Placa de video', 'Memoria RAM', 'Almacenamiento', 'Placa madre', 'Fuente', 'Gabinete', 'Refrigeración', 'Sistema operativo'] },
  equipos:        { label: 'Equipos completos', prefix: 'EQ',  icon: 'laptop', specs: ['Tipo', 'Procesador', 'Memoria RAM', 'Almacenamiento', 'Pantalla', 'Sistema operativo'] },
};

const PRODUCT_KINDS = { componente: 'Componente', pc_armada: 'PC armada por nosotros', equipo: 'Equipo completo' };

/** Estado del producto (condición). Se muestra siempre y bien diferenciado. */
const PRODUCT_CONDITIONS = {
  nuevo: { label: 'Nuevo', color: 'green', desc: 'Producto nuevo, sin uso.' },
  usado: { label: 'Usado', color: 'amber', desc: 'Producto usado. Ver estado, tiempo de uso y pruebas registradas.' },
  reacondicionado: { label: 'Reacondicionado', color: 'blue', desc: 'Producto usado que fue revisado y puesto a punto por nuestro taller.' },
};

/** Procedencia (para inventario y reportes). */
const PRODUCT_ORIGINS = {
  compra_reventa: { label: 'Compra para reventa', ownership: 'propio' },
  compra_usado: { label: 'Compra de usado', ownership: 'propio' },
  reacondicionado: { label: 'Reacondicionado por el taller', ownership: 'propio' },
  armado: { label: 'PC armada por el negocio', ownership: 'propio' },
  consignacion: { label: 'Consignación de terceros', ownership: 'consignacion' },
};
const OWNERSHIP = { propio: { label: 'Propio', color: 'dark' }, consignacion: { label: 'Consignación', color: 'violet' } };

const PRODUCT_STATUSES = {
  borrador:  { label: 'Sin publicar',     color: 'slate',  pub: false },
  publicado: { label: 'Publicado',        color: 'green',  pub: true },
  reservado: { label: 'Reservado',        color: 'amber',  pub: true },
  vendido:   { label: 'Vendido',          color: 'dark',   pub: true },
  agotado:   { label: 'Sin stock',        color: 'dark',   pub: true },
  inactivo:  { label: 'Desactivado',      color: 'red',    pub: false },
  devuelto:  { label: 'Devuelto al propietario', color: 'slate', pub: false },
  en_armado: { label: 'Usado en PC armada', color: 'indigo', pub: false },
};
const PUBLIC_STATUSES = Object.keys(PRODUCT_STATUSES).filter((s) => PRODUCT_STATUSES[s].pub);

const TEST_RESULTS = { ok: { label: 'Superada', color: 'green' }, observacion: { label: 'Con observaciones', color: 'amber' }, falla: { label: 'Con falla', color: 'red' } };

const MOVEMENT_TYPES = {
  ingreso: 'Ingreso inicial', compra: 'Compra', ajuste: 'Ajuste de stock', venta: 'Venta', anulacion_venta: 'Anulación de venta',
  devolucion_propietario: 'Devolución al propietario', uso_en_armado: 'Usado en PC armada', liberado_armado: 'Liberado de PC armada', baja: 'Baja',
};

const CONSIGNMENT_STATUSES = {
  recibido:              { label: 'Recibido',                color: 'slate',  owner: 'Recibimos tu producto.' },
  pendiente_revision:    { label: 'Pendiente de revisión',   color: 'violet', owner: 'Estamos revisando y probando tu producto.' },
  aprobado:              { label: 'Aprobado para publicar',  color: 'blue',   owner: 'Tu producto fue aprobado y pronto estará publicado.' },
  publicado:             { label: 'Publicado',               color: 'green',  owner: 'Tu producto está publicado en la tienda.' },
  reservado:             { label: 'Reservado',               color: 'amber',  owner: 'Un comprador reservó tu producto.' },
  vendido:               { label: 'Vendido',                 color: 'cyan',   owner: '¡Tu producto se vendió! Estamos registrando el cobro.' },
  pendiente_liquidacion: { label: 'Pendiente de liquidación', color: 'amber', owner: 'La venta está cobrada. Coordinamos el pago de tu importe.' },
  liquidado:             { label: 'Liquidado',               color: 'dark',   owner: 'Te pagamos el importe que te corresponde. ¡Gracias!' },
  retirado:              { label: 'Retirado por el propietario', color: 'dark', owner: 'Retiraste tu producto.' },
};
const CONSIGNMENT_OPEN = ['recibido', 'pendiente_revision', 'aprobado', 'publicado', 'reservado', 'vendido', 'pendiente_liquidacion'];
const CONSIGNMENT_EVENTS = {
  recibido: 'Producto recibido', condiciones_registradas: 'Condiciones registradas', revision_iniciada: 'Revisión iniciada', aprobado: 'Aprobado para publicar',
  publicado: 'Publicado en la tienda', despublicado: 'Publicación pausada', reservado: 'Reservado', reserva_liberada: 'Reserva liberada', vendido: 'Vendido',
  cobrado: 'Venta cobrada', pago_anulado: 'Cobro anulado', venta_anulada: 'Venta anulada', liquidado: 'Liquidado al propietario', retirado: 'Retirado por el propietario', cambio_estado: 'Cambio de estado',
};
const COMMISSION_TYPES = { porcentaje: 'Porcentaje del precio de venta', fijo: 'Monto fijo' };

const INQUIRY_STATUSES = { nueva: { label: 'Nueva', color: 'red' }, en_gestion: { label: 'En gestión', color: 'amber' }, respondida: { label: 'Respondida', color: 'blue' }, vendida: { label: 'Terminó en venta', color: 'green' }, cerrada: { label: 'Cerrada', color: 'dark' } };
const INQUIRY_CHANNELS = { web: 'Formulario web', whatsapp: 'WhatsApp', telefono: 'Teléfono', presencial: 'Presencial' };

const SALE_PAYMENT_STATUSES = { pendiente: { label: 'Pago pendiente', color: 'red' }, parcial: { label: 'Pago parcial', color: 'amber' }, pagado: { label: 'Pagado', color: 'green' } };
const SALE_DELIVERY_STATUSES = { pendiente: { label: 'Entrega pendiente', color: 'amber' }, entregado: { label: 'Entregado', color: 'green' } };
const SALE_STATUSES = { confirmada: { label: 'Confirmada', color: 'green' }, anulada: { label: 'Anulada', color: 'dark' } };

/** Partes de una PC armada. */
const BUILD_SLOTS = {
  cpu: { label: 'Procesador', category: 'procesadores' },
  motherboard: { label: 'Placa madre', category: 'placas_madre' },
  ram: { label: 'Memoria RAM', category: 'memorias_ram' },
  gpu: { label: 'Placa de video', category: 'placas_video' },
  storage: { label: 'Almacenamiento', category: 'ssd' },
  psu: { label: 'Fuente', category: 'fuentes' },
  case: { label: 'Gabinete', category: 'gabinetes' },
  cooling: { label: 'Refrigeración', category: 'refrigeracion' },
  other: { label: 'Otro', category: null },
};

const SHOP_DOC_TYPES = {
  consignacion_recepcion: { label: 'Comprobante de recepción en consignación', short: 'RC' },
  consignacion_liquidacion: { label: 'Liquidación de consignación', short: 'LQ' },
  venta_comprobante: { label: 'Comprobante de venta', short: 'CV' },
};

module.exports = {
  SHOP_CATEGORIES, PRODUCT_KINDS, PRODUCT_CONDITIONS, PRODUCT_ORIGINS, OWNERSHIP, PRODUCT_STATUSES, PUBLIC_STATUSES, TEST_RESULTS,
  MOVEMENT_TYPES, CONSIGNMENT_STATUSES, CONSIGNMENT_OPEN, CONSIGNMENT_EVENTS, COMMISSION_TYPES, INQUIRY_STATUSES, INQUIRY_CHANNELS,
  SALE_PAYMENT_STATUSES, SALE_DELIVERY_STATUSES, SALE_STATUSES, BUILD_SLOTS, SHOP_DOC_TYPES,
};
