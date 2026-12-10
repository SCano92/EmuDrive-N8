// EmuDrive N8 — mappers de la fase 1: un solo registro, piratas simples, multicartuchos, Sachen y TXC.
// Siguen la lógica de los RBF del OpenFirmware 1.1.0 (hdl/rtl/mapper_latch.v, mapper_multi_b.v, mapper_misc4.v,
// mapper_txc.v, mapper_sachen*.v y los de una placa: jaleco*, bandai70/152, nina03, hes, quattro, colordreams).
// GPL-3.0-or-later.
'use strict';
const { Mapper } = require('./mappers');

const MIR = ['v', 'h', '0', '1'];        // 0 V, 1 H, 2 pantalla A, 3 pantalla B (como `mir` en el Verilog)

// Ayuda común: bancos de 8 KiB por ventana (w = 0..3) y de 1 KiB por cuarto de CHR (s = 0..7).
class Gen extends Mapper {
  constructor(c, id) { super(c); this.id = id; this.hv = (c.cfg & 1) ? 0 : 1; this.cram = c.chrRam; }
  setB8(w, b) { this.prg8(w, b); }
  setC1(s, b) { this.chr1(s, b); }
  setMir(m) { if (this.c.cfg & 8) this.mirror('4'); else this.mirror(MIR[m & 3]); }
}

// =========================================================================================== mapper_latch.v
class Latch extends Gen {
  constructor(c, id) {
    super(c, id);
    this.d = 0; this.a = 0; this.d2 = 0; this.r246 = new Uint8Array(8); this.r246[3] = 0xFF; this.r246[7] = 0xFF;
    this.r = new Uint8Array(4); this.sel28 = 0; this.mb28 = 0; this.p108 = 0xFF; this.b164 = 0x0F; this.o28 = 0xFF;
    this.p244 = 0; this.c244 = 0; this.cnt60 = 0; this.inner96 = 0; this.c168 = 0; this.ram = false; this.rom6 = false; this.b6 = 0;
    this.cwp = false; this.c1 = new Int32Array(8); this.b8 = new Int32Array(4);
    if (id === 168) { this.needsClock = true; this.chrN = 64; }
    if (id === 77) this.cram77 = new Uint8Array(0x2000);
    if (id === 28 || id === 30 || id === 96) this.chrN = 32;
    if (id === 13) this.chrN = 16;
    this.recalc();
  }
  we(addr) {
    const ca = addr & 0x7FFF, r8 = addr >= 0x8000, w6 = addr >= 0x6000 && addr < 0x8000;
    switch (this.id) {
      case 38: return w6 && (ca & 0x1000);
      case 101: return w6;
      case 145: return !r8 && (ca & 0x4000) && (ca & 0x100);
      case 240: return addr >= 0x4020 && addr < 0x6000;
      case 97: case 221: case 168: return r8 && !(ca & 0x4000);
      case 57: return r8 && !(ca & 0x800);
      case 190: case 246: case 28: case 51: case 103: case 108: case 164: case 171: case 175: case 178: return false;
      case 30: return r8 && ((ca & 0x4000) || !(this.c.cfg & 2));
      default: return r8;
    }
  }
  write(addr, v) {
    const ca = addr & 0x7FFF, r8 = addr >= 0x8000, w6 = addr >= 0x6000 && addr < 0x8000;
    const w45 = addr >= 0x4020 && addr < 0x6000, id = this.id, r = this.r;
    // PRG-RAM (antes que los registros: algunos guardan y además escriben la RAM)
    if (w6 && this.ram && !this.rom6 && (id !== 246 || (ca & 0x1800) === 0x0800)) this.wram[(this.rpg() << 13) | (addr & 0x1FFF)] = v;
    if (id === 103) this.w103(addr, v);
    if (this.we(addr)) { this.d = v; this.a = ca; }
    if (id === 57 && r8 && (ca & 0x800)) this.d2 = v;
    if (id === 246 && w6 && (ca & 0x1800) === 0) this.r246[ca & 7] = v;
    switch (id) {
      case 28:
        if (w45 && (ca & 0x1000)) this.sel28 = ((v >> 6) & 2) | (v & 1);
        if (r8) { if (this.sel28 === 3) this.o28 = v; else r[this.sel28] = v; if (!(this.sel28 & 2)) this.mb28 = (v >> 4) & 1; else if (this.sel28 === 2) this.mb28 = v & 1; }
        break;
      case 51:
        if (w6) r[1] = (((v >> 4) & 1) << 1) | (((v >> 1) & 1) ^ 1);   // (1.1.1) r[1] bit 0 = D1 invertido: al encender, modo 1
        if (r8) { r[0] = v & 15; if ((ca & 0x6000) === 0x4000) r[1] = (((v >> 4) & 1) << 1) | (r[1] & 1); }
        break;
      case 103:
        if (r8) { const z = (ca >> 12) & 7; if (z === 0) r[0] = v & 15; else if (z === 6) r[1] = (r[1] & ~2) | (((v >> 3) & 1) << 1); else if (z === 7) r[1] = (r[1] & ~1) | ((v >> 4) & 1); }
        break;
      case 108:
        if (r8) { if (!(ca & 0x1000) || (ca & 0x7000) === 0x7000) { this.p108 = v; r[1] = v; } else r[1] = v & 1; }
        break;
      case 164:
        if (w45 && (ca & 0x1000) && ((ca >> 8) & 3) === 0) this.b164 = (this.b164 & 0xF0) | (v & 15);
        else if (w45 && (ca & 0x1000) && ((ca >> 8) & 3) === 1) this.b164 = (this.b164 & 0x0F) | ((v & 15) << 4);
        break;
      case 171: if (r8 && (ca & 0x7000) === 0x7000) { if (ca & 0x80) r[1] = v; else r[0] = v; } break;
      case 175: if (r8 && ca === 0x0000) r[2] = (v >> 2) & 1; if (r8 && ca === 0x2000) r[0] = v & 15; break;
      case 178: if (!r8 && (ca & 0x7800) === 0x4800) r[ca & 3] = v; break;
      case 221: if (r8 && (ca & 0x4000)) r[0] = ca & 7; break;
      case 190:
        if (r8) { const z = (ca >> 13) & 3; if (z === 0) this.d = v & 7; else if (z === 2) this.d = 8 | (v & 7); else r[ca & 3] = v ^ (ca & 3); }
        break;
      case 168: if (r8 && (ca & 0x4000)) { this.c168 = 1023; this.setIrq(false); } break;
      case 244:
        if (r8) {
          if (v & 8) this.c244 = PERM(( v >> 4) & 7, v & 7);
          else this.p244 = ((v & 0x20) ? (((v & 1) << 1) | ((v >> 1) & 1)) : (v & 3)) ^ ((v & 0x10) ? 3 : 0);
        }
        break;
    }
    this.recalc();
  }
  w103() {}
  rpg() { return this.id === 178 ? (this.r[3] & 3) : 0; }
  resetJuego() { if (this.id !== 60) return false; this.cnt60 = (this.cnt60 + 1) & 3; this.recalc(); return true; }
  cpuClock() {
    if (this.id !== 168) return;
    this.c168 = (this.c168 - 1) & 1023;
    if (this.c168 === 1) this.setIrq(true);
  }
  recalc() {
    const id = this.id, d = this.d, a = this.a, d2 = this.d2, r = this.r, b8 = this.b8, c1 = this.c1;
    let mir = this.hv; this.cwp = false; this.ram = false; this.rom6 = false;
    for (let w = 0; w < 4; w++) b8[w] = w;
    for (let s = 0; s < 8; s++) c1[s] = s;
    const W = f => { for (let w = 0; w < 4; w++) b8[w] = f(w, w >> 1, w & 1); };
    const S = f => { for (let s = 0; s < 8; s++) c1[s] = f(s); };
    const bit = (x, n) => (x >> n) & 1;
    switch (id) {
      case 13: S(s => (s & 4) ? (((d & 3) << 2) | (s & 3)) : (s & 3)); break;
      case 15: {
        const m = a & 3;
        W((w, w1, w0) => m === 0 ? (((d >> 1) & 0x1F) << 2) | w : m === 1 ? (w1 ? (((d >> 3) & 7) << 4) | (7 << 1) | w0 : ((d & 0x3F) << 1) | w0)
          : m === 2 ? ((d & 0x3F) << 1) | bit(d, 7) : ((d & 0x3F) << 1) | w0);
        mir = bit(d, 6); this.cwp = m === 0 || m === 3; break;
      }
      case 38: W(w => ((d & 3) << 2) | w); S(s => (((d >> 2) & 3) << 3) | s); break;
      case 57:
        W((w, w1, w0) => bit(d2, 4) ? (((d2 >> 6) & 3) << 2) | w : (((d2 >> 5) & 7) << 1) | w0);
        S(s => (((bit(d, 6) << 3) | ((d & 7) | (d2 & 7))) << 3) | s); mir = bit(d2, 3); break;
      case 58: case 213:
        W((w, w1, w0) => bit(a, 6) ? ((a & 7) << 1) | w0 : (((a >> 1) & 3) << 2) | w);
        S(s => (((a >> 3) & 7) << 3) | s); mir = bit(a, 7); break;
      case 61:
        W((w, w1, w0) => bit(a, 4) ? (((a & 15) << 2) | (bit(a, 5) << 1) | w0) : (((a & 15) << 2) | w)); mir = bit(a, 7); break;
      case 94: W((w, w1, w0) => w1 ? 0x7E | w0 : (((d >> 2) & 7) << 1) | w0); break;
      case 97: W((w, w1, w0) => w1 ? ((d & 0x1F) << 1) | w0 : 0x7E | w0); mir = bit(d, 7) ? 0 : 1; break;
      case 101: S(s => ((d & 0x3F) << 3) | s); break;
      case 107: W(w => (((d >> 1) & 0x1F) << 2) | w); S(s => ((d & 0x3F) << 3) | s); break;
      case 145: case 149: S(s => (bit(d, 7) << 3) | s); break;
      case 177: W(w => ((d & 0x1F) << 2) | w); mir = bit(d, 5); this.ram = true; break;
      case 200: W((w, w1, w0) => ((a & 7) << 1) | w0); S(s => ((a & 7) << 3) | s); mir = bit(a, 3) ? 0 : 1; break;
      case 201: W(w => ((a & 3) << 2) | w); S(s => ((a & 7) << 3) | s); break;
      case 202: {
        const b = (a >> 1) & 7, big = bit(a, 3) && bit(a, 0);
        W((w, w1, w0) => big ? (((b + w1) & 7) << 1) | w0 : (b << 1) | w0); S(s => (b << 3) | s); mir = bit(a, 0); break;
      }
      case 203: W((w, w1, w0) => (((d >> 2) & 0x3F) << 1) | w0); S(s => ((d & 3) << 3) | s); break;
      case 212: W((w, w1, w0) => bit(a, 14) ? (((a >> 1) & 3) << 2) | w : ((a & 7) << 1) | w0); S(s => ((a & 7) << 3) | s); mir = bit(a, 3); break;
      case 214: W((w, w1, w0) => (((a >> 2) & 3) << 1) | w0); S(s => ((a & 3) << 3) | s); break;
      case 216: W(w => ((a & 1) << 2) | w); S(s => (((a >> 1) & 7) << 3) | s); break;
      case 227: {
        const pb = (bit(a, 8) << 5) | ((a >> 2) & 0x1F);
        W((w, w1, w0) => {
          if (bit(a, 7)) return bit(a, 0) ? ((pb >> 1) << 2) | w : (pb << 1) | w0;
          if (!w1) return ((bit(a, 0) ? (pb & ~1) : pb) << 1) | w0;
          return ((bit(a, 9) ? (pb | 7) : (pb & 0x38)) << 1) | w0;
        });
        mir = bit(a, 1); break;
      }
      case 229: W((w, w1, w0) => ((a >> 1) & 15) === 0 ? w : ((a & 0x1F) << 1) | w0); S(s => ((a & 0x3F) << 3) | s); mir = bit(a, 5); break;
      case 231: W((w, w1, w0) => w1 ? ((((a >> 1) & 15) << 2) | (bit(a, 5) << 1) | w0) : ((((a >> 1) & 15) << 2) | w0)); mir = bit(a, 7); break;
      case 240: W(w => (((d >> 4) & 15) << 2) | w); S(s => ((d & 15) << 3) | s); this.ram = true; break;
      case 242: W(w => (((a >> 3) & 15) << 2) | w); mir = bit(a, 1); this.ram = true; break;
      case 244: W(w => (this.p244 << 2) | w); S(s => (this.c244 << 3) | s); break;
      case 246: W(w => this.r246[w] & 0x7F); S(s => (this.r246[4 + (s >> 1)] << 1) | (s & 1)); this.ram = true; break;
      case 28: {
        const R2 = r[2], R1 = r[1], sz = (R2 >> 4) & 3, oa = [0x1FE, 0x1FC, 0x1F8, 0x1F0][sz], ia = [1, 3, 7, 15][sz], o53 = this.o28 << 1;
        W((w, w1, w0) => {
          const p32 = (o53 & oa) | (((R1 & 7) << 1 | w1) & ia);
          const p16 = (w1 === (bit(R2, 2) ^ 1)) ? ((o53 & oa) | (R1 & 15 & ia)) : ((o53 & 0x1FE) | bit(R2, 2));
          return (((bit(R2, 3) ? p16 : p32) & 0x1F) << 1) | w0;
        });
        mir = bit(R2, 1) ? bit(R2, 0) : (2 | this.mb28); break;
      }
      case 30: W((w, w1, w0) => w1 ? 0x7E | w0 : ((d & 0x1F) << 1) | w0); if ((this.c.cfg & 8) && !(this.c.cfg & 1)) { this.setMirNoFour(2 | bit(d, 7)); this.ultMir = true; } break;
      case 51: {
        const m = r[1];
        W((w, w1, w0) => !bit(m, 0) ? (((r[0] & 15) << 2) | w) : w1 ? ((((r[0] >> 2) & 3) << 4) | 0xE | w0) : (((r[0] & 15) << 2) | (bit(m, 1) << 1) | w0));
        mir = (m & 3) === 2 ? 1 : 0;                                       // modo 3 (con D1 invertido: 2): horizontal
        this.rom6 = true; this.b6 = !bit(m, 0) ? (0x20 | ((r[0] & 7) << 2) | 3) : (0x20 | (bit(r[0], 2) << 4) | 0xF);
        break;
      }
      case 60: W((w, w1, w0) => (this.cnt60 << 1) | w0); S(s => (this.cnt60 << 3) | s); break;
      case 77: W(w => ((d & 15) << 2) | w); S(s => (((d >> 4) & 15) << 1) | (s & 1)); break;
      case 96: S(s => (bit(d, 2) << 4) | ((s & 4 ? 3 : this.inner96) << 2) | (s & 3)); W(w => ((d & 3) << 2) | w); break;
      case 103: W(w => 0x7C | w); mir = bit(r[1], 1); this.rom6 = !!(r[1] & 1); this.b6 = r[0] & 15; break;
      case 108: W(w => 0x7C | w); S(s => ((r[1] & 0x3F) << 3) | s); this.rom6 = true; this.b6 = this.p108 & 0x3F; break;
      case 164: W(w => ((this.b164 & 0x1F) << 2) | w); break;
      case 168: W((w, w1, w0) => w1 ? 0x7E | w0 : (((d >> 6) & 3) << 1) | w0); break;
      case 171: S(s => ((r[s >> 2] & 0x7F) << 2) | (s & 3)); break;
      case 175: W((w, w1, w0) => ((r[1] & 15) << 1) | w0); S(s => ((r[1] & 15) << 3) | s); mir = r[2] & 1; break;
      case 178: {
        const base = ((r[2] & 3) << 3) | (r[1] & 7);
        W((w, w1, w0) => {
          let b;
          if (bit(r[0], 1)) b = w1 ? (bit(r[0], 2) ? (((r[2] & 3) << 3) | 6 | (r[1] & 1)) : (((r[2] & 3) << 3) | 7)) : base;
          else b = bit(r[0], 2) ? base : base + w1;
          return ((b & 0x1F) << 1) | w0;
        });
        mir = r[0] & 1; this.ram = true; break;
      }
      case 188: W((w, w1, w0) => w1 ? 0xE | w0 : bit(d, 4) ? ((d & 7) << 1) | w0 : ((8 | (d & 7)) << 1) | w0); mir = bit(d, 5); break;
      case 190: W((w, w1, w0) => w1 ? w0 : ((d & 15) << 1) | w0); S(s => ((r[s >> 1] ^ (s >> 1)) << 1) | (s & 1)); mir = 0; this.ram = true; break;
      case 221: {
        const hi = (a >> 2) & 0x3F;
        W((w, w1, w0) => {
          let b;
          if (!bit(a, 1)) b = hi | (r[0] & 7);
          else if (bit(a, 8)) b = w1 ? (hi | 7) : (hi | (r[0] & 7));
          else b = ((hi | (r[0] & 6)) + w1) & 0x3F;
          return (b << 1) | w0;
        });
        mir = bit(a, 0); break;
      }
    }
    if (id === 31) this.ram = true;
    // aplicar
    for (let w = 0; w < 4; w++) this.prg8(w, b8[w]);
    if (this.c.chrRam) {
      for (let s = 0; s < 8; s++) {
        let cr;
        switch (id) {
          case 13: cr = c1[s] & 15; break;
          case 28: cr = ((r[0] & 3) << 3) | s; break;
          case 30: cr = (((d >> 5) & 3) << 3) | s; break;
          case 96: cr = c1[s] & 31; break;
          case 168: cr = (s & 4) ? (((d & 15) << 2) | (s & 3)) : (s & 3); break;
          default: cr = s;
        }
        this.chr1(s, cr);
      }
    } else for (let s = 0; s < 8; s++) this.chr1(s, c1[s]);
    if (!this.ultMir) this.setMir(mir);
    this.ultMir = false;
  }
  setMirNoFour(m) { this.mirror(MIR[m & 3]); }
  // ---- lecturas
  read(addr) {
    const id = this.id;
    if (addr >= 0x8000) {
      if (id === 103 && addr >= 0xB800 && addr < 0xD800 && !(this.r[1] & 1)) return this.wram[0x2000 | (addr - 0xB800)];
      const v = this.prg[this.prgOff[(addr >> 13) & 3] | (addr & 0x1FFF)];
      if (id === 175 && addr === 0xFFFC) { this.r[1] = this.r[0]; this.recalc(); }
      return v;
    }
    if (addr >= 0x6000) {
      if (id === 212 && !(addr & 0x10)) return 0x80 | ((addr >> 8) & 0x7F);
      if (id === 188) return ((addr >> 8) & 0xF8) | 3;
      if (this.rom6) return this.prg[(((this.b6 % this.prgN) + this.prgN) % this.prgN << 13) | (addr & 0x1FFF)];
      if (id === 103) return this.wram[addr & 0x1FFF];
      if (this.ram && (id !== 246 || (addr & 0x1800) === 0x0800)) return this.wram[(this.rpg() << 13) | (addr & 0x1FFF)];
      return addr >> 8;
    }
    return addr >> 8;
  }
  w103(addr, v) {
    // 103: $6000 y $B800-$D7FF son RAM para las escrituras siempre
    if (addr >= 0x6000 && addr < 0x8000) this.wram[addr & 0x1FFF] = v;
    else if (addr >= 0xB800 && addr < 0xD800) this.wram[0x2000 | (addr - 0xB800)] = v;
  }
  // ---- CHR
  chrRead(a) {
    if (this.id === 77 && (a & 0x1800)) return this.cram77[a & 0x1FFF];
    return this.chr[this.chrOff[a >> 10] | (a & 0x3FF)];
  }
  chrWrite(a, v) {
    if (this.id === 77 && (a & 0x1800)) { this.cram77[a & 0x1FFF] = v; return; }
    // 51 (1.1.1): las placas solo llevan CHR-RAM; algunos volcados traen 8 KB de «CHR-ROM» de relleno: se escribe igual
    if ((this.c.chrRam || this.id === 51) && !this.cwp) this.chr[this.chrOff[a >> 10] | (a & 0x3FF)] = v;
  }
  ntFetch(a) {
    if (this.id === 96) {
      const n = (a >> 8) & 3;
      if (n !== this.inner96) { this.inner96 = n; for (let s = 0; s < 4; s++) this.chr1(s, (((this.d >> 2) & 1) << 4) | (n << 2) | (s & 3)); }
    }
    return this.ntRead(a);
  }
}
function PERM(m, v) {
  const b = n => (v >> n) & 1;
  switch (m) {
    case 0: return v;
    case 1: return (b(2) << 2) | (b(0) << 1) | b(1);
    case 2: return (b(1) << 2) | (b(2) << 1) | b(0);
    case 3: return (b(0) << 2) | (b(2) << 1) | b(1);
    case 4: return (b(0) << 2) | (b(1) << 1) | b(2);
    case 5: return (b(1) << 2) | (b(0) << 1) | b(2);
    default: return (~v) & 7;
  }
}

// =========================================================================================== placas de un registro
// PRG de 16 KiB en $8000 (último en $C000) y CHR de 8 KiB, con mirroring opcional
class Simple extends Gen {
  constructor(c, id) { super(c, id); this.p = 0; this.k = 0; this.m = id === 152 ? 2 : id === 78 ? this.m78(0) : -1; this.f7 = 0; this.f6 = 0; this.pset = false; this.mctl = false; this.upd(); }
  upd() {
    const id = this.id;
    switch (id) {
      case 70: case 152: this.prg16(0, this.p); this.prg16(1, 15); if (!this.c.chrRam) this.chr8(this.k); break;
      case 72: this.prg16(0, this.p); this.prg16(1, -1); if (!this.c.chrRam) this.chr8(this.k); break;
      case 92: this.prg16(0, 0); this.prg16(1, this.pset ? this.p : -1); if (!this.c.chrRam) this.chr8(this.k); break;
      case 78: this.prg16(0, this.p & 7); this.prg16(1, -1); if (!this.c.chrRam) this.chr8(this.k); break;
      case 140: case 86: case 79: case 146: case 113: case 133: case 148: case 144: case 11:
        this.prg32(this.p); if (!this.c.chrRam) this.chr8(this.k); break;
      case 87: if (!this.c.chrRam) this.chr8(this.k); break;
      case 232: this.prg16(0, this.k * 4 + this.p); this.prg16(1, this.k * 4 + 3); break;
    }
    if (this.m >= 0) { if (this.id === 78) this.mirror(MIR[this.m]); else this.setMir(this.m); }
  }
  // 78: Holy Diver (D3: 1 vertical, 0 horizontal) o Cosmo Carrier (D3: pantalla única); el registro empieza en 0
  m78(v) { return (this.c.sub ? this.c.sub === 3 : (this.c.cfg & 8)) ? ((v & 8) ? 0 : 1) : (2 | ((v >> 3) & 1)); }
  write(a, v) {
    const id = this.id, r8 = a >= 0x8000, w6 = a >= 0x6000 && a < 0x8000, ca = a & 0x7FFF;
    const lo41 = a >= 0x4000 && a < 0x6000 && (a & 0x100);      // $4100 (A & $E100)
    switch (id) {
      case 70: if (r8) { this.p = (v >> 4) & 7; this.k = v & 15; if (v & 0x80) this.mctl = true; if (this.mctl) this.m = 2 | (v >> 7); } break;
      case 152: if (r8) { this.p = (v >> 4) & 7; this.k = v & 15; this.m = 2 | (v >> 7); } break;
      case 72: case 92:
        if (r8) {
          if (!this.f7 && (v & 0x80)) { this.p = id === 92 ? v & 15 : v & 7; this.pset = true; }
          if (!this.f6 && (v & 0x40)) this.k = v & 15;
          this.f7 = v >> 7; this.f6 = (v >> 6) & 1;
        } else if (w6) this.wram[a & 0x1FFF] = v;
        break;
      case 78:
        // placa: submapper NES 2.0 3 = Holy Diver, otro != 0 = Cosmo Carrier; 0 = el bit de 4 pantallas (OpenFirmware 1.2.0)
        if (r8) { this.p = v & 7; this.k = v >> 4; this.m = this.m78(v); }
        else if (w6) this.wram[a & 0x1FFF] = v;
        break;
      case 140: if (w6) { this.p = (v >> 4) & 3; this.k = v & 15; } break;
      case 86: if (a >= 0x6000 && a < 0x7000) { this.p = (v >> 4) & 3; this.k = ((v >> 4) & 4) | (v & 3); } break;
      case 87: if (w6) this.k = ((v & 1) << 1) | ((v >> 1) & 1); break;
      case 79: case 146: if (lo41) { this.p = (v >> 3) & 1; this.k = v & 7; } break;
      case 113: if (lo41) { this.p = (v >> 3) & 7; this.k = ((v >> 3) & 8) | (v & 7); this.m = (v & 0x80) ? 0 : 1; } break;
      case 133: if ((a & 0x6100) === 0x4100) { this.p = (v >> 2) & 1; this.k = v & 3; } break;
      case 148: if (r8) { this.p = (v >> 3) & 1; this.k = v & 7; } break;
      case 144: if (r8 && ca !== 0) { this.p = v & 3; this.k = v >> 4; } else if (w6) this.wram[a & 0x1FFF] = v; break;
      case 232: if (r8) { if (!(ca & 0x4000)) this.k = (v >> 3) & 3; else this.p = v & 3; } break;
    }
    this.upd();
  }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) {
      if (this.id === 72 || this.id === 92 || this.id === 78 || this.id === 144) return this.wram[a & 0x1FFF];
      return a >> 8;
    }
    return super.read(a);
  }
  chrWrite(a, v) { if (this.c.chrRam) this.chr[this.chrOff[a >> 10] | (a & 0x3FF)] = v; }
}

// =========================================================================================== mapper_multi_b.v
class MultiB extends Gen {
  constructor(c, id) { super(c, id); this.ra = 0; this.rb = 0; this.a228 = 0; this.d228 = 0; this.a13 = 0; this.upd(); }
  write(a, v) {
    const id = this.id, r8 = a >= 0x8000, w6 = a >= 0x6000 && a < 0x8000, ca = a & 0x7FFF;
    if (id === 41) { if (w6 && !(ca & 0x1800)) this.ra = ca & 0x3F; else if (r8 && (this.ra & 4)) this.rb = v & 3; }
    else if (id === 46) { if (w6) this.ra = v; if (r8) this.rb = v; }
    else if (id === 228) { if (r8) { this.ra = (ca >> 5) & 0xFF; this.a228 = ca & 15; this.d228 = v & 3; this.a13 = (ca >> 13) & 1; } else if (w6) this.wram[a & 0x1FFF] = v; }
    else { if (r8) this.rb = v; else if (w6) this.wram[a & 0x1FFF] = v; }
    this.upd();
  }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) return (this.id === 41 || this.id === 46) ? (a >> 8) : this.wram[a & 0x1FFF];
    return super.read(a);
  }
  upd() {
    const id = this.id, ra = this.ra, rb = this.rb;
    for (let h = 0; h < 2; h++) {
      let b16;
      if (id === 41) b16 = ((ra & 7) << 1) | h;
      else if (id === 46) b16 = ((ra & 7) << 2) | ((rb & 1) << 1) | h;
      else if (id === 228) { const chip = ((ra >> 6) & 3) === 3 ? 2 : (ra >> 6) & 3, p = (chip << 5) | ((ra >> 1) & 0x1F); b16 = (ra & 1) ? (p & 0x1F) : ((p & 0x1E) | h); }
      else b16 = ((rb & 15) << 1) | h;
      this.prg16(h, b16);
    }
    if (!this.c.chrRam) this.chr8(id === 41 ? (((ra >> 3) & 3) << 2) | rb : id === 46 ? (((ra >> 4) & 7) << 3) | ((rb >> 4) & 7) : id === 228 ? (this.a228 << 2) | this.d228 : 0);
    const h = id === 41 ? (ra >> 5) & 1 : id === 228 ? this.a13 : this.hv;
    this.setMir(h ? 1 : 0);
  }
}

// =========================================================================================== mapper_misc4.v (99, 111, 186, 234)
class Misc4 extends Gen {
  constructor(c, id) {
    super(c, id); this.vs = 0; this.gt = 0; this.ob = 0; this.ib = 0; this.ramB = 0; this.biosB = 0; this.tape = 0; this.rc = 0; this.ready = 0;
    if (id === 111 || id === 186) this.cr = new Uint8Array(0x8000);
    if (id === 99 || id === 186) this.ntr = new Uint8Array(0x1000);
    this.upd();
  }
  write(a, v) {
    const id = this.id;
    if (id === 99) { if (a === 0x4016) { this.vs = (v >> 2) & 1; } else if (a >= 0x6000 && a < 0x8000) this.wram[a & 0x7FF] = v; }
    else if (id === 111) { if (a < 0x8000 && (a & 0x4000) && (a & 0x1000)) this.gt = v; }
    else if (id === 234) { /* se escribe en lecturas también: ver read */ if (a >= 0xFF80) this.reg234(a, v); }
    else if (id === 186) {
      if (a >= 0x4200 && a <= 0x4203) {
        const k = a & 3;
        if (k === 0) this.ramB = v; else if (k === 1) this.biosB = v;
        else if (k === 2) { if (v & 0x10) { this.ready = 0; this.rc = 100; } if ((this.tape & 0x20) && !(v & 0x20)) { this.ready = 1; this.rc = 0; } this.tape = v; }
      } else if (a >= 0x4400 && a < 0x8000) this.wram[this.dir186(a)] = v;
    }
    this.upd();
  }
  reg234(a, v) {
    if (a >= 0xFF80 && a <= 0xFF9F && (this.ob & 0x3F) === 0) this.ob = v;
    if (a >= 0xFFE8 && a <= 0xFFF7) this.ib = v;
  }
  dir186(a) { if (a < 0x5000) return 0x10000 | (a & 0x7FF); if (a < 0x6000) return 0x10000 | 0x800 | ((this.ramB & 7) << 11) | (a & 0x7FF); return (((this.ramB >> 6) & 3) << 13) | (a & 0x1FFF); }
  read(a) {
    const id = this.id;
    if (id === 234 && a >= 0x8000) { const v = (this.ob & 0x20) ? (a >> 8) : this.prg[this.prgOff[(a >> 13) & 3] | (a & 0x1FFF)]; if (a >= 0xFF80) { this.reg234(a, v); this.upd(); } return v; }
    if (id === 99 && a >= 0x6000 && a < 0x8000) return this.wram[a & 0x7FF];
    if (id === 186 && a >= 0x4200 && a <= 0x4203) { const k = a & 3; return k === 1 ? (this.tape & 1) << 7 : k === 2 ? (this.ready << 6) | 8 : 0; }
    if (id === 186 && a >= 0x4400 && a < 0x8000) return this.wram[this.dir186(a)];
    return super.read(a);
  }
  upd() {
    const id = this.id;
    if (id === 99) { this.prg8(0, this.vs << 2); this.prg8(1, 1); this.prg8(2, 2); this.prg8(3, 3); if (!this.c.chrRam) this.chr8(this.vs); this.mirror('4'); }
    else if (id === 111) { this.prg32(this.gt & 15); }
    else if (id === 186) { this.prg16(0, this.biosB & 15); this.prg16(1, 0); }
    else if (id === 234) {
      const o = this.ob, i = this.ib;
      this.prg32((o & 0x40) ? (((o >> 1) & 7) << 1) | (i & 1) : (o & 15));
      if (!this.c.chrRam) this.chr8((o & 0x40) ? (((o >> 1) & 7) << 3) | ((i >> 4) & 7) : ((o & 15) << 2) | ((i >> 4) & 3));
      this.setMir((o & 0x80) ? 1 : 0);
    }
  }
  chrRead(a) {
    if (this.id === 111) return this.cr[(((this.gt >> 4) & 1) << 14) | a];
    if (this.id === 186) return this.cr[a];
    return super.chrRead(a);
  }
  chrWrite(a, v) {
    if (this.id === 111) { this.cr[(((this.gt >> 4) & 1) << 14) | a] = v; return; }
    if (this.id === 186) { this.cr[a] = v; return; }
    super.chrWrite(a, v);
  }
  ntRead(a) {
    if (this.id === 111) return this.cr[(((this.gt >> 5) & 1) << 14) | 0x2000 | (a & 0xFFF)];
    if (this.ntr) return this.ntr[a & 0xFFF];
    return super.ntRead(a);
  }
  ntWrite(a, v) {
    if (this.id === 111) { this.cr[(((this.gt >> 5) & 1) << 14) | 0x2000 | (a & 0xFFF)] = v; return; }
    if (this.ntr) { this.ntr[a & 0xFFF] = v; return; }
    super.ntWrite(a, v);
  }
  cpuClock() { if (this.id === 186 && this.rc) { if (--this.rc === 0) this.ready = 1; } }
}

// =========================================================================================== Sachen 243/150 y 8259 (137-139, 141)
class Sachen74 extends Gen {
  constructor(c, id) { super(c, id); this.sel = 0; this.R = new Uint8Array(8); this.upd(); }
  write(a, v) {
    if (a < 0x8000 && (a & 0x4000) && (a & 0x100)) { if (!(a & 1)) this.sel = v & 7; else this.R[this.sel] = v & 7; this.upd(); }
  }
  read(a) {
    if (this.id === 150 && a < 0x8000 && (a & 0x4000) && (a & 0x100) && (a & 1)) return ((a >> 8) & 0xF8) | this.R[this.sel];
    if (a >= 0x6000 && a < 0x8000) return a >> 8;
    return super.read(a);
  }
  upd() {
    const R = this.R, id = this.id;
    if (id === 243 || id === 150) {
      this.prg32(R[5] & 3);
      if (!this.c.chrRam) this.chr8(id === 150 ? ((R[4] & 1) << 2) | (R[6] & 3) : ((R[6] & 3) << 2) | ((R[4] & 1) << 1) | (R[2] & 1));
      const m = (R[7] >> 1) & 3, o = this.ntOff;
      if (m === 0) { o[0] = o[1] = o[2] = 0; o[3] = 0x400; } else this.mirror(m === 1 ? 'h' : m === 2 ? 'v' : '0');
      return;
    }
    this.prg32(R[5]);
    const simple = R[7] & 1, VA = id === 141, VC = id === 139, VD = id === 137;
    if (!this.c.chrRam) {
      for (let s = 0; s < 8; s++) {
        if (VD) {
          if (s >= 4) { this.chr1(s, -4 + (s - 4)); continue; }
          const q = s, rn = q === 0 ? R[0] : simple ? R[0] : R[q];
          const bd = q === 0 ? R[0] : q === 1 ? ((R[4] & 1) << 4) | rn : q === 2 ? (((R[4] >> 1) & 1) << 4) | rn : (((R[4] >> 2) & 1) << 4) | ((R[6] & 1) << 3) | rn;
          this.chr1(s, bd);
        } else {
          const q = s >> 1, rn = q === 0 ? R[0] : simple ? R[0] : R[q], hi = (R[4] << 3) | rn;
          const b2k = VA ? (hi << 1) | (q & 1) : VC ? (hi << 2) | q : hi;
          this.chr1(s, (b2k << 1) | (s & 1));
        }
      }
    }
    const m = simple ? 0 : (R[7] >> 1) & 3, o = this.ntOff;
    if (m === 0) this.mirror(VD ? 'h' : 'v');
    else if (m === 1) this.mirror(VD ? 'v' : 'h');
    else if (m === 2) { o[0] = 0; o[1] = o[2] = o[3] = 0x400; }
    else this.mirror('0');
  }
}

// =========================================================================================== mapper_txc.v (36, 132, 136, 143, 147, 172, 173)
class TXC extends Gen {
  constructor(c, id) {
    super(c, id);
    this.jv = id === 172 || id === 136 || id === 147; this.mask = this.jv ? 0x0F : 0x07;
    this.acc = 0; this.inv = 0; this.stg = 0; this.out = 0; this.c36 = 0; this.inc = 0; this.invf = this.jv ? 1 : 0; this.y = 0;
    this.upd();
  }
  wv(v) {
    switch (this.id) {
      case 172: return rev6(v);
      case 136: return v & 0x3F;
      case 147: return ((v & 3) << 6) | (v >> 2);
      case 36: return (v >> 4) & 3;
      default: return v & 15;
    }
  }
  zona(a) { if (a >= 0x8000 || a < 0x4000 || a >= 0x6000) return false; return this.id === 36 ? (a & 0x1F00) !== 0 : (a & 0x1FE0) !== 0; }
  rdv() { return (this.acc & this.mask) | ((this.inv ^ (this.invf ? 0xFF : 0)) & ~this.mask & 0xFF); }
  write(a, v) {
    if (this.id === 143) return;
    const lo = this.zona(a), hi = a >= 0x8000;
    if (!lo && !hi) return;
    const w = this.wv(v); let acc = this.acc, invf = this.invf;
    if (lo && (a & 0x100)) {
      switch (a & 3) {
        case 0: acc = this.inc ? (this.acc + 1) & 0xFF : (((this.acc & ~this.mask) | (this.stg & this.mask)) ^ (this.invf ? 0xFF : 0)) & 0xFF; break;
        case 1: invf = w & 1; break;
        case 2: this.stg = w & this.mask; this.inv = w & ~this.mask & 0xFF; break;
        case 3: this.inc = w & 1; break;
      }
    }
    if (hi) this.out = this.jv ? ((this.inv & 0xF0) | (this.acc & 15)) : (((this.inv >> 3) & 1) << 4) | (this.acc & 15);
    if (this.id === 36 && lo && !(a & 0x3000) && (a & 0x200)) this.c36 = v;
    this.y = (!invf || (w & 0x10)) ? 1 : 0;
    this.acc = acc; this.invf = invf;
    this.upd();
  }
  read(a) {
    const id = this.id;
    if (id === 143 && a >= 0x4100 && a < 0x6000) return 0x40 | (~a & 0x3F);
    if (this.zona(a) && (a & 0x100) && (a & 3) === 0 && id !== 143) {
      const r = this.rdv(), ob = (a >> 8) & 0xFF;
      this.y = (!this.invf || (r & 0x10)) ? 1 : 0; this.upd();
      switch (id) {
        case 132: case 173: return (ob & 0xF0) | (r & 15);
        case 172: return (ob & 0xC0) | rev6(r);
        case 136: return (ob & 0xC0) | (r & 0x3F);
        case 147: return ((r & 0x3F) << 2) | (r >> 6);
        case 36: return (ob & 0xCF) | (((r & 3) << 4));
      }
    }
    if (a >= 0x6000 && a < 0x8000) return a >> 8;
    return super.read(a);
  }
  upd() {
    const id = this.id, o = this.out;
    let p = 0, k = 0, on = true;
    if (id === 132) { p = (o >> 2) & 1; k = o & 3; }
    else if (id === 173) { if (!this.c.chrRam) k = (((o >> 1) & 1) << 2) | (this.y << 1) | (o & 1); else on = !!this.y; }
    else if (id === 172 || id === 136) k = o & 0x3F;
    else if (id === 147) { p = (((o >> 5) & 1) << 1) | (o & 1); k = (o >> 1) & 15; }
    else if (id === 36) { p = o & 3; k = this.c36 & 0x3F; }
    this.prg32(p); if (!this.c.chrRam) this.chr8(k);
    this.chrOn = on;
    if (id === 172) this.setMir(this.invf ? 0 : 1);
  }
  chrRead(a) { return this.chrOn === false ? 0xFF : super.chrRead(a); }
}
function rev6(v) { let r = 0; for (let i = 0; i < 6; i++) if (v & (1 << i)) r |= 1 << (5 - i); return r; }

// ------------------------------------------------------------------------------------------- tabla
const LATCH = [15, 28, 30, 38, 51, 57, 58, 60, 61, 77, 94, 96, 97, 101, 103, 107, 108, 145, 149, 164, 168, 171, 175, 177, 178,
  188, 190, 200, 201, 202, 203, 212, 213, 214, 216, 221, 227, 229, 231, 240, 242, 244, 246];
const SIMPLE = [70, 72, 78, 79, 86, 87, 92, 113, 133, 140, 144, 146, 148, 152, 232];
const F1 = {};
for (const n of LATCH) F1[n] = c => new Latch(c, n);
for (const n of SIMPLE) F1[n] = c => new Simple(c, n);
for (const n of [41, 46, 228, 241]) F1[n] = c => new MultiB(c, n);
for (const n of [99, 111, 186, 234]) F1[n] = c => new Misc4(c, n);
for (const n of [137, 138, 139, 141, 150, 243]) F1[n] = c => new Sachen74(c, n);
for (const n of [36, 132, 136, 143, 147, 172, 173]) F1[n] = c => new TXC(c, n);

const N1 = {
  15: 'K-1029 multicart', 28: 'Action 53', 30: 'UNROM 512', 36: 'TXC 01-22000', 38: 'Bit Corp PCI556', 41: 'Caltron 6-in-1',
  46: 'Rumble Station', 51: 'BMC 11-in-1', 57: 'GK 6-in-1', 58: 'multicart 58', 60: 'reset 4-in-1', 61: 'multicart 61',
  70: 'Bandai 74161', 72: 'Jaleco JF-17', 77: 'Irem LROG017', 78: 'Irem/Jaleco 78', 79: 'NINA-03/06', 86: 'Jaleco JF-13',
  87: 'Jaleco 87', 92: 'Jaleco JF-19', 94: 'UN1ROM', 96: 'Oeka Kids', 97: 'Irem TAM-S1', 99: 'Vs. System', 101: 'Jaleco 101',
  103: 'Doki Doki Panic (FDS)', 107: 'Magic Dragon', 108: 'mapper 108', 111: 'GTROM', 113: 'HES NTD-8', 132: 'TXC 22211A',
  133: 'Sachen 3009', 136: 'Sachen 3011', 137: 'Sachen 8259D', 138: 'Sachen 8259B', 139: 'Sachen 8259C', 140: 'Jaleco JF-11',
  141: 'Sachen 8259A', 143: 'Sachen TCA01', 144: 'AGCI 50282', 145: 'Sachen SA-72007', 146: 'Sachen 3015', 147: 'Sachen TC-U01',
  148: 'Sachen SA-0037', 149: 'Sachen SA-0036', 150: 'Sachen SA-015', 152: 'Bandai 74161 (pantalla)', 164: 'Waixing 164',
  168: 'Racermate', 171: 'Kaiser 7058', 172: 'TXC 22211B', 173: 'TXC 22211C', 175: 'Kaiser 7022', 177: 'Hengedianzi',
  178: 'Waixing 178', 186: 'StudyBox', 188: 'Bandai Karaoke', 190: 'Magic Kid Googoo', 200: 'multicart 200', 201: 'multicart 201',
  202: 'multicart 202', 203: 'multicart 203', 212: 'multicart 212', 213: 'multicart 213', 214: 'multicart 214', 216: 'Bonza',
  221: 'NTDEC N625092', 227: '1200-in-1', 228: 'Action 52', 229: '31-in-1', 231: '20-in-1', 232: 'Camerica Quattro',
  234: 'Maxi 15', 240: 'mapper 240', 241: 'BxROM + RAM', 242: 'Waixing 242', 243: 'Sachen SA-020A', 244: 'C&E Decathlon',
  246: 'Feng Shen Bang',
};

module.exports = { F1, N1 };
