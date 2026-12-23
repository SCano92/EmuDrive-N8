// EmuDrive N8 — mappers NES 2.0 por encima de 255 (OpenFirmware 1.2.0, 104.RBF): 268 Coolboy/MINDKIDS, 286 Waixing BS-5
// y 319 HP-898F. Siguen la lógica de hdl/rtl/mapper_coolboy.v, mapper_bs5.v y mapper_hp898f.v. GPL-3.0-or-later.
'use strict';
const { Mapper, MMC3 } = require('./mappers');

// ------------------------------------------------------------------------------------------- 319 HP-898F
// Dos registros en $6000-$7FFF y $E000-$FFFF; A2 elige cuál. R0: CHR 8 KiB = D6-D4 con el bit 2 anulado por D0 y el 1 por
// D1. R1: D5-D3 = PRG 16 KiB, D6 = bloque de 32 KiB ($8000 pone el bit 2 a 0, $C000 a 1), D7 = mirroring (1 V, 0 H).
class HP898F extends Mapper {
  constructor(c) { super(c); this.r0 = 0; this.r1 = 0; this.wramOn = false; this.upd(); }
  write(a, v) {
    if ((a & 0x6000) === 0x6000 && a >= 0x6000) { if (a & 4) this.r1 = v; else this.r0 = v; this.upd(); }
  }
  read(a) { return a >= 0x8000 ? super.read(a) : a >> 8; }
  upd() {
    const p = (this.r1 >> 3) & 7, m = (this.r1 >> 6) & 1;
    this.prg16(0, p & ~(m << 2)); this.prg16(1, p | (m << 2));
    this.chr8(((this.r0 >> 4) & 7) & ~(((this.r0 & 1) << 2) | (this.r0 & 2)));
    this.mirror((this.r1 & 0x80) ? 'v' : 'h');
  }
}

// ------------------------------------------------------------------------------------------- 286 Waixing BS-5
// Bancos por la dirección de la escritura: $8000-$8FFF CHR 2 KiB de la ventana A11-A10 = A4-A0; $A000-$AFFF PRG 8 KiB de
// la ventana A11-A10 = A3-A0 si A4 = 1 (DIP en el valor de Mesen2). Al encender, todo en la última página. Sin PRG-RAM.
class BS5 extends Mapper {
  constructor(c) { super(c); this.pb = [0x3F, 0x3F, 0x3F, 0x3F]; this.cb = [0xFF, 0xFF, 0xFF, 0xFF]; this.wramOn = false; this.upd(); }
  writeReg(a, v) {
    const w = (a >> 10) & 3;
    if ((a & 0x7000) === 0x0000) this.cb[w] = a & 0x1F;
    if ((a & 0x7000) === 0x2000 && (a & 0x10)) this.pb[w] = a & 0x0F;
    this.upd();
  }
  read(a) { return a >= 0x8000 ? super.read(a) : a >> 8; }
  upd() { for (let i = 0; i < 4; i++) { this.prg8(i, this.pb[i]); this.chr2(i, this.cb[i]); } }
}

// ------------------------------------------------------------------------------------------- 268 Coolboy / MINDKIDS
// MMC3 con cuatro registros exteriores (X0-X3, en $6000-$7FFF por A1-A0 mientras no estén bloqueados: X3 D7 = 1 y D4 = 0;
// con el submapper 1, MINDKIDS, en $5000-$5FFF, sin $5FF0-$5FFF que es del OS) y hasta 256 KiB de CHR-RAM. PRG-RAM en
// $6000 según $A001 y el submapper (con != 0 y sin batería, no hay).
class Coolboy extends MMC3 {
  constructor(c) {
    super(c);
    this.x = [0, 0, 0, 0]; this.a001 = 0; this.sub = c.sub || 0; this.four = false;
    if (c.chrRam) this.chrN = 256;                    // 256 KiB de CHR-RAM
    this.mirror((c.cfg & 1) ? 'v' : 'h');
    this.upd();
  }
  writeReg(a, v) {
    if ((a & 0xE001) === 0xA001) { this.a001 = v >> 6; return; }
    super.writeReg(a, v);
  }
  hayRam() { return this.sub === 0 || !!(this.c.cfg & 2); }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) return this.hayRam() && ((this.a001 & 2) || this.sub !== 0) ? this.wram[a & 0x1FFF] : a >> 8;
    return super.read(a);
  }
  exterior(a, v) { const x = this.x; if (!(x[3] & 0x80) || (x[3] & 0x10)) { x[a & 3] = v; this.upd(); } }
  writeLow(a, v) { if (this.sub === 1 && a >= 0x5000 && a < 0x5FF0) this.exterior(a, v); }
  write(a, v) {
    if (a >= 0x6000 && a < 0x8000) {
      if (this.sub !== 1) this.exterior(a, v);
      if (this.hayRam() && (this.a001 & 2) && (this.sub !== 0 || !(this.a001 & 1))) this.wram[a & 0x1FFF] = v;
      return;
    }
    super.write(a, v);
  }
  upd() {
    const x = this.x || [0, 0, 0, 0], R = this.R, pm = (this.sel >> 6) & 1, inv = (this.sel >> 7) & 1;
    // PRG: bancos de 8 KiB
    for (let w = 0; w < 4; w++) {
      const a14 = w >> 1, a13 = w & 1;
      let p = [pm ? 0xFE : R[6], R[7], pm ? R[6] : 0xFE, 0xFF][w];
      if ((x[3] & 0x40) && pm && ((w === 1 && (R[7] >> 1) === 0x7F) || w === 3)) p = 0;
      const mask = ((~x[1] >> 7) & 1) << 1 | ((~x[0] >> 6) & 1);
      const par = ((x[0] & 3) & ~mask) | (((p >> 4) & 3) & mask);
      const pe = (x[1] & 2) ? (((x[3] >> 2) & 3) << 2) | (a14 << 1) : ((x[3] >> 1) & 7) << 1;
      this.prg8(w, (x[3] & 0x10) ? (par << 4) | pe | a13 : (par << 4) | (p & 15));
    }
    // CHR: bancos de 1 KiB
    for (let s = 0; s < 8; s++) {
      const sl = s ^ (inv << 2);
      let k = [R[0] & 0xFE, R[0] | 1, R[1] & 0xFE, R[1] | 1, R[2], R[3], R[4], R[5]][sl];
      if ((x[3] & 0x40) && !(sl & 4)) {
        if (x[3] & 0x10) { if (sl & 1) k &= 0x7F; }
        else k = [R[0] & 0xFE, 0, R[1] & 0xFE, 0][sl & 3];
      }
      const b7 = (x[0] & 0x80) ? (x[0] >> 3) & 1 : (k >> 7) & 1;
      this.chr1(s, (x[3] & 0x10) ? (b7 << 7) | ((x[2] & 15) << 3) | s : (b7 << 7) | (k & 0x7F));
    }
  }
}

// 122.RBF (OpenFirmware 1.3.0.73; mapper_coolboy.v con MJ = 2): el MINDKIDS de 2 MiB del Jim Power, entero en el cartucho: las
// páginas de 8 KiB $00-$1F y $E0-$FF en la SRAM PRG y las demás en la PRG-RAM (bancos 4-7: $3C-$3F; el resto, el 5), solo
// lectura. El OS lo marca con el submapper 9 (reg 141 = $91).
class JimPower extends Coolboy {
  writeLow(a, v) { if (a >= 0x5000 && a < 0x5FF0) this.exterior(a, v); }
  write(a, v) { if (a < 0x6000 || a >= 0x8000) super.write(a, v); }
  upd() {
    super.upd();
    const x = this.x || [0, 0, 0, 0], R = this.R, pm = (this.sel >> 6) & 1;
    const mask = ((0x3F | (x[1] & 0x40) | ((x[1] & 0x20) << 2)) ^ ((x[0] & 0x40) >> 2)) ^ ((x[1] & 0x80) >> 2);
    const base = (x[0] & 7) | ((x[1] & 0x10) >> 1) | ((x[1] & 0x0C) << 2) | ((x[0] & 0x30) << 2);
    this.pg = [pm ? 0xFE : R[6], R[7], pm ? R[6] : 0xFE, 0xFF].map(p => (((base << 4) & ~mask) | (p & mask)) & 0xFF);
  }
  read(a) {
    if (a < 0x8000) return super.read(a);
    const p = this.pg[(a >> 13) & 3], o = a & 0x1FFF;
    if (p < 0x20 || p >= 0xE0) return this.c.prg[((p & 0x3F) << 13) | o];
    return this.wram[((p >> 2) === 0x0F ? 4 | (p & 3) : 5) << 13 | o];
  }
}

const F4 = { 268: c => c.sub === 9 ? new JimPower(c) : new Coolboy(c), 286: c => new BS5(c), 319: c => new HP898F(c) };
const N4 = { 268: 'Coolboy / MINDKIDS (268)', 286: 'Waixing BS-5 (286)', 319: 'HP-898F (319)' };
module.exports = { F4, N4 };
