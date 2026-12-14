'use strict';
const session = require('express-session');

/** Store de sesiones persistido en la base de datos (tabla sessions). */
class KnexSessionStore extends session.Store {
  constructor(db, { ttlMs = 8 * 3600 * 1000 } = {}) {
    super();
    this.db = db;
    this.ttlMs = ttlMs;
    this.lastPrune = 0;
  }
  expiry(sess) {
    const exp = sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + this.ttlMs;
    return exp;
  }
  async prune() {
    if (Date.now() - this.lastPrune < 10 * 60 * 1000) return;
    this.lastPrune = Date.now();
    await this.db('sessions').where('expires_at', '<', Date.now()).del();
  }
  get(sid, cb) {
    this.db('sessions').where({ sid }).first()
      .then((row) => {
        if (!row || Number(row.expires_at) < Date.now()) return cb(null, null);
        cb(null, JSON.parse(row.sess));
      }).catch(cb);
  }
  set(sid, sess, cb = () => {}) {
    const data = { sid, sess: JSON.stringify(sess), expires_at: this.expiry(sess) };
    this.db('sessions').insert(data).onConflict('sid').merge(['sess', 'expires_at'])
      .then(() => { this.prune().catch(() => {}); cb(null); }).catch(cb);
  }
  touch(sid, sess, cb = () => {}) {
    this.db('sessions').where({ sid }).update({ expires_at: this.expiry(sess) }).then(() => cb(null)).catch(cb);
  }
  destroy(sid, cb = () => {}) {
    this.db('sessions').where({ sid }).del().then(() => cb(null)).catch(cb);
  }
}
module.exports = KnexSessionStore;
