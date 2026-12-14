'use strict';
const { z } = require('zod');
const { badRequest } = require('./errors');
const { EQUIPMENT_TYPES, SERVICES } = require('./catalog');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (max, msg) => z.string({ error: msg }).trim().max(max, `${msg}: máximo ${max} caracteres.`);
const optStr = (max) => z.preprocess((v) => (v === undefined || v === null ? '' : v), z.string().trim().max(max, `Máximo ${max} caracteres.`));
const reqStr = (min, max, msg) => z.preprocess((v) => (v === undefined || v === null ? '' : v), z.string().trim().min(min, msg).max(max, `${msg} (máximo ${max} caracteres).`));
const email = (required = false) => z.preprocess((v) => (v ?? ''), z.string().trim().toLowerCase().max(160)
  .refine((v) => (required ? EMAIL_RE.test(v) : v === '' || EMAIL_RE.test(v)), 'Ingresá un email válido.'));
const phone = z.preprocess((v) => (v ?? ''), z.string().trim().regex(/^[+\d][\d\s()-]{5,24}$/, 'Ingresá un teléfono válido (solo números, espacios, + o guiones).'));
const docNumber = (required = false) => z.preprocess((v) => String(v ?? '').replace(/\D/g, ''),
  z.string().refine((v) => (required ? /^\d{7,11}$/.test(v) : v === '' || /^\d{7,11}$/.test(v)), 'El DNI/CUIT debe tener entre 7 y 11 dígitos.'));
const checkbox = z.preprocess((v) => v === 'on' || v === '1' || v === 'true' || v === true, z.boolean());
const intId = z.preprocess((v) => (v === '' || v === undefined || v === null ? null : Number(v)), z.number().int().positive().nullable());

const clientSchema = z.object({
  first_name: reqStr(2, 80, 'Ingresá el nombre'),
  last_name: reqStr(2, 80, 'Ingresá el apellido'),
  doc_number: docNumber(false),
  email: email(false),
  phone,
  address: optStr(200),
  city: optStr(100),
  notes: optStr(1000),
});

const equipmentSchema = z.object({
  type: z.enum(Object.keys(EQUIPMENT_TYPES), { error: 'Seleccioná el tipo de equipo.' }),
  brand: optStr(80), model: optStr(120), serial_number: optStr(120), operating_system: optStr(80),
  cpu: optStr(120), gpu: optStr(120), ram: optStr(120), storage: optStr(160), motherboard: optStr(120),
  psu: optStr(120), case_desc: optStr(120), other_specs: optStr(2000),
});

const requestSchema = z.object({
  service_type: z.enum(Object.keys(SERVICES), { error: 'Seleccioná el servicio que necesitás.' }),
  problem_description: reqStr(10, 3000, 'Describí el problema o lo que necesitás (mínimo 10 caracteres)'),
  pickup_requested: checkbox,
  pickup_address: optStr(200),
  pickup_availability: optStr(200),
}).refine((d) => !d.pickup_requested || d.pickup_address.length >= 5, { message: 'Indicá la dirección para el retiro a domicilio.', path: ['pickup_address'] });

function parse(schema, data) {
  const r = schema.safeParse(data || {});
  if (!r.success) {
    const err = badRequest(r.error.issues[0].message);
    err.fields = r.error.issues.map((i) => i.path.join('.'));
    throw err;
  }
  return r.data;
}

/** Normaliza filas de formularios dinámicos: items[0][description] → array, filtrando filas vacías. */
function rows(input, requiredKey) {
  if (!input) return [];
  const arr = Array.isArray(input) ? input : Object.keys(input).sort((a, b) => a - b).map((k) => input[k]);
  return arr.filter((r) => r && typeof r === 'object' && String(r[requiredKey] || '').trim() !== '');
}

module.exports = { z, parse, rows, clientSchema, equipmentSchema, requestSchema, optStr, reqStr, email, phone, docNumber, checkbox, intId, str };
