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
module.exports = { OneBus };
