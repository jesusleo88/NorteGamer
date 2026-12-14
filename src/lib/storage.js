'use strict';
/**
 * Almacenamiento de archivos. Driver "local" (disco, fuera de la carpeta pública).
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

function createStorage() {
  if (config.storage.driver === 'local') return new LocalStorage(config.storage.dir);
  throw new Error(`STORAGE_DRIVER "${config.storage.driver}" no implementado todavía (ver docs/ARQUITECTURA.md).`);
}
module.exports = createStorage();
