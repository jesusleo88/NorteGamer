'use strict';
/** Notificaciones push (Web Push) para los celulares que activaron los avisos en el portal. */
const webpush = require('web-push');
const db = require('../db/knex');
const config = require('../config');

let vapid = null;
async function getVapid() {
  if (vapid) return vapid;
  const c = config.notify.push;
  if (c.publicKey && c.privateKey) {
    vapid = { publicKey: c.publicKey, privateKey: c.privateKey };
  } else {
    const row = await db('app_settings').where({ key: 'vapid_keys' }).first();
    if (row) vapid = JSON.parse(row.value);
    else {
      const keys = webpush.generateVAPIDKeys();
      try {
        await db('app_settings').insert({ key: 'vapid_keys', value: JSON.stringify(keys) });
        vapid = keys;
      } catch (e) { // otra instancia las generó al mismo tiempo
        vapid = JSON.parse((await db('app_settings').where({ key: 'vapid_keys' }).first()).value);
      }
    }
  }
  return vapid;
}

function subject() {
  if (config.notify.push.subject) return config.notify.push.subject;
  return /^https:/.test(config.appUrl) ? config.appUrl : 'mailto:avisos@example.com';
}

async function saveSubscription({ clientId, ticketId, subscription, userAgent }) {
  const endpoint = String(subscription && subscription.endpoint || '');
  const keys = subscription && subscription.keys;
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') return false;
  const data = { client_id: clientId, ticket_id: ticketId || null, keys_json: JSON.stringify({ p256dh: keys.p256dh.slice(0, 200), auth: keys.auth.slice(0, 100) }), user_agent: String(userAgent || '').slice(0, 300) };
  const existing = await db('push_subscriptions').where({ endpoint }).first();
  if (existing) await db('push_subscriptions').where({ id: existing.id }).update(data);
  else await db('push_subscriptions').insert({ ...data, endpoint });
  return true;
}

async function removeSubscription(endpoint) {
  return db('push_subscriptions').where({ endpoint: String(endpoint || '') }).del();
}

/** Envía a todos los dispositivos del cliente. Devuelve { sent, failed, errors }. */
async function sendToClient(clientId, payload) {
  const subs = await db('push_subscriptions').where({ client_id: clientId });
  const out = { devices: subs.length, sent: 0, failed: 0, errors: [] };
  if (!subs.length) return out;
  const keys = await getVapid();
  const options = { vapidDetails: { subject: subject(), publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 3 * 24 * 3600, urgency: 'high' };
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: JSON.parse(s.keys_json) }, JSON.stringify(payload), options);
      out.sent += 1;
      await db('push_subscriptions').where({ id: s.id }).update({ last_success_at: new Date().toISOString() });
    } catch (err) {
      out.failed += 1;
      // 404/410: el celular dio de baja la suscripción → se borra.
      if (err.statusCode === 404 || err.statusCode === 410) await db('push_subscriptions').where({ id: s.id }).del();
      out.errors.push(err.statusCode ? `HTTP ${err.statusCode}` : String(err.message).slice(0, 120));
    }
  }
  return out;
}

module.exports = { getVapid, saveSubscription, removeSubscription, sendToClient };
