'use strict';
const config = require('../config');

const moneyFmt = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2 });
const dateTimeFmt = new Intl.DateTimeFormat('es-AR', { timeZone: config.timezone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const dateFmt = new Intl.DateTimeFormat('es-AR', { timeZone: config.timezone, day: '2-digit', month: '2-digit', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('es-AR', { timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hour12: false });

function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v);
  let s = String(v);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) s = s.replace(' ', 'T') + 'Z';
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

const nowIso = () => new Date().toISOString();
const money = (cents) => moneyFmt.format(Number(cents || 0) / 100);
const dateTime = (v) => { const d = toDate(v); return d ? dateTimeFmt.format(d).replace(',', '') : '—'; };
const date = (v) => { const d = toDate(v); return d ? dateFmt.format(d) : '—'; };
const time = (v) => { const d = toDate(v); return d ? timeFmt.format(d) : ''; };

/** Convierte "15.000,50" / "15000.5" / "15000" a centavos. Devuelve NaN si es inválido. */
function parseMoney(input) {
  if (input === undefined || input === null) return NaN;
  let s = String(input).trim().replace(/\s|\$/g, '');
  if (!s) return NaN;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\./g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(parseFloat(s) * 100);
}

function minutesLabel(min) {
  const m = Number(min || 0);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h} h ${r ? r + ' min' : ''}`.trim() : `${r} min`;
}

/** Fecha local (Argentina) "YYYY-MM-DDTHH:mm" desde input datetime-local → ISO UTC */
function localInputToIso(v) {
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  return new Date(`${v}:00-03:00`).toISOString();
}

module.exports = { toDate, nowIso, money, dateTime, date, time, parseMoney, minutesLabel, localInputToIso };
