'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const config = require('../config');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O, 1/I
function generateAccessCode() {
  const bytes = crypto.randomBytes(10);
  let out = '';
  for (let i = 0; i < 10; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}
const normalizeAccessCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(.{5})(.+)$/, '$1-$2');
const hashSecret = (plain) => bcrypt.hash(plain, config.bcryptRounds);
const verifySecret = (plain, hash) => bcrypt.compare(String(plain || ''), hash || '');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** JSON canónico (claves ordenadas) para que el hash de un documento sea estable. */
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}
const randomToken = (n = 32) => crypto.randomBytes(n).toString('hex');

module.exports = { generateAccessCode, normalizeAccessCode, hashSecret, verifySecret, sha256, canonicalJson, randomToken };
