'use strict';
const path = require('path');
require('dotenv').config({ path: process.env.DOTENV_PATH || path.join(__dirname, '..', '.env'), quiet: true });

const root = path.join(__dirname, '..');
const env = process.env.NODE_ENV || 'development';
const isProd = env === 'production';

const config = {
  env,
  isProd,
  isTest: env === 'test',
  port: parseInt(process.env.PORT || '3000', 10),
  appUrl: (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, ''),
  brand: {
    name: process.env.BRAND_NAME || 'NorteGamer',
    tagline: process.env.BRAND_TAGLINE || 'Servicio técnico especializado en computadoras',
    phone: process.env.BRAND_PHONE || '',
    email: process.env.BRAND_EMAIL || '',
    address: process.env.BRAND_ADDRESS || '',
    // WhatsApp para consultas de la tienda: número internacional sin + ni espacios (ej. 5491155551234). Vacío = sin botón.
    whatsapp: String(process.env.BRAND_WHATSAPP || '').replace(/\D/g, ''),
  },
  sessionSecret: process.env.SESSION_SECRET || '',
  bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS || '12', 10),
  trustProxy: process.env.TRUST_PROXY === '1',
  db: {
    client: process.env.DB_CLIENT || 'sqlite',
    url: process.env.DATABASE_URL || '',
    sqliteFile: path.resolve(root, process.env.SQLITE_FILENAME || './data/servicio.sqlite'),
  },
  storage: {
    driver: process.env.STORAGE_DRIVER || 'local',
    dir: path.resolve(root, process.env.STORAGE_DIR || './storage'),
    maxUploadBytes: parseInt(process.env.MAX_UPLOAD_MB || '10', 10) * 1024 * 1024,
  },
  notify: {
    driver: process.env.NOTIFY_DRIVER || 'log',
    smtp: {
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      from: process.env.SMTP_FROM,
    },
    // WhatsApp Business (API oficial de Meta). Se activa al definir el token y el ID del número.
    whatsapp: {
      token: process.env.WHATSAPP_TOKEN || '',
      phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
      template: process.env.WHATSAPP_TEMPLATE || 'novedad_ticket',
      lang: process.env.WHATSAPP_TEMPLATE_LANG || 'es_AR',
      apiUrl: (process.env.WHATSAPP_API_URL || 'https://graph.facebook.com/v21.0').replace(/\/$/, ''),
      countryCode: String(process.env.WHATSAPP_COUNTRY_CODE || '54').replace(/\D/g, ''),
    },
    // Notificaciones push del portal (gratis). Si no se definen, las claves se generan y guardan en la base.
    push: {
      enabled: process.env.PUSH_ENABLED !== 'false',
      publicKey: process.env.VAPID_PUBLIC_KEY || '',
      privateKey: process.env.VAPID_PRIVATE_KEY || '',
      subject: process.env.VAPID_SUBJECT || '',
    },
  },
  demoPassword: process.env.DEMO_PASSWORD || 'Demo1234!',
  timezone: 'America/Argentina/Buenos_Aires',
};

if (isProd && (!config.sessionSecret || config.sessionSecret.length < 32 || /cambiar/.test(config.sessionSecret))) {
  throw new Error('SESSION_SECRET debe definirse con al menos 32 caracteres aleatorios en producción.');
}
if (!config.sessionSecret) config.sessionSecret = 'dev-only-secret-no-usar-en-produccion-0123456789';

module.exports = config;
