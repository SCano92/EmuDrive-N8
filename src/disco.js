// EmuDrive N8 — la microSD: una imagen .img en el disco del PC, sector a sector. GPL-3.0-or-later.
// Lee con una caché pequeña y escribe al momento en el archivo (así lo que guarda el OS queda en el .img).
'use strict';
const fs = require('fs');

class Disco {
  constructor(ruta) {
    this.ruta = ruta;
    this.fd = fs.openSync(ruta, 'r+');
    this.tam = fs.fstatSync(this.fd).size;
    this.sectors = Math.floor(this.tam / 512);
    this.cache = new Map(); this.max = 8192;          // 4 MiB
    this.escritos = 0;
  }
  read(lba) {
    if (lba >= this.sectors || !this.fd) return null;
    let s = this.cache.get(lba);
    if (s) return s;
    s = new Uint8Array(512);
    fs.readSync(this.fd, s, 0, 512, lba * 512);
    if (this.cache.size >= this.max) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(lba, s);
    return s;
  }
  write(lba, data) {
    if (lba >= this.sectors || !this.fd) return;
    const s = new Uint8Array(512); s.set(data.subarray ? data.subarray(0, 512) : data);
    fs.writeSync(this.fd, s, 0, 512, lba * 512);
    this.cache.set(lba, s); this.escritos++;
  }
  cerrar() { if (this.fd) { try { fs.fsyncSync(this.fd); } catch (e) {} fs.closeSync(this.fd); this.fd = null; } }
}

module.exports = { Disco };
