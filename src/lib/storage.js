'use strict';
/**
 * Almacenamiento de archivos.
 *  - "local": disco, fuera de la carpeta pública (instalación propia con disco persistente).
 *  - "db": tabla file_blobs (hostings cuyo disco se borra al reiniciar, p. ej. Render gratuito).
 * Interfaz: put(key, buffer), get(key) -> Buffer, stream(key), remove(key).
 * Para producción en la nube se puede agregar un driver S3/R2 con la misma interfaz.
 */
const fs = require('fs');
const path = require('path');
const config = require('../config');

class LocalStorage {
  constructor(dir) { this.dir = dir; }
  resolve(key) {
    const p = path.resolve(this.dir, key);
    if (!p.startsWith(path.resolve(this.dir) + path.sep)) throw new Error('Ruta de almacenamiento inválida');
    return p;
  }
  async put(key, buffer) {
    const p = this.resolve(key);
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    await fs.promises.writeFile(p, buffer, { flag: 'wx' });
  }
  async get(key) { return fs.promises.readFile(this.resolve(key)); }
  stream(key) { return fs.createReadStream(this.resolve(key)); }
  async exists(key) { try { await fs.promises.access(this.resolve(key)); return true; } catch { return false; } }
  async remove(key) { try { await fs.promises.unlink(this.resolve(key)); } catch { /* noop */ } }
}

class DbStorage {
  get db() { return require('../db/knex'); }
  async put(key, buffer) {
    if (await this.exists(key)) throw new Error('El archivo ya existe');
    await this.db('file_blobs').insert({ key, data: buffer, size: buffer.length, created_at: new Date().toISOString() });
  }
  async get(key) {
    const r = await this.db('file_blobs').where({ key }).first();
    if (!r) { const e = new Error('Archivo inexistente'); e.code = 'ENOENT'; throw e; }
    return Buffer.from(r.data);
  }
  stream(key) {
    const { PassThrough } = require('stream');
    const out = new PassThrough();
    this.get(key).then((b) => out.end(b), (e) => out.destroy(e));
    return out;
  }
  async exists(key) { return !!(await this.db('file_blobs').where({ key }).first('key')); }
  async remove(key) { await this.db('file_blobs').where({ key }).del(); }
}

function createStorage() {
  if (config.storage.driver === 'local') return new LocalStorage(config.storage.dir);
  if (config.storage.driver === 'db') return new DbStorage();
  throw new Error(`STORAGE_DRIVER "${config.storage.driver}" no implementado todavía (ver docs/ARQUITECTURA.md).`);
}
module.exports = createStorage();
