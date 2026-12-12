// EmuDrive N8 — medir los bancos que usa una ROM grande (más de 512 KiB de PRG o de CHR). GPL-3.0-or-later.
//
// Corre el .nes directamente (sin BIOS, OS ni microSD), con la PRG y la CHR enteras, y anota en cada fotograma qué
// bancos de 8 KiB de PRG lee la CPU, qué bancos de 1 KiB de CHR lee la PPU y cuáles quedan mapeados en los registros
// del mapper (en el cartucho, una caché de bancos atraparía el cambio de banco en la escritura de la CPU). Solo se guardan
// los fotogramas que cambian respecto del anterior. Lo analiza verificar/analizar_bancos.js.
'use strict';

const zlib = require('zlib');
const { MAPPERS, NOMBRES } = require('./mappers');

function cabecera(d) {
  if (d.length < 16 || d[0] !== 0x4E || d[1] !== 0x45 || d[2] !== 0x53 || d[3] !== 0x1A) throw new Error('No es un .nes (iNES / NES 2.0)');
  const n2 = (d[7] & 0x0C) === 0x08;
  const mapper = (d[6] >> 4) | (d[7] & 0xF0) | (n2 ? (d[8] & 0x0F) << 8 : 0);
  const sub = n2 ? d[8] >> 4 : 0;
  const prg = (d[4] | (n2 ? (d[9] & 0x0F) << 8 : 0)) * 0x4000;
  const chr = (d[5] | (n2 ? (d[9] >> 4) << 8 : 0)) * 0x2000;
  const ini = 16 + ((d[6] & 4) ? 512 : 0);
  return { mapper, sub, prg, chr, ini, cfg: (d[6] & 1) | ((d[6] & 8) ? 8 : 0), bat: !!(d[6] & 2) };
}

class Medicion {
  // n8: la consola. d: el .nes. sav: la RAM con batería guardada (o null).
  constructor(n8, d, nombre, sav) {
    const h = cabecera(d);
    const f = MAPPERS[h.mapper];
    if (!f) throw new Error(`EmuDrive no tiene el mapper ${h.mapper}`);
    this.n8 = n8; this.h = h; this.nombre = nombre;
    this.prg = d.slice(h.ini, h.ini + h.prg);
    const chrRam = h.chr === 0;
    this.chr = chrRam ? new Uint8Array(0x8000) : d.slice(h.ini + h.prg, h.ini + h.prg + h.chr);
    this.prgN = h.prg >> 13; this.chrN = Math.max(1, this.chr.length >> 10);
    this.bP = new Uint8Array((this.prgN + 7) >> 3);           // PRG leída (8 KiB)
    this.bC = new Uint8Array((this.chrN + 7) >> 3);           // CHR leída (1 KiB)
    this.bM = new Uint8Array((this.chrN + 7) >> 3);           // CHR mapeada (1 KiB)
    this.cuadro = 0; this.filas = []; this.ultima = ''; this.repite = 0; this.inicio = Date.now();
    this.guardados = { prg: this.prg, chr: n8.chr, prgrom: n8.prgrom };

    n8.encender();
    n8.prgram.fill(0);
    if (sav) n8.prgram.set(sav.subarray(0, Math.min(sav.length, 0x10000)));
    n8.chr = this.chr;
    n8.mapperNum = h.mapper; n8.subNum = h.sub;
    n8.fpga[134] = h.cfg;
    const c = n8.ctx(h.prg, this.chr.length, chrRam); c.prg = this.prg; c.chr = this.chr; c.cfg = h.cfg;
    const m = f(c);
    this.instrumentar(m);
    n8.mapper = m; n8.aplicarExp();
    n8.ppu.reset(); n8.apu.reset(); n8.cpu.irqLine = 0; n8.cpu.reset();
  }
  marcar(b, i) { b[i >> 3] |= 1 << (i & 7); }
  instrumentar(m) {
    const self = this, es5 = this.h.mapper === 5;
    const leer0 = m.read.bind(m);
    m.read = a => {
      if (a >= 0x8000) {
        if (es5) { const [ram, b] = m.ventana((a >> 13) & 3); if (!ram) self.marcar(self.bP, b % self.prgN); }
        else self.marcar(self.bP, m.prgOff[(a >> 13) & 3] >> 13);
      }
      return leer0(a);
    };
    if (es5) {
      // las mismas cuentas que MMC5.chrRead / chrReadSp (src/mappers.js), anotando el banco
      m.chrRead = function (a) {
        if (this.exMode === 1 && this.exLeido) {
          const b = (this.exBank | (this.hiChr << 6)) % (this.chrN >> 2), o = (b << 12) | (a & 0xFFF);
          self.marcar(self.bC, o >> 10); return this.chr[o];
        }
        const t = (this.sp16() ? (this.c.ppu.rendering() && this.c.ppu.line < 240 ? this.offB : (this.ultB ? this.offB : this.offA)) : (this.ultB ? this.offB : this.offA));
        const o = t[a >> 10] | (a & 0x3FF); self.marcar(self.bC, o >> 10); return this.chr[o];
      };
      m.chrReadSp = function (a) {
        const o = (this.sp16() ? this.offA : (this.ultB ? this.offB : this.offA))[a >> 10] | (a & 0x3FF);
        self.marcar(self.bC, o >> 10); return this.chr[o];
      };
      const upd0 = m.updChr.bind(m);
      m.updChr = () => { upd0(); self.mapeado(m.offA); self.mapeado(m.offB); };
      self.mapeado(m.offA); self.mapeado(m.offB);
    } else {
      const cr0 = m.chrRead.bind(m);
      m.chrRead = a => { self.marcar(self.bC, m.chrOff[a >> 10] >> 10); return cr0(a); };
      if (m.chrReadSp) { const cs0 = m.chrReadSp.bind(m); m.chrReadSp = a => { self.marcar(self.bC, m.chrOff[a >> 10] >> 10); return cs0(a); }; }
    }
  }
  mapeado(o) { for (let i = 0; i < 8; i++) this.marcar(this.bM, (o[i] >> 10) % this.chrN); }
  // al final de cada fotograma
  fotograma() {
    const m = this.n8.mapper;
    if (this.h.mapper === 5 && m && m.offA) { this.mapeado(m.offA); this.mapeado(m.offB); }
    const hex = b => Buffer.from(b).toString('hex');
    const fila = hex(this.bP) + ' ' + hex(this.bC) + ' ' + hex(this.bM);
    if (fila === this.ultima) this.repite++;
    else {
      if (this.ultima) this.filas.push(this.repite + ' ' + this.ultima);
      this.ultima = fila; this.repite = 1;
    }
    this.cuadro++;
    this.bP.fill(0); this.bC.fill(0); this.bM.fill(0);
  }
  reset() { const n8 = this.n8; n8.cpu.irqLine = 0; n8.ppu.reset(); n8.apu.reset(); n8.cpu.reset(); }
  sav() { return this.n8.prgram.slice(0, 0x10000); }
  // el registro: cabecera JSON en la primera línea y luego «repeticiones bitsPRG bitsCHRleída bitsCHRmapeada»
  texto() {
    const filas = this.filas.concat(this.ultima ? [this.repite + ' ' + this.ultima] : []);
    const cab = { emudrive: 'medir-bancos 1', rom: this.nombre, mapper: this.h.mapper, sub: this.h.sub, prg: this.h.prg,
      chr: this.h.chr, fotogramas: this.cuadro, fps: this.n8.fps, segundos: Math.round((Date.now() - this.inicio) / 1000) };
    return JSON.stringify(cab) + '\n' + filas.join('\n') + '\n';
  }
  comprimido() { return zlib.gzipSync(Buffer.from(this.texto())); }
  // devuelve la consola como estaba (la SRAM de 512 KiB)
  terminar() {
    const n8 = this.n8;
    n8.apagar(); n8.mapper = null; n8.mapperNum = 0xFF;
    n8.chr = this.guardados.chr; n8.prgrom = this.guardados.prgrom;
  }
  nombreMapper() { return NOMBRES[this.h.mapper] || `Mapper ${this.h.mapper}`; }
}

module.exports = { Medicion, cabecera };
