// EmuDrive N8 — una unidad (E:\) o carpeta del PC vista como microSD FAT32 por el cartucho. GPL-3.0-or-later.
//
// Al montar se recorre la carpeta y se reparte en una FAT32 virtual (MBR + partición, clústeres de 32 KiB, cada
// archivo seguido, con nombres largos). Los sectores se generan al leerlos: la FAT y los directorios en memoria, los
// datos leyendo el archivo real. Lo que escribe el OS (partidas, ajustes) se queda en memoria (sectores sobre los
// generados). Al sincronizar se lee la FAT virtual como la vería el OS y los archivos nuevos o cambiados se copian a
// la carpeta real con Windows, completos. No se borra nada de la carpeta real.
'use strict';
const fs = require('fs');
const path = require('path');

const SPC = 64, CB = SPC * 512, PART = 2048, RES = 32;
const SALTAR = new Set(['system volume information', '$recycle.bin', 'recycler', '.trashes', '.spotlight-v100', '.fseventsd']);

class DiscoCarpeta {
  constructor(raiz) {
    this.ruta = raiz; this.raiz = raiz; this.carpeta = true;
    this.over = new Map(); this.escritos = 0;
    this.construir();
  }
  // ------------------------------------------------------------------ montaje
  construir() {
    this.items = [];                     // { dir, nombre, real, rel, tam, hijos, clus, nclus, mtime }
    const raiz = { dir: true, nombre: '', real: this.raiz, rel: '', hijos: [], mtime: new Date() };
    this.archivos = 0; this.carpetas = 0;
    const recorrer = (n) => {
      let ents;
      try { ents = fs.readdirSync(n.real, { withFileTypes: true }); } catch (e) { ents = []; }
      ents.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
      for (const e of ents) {
        if (SALTAR.has(e.name.toLowerCase())) continue;
        const real = path.join(n.real, e.name);
        let st; try { st = fs.statSync(real); } catch (err) { continue; }
        const h = { dir: st.isDirectory(), nombre: e.name, real, rel: n.rel ? n.rel + '/' + e.name : e.name, hijos: [], tam: st.isDirectory() ? 0 : st.size, mtime: st.mtime, padre: n };
        if (!h.dir && !st.isFile()) continue;
        if (!h.dir && st.size >= 0xFFFFFFFF) continue;
        n.hijos.push(h);
        if (h.dir) { this.carpetas++; recorrer(h); } else this.archivos++;
      }
    };
    recorrer(raiz);
    // nombres cortos y entradas de cada directorio
    const nombres = (n) => {
      const usados = new Set(['.', '..']);
      for (const h of n.hijos) { h.corto = corto(h.nombre, usados); usados.add(h.corto); h.lfn = necesitaLfn(h.nombre, h.corto); }
      n.nEnt = (n === raiz ? 1 : 2) + n.hijos.reduce((s, h) => s + 1 + (h.lfn ? Math.ceil(h.nombre.length / 13) : 0), 0);
      for (const h of n.hijos) if (h.dir) nombres(h);
    };
    nombres(raiz);
    // reparto de clústeres: cada directorio deja sitio para entradas nuevas (partidas)
    let sig = 2;
    const repartir = (n) => {
      n.nclus = Math.max(1, Math.ceil((n.nEnt + 64) * 32 / CB)); n.clus = sig; sig += n.nclus; this.items.push(n);
      for (const h of n.hijos) {
        if (h.dir) continue;
        h.nclus = Math.ceil(h.tam / CB); h.clus = h.nclus ? sig : 0; sig += h.nclus; if (h.nclus) this.items.push(h);
      }
      for (const h of n.hijos) if (h.dir) repartir(h);
    };
    repartir(raiz);
    this.raizN = raiz;
    const usados = sig - 2;
    this.nclus = Math.max(65600, usados + 8192);
    this.fatSz = Math.ceil((this.nclus + 2) * 4 / 512);
    this.fatIni = PART + RES; this.datIni = this.fatIni + 2 * this.fatSz;
    this.sectors = this.datIni + this.nclus * SPC;
    this.libreIni = sig;
    // FAT y dueño de cada clúster usado
    this.fat = new Uint32Array(this.nclus + 2); this.fat[0] = 0x0FFFFFF8; this.fat[1] = 0x0FFFFFFF;
    this.dueno = new Int32Array(sig).fill(-1);
    this.items.forEach((it, k) => {
      for (let i = 0; i < it.nclus; i++) { this.fat[it.clus + i] = i === it.nclus - 1 ? 0x0FFFFFFF : it.clus + i + 1; this.dueno[it.clus + i] = k; }
    });
    // contenido de los directorios
    for (const it of this.items) if (it.dir) it.datos = this.dirBytes(it);
    // estado original (para sincronizar)
    this.orig = new Map();
    for (const it of this.items) if (!it.dir) this.orig.set(it.rel.toLowerCase(), it);
    for (const n of this.todos(raiz)) if (!n.dir && !n.nclus) this.orig.set(n.rel.toLowerCase(), n);
    this.fds = new Map();
  }
  *todos(n) { for (const h of n.hijos) { yield h; if (h.dir) yield* this.todos(h); } }
  dirBytes(n) {
    const b = new Uint8Array(n.nclus * CB); let o = 0;
    const ent = (nombre11, attr, clus, tam, mt) => {
      for (let i = 0; i < 11; i++) b[o + i] = nombre11.charCodeAt(i);
      b[o + 11] = attr; const [t, d] = fecha(mt); b[o + 14] = t & 255; b[o + 15] = t >> 8; b[o + 16] = d & 255; b[o + 17] = d >> 8;
      b[o + 18] = d & 255; b[o + 19] = d >> 8; b[o + 22] = t & 255; b[o + 23] = t >> 8; b[o + 24] = d & 255; b[o + 25] = d >> 8;
      b[o + 20] = (clus >> 16) & 255; b[o + 21] = clus >>> 24; b[o + 26] = clus & 255; b[o + 27] = (clus >> 8) & 255;
      b[o + 28] = tam & 255; b[o + 29] = (tam >> 8) & 255; b[o + 30] = (tam >> 16) & 255; b[o + 31] = tam >>> 24; o += 32;
    };
    if (n === this.raizN || !n.padre) ent('EMUDRIVE   ', 0x08, 0, 0, n.mtime);
    else { ent('.          ', 0x10, n.clus, 0, n.mtime); ent('..         ', 0x10, n.padre === this.raizN ? 0 : n.padre.clus, 0, n.mtime); }
    for (const h of n.hijos) {
      if (h.lfn) {
        const u = []; for (const ch of h.nombre) { const c = ch.codePointAt(0); if (c > 0xFFFF) { const x = c - 0x10000; u.push(0xD800 | (x >> 10), 0xDC00 | (x & 0x3FF)); } else u.push(c); }
        const nl = Math.ceil(u.length / 13), sum = suma(h.corto);
        for (let k = nl; k >= 1; k--) {
          b[o] = k | (k === nl ? 0x40 : 0); b[o + 11] = 0x0F; b[o + 13] = sum;
          const pos = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
          for (let i = 0; i < 13; i++) {
            const j = (k - 1) * 13 + i, c = j < u.length ? u[j] : j === u.length ? 0 : 0xFFFF;
            b[o + pos[i]] = c & 255; b[o + pos[i] + 1] = c >> 8;
          }
          o += 32;
        }
      }
      ent(h.corto, h.dir ? 0x10 : 0x20, h.clus, h.dir ? 0 : h.tam, h.mtime);
    }
    return b;
  }
  // ------------------------------------------------------------------ sectores
  gen(lba) {
    const s = new Uint8Array(512);
    if (lba === 0) {                                     // MBR
      const p = 446; s[p] = 0; s[p + 1] = 0xFE; s[p + 2] = 0xFF; s[p + 3] = 0xFF; s[p + 4] = 0x0C; s[p + 5] = 0xFE; s[p + 6] = 0xFF; s[p + 7] = 0xFF;
      w32(s, p + 8, PART); w32(s, p + 12, this.sectors - PART); s[510] = 0x55; s[511] = 0xAA; return s;
    }
    if (lba < PART) return s;
    const r = lba - PART;
    if (r === 0 || r === 6) {                            // sector de arranque (y su copia)
      s.set([0xEB, 0x58, 0x90]); 'MSWIN4.1'.split('').forEach((c, i) => s[3 + i] = c.charCodeAt(0));
      w16(s, 11, 512); s[13] = SPC; w16(s, 14, RES); s[16] = 2; s[21] = 0xF8; w16(s, 24, 63); w16(s, 26, 255);
      w32(s, 28, PART); w32(s, 32, this.sectors - PART); w32(s, 36, this.fatSz); w32(s, 44, 2); w16(s, 48, 1); w16(s, 50, 6);
      s[64] = 0x80; s[66] = 0x29; w32(s, 67, 0x4E384544); 'EMUDRIVE   '.split('').forEach((c, i) => s[71 + i] = c.charCodeAt(0));
      'FAT32   '.split('').forEach((c, i) => s[82 + i] = c.charCodeAt(0)); s[510] = 0x55; s[511] = 0xAA; return s;
    }
    if (r === 1 || r === 7) { w32(s, 0, 0x41615252); w32(s, 484, 0x61417272); w32(s, 488, 0xFFFFFFFF); w32(s, 492, this.libreIni); w32(s, 508, 0xAA550000); return s; }
    if (lba < this.fatIni) return s;
    if (lba < this.datIni) {                             // las dos FAT
      const k = (lba - this.fatIni) % this.fatSz, e0 = k * 128;
      for (let i = 0; i < 128; i++) { const e = e0 + i; if (e < this.fat.length) w32(s, i * 4, this.fat[e]); }
      return s;
    }
    const cl = 2 + Math.floor((lba - this.datIni) / SPC), off = ((lba - this.datIni) % SPC) * 512;
    if (cl >= this.dueno.length) return s;
    const k = this.dueno[cl]; if (k < 0) return s;
    const it = this.items[k], pos = (cl - it.clus) * CB + off;
    if (it.dir) { s.set(it.datos.subarray(pos, pos + 512)); return s; }
    if (pos >= it.tam) return s;
    try {
      let fd = this.fds.get(k);
      if (fd === undefined) { fd = fs.openSync(it.real, 'r'); this.fds.set(k, fd); if (this.fds.size > 32) { const [k0, f0] = this.fds.entries().next().value; fs.closeSync(f0); this.fds.delete(k0); } }
      fs.readSync(fd, s, 0, Math.min(512, it.tam - pos), pos);
    } catch (e) { this.errorLectura = e.message; }
    return s;
  }
  read(lba) {
    if (lba >= this.sectors) return null;
    const o = this.over.get(lba);
    return o || this.gen(lba);
  }
  write(lba, data) {
    if (lba >= this.sectors) return;
    const s = new Uint8Array(512); s.set(data.subarray ? data.subarray(0, 512) : data);
    this.over.set(lba, s); this.escritos++;
  }
  // ------------------------------------------------------------------ vuelta a la carpeta real
  leerFat(c) { const s = this.read(this.fatIni + Math.floor(c / 128)); return (s[(c % 128) * 4] | (s[(c % 128) * 4 + 1] << 8) | (s[(c % 128) * 4 + 2] << 16) | (s[(c % 128) * 4 + 3] << 24)) & 0x0FFFFFFF; }
  cadena(c) { const r = []; let n = 0; while (c >= 2 && c < 0x0FFFFFF8 && n++ < this.nclus) { r.push(c); c = this.leerFat(c); } return r; }
  leerDir(c) {
    const out = []; let lfn = [];
    for (const cl of this.cadena(c)) for (let k = 0; k < SPC; k++) {
      const s = this.read(this.datIni + (cl - 2) * SPC + k);
      for (let e = 0; e < 16; e++) {
        const o = e * 32;
        if (s[o] === 0) return out;
        if (s[o] === 0xE5) { lfn = []; continue; }
        if (s[o + 11] === 0x0F) {
          const u = [];
          for (const p of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) { const ch = s[o + p] | (s[o + p + 1] << 8); if (ch === 0 || ch === 0xFFFF) break; u.push(ch); }
          lfn[(s[o] & 0x1F) - 1] = String.fromCharCode(...u); continue;
        }
        if (s[o + 11] & 0x08) { lfn = []; continue; }
        let corto = ''; for (let i = 0; i < 8; i++) corto += String.fromCharCode(s[o + i]); corto = corto.trimEnd();
        let ext = ''; for (let i = 8; i < 11; i++) ext += String.fromCharCode(s[o + i]); ext = ext.trimEnd();
        if (corto === '.' || corto === '..') { lfn = []; continue; }
        const caso = s[o + 12];
        if (caso & 0x08) corto = corto.toLowerCase(); if (caso & 0x10) ext = ext.toLowerCase();
        const nombre = lfn.length ? lfn.join('') : corto + (ext ? '.' + ext : '');
        out.push({ nombre, dir: !!(s[o + 11] & 0x10), clus: ((s[o + 21] << 24) | (s[o + 20] << 16) | (s[o + 27] << 8) | s[o + 26]) >>> 0,
          tam: (s[o + 28] | (s[o + 29] << 8) | (s[o + 30] << 16) | (s[o + 31] << 24)) >>> 0 });
        lfn = [];
      }
    }
    return out;
  }
  // Copia a la carpeta real los archivos nuevos o cambiados. Devuelve la lista de rutas escritas.
  sincronizar() {
    if (!this.over.size) return [];
    const tocados = new Set();
    for (const lba of this.over.keys()) if (lba >= this.datIni) tocados.add(2 + Math.floor((lba - this.datIni) / SPC));
    const escritos = [];
    const recorrer = (clus, rel) => {
      for (const e of this.leerDir(clus)) {
        const r = rel ? rel + '/' + e.nombre : e.nombre, real = path.join(this.raiz, ...r.split('/'));
        if (e.dir) { if (!fs.existsSync(real)) { fs.mkdirSync(real, { recursive: true }); escritos.push(r + '/'); } recorrer(e.clus, r); continue; }
        const o = this.orig.get(r.toLowerCase()), cad = this.cadena(e.clus);
        const cambio = !o || o.clus !== e.clus || o.tam !== e.tam || cad.some(c => tocados.has(c));
        if (!cambio) continue;
        const buf = Buffer.alloc(e.tam); let p = 0;
        for (const c of cad) for (let k = 0; k < SPC && p < e.tam; k++, p += 512) { const s = this.read(this.datIni + (c - 2) * SPC + k); Buffer.from(s.buffer, s.byteOffset, Math.min(512, e.tam - p)).copy(buf, p); }
        // no pisar un archivo real que haya cambiado por fuera mientras estaba montado
        fs.mkdirSync(path.dirname(real), { recursive: true });
        fs.writeFileSync(real, buf);
        escritos.push(r);
      }
    };
    recorrer(2, '');
    return escritos;
  }
  cerrar() { for (const fd of this.fds.values()) { try { fs.closeSync(fd); } catch (e) {} } this.fds.clear(); }
}

// ------------------------------------------------------------------ nombres 8.3
const VALIDO = /[A-Z0-9!#$%&'()\-@^_`{}~]/;
function limpiar(s) { let r = ''; for (const ch of s.toUpperCase()) r += VALIDO.test(ch) ? ch : (ch === ' ' || ch === '.') ? '' : '_'; return r; }
function corto(nombre, usados) {
  const p = nombre.lastIndexOf('.');
  let base = limpiar(p > 0 ? nombre.slice(0, p) : nombre), ext = limpiar(p > 0 ? nombre.slice(p + 1) : '').slice(0, 3);
  if (!base) base = '_';
  const exacto = (base.length <= 8 && (p > 0 ? nombre.slice(p + 1).length <= 3 : true));
  let c = (base.slice(0, 8)).padEnd(8) + ext.padEnd(3);
  if (exacto && !usados.has(c) && nombre.toUpperCase() === nombre && (p > 0 ? nombre.slice(0, p) : nombre).toUpperCase() === base) return c;
  for (let n = 1; n < 1000000; n++) {
    const t = '~' + n, b = base.slice(0, 8 - t.length) + t;
    c = b.padEnd(8) + ext.padEnd(3);
    if (!usados.has(c)) return c;
  }
  return c;
}
function necesitaLfn(nombre, c) {
  const b = c.slice(0, 8).trimEnd(), e = c.slice(8).trimEnd();
  return (b + (e ? '.' + e : '')) !== nombre;
}
function suma(c) { let s = 0; for (let i = 0; i < 11; i++) s = (((s & 1) << 7) + (s >> 1) + c.charCodeAt(i)) & 255; return s; }
function fecha(d) {
  const y = Math.max(1980, d.getFullYear());
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}
function w16(s, o, v) { s[o] = v & 255; s[o + 1] = (v >> 8) & 255; }
function w32(s, o, v) { s[o] = v & 255; s[o + 1] = (v >> 8) & 255; s[o + 2] = (v >> 16) & 255; s[o + 3] = (v >>> 24) & 255; }

module.exports = { DiscoCarpeta };
