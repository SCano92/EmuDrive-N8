// onebus.js — NES 2.0 mapper 256 (UNIF UNL-OneBus, consolas VT02/VT03) como el 118.RBF del OpenFirmware 1.3.0.67
// (hdl/rtl/mapper_onebus_cache.v): la PRG y la CHR salen de la misma ROM (hasta 8 MiB) y cada una va con una caché de 32
// huecos de 8 KiB. Lo crea multijuego.js (envolver) cuando el OS ha escrito las tablas. Como en la NES, las escrituras de
// $2010-$201F llegan también a la PPU. Sin lo propio del VT03 (gráficos de 4 bits, segunda APU, DMA).
'use strict';
const { MMC3 } = require('./mappers');
const PM = [0x3F, 0x1F, 0x0F, 7, 3, 1, 0, 0xFF], CM = [0xFF, 0x7F, 0x3F, 0xFF, 0x1F, 0x0F, 7, 0xFF];

class OneBus extends MMC3 {
  constructor(c, mj, n8) {
    super(c); this.__ob = true; this.__fk = true; this.mj = mj; this.n8 = n8; this.wramOn = this.wramWr = true;
    this.chr = n8.chr;
    this.r41 = new Uint8Array(16); this.r41[8] = 1; this.r20 = new Uint8Array(16); this.pp = new Uint16Array(4); this.cb = new Uint16Array(8);
    this.bancos();
  }
  upd() { }                                                     // (el del MMC3 no se usa)
  bancos() {
    const a = this.r41, v = this.r20, m = PM[a[11] & 7], base = (((a[0] >> 4) & 3) << 8) | (a[10] & ~m & 0xFF);
    const A = [a[7], a[8], (a[11] & 0x40) ? a[9] : 0xFE, 0xFF];
    if (a[5] & 0x40) { const t = A[0]; A[0] = A[2]; A[2] = t; }
    for (let i = 0; i < 4; i++) this.pp[i] = base | (A[i] & m);
    const cm = CM[v[10] & 7], cb = ((a[0] & 3) << 11) | (((v[8] >> 4) & 7) << 8) | (v[10] & 0xF8 & ~cm), x = (a[5] & 0x80) ? 4 : 0;
    const L = [v[6] & 0xFE, v[6] | 1, v[7] & 0xFE, v[7] | 1, v[2], v[3], v[4], v[5]];
    for (let i = 0; i < 8; i++) this.cb[i ^ x] = cb | (L[i] & cm);
    this.mirar();
  }
  // las tablas de la caché: los huecos, los bits de uso y lo primero que falta
  mirar() {
    const mj = this.mj; let req = -1, info = 0;
    for (let i = 0; i < 4; i++) {
      const p = this.pp[i], t = mj.tabla[p & 255];
      if ((t & 0x80) && ((t >> 5) & 3) === (p >> 8)) { this.prgOff[i] = (t & 31) << 13; mj.refs[(t & 31) >> 3] |= 1 << (t & 7); }
      else if (req < 0) { req = p; info = ((p >> 8) << 5) | (this.r41[11] & 7); }
    }
    for (let i = 0; i < 8; i++) {
      const p = this.cb[i] >> 3, t = mj.tablaC[p & 255];
      if ((t & 0x80) && ((t >> 5) & 3) === (p >> 8)) { this.chrOff[i] = ((t & 31) << 13) | ((this.cb[i] & 7) << 10); mj.refs[4 + ((t & 31) >> 3)] |= 1 << (t & 7); }
      else if (req < 0) { req = p; info = 0x80 | ((p >> 8) << 5) | (this.r20[10] & 7); }
    }
    mj.req = req; this.info = info;
  }
  w41(r, d) {
    this.r41[r] = d;
    switch (r) {
      case 1: this.latch = d; return;
      case 2: this.cnt = 0; this.reload = true; return;
      case 3: this.en = false; this.setIrq(false); return;
      case 4: this.en = true; return;
      case 6: this.mirror((d & 1) ? 'h' : 'v'); return;
    }
    this.bancos();
  }
  falta(p) { const t = this.mj.tabla[p & 255]; return !(t & 0x80) || ((t >> 5) & 3) !== (p >> 8); }
  w20(r, d) { this.r20[r] = d; this.bancos(); }
  chrWrite() { }                                                // ROM
  read(a) { return a >= 0x8000 ? this.n8.prgrom[this.prgOff[(a >> 13) & 3] | (a & 0x1FFF)] : super.read(a); }
  write(a, d) {
    if (a >= 0x4100 && a < 0x4110) { this.w41(a & 15, d); return; }
    if (a < 0x8000) { super.write(a, d); return; }
    if (this.r41[11] & 8) return;
    switch (a & 0xE001) {
      case 0x8000: this.r41[5] = (d & ~0x20) | (this.r41[5] & 0x20); this.bancos(); break;
      case 0x8001: {
        const k = this.r41[5] & 7;
        if (k < 2) this.r20[6 + k] = d; else if (k < 6) this.r20[k] = d; else this.r41[k + 1] = d;
        this.bancos(); break;
      }
      case 0xA000: this.mirror((d & 1) ? 'h' : 'v'); break;
      case 0xC000: this.latch = d; break;
      case 0xC001: this.cnt = 0; this.reload = true; break;
      case 0xE000: this.en = false; this.setIrq(false); break;
      case 0xE001: this.en = true; break;
    }
  }
}

// El mapper 90 (J.Y. Company) de hasta 2 + 2 MiB como el 119.RBF (OpenFirmware 1.3.0.68, mapper_jy_cache.v): el OS lo lanza
// como 256. Cada página de 8 KiB va al hueco de sus 6 bits bajos; la tabla (64 + 64) guarda sus bits 7-6.
const { JY } = require('./mappers_f3');
class JYCache extends JY {
  constructor(c, mj, n8) {
    super(c, 90); this.__ob = true; this.__fk = true; this.mj = mj; this.n8 = n8; this.chr = n8.chr; this.pp = new Uint8Array(5); this.cb8 = new Uint16Array(8);
    this.listo = true; this.upd();
  }
  bancoChr(s) {
    const md = (this.mode >> 3) & 3, a12 = s >> 2; let i = md === 0 ? 0 : md === 1 ? a12 * 4 : md === 2 ? s & 6 : s;
    if (md >= 2 && (this.outer & 0x80) && (i & 6) === 2) i -= 2;
    const r = this.cb[i], b = (md === 0 ? (r << 3) | s : md === 1 ? (r << 2) | (s & 3) : md === 2 ? (r << 1) | (s & 1) : r) & 0x1FF;
    return (((this.outer >> 3) & 3) << 9) | (((this.outer & 0x20) ? b >> 8 : this.outer & 1) << 8) | (b & 0xFF);
  }
  upd() {
    if (!this.listo) return;
    const md = this.mode & 3, p = Array.from(this.pb, x => md === 3 ? this.inv(x) : x), m2 = this.mode & 4, ou = ((this.outer >> 1) & 3) << 6;
    for (let w = 0; w < 4; w++) {
      const q = md === 0 ? ((m2 ? p[3] << 2 : 0x3C) & 0x3C) | w : md === 1 ? (((w & 2) ? (m2 ? p[3] << 1 : 0x3E) : p[1] << 1) & 0x3E) | (w & 1) : w === 3 ? (m2 ? p[3] : 0x3F) : p[w];
      this.pp[w] = ou | (q & 0x3F);
    }
    this.pp[4] = ou | ((md === 0 ? (p[3] << 2) | 3 : md === 1 ? (p[3] << 1) | 1 : p[3]) & 0x3F);
    for (let s = 0; s < 8; s++) this.cb8[s] = this.bancoChr(s);
    this.ext = false;
    if (this.mirr & 2) this.mirror((this.mirr & 1) ? '1' : '0'); else this.mirror((this.mirr & 1) ? 'h' : 'v');
    this.mirar();
  }
  falta(p) { return !(this.mj.tabla[p & 63] & 0x80) || (this.mj.tabla[p & 63] & 3) !== p >> 6; }
  mirar() {
    if (!this.listo) return;
    const mj = this.mj, g = (this.mode & 0x18) === 0x18; let req = -1, info = 0;
    for (let i = 0; i < 5; i++) {
      const p = this.pp[i]; if (i < 4) this.prgOff[i] = (p & 63) << 13; else this.b6 = p & 63;
      if (req < 0 && (i < 4 || (this.mode & 0x80)) && this.falta(p)) { req = p; info = g ? 16 : 4; }
    }
    for (let i = 0; i < 8; i++) {
      const p = this.cb8[i] >> 3, t = mj.tablaC[p & 63]; this.chrOff[i] = ((p & 63) << 13) | ((this.cb8[i] & 7) << 10);
      if (req < 0 && (!(t & 0x80) || (t & 3) !== p >> 6)) { req = p; info = 0x80 | (g ? 16 : 2); }
    }
    mj.req = req; this.info = info;
  }
  w20() { }
  chrWrite() { }
  read(a) {
    if (a >= 0x8000) return this.n8.prgrom[this.prgOff[(a >> 13) & 3] | (a & 0x1FFF)];
    if (a >= 0x6000 && (this.mode & 0x80)) return this.n8.prgrom[(this.b6 << 13) | (a & 0x1FFF)];
    return super.read(a);
  }
}

// El mapper 53 (Supervision, los «Super 8-in-1») como en el 113.RBF (OpenFirmware 1.3.0.70, mapper_sv53.v): el menú fijo en
// 0x20000 de la SRAM PRG y el juego elegido, entero, en 0x00000. El OS lo lanza como 256 con el submapper 1.
const { Mapper } = require('./mappers');
class SV53 extends Mapper {
  constructor(c, mj, n8) { super(c); this.__ob = true; this.__fk = true; this.mj = mj; this.n8 = n8; this.r0 = this.r1 = 0; this.pp = [0, 0, 0, 0]; this.mirar(); }
  falta() { const t = this.mj.tabla[0]; return !!(this.r0 & 16) && (!(t & 0x80) || (t & 15) !== (this.r0 & 15)); }
  mirar() { this.mj.req = this.falta() ? this.r0 & 15 : -1; this.info = 0; this.mirror((this.r0 & 32) ? 'h' : 'v'); }
  w20() { }
  read(a) {
    if (a < 0x6000) return a >> 8;
    const g = this.r0 & 16;
    return this.n8.prgrom[a < 0x8000 ? 0x1E000 | (a & 0x1FFF) : g ? ((a & 0x4000 ? 7 : this.r1) << 14) | (a & 0x3FFF) : 0x20000 | (a & 0x7FFF)];
  }
  write(a, v) {
    if (a >= 0x8000) this.r1 = v & 7; else if (a >= 0x6000 && !(this.r0 & 16)) this.r0 = v & 0x3F; else return;
    this.mirar();
  }
}
module.exports = { OneBus, JYCache, SV53 };
