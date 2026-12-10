// EmuDrive N8 — mappers de la fase 2: Konami VRC1/2/3/4, Irem, Jaleco SS88006, Taito, Sunsoft 1-4, Namco 108/175/340,
// Tengen RAMBO-1, Bandai FCG con EEPROM, variantes del MMC3, FK23C, NTDEC, Daou y los de IRQ por ciclos.
// Siguen la lógica de los RBF del OpenFirmware 1.1.0 (hdl/rtl/*.v). GPL-3.0-or-later.
'use strict';
const { Mapper } = require('./mappers');

const MIR = ['v', 'h', '0', '1'];
const bit = (x, n) => (x >> n) & 1;

class Base extends Mapper {
  constructor(c, id) { super(c, id); this.id = id; this.hv = (c.cfg & 1) ? 0 : 1; }
  setMir(m) { if (this.c.cfg & 8) this.mirror('4'); else this.mirror(MIR[m & 3]); }
  // CHR-ROM en bancos de 1 KiB (con CHR-RAM, los 8 KiB de siempre)
  chr1(s, b) { super.chr1(s, this.c.chrRam ? ([16, 153, 157, 159, 56, 106, 184].includes(this.id) ? s : b & 7) : b); }
  c1(s, b) { this.chr1(s, b); }
  ramOff() { this.wramOn = false; }
}

// ---------------------------------------------------------------- contador de IRQ de Konami (VRC4/6/7)
class VrcIrq {
  constructor(m) { this.m = m; this.rl = 0; this.cnt = 0; this.en = false; this.ack = false; this.cyc = false; this.pre = 0; }
  latLo(v) { this.rl = (this.rl & 0xF0) | (v & 15); }
  latHi(v) { this.rl = (this.rl & 0x0F) | ((v & 15) << 4); }
  ctrl(v) { this.ack = !!(v & 1); this.cyc = !!(v & 4); this.en = !!(v & 2); if (v & 2) { this.cnt = this.rl; this.pre = 341; } this.m.setIrq(false); }
  ackW() { this.en = this.ack; this.m.setIrq(false); }
  clock() {
    if (!this.en) return;
    if (this.cyc || this.pre <= 3) {
      if (this.cnt === 0xFF) { this.cnt = this.rl; this.m.setIrq(true); } else this.cnt++;
      this.pre += 338;
    } else this.pre -= 3;
  }
}

// ---------------------------------------------------------------- IRQ por A12 (MMC3 y parecidos)
// `umbral`: puntos que A12 tiene que estar baja (MMC3 ~9; RAMBO-1 ~30). `retraso`: ciclos de CPU hasta /IRQ.
class A12 {
  constructor(m, umbral, retraso) { this.m = m; this.umbral = umbral; this.retraso = retraso || 0; this.v = 0; this.low = 0; this.cnt = 0; this.rel = false; this.latch = 0; this.en = false; this.dly = 0; }
  a12(a) {
    const hi = (a & 0x1000) !== 0, now = this.m.c.ppuTime();
    if (hi) { if (!this.v && now - this.low >= this.umbral) this.pulso(); this.v = 1; }
    else if (this.v) { this.v = 0; this.low = now; }
  }
  pulso() {
    const next = (this.cnt === 0 || this.rel) ? this.latch : (this.cnt - 1) & 0xFF;
    const fire = next === 0 && (!this.mmc3a || this.cnt !== 0 || this.rel);
    this.cnt = next; this.rel = false;
    if (fire && this.en) { if (this.retraso) this.dly = this.retraso; else this.m.setIrq(true); }
  }
  clock() { if (this.dly && --this.dly === 0) this.m.setIrq(true); }
}

// =========================================================================================== 21 22 23 25 27 183 252 (VRC2/VRC4)
// Submapper NES 2.0 (OpenFirmware 1.2.0, mapper_vrc24.v): 21: 1 VRC4a, 2 VRC4c; 23: 1 VRC4f, 2 VRC4e, 3 VRC2b; 25: 1 VRC4b,
// 2 VRC4d, 3 VRC2c. Con 0 se mezclan las dos conexiones posibles (OR); con otro, solo la del chip.
class VRC24 extends Base {
  constructor(c, id) {
    super(c, id);
    const sub = (id === 21 || id === 23 || id === 25) ? (c.sub || 0) : 0;
    this.sub = sub;
    this.vrc2x = sub === 3 && (id === 23 || id === 25);       // VRC2b / VRC2c: sin IRQ ni modo de PRG, mirroring de 1 bit
    this.hasMode = id === 27 || (!this.vrc2x && (sub === 0 ? (id === 21 || id === 25) : (id === 21 || id === 23 || id === 25)));
    this.needsClock = id !== 22 && !this.vrc2x;
    this.p0 = 0; this.p1 = 0; this.p6 = 0; this.pm = 0; this.mir = this.hv; this.lo = new Uint8Array(8); this.hi = new Uint8Array(8);
    this.irq = new VrcIrq(this);
    if (id === 252) this.cr = new Uint8Array(0x800);
    if (id === 183) this.wramOn = false;
    this.upd();
  }
  a01(a) {
    const id = this.id, b = n => (a >> n) & 1, s = this.sub, x = (p, q) => s === 0 ? b(p) | b(q) : s === 2 ? b(q) : b(p);
    switch (id) {
      case 21: return [x(1, 6), x(2, 7)];
      case 23: return [x(0, 2), x(1, 3)];
      case 25: return [x(1, 3), x(0, 2)];
      case 27: return [b(0), b(1)];
      case 183: case 252: return [b(2), b(3)];
      default: return [b(1), b(0)];
    }
  }
  write(a, v) {
    if (this.id === 183 && a >= 0x6000 && a < 0x8000) { this.p6 = a & 15; return; }
    if (a < 0x8000) { super.write(a, v); return; }
    const [a0, a1] = this.a01(a), page = (a >> 12) & 7, hasMode = this.hasMode;
    switch (page) {
      case 0: this.p0 = v & 0x1F; break;
      case 1: if (!a1 || !hasMode) this.mir = (this.id === 22 || this.vrc2x) ? v & 1 : v & 3; else this.pm = (v >> 1) & 1; break;
      case 2: this.p1 = v & 0x1F; break;
      case 7: if (this.id !== 22 && !this.vrc2x) { const r = (a1 << 1) | a0; if (r === 0) this.irq.latLo(v); else if (r === 1) this.irq.latHi(v); else if (r === 2) this.irq.ctrl(v); else this.irq.ackW(); } break;
      default: { const i = ((((page & 3) + 1) & 3) << 1) | a1; if (a0) this.hi[i] = v & 0x1F; else this.lo[i] = v & 15; }
    }
    this.upd();
  }
  read(a) {
    if (this.id === 183 && a >= 0x6000 && a < 0x8000) return this.prg[((this.p6 % this.prgN) << 13) | (a & 0x1FFF)];
    return super.read(a);
  }
  upd() {
    const sw = this.hasMode && this.pm;
    this.prg8(0, sw ? 0x3E : this.p0); this.prg8(1, this.p1); this.prg8(2, sw ? this.p0 : 0x3E); this.prg8(3, 0x3F);
    this.xr = this.xr || new Int32Array(8);
    for (let s = 0; s < 8; s++) { let b = (this.hi[s] << 4) | this.lo[s]; if (this.id === 22) b >>= 1; this.c1(s, b); this.xr[s] = this.cr && (b >> 1) === 3 ? b & 1 : -1; }
    this.mirror(MIR[this.mir & 3]);
  }
  bank(s) { let b = (this.hi[s] << 4) | this.lo[s]; if (this.id === 22) b >>= 1; return b; }
  chrRead(a) { if (this.cr) { const b = this.bank(a >> 10); if ((b >> 1) === 3) return this.cr[((b & 1) << 10) | (a & 0x3FF)]; } return super.chrRead(a); }
  chrWrite(a, v) { if (this.cr) { const b = this.bank(a >> 10); if ((b >> 1) === 3) { this.cr[((b & 1) << 10) | (a & 0x3FF)] = v; return; } } super.chrWrite(a, v); }
  cpuClock() { this.irq.clock(); }
}

// =========================================================================================== 75 151 (VRC1)
class VRC1 extends Base {
  constructor(c, id) { super(c, id); this.p = [0, 0, 0]; this.c0 = 0; this.c1v = 0; this.mh = this.hv; this.wramOn = false; this.upd(); }
  writeReg(a, v) {
    switch ((a >> 12) & 7) {
      case 0: this.p[0] = v & 0x3F; break;
      case 1: this.mh = v & 1; this.c0 = (this.c0 & 15) | (bit(v, 1) << 4); this.c1v = (this.c1v & 15) | (bit(v, 2) << 4); break;
      case 2: this.p[1] = v & 0x3F; break;
      case 4: this.p[2] = v & 0x3F; break;
      case 6: this.c0 = (this.c0 & 0x10) | (v & 15); break;
      case 7: this.c1v = (this.c1v & 0x10) | (v & 15); break;
    }
    this.upd();
  }
  upd() { this.prg8(0, this.p[0]); this.prg8(1, this.p[1]); this.prg8(2, this.p[2]); this.prg8(3, 0x3F); { this.chr4(0, this.c0); this.chr4(1, this.c1v); } this.setMir(this.mh); }
}

// =========================================================================================== 40 42 50 56 73 106 142 (IRQ por ciclos)
class IrqCpu extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true;
    this.pr = new Int32Array(5); this.ch = new Uint8Array(8); this.mir = 0; this.cnt = 0; this.lat = 0; this.en = false; this.ena = false; this.m8 = false; this.irqf = false;
    this.sel = id === 56 ? 1 : 0; this.use56 = false;
    this.upd();
  }
  write(a, v) {
    const id = this.id, r8 = a >= 0x8000, w45 = a >= 0x4000 && a < 0x6000, a3 = (a >> 12) & 7, w = (a >> 13) & 3;
    if (!r8 && !w45) { if (a >= 0x6000 && this.ram6()) this.wram[a & 0x1FFF] = v; return; }
    switch (id) {
      case 40: if (r8) { if (w === 0) { this.en = false; this.cnt = 0; } else if (w === 1) this.en = true; else if (w === 3) this.pr[3] = v & 0x1F; } break;
      case 42:
        if (r8 && w === 0 && (a & 3) === 0) this.ch[0] = v & 0x7F;
        else if (r8 && w === 3) { const k = a & 3; if (k === 0) this.pr[0] = v & 15; else if (k === 1) this.mir = bit(v, 3); else if (k === 2) { this.en = !!(v & 2); if (!(v & 2)) this.cnt = 0; } }
        break;
      case 50:
        if (w45 && (a & 0x20)) { if (!(a & 0x100)) this.pr[3] = (bit(v, 3) << 3) | (bit(v, 0) << 2) | (bit(v, 2) << 1) | bit(v, 1); else if (v & 1) this.en = true; else { this.en = false; this.cnt = 0; } }
        break;
      case 73: case 142: case 56:
        if (!r8) break;
        switch (a3) {
          case 0: this.lat = (this.lat & 0xFFF0) | (v & 15); break;
          case 1: this.lat = (this.lat & 0xFF0F) | ((v & 15) << 4); break;
          case 2: this.lat = (this.lat & 0xF0FF) | ((v & 15) << 8); break;
          case 3: this.lat = (this.lat & 0x0FFF) | ((v & 15) << 12); break;
          case 4: this.irqf = false; this.en = !!(v & 2); if (v & 2) this.cnt = this.lat; if (id === 73) { this.ena = !!(v & 1); this.m8 = !!(v & 4); } break;
          case 5: this.irqf = false; if (id === 73) this.en = this.ena; break;
          case 6: if (id !== 73) this.sel = v & 7; break;
          case 7:
            if (id === 73) this.pr[1] = v & 7;
            else { const hi = k => (id === 56 ? this.pr[k] & 0x10 : 0); const t = { 1: 1, 2: 2, 3: 3, 4: 0 }[this.sel]; if (t !== undefined) this.pr[t] = hi(t) | (v & 15); }
            if (id === 56) {
              if (this.sel === 5) this.use56 = !!(v & 4);
              const z = (a >> 10) & 3;
              if (z === 0) { const k = [1, 2, 3, 0][a & 3]; this.pr[k] = (this.pr[k] & 15) | (v & 0x10); }
              else if (z === 2) this.mir = (~v) & 1;
              else if (z === 3) this.ch[a & 7] = v;
            }
            break;
        }
        break;
      case 106:
        if (!r8) break;
        if (!(a & 8)) this.ch[a & 7] = v & 0x7F;
        else switch (a & 7) {
          case 0: this.pr[1] = v & 0x1F; break; case 1: this.pr[2] = v & 0x1F; break; case 2: this.pr[3] = v & 0x1F; break; case 3: this.pr[4] = v & 0x1F; break;
          case 4: this.mir = v & 1; break; case 5: this.cnt = 0; this.en = false; break;
          case 6: this.cnt = (this.cnt & 0xFF00) | v; break; case 7: this.cnt = (this.cnt & 0xFF) | (v << 8); this.en = true; break;
        }
        break;
    }
    this.upd(); this.irqOut();
  }
  ram6() { const id = this.id; return id === 73 || id === 106 || (id === 56 && !this.use56); }
  rom6() { const id = this.id; if (id === 40 || id === 42 || id === 50) return true; if (id === 142) return true; if (id === 56) return this.use56; return false; }
  b6() { const id = this.id; return id === 40 ? 6 : id === 42 ? this.pr[0] & 15 : id === 50 ? 15 : (id === 142 || id === 56) ? this.pr[0] : 0; }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) {
      if (this.rom6()) return this.prg[((this.b6() % this.prgN) << 13) | (a & 0x1FFF)];
      if (this.ram6()) return this.wram[a & 0x1FFF];
      return a >> 8;
    }
    return super.read(a);
  }
  upd() {
    const id = this.id, pr = this.pr;
    for (let w = 0; w < 4; w++) {
      let b = 0x3C | w;
      if (id === 40) b = [4, 5, pr[3], 7][w];
      else if (id === 50) b = [8, 9, pr[3], 11][w];
      else if (id === 73) b = (w & 2) ? 0x3E | (w & 1) : ((pr[1] & 7) << 1) | (w & 1);
      else if (id === 106) b = [0x10 | (pr[1] & 15), pr[2], pr[3], 0x10 | (pr[4] & 15)][w];
      else if (id === 142 || id === 56) b = w === 3 ? 0x3F : pr[w + 1];
      this.prg8(w, b);
    }
    for (let s = 0; s < 8; s++) {
      const ch = this.ch;
      this.chr1(s, id === 42 ? ((ch[0] & 15) << 3) | s : id === 106 ? ((s & 4) ? ch[s] & 0x7F : (ch[s] & 0x7E) | (s & 1)) : id === 56 ? ch[s] : s);
    }
    this.setMir((id === 42 || id === 106 || id === 56) ? this.mir : this.hv);
  }
  irqOut() {
    const id = this.id, c = this.cnt;
    let l = false;
    if (id === 40 || id === 50) l = this.en && !!(c & 0x1000);
    else if (id === 42) l = this.en && (c & 0x6000) === 0x6000;
    else if (id === 73 || id === 142 || id === 56) l = this.irqf;
    else if (id === 106) l = this.en && c === 0xFFFF;
    this.setIrq(l);
  }
  cpuClock() {
    const id = this.id;
    if (id === 40 || id === 50) { if (this.en) this.cnt = (this.cnt & ~0x1FFF) | ((this.cnt + 1) & 0x1FFF); }
    else if (id === 42) { if (this.en) this.cnt = (this.cnt & ~0x7FFF) | ((this.cnt + 1) & 0x7FFF); }
    else if (id === 73) {
      if (this.en) {
        if (this.m8 ? (this.cnt & 0xFF) === 0xFF : this.cnt === 0xFFFF) { this.cnt = this.m8 ? (this.cnt & 0xFF00) | (this.lat & 0xFF) : this.lat; this.irqf = true; }
        else this.cnt = this.m8 ? (this.cnt & 0xFF00) | ((this.cnt + 1) & 0xFF) : (this.cnt + 1) & 0xFFFF;
      }
    } else if (id === 142 || id === 56) { if (this.en) { if (this.cnt === 0xFFFE) { this.cnt = this.lat; this.en = false; this.irqf = true; } else this.cnt = (this.cnt + 1) & 0xFFFF; } }
    else if (id === 106) { if (this.cnt !== 0xFFFF) this.cnt++; }
    this.irqOut();
  }
}

// =========================================================================================== 32 (Irem G-101), 65 (H3001)
class G101 extends Base {
  constructor(c, id) { super(c, id); this.p0 = 0; this.p1 = 0; this.mode = 0; this.mh = this.hv; this.cc = new Uint8Array(8); this.upd(); }
  writeReg(a, v) {
    switch ((a >> 12) & 7) { case 0: this.p0 = v & 0x1F; break; case 1: this.mode = bit(v, 1); this.mh = v & 1; break; case 2: this.p1 = v & 0x1F; break; case 3: this.cc[a & 7] = v; break; }
    this.upd();
  }
  upd() { this.prg8(0, this.mode ? 0x3E : this.p0); this.prg8(1, this.p1); this.prg8(2, this.mode ? this.p0 : 0x3E); this.prg8(3, 0x3F); for (let s = 0; s < 8; s++) this.c1(s, this.cc[s]); this.setMir(this.mh); }
}
class H3001 extends Base {
  constructor(c, id) { super(c, id); this.needsClock = true; this.p = [0, 1, 0x3E]; this.mh = this.hv; this.en = false; this.lat = 0; this.cnt = 0; this.cc = new Uint8Array(8); this.upd(); }
  writeReg(a, v) {
    const k = a & 7;
    switch ((a >> 12) & 7) {
      case 0: if (!k) this.p[0] = v & 0x3F; break;
      case 1: if (k === 1) this.mh = v >> 7; else if (k === 3) { this.en = !!(v & 0x80); this.setIrq(false); } else if (k === 4) { this.cnt = this.lat; this.setIrq(false); } else if (k === 5) this.lat = (this.lat & 0xFF) | (v << 8); else if (k === 6) this.lat = (this.lat & 0xFF00) | v; break;
      case 2: if (!k) this.p[1] = v & 0x3F; break;
      case 3: this.cc[k] = v; break;
      case 4: if (!k) this.p[2] = v & 0x3F; break;
    }
    this.upd();
  }
  upd() { for (let w = 0; w < 3; w++) this.prg8(w, this.p[w]); this.prg8(3, 0x3F); for (let s = 0; s < 8; s++) this.c1(s, this.cc[s]); this.setMir(this.mh); }
  cpuClock() { if (this.en) { this.cnt = (this.cnt - 1) & 0xFFFF; if (this.cnt === 0) { this.en = false; this.setIrq(true); } } }
}

// =========================================================================================== 18 (Jaleco SS88006)
class SS88006 extends Base {
  constructor(c, id) { super(c, id); this.needsClock = true; this.p = [0, 0, 0]; this.cc = new Uint8Array(8); this.rl = [0, 0, 0, 0]; this.cnt = 0; this.size = 0; this.en = false; this.mr = (c.cfg & 1) ? 1 : 0; this.upd(); }
  writeReg(a, v) {
    const pg = (a >> 12) & 7, n = v & 15, hi = a & 1, k = (a >> 1) & 1;
    const nib = (x) => hi ? (x & 0x0F) | (n << 4) : (x & 0xF0) | n;
    if (pg === 0) { if (!k) this.p[0] = nib(this.p[0]); else this.p[1] = nib(this.p[1]); }
    else if (pg === 1) { if (!k) this.p[2] = nib(this.p[2]); }
    else if (pg === 6) this.rl[a & 3] = n;
    else if (pg === 7) {
      const r = a & 3;
      if (r === 0) { this.cnt = (this.rl[3] << 12) | (this.rl[2] << 8) | (this.rl[1] << 4) | this.rl[0]; this.setIrq(false); }
      else if (r === 1) { this.setIrq(false); this.en = !!(v & 1); this.size = (v & 8) ? 3 : (v & 4) ? 2 : (v & 2) ? 1 : 0; }
      else if (r === 2) this.mr = v & 3;
    } else { const i = (((pg - 2) & 7) << 1) | k; this.cc[i] = nib(this.cc[i]); }
    this.upd();
  }
  upd() { for (let w = 0; w < 3; w++) this.prg8(w, this.p[w] & 0x3F); this.prg8(3, 0x3F); for (let s = 0; s < 8; s++) this.c1(s, this.cc[s]); this.mirror(['h', 'v', '0', '1'][this.mr]); }
  cpuClock() {
    if (!this.en) return;
    const m = [0xFFFF, 0x0FFF, 0x00FF, 0x000F][this.size], low = ((this.cnt & m) - 1) & m;
    if (low === 0) this.setIrq(true);
    this.cnt = (this.cnt & ~m) | low;
  }
}

// =========================================================================================== 33 48 (Taito TC0190 / TC0690)
class Taito33 extends Base {
  constructor(c, id) { super(c, id); this.p0 = 0; this.p1 = 0; this.cc = new Uint8Array(6); this.mh = this.hv; this.irq = new A12(this, 9, 22); this.needsClock = id === 48; this.upd(); }
  writeReg(a, v) {
    if (this.id === 48 && (a & 0x4000)) {
      if (a & 0x2000) this.mh = bit(v, 6);
      else switch (a & 3) {
        case 0: this.irq.latch = (~v) & 0xFF; this.setIrq(false); break;
        case 1: this.irq.cnt = 0; this.irq.rel = true; this.setIrq(false); break;
        case 2: this.irq.en = true; break;
        case 3: this.irq.en = false; this.irq.dly = 0; this.setIrq(false); break;
      }
    } else if (!(a & 0x4000)) {
      const r = ((a >> 11) & 4) | (a & 3);
      if (r === 0) { this.p0 = v & 0x3F; if (this.id !== 48) this.mh = bit(v, 6); } else if (r === 1) this.p1 = v & 0x3F; else this.cc[r - 2] = v;
    }
    this.upd();
  }
  upd() {
    this.prg8(0, this.p0); this.prg8(1, this.p1); this.prg8(2, 0x3E); this.prg8(3, 0x3F);
    const cc = this.cc; [cc[0] << 1, (cc[0] << 1) | 1, cc[1] << 1, (cc[1] << 1) | 1, cc[2], cc[3], cc[4], cc[5]].forEach((b, s) => this.c1(s, b));
    this.setMir(this.mh);
  }
  a12(a) { if (this.id === 48) this.irq.a12(a); }
  cpuClock() { this.irq.clock(); }
}

// =========================================================================================== 80 207 (Taito X1-005), 82 (X1-017)
class X1005 extends Base {
  constructor(c, id) { super(c, id); this.cc = new Uint8Array(6); this.perm = 0; this.p = [0, 0, 0]; this.mv = c.cfg & 1; this.upd(); }
  write(a, v) {
    if (a >= 0x7EF0 && a <= 0x7EFF) {
      const k = a & 15;
      if (k < 6) this.cc[k] = v; else if (k < 8) this.mv = v & 1; else if (k < 10) this.perm = v; else this.p[(k - 10) >> 1] = v & 0x3F;
      this.upd(); return;
    }
    if (a >= 0x7F00 && a < 0x8000) { if (this.perm === 0xA3) this.wram[0x1F00 | (a & 0xFF)] = v; return; }
    if (a >= 0x8000) return;
  }
  read(a) {
    if (a >= 0x7F00 && a < 0x8000) return this.perm === 0xA3 ? this.wram[0x1F00 | (a & 0xFF)] : a >> 8;
    if (a >= 0x6000 && a < 0x8000) return a >> 8;
    return super.read(a);
  }
  upd() {
    for (let w = 0; w < 3; w++) this.prg8(w, this.p[w]); this.prg8(3, 0x3F);
    const c = this.cc; [c[0], (c[0] + 1) & 0xFF, c[1], (c[1] + 1) & 0xFF, c[2], c[3], c[4], c[5]].forEach((b, s) => this.c1(s, b));
    if (this.id === 207) { const o = this.ntOff; o[0] = o[1] = (c[0] & 0x80) ? 0x400 : 0; o[2] = o[3] = (c[1] & 0x80) ? 0x400 : 0; }
    else this.setMir(this.mv ? 0 : 1);
  }
}
class X1017 extends Base {
  constructor(c, id) { super(c, id); this.cc = new Uint8Array(6); this.pm = [0, 0, 0]; this.p = [0, 0, 0]; this.mv = c.cfg & 1; this.cm = 0; this.upd(); }
  ok(a) { const z = (a >> 11) & 3; if (z === 0) return this.pm[0] === 0xCA; if (z === 1) return this.pm[1] === 0x69; if (((a >> 10) & 7) === 4) return this.pm[2] === 0x84; return false; }
  write(a, v) {
    if (a >= 0x7EF0 && a <= 0x7EFF) {
      const k = a & 15;
      if (k < 6) this.cc[k] = v; else if (k === 6) { this.mv = v & 1; this.cm = bit(v, 1); } else if (k < 10) this.pm[k - 7] = v; else if (k < 13) this.p[k - 10] = v >> 2;
      this.upd(); return;
    }
    if (a >= 0x6000 && a < 0x8000 && this.ok(a)) this.wram[a & 0x1FFF] = v;
  }
  read(a) { if (a >= 0x6000 && a < 0x8000) return this.ok(a) ? this.wram[a & 0x1FFF] : a >> 8; return super.read(a); }
  upd() {
    for (let w = 0; w < 3; w++) this.prg8(w, this.p[w]); this.prg8(3, 0x3F);
    const c = this.cc, b = [c[0] & 0xFE, c[0] | 1, c[1] & 0xFE, c[1] | 1, c[2], c[3], c[4], c[5]];
    for (let s = 0; s < 8; s++) this.c1(s, b[s ^ (this.cm << 2)]);
    this.setMir(this.mv ? 0 : 1);
  }
}

// =========================================================================================== Sunsoft 1-4 (184, 89, 93, 67, 68)
class Sunsoft extends Base {
  constructor(c, id) {
    super(c, id); this.r = 0; this.wr = false; this.lo = 0; this.hi = 0; this.cc = [0, 0, 0, 0]; this.p = 0; this.mr = this.hv;
    this.nt = [0x80, 0x80]; this.ntc = false; this.ramOn = false; this.cnt = 0; this.hiN = true; this.en = false; this.needsClock = id === 67;
    if (id === 184) this.wramOn = false;
    this.upd();
  }
  write(a, v) {
    const id = this.id;
    if (id === 184) { if (a >= 0x6000 && a < 0x8000) { this.lo = v & 7; this.hi = (v >> 4) & 7; this.upd(); } return; }
    if (a < 0x8000) { if (a >= 0x6000 && (id !== 68 || this.ramOn)) this.wram[a & 0x1FFF] = v; return; }
    const pg = (a >> 12) & 7;
    if (id === 89 || id === 93) { this.r = v; this.wr = true; }
    else if (id === 67) {
      if (!(a & 0x800)) return;
      if (pg < 4) this.cc[pg] = v;
      else if (pg === 4) { if (this.hiN) this.cnt = (this.cnt & 0xFF) | (v << 8); else this.cnt = (this.cnt & 0xFF00) | v; this.hiN = !this.hiN; }
      else if (pg === 5) { this.en = !!(v & 0x10); this.hiN = true; this.setIrq(false); }
      else if (pg === 6) this.mr = v & 3; else this.p = v & 0x1F;
    } else if (id === 68) {
      if (pg < 4) this.cc[pg] = v; else if (pg < 6) this.nt[pg - 4] = v | 0x80; else if (pg === 6) { this.mr = v & 3; this.ntc = !!(v & 0x10); } else { this.p = v & 7; this.ramOn = !!(v & 0x10); }
    }
    this.upd();
  }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) {
      if (this.id === 184 || (this.id === 68 && !this.ramOn)) return a >> 8;
      return this.wram[a & 0x1FFF];
    }
    return super.read(a);
  }
  upd() {
    const id = this.id;
    if (id === 184) { this.prg32(0); { this.chr4(0, this.lo); this.chr4(1, this.hi); } return; }
    if (id === 89 || id === 93) {
      this.prg16(0, (this.r >> 4) & 7); this.prg16(1, 0x1F);
      if (id === 89 && !this.c.chrRam) this.chr8(((this.r >> 4) & 8) | (this.r & 7));
      this.chrOn = !(id === 93 && this.wr && !(this.r & 1));
      if (id === 89 && this.wr) this.setMir(2 | bit(this.r, 3)); else this.setMir(this.hv);
      return;
    }
    this.prg16(0, this.p); this.prg16(1, 0x1F);
    for (let s = 0; s < 8; s++) this.chr1(s, (this.cc[s >> 1] << 1) | (s & 1));
    this.setMir(this.mr);
  }
  chrRead(a) { if (this.chrOn === false) return 0xFF; return super.chrRead(a); }
  chrWrite(a, v) { if (this.chrOn === false) return; super.chrWrite(a, v); }
  ntSel(a) { const m = this.mr; return m === 0 ? (a >> 10) & 1 : m === 1 ? (a >> 11) & 1 : m & 1; }
  ntRead(a) { if (this.id === 68 && this.ntc) return this.chr[(((this.nt[this.ntSel(a)] % this.chrN) + this.chrN) % this.chrN << 10) | (a & 0x3FF)]; return super.ntRead(a); }
  ntWrite(a, v) { if (this.id === 68 && this.ntc) return; super.ntWrite(a, v); }
  cpuClock() { if (this.en) { this.cnt = (this.cnt - 1) & 0xFFFF; if (this.cnt === 0xFFFF) { this.en = false; this.setIrq(true); } } }
}

// =========================================================================================== Namco 108 (76 88 95 154 206), 175/340 (210)
class N108 extends Base {
  constructor(c, id) { super(c, id); this.sel = 0; this.R = [0, 2, 4, 5, 6, 7, 0, 1]; this.one = 0; this.wramOn = false; this.upd(); }
  writeReg(a, v) {
    if (this.id === 154) this.one = bit(v, 6);
    if (!(a & 1)) this.sel = v & 7; else this.R[this.sel] = this.sel < 6 ? v & 0x3F : v & 15;
    this.upd();
  }
  upd() {
    const R = this.R, id = this.id;
    this.prg8(0, R[6]); this.prg8(1, R[7]); this.prg8(2, 0x3E); this.prg8(3, 0x3F);
    for (let s = 0; s < 8; s++) {
      let b;
      if (id === 76) b = (R[2 + (s >> 1)] << 1) | (s & 1);
      else if (s < 4) b = (R[s >> 1] & 0x3E) | (s & 1);
      else b = ((id === 88 || id === 154) ? 0x40 : 0) | R[s - 2];
      this.c1(s, b);
    }
    if (id === 154) this.setMir(2 | this.one);
    else if (id === 95) { const o = this.ntOff; o[0] = o[1] = (R[0] & 0x20) ? 0x400 : 0; o[2] = o[3] = (R[1] & 0x20) ? 0x400 : 0; }
    else this.setMir(this.hv);
  }
}
class N210 extends Base {
  constructor(c, id) { super(c, id); this.cc = new Uint8Array(8); this.p = [0, 0, 0]; this.is175 = false; this.is340 = false; this.we = false; this.m340 = 0; this.upd(); }
  writeReg(a, v) {
    if (!(a & 0x4000)) this.cc[(a >> 11) & 7] = v;
    else switch ((a >> 11) & 7) {
      case 0: this.is175 = true; this.we = !!(v & 1); break;
      case 4: this.p[0] = v & 0x3F; this.m340 = v >> 6; if (this.m340) this.is340 = true; break;
      case 5: this.p[1] = v & 0x3F; break;
      case 6: this.p[2] = v & 0x3F; break;
    }
    this.upd();
  }
  read(a) { if (a >= 0x6000 && a < 0x8000) return this.is175 ? this.wram[a & 0x1FFF] : a >> 8; return super.read(a); }
  write(a, v) { if (a >= 0x6000 && a < 0x8000) { if (this.is175 && this.we) this.wram[a & 0x1FFF] = v; return; } super.write(a, v); }
  upd() {
    for (let w = 0; w < 3; w++) this.prg8(w, this.p[w]); this.prg8(3, 0x3F);
    for (let s = 0; s < 8; s++) this.c1(s, this.cc[s]);
    if (!this.is340 || this.is175) this.setMir(this.hv); else this.setMir([2, 0, 1, 3][this.m340]);
  }
}

// =========================================================================================== 64 158 (Tengen RAMBO-1)
class Rambo1 extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true; this.sel = 0; this.R = new Uint8Array(16); this.mh = this.hv;
    this.lat = 0; this.en = false; this.cyc = false; this.cnt = 0; this.rel = false; this.force = false; this.pre = 0; this.dly = 0; this.v = 0; this.low = 0; this.modeQ = false;
    this.upd();
  }
  writeReg(a, v) {
    switch (((a >> 12) & 6) | (a & 1)) {
      case 0: this.sel = v; break;
      case 1: { const r = this.sel & 15; if (r < 10 || r === 15) this.R[r] = (r === 6 || r === 7 || r === 15) ? v & 0x3F : v; break; }
      case 2: this.mh = v & 1; break;
      case 4: this.lat = v; break;
      case 5:
        this.cyc = !!(v & 1);
        if (this.modeQ && !this.cyc) this.force = true;
        if (this.cyc) this.pre = 0;
        this.rel = true; this.modeQ = this.cyc; break;
      case 6: this.en = false; this.setIrq(false); this.dly = 0; break;
      case 7: this.en = true; break;
    }
    this.upd();
  }
  bank1(s) { const R = this.R, k = s ^ ((this.sel >> 7) << 2), K = this.sel & 0x20; return [R[0], K ? R[8] : (R[0] + 1) & 0xFF, R[1], K ? R[9] : (R[1] + 1) & 0xFF, R[2], R[3], R[4], R[5]][k]; }
  upd() {
    const R = this.R, m = this.sel & 0x40;
    this.prg8(0, m ? R[15] : R[6]); this.prg8(1, m ? R[6] : R[7]); this.prg8(2, m ? R[7] : R[15]); this.prg8(3, 0x3F);
    for (let s = 0; s < 8; s++) this.c1(s, this.bank1(s));
    if (this.id === 158) { for (let n = 0; n < 4; n++) this.ntOff[n] = (this.bank1(n) & 0x80) ? 0x400 : 0; }
    else this.setMir(this.mh);
  }
  paso(d) {
    if (this.rel) { this.cnt = this.lat <= 1 ? this.lat + 1 : this.lat + 2; this.rel = false; }
    else if (this.cnt === 0) this.cnt = this.lat + 1;
    this.cnt = (this.cnt - 1) & 0xFF;
    if (this.cnt === 0 && this.en) this.dly = d;
  }
  a12(a) {
    const hi = (a & 0x1000) !== 0, now = this.c.ppuTime();
    if (hi) { if (!this.v && now - this.low >= 30 && !this.modeQ) this.paso(2); this.v = 1; }
    else if (this.v) { this.v = 0; this.low = now; }
  }
  cpuClock() {
    if (this.dly && --this.dly === 0) this.setIrq(true);
    if (this.modeQ || this.force) { this.pre = (this.pre + 1) & 3; if (this.pre === 0) { this.paso(1); this.force = false; } }
  }
}

// =========================================================================================== 16 153 157 159 (Bandai FCG / LZ93D50 + EEPROM)
class Eeprom {
  constructor(mem, c01) { this.mem = mem; this.c01 = c01; this.mode = 0; this.nmode = 0; this.chip = 0; this.addr = 0; this.data = 0; this.cnt = 0; this.pscl = 0; this.psda = 0; this.out = 0; }
  // Mapper 16 con cabecera antigua: los juegos de la 24C01 (159: Dragon Ball Z Kyoushuu! Saiya Jin, SD Gundam Gaiden...)
  // empiezan con 7 bits de dirección (del bajo al alto) y R/W, no con 1010xxxR. Si el primer byte no es de 24C02, se
  // pasa a la 24C01 para siempre y se reinterpreta ese byte (en el cartucho real, con esa cabecera, el juego se cuelga).
  a24c01() {
    this.c01 = true; this.auto = false;
    let a = 0; for (let i = 0; i < 7; i++) a |= ((this.chip >> (7 - i)) & 1) << i;
    this.addr = a;
    if (this.chip & 1) { this.nmode = 3; this.data = this.mem[a & 0x7F]; } else this.nmode = 4;   // READ / WRITE
    this.mode = 5; this.out = 1;                                                                   // SACK
  }
  // una muestra SCL/SDA (cada escritura del juego)
  ev(scl, sda) {
    const IDLE = 0, CHIP = 1, ADDR = 2, READ = 3, WRITE = 4, SACK = 5, WACK = 6;
    const start = this.pscl && scl && this.psda && !sda, stop = this.pscl && scl && !this.psda && sda, rise = !this.pscl && scl, fall = this.pscl && !scl;
    this.pscl = scl; this.psda = sda;
    if (start) { this.mode = this.c01 ? ADDR : CHIP; this.cnt = 0; this.out = 1; if (this.c01) this.addr = 0; return; }
    if (stop) { this.mode = IDLE; this.out = 1; return; }
    const set = (x, b, v) => v ? x | (1 << b) : x & ~(1 << b);
    if (!this.c01) {
      const msb = 7 - (this.cnt & 7);
      if (rise) switch (this.mode) {
        case CHIP: if (this.cnt < 8) { this.chip = set(this.chip, msb, sda); this.cnt++; } break;
        case ADDR: if (this.cnt < 8) { this.addr = set(this.addr, msb, sda); this.cnt++; } break;
        case WRITE: if (this.cnt < 8) { this.data = set(this.data, msb, sda); this.cnt++; } break;
        case READ: if (this.cnt < 8) { this.out = (this.data >> msb) & 1; this.cnt++; } break;
        case SACK: this.out = 0; break;
        case WACK: if (!sda) { this.nmode = READ; this.data = this.mem[this.addr & 0xFF]; } break;
      } else if (fall) switch (this.mode) {
        case CHIP: if (this.cnt === 8 && this.auto && (this.chip & 0xF0) !== 0xA0) { this.a24c01(); break; }
          if (this.cnt === 8) { this.cnt = 0; this.out = 1; if ((this.chip & 0xA0) === 0xA0) { this.mode = SACK; if (this.chip & 1) { this.nmode = READ; this.data = this.mem[this.addr & 0xFF]; } else this.nmode = ADDR; } else this.mode = IDLE; } break;
        case ADDR: if (this.cnt === 8) { this.cnt = 0; this.mode = SACK; this.nmode = WRITE; this.out = 1; } break;
        case READ: if (this.cnt === 8) { this.mode = WACK; this.addr = (this.addr + 1) & 0xFF; } break;
        case WRITE: if (this.cnt === 8) { this.cnt = 0; this.mode = SACK; this.nmode = WRITE; this.mem[this.addr & 0xFF] = this.data; this.addr = (this.addr + 1) & 0xFF; } break;
        case SACK: case WACK: this.mode = this.nmode; this.cnt = 0; this.out = 1; break;
      }
    } else {
      if (rise) switch (this.mode) {
        case ADDR: if (this.cnt < 7) { this.addr = set(this.addr, this.cnt, sda); this.cnt++; } else if (this.cnt === 7) { this.cnt = 8; if (sda) { this.nmode = READ; this.data = this.mem[this.addr & 0x7F]; } else this.nmode = WRITE; } break;
        case SACK: this.out = 0; break;
        case READ: if (this.cnt < 8) { this.out = (this.data >> this.cnt) & 1; this.cnt++; } break;
        case WRITE: if (this.cnt < 8) { this.data = set(this.data, this.cnt, sda); this.cnt++; } break;
        case WACK: if (!sda) this.nmode = IDLE; break;
      } else if (fall) switch (this.mode) {
        case ADDR: if (this.cnt === 8) { this.mode = SACK; this.out = 1; } break;
        case SACK: this.mode = this.nmode; this.cnt = 0; this.out = 1; break;
        case READ: if (this.cnt === 8) { this.mode = WACK; this.addr = (this.addr + 1) & 0x7F; } break;
        case WRITE: if (this.cnt === 8) { this.mode = SACK; this.nmode = IDLE; this.mem[this.addr & 0x7F] = this.data; this.addr = (this.addr + 1) & 0x7F; } break;
      }
    }
  }
}
class BandaiFCG extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true;
    this.cc = new Uint8Array(8); this.p = 0; this.mr = this.hv; this.cnt = 0; this.rl = 0; this.en = false; this.sram = true;
    // la EEPROM es del cartucho (n8.js), no del mapper: sobrevive al RESET para que el OS la guarde en la SD
    const e = c.eeprom || { main: new Uint8Array(256), x: new Uint8Array(128) };
    this.e = new Eeprom(e.main, id === 159); this.e.auto = id === 16; this.x = new Eeprom(e.x, true); this.x01 = id === 157 && !!(c.cfg & 2);
    this.xs = 0; this.xd = 0;
    this.upd();
  }
  write(a, v) {
    const id = this.id, rom = a >= 0x8000, w6 = a >= 0x6000 && a < 0x8000;
    if (w6 && id === 153) { if (this.sram) this.wram[a & 0x1FFF] = v; return; }
    if (!rom && !(w6 && id === 16)) return;
    const fcg = !rom, k = a & 15;
    if (!fcg && id !== 153 && k === 0xD) { this.e.ev((v >> 5) & 1, (v >> 6) & 1); if (this.x01) { this.xd = (v >> 6) & 1; this.x.ev(this.xs, this.xd); } }
    if (this.x01 && rom && !(a & 0xC)) { this.xs = (v >> 3) & 1; this.x.ev(this.xs, this.xd); }
    switch (k) {
      case 8: this.p = v & 15; break;
      case 9: this.mr = v & 3; break;
      case 0xA: this.en = !!(v & 1); if (!fcg) this.cnt = this.rl; this.setIrq(false); break;
      case 0xB: if (fcg) this.cnt = (this.cnt & 0xFF00) | v; else this.rl = (this.rl & 0xFF00) | v; break;
      case 0xC: if (fcg) this.cnt = (this.cnt & 0xFF) | (v << 8); else this.rl = (this.rl & 0xFF) | (v << 8); break;
      case 0xD: if (id === 153) this.sram = !!(v & 0x20); break;
      case 0xE: case 0xF: break;
      default: this.cc[k & 7] = v;
    }
    this.upd();
  }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) {
      if (this.id === 153) return this.sram ? this.wram[a & 0x1FFF] : a >> 8;
      const o = this.e.out & (this.x01 ? this.x.out : 1);
      return ((a >> 8) & 0xE7) | (o << 4);
    }
    return super.read(a);
  }
  upd() {
    const outer = this.id === 153 && this.cc.some(x => x & 1) ? 16 : 0;
    this.prg16(0, outer | this.p); this.prg16(1, outer | 15);
    for (let s = 0; s < 8; s++) this.chr1(s, this.cc[s]);
    this.setMir(this.mr);
  }
  cpuClock() { if (this.en) { if (this.cnt === 0) this.setIrq(true); this.cnt = (this.cnt - 1) & 0xFFFF; } }
}

// =========================================================================================== variantes del MMC3 (mapper_mmc3.v)
const SCR = [0, 3, 1, 5, 6, 7, 2, 4];       // 182 y 114: selección barajada
const T215A = { 1: [3, 2, 0, 4, 1, 5, 6, 7], 3: [5, 0, 1, 2, 3, 7, 6, 4], 4: [3, 1, 0, 5, 2, 4, 6, 7] };
const T215R = { 1: [0, 2, 6, 1, 7, 3, 4, 5], 2: [0, 5, 4, 1, 7, 2, 6, 3], 3: [0, 6, 3, 7, 5, 2, 4, 1], 4: [0, 2, 5, 3, 6, 1, 7, 4] };
const LUT208 = Uint8Array.from([0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x49, 0x19, 0x09, 0x59, 0x49, 0x19, 0x09, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x51, 0x41, 0x11, 0x01, 0x51, 0x41, 0x11, 0x01, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x49, 0x19, 0x09, 0x59, 0x49, 0x19, 0x09, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x51, 0x41, 0x11, 0x01, 0x51, 0x41, 0x11, 0x01, 0x00, 0x10, 0x40, 0x50, 0x00, 0x10, 0x40, 0x50, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x18, 0x48, 0x58, 0x08, 0x18, 0x48, 0x58, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x40, 0x50, 0x00, 0x10, 0x40, 0x50, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x18, 0x48, 0x58, 0x08, 0x18, 0x48, 0x58, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x58, 0x48, 0x18, 0x08, 0x58, 0x48, 0x18, 0x08, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x50, 0x40, 0x10, 0x00, 0x50, 0x40, 0x10, 0x00, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x58, 0x48, 0x18, 0x08, 0x58, 0x48, 0x18, 0x08, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x59, 0x50, 0x40, 0x10, 0x00, 0x50, 0x40, 0x10, 0x00, 0x01, 0x11, 0x41, 0x51, 0x01, 0x11, 0x41, 0x51, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0x19, 0x49, 0x59, 0x09, 0x19, 0x49, 0x59, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x11, 0x41, 0x51, 0x01, 0x11, 0x41, 0x51, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x09, 0x19, 0x49, 0x59, 0x09, 0x19, 0x49, 0x59, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);   // protección del 208 (Verilog: lut208)
class MMC3X extends Base {
  constructor(c, id) {
    super(c, id);
    this.sel = 0; this.pm = 0; this.ci = 0; this.r = [0, 2, 4, 5, 6, 7, 0, 1]; this.mh = this.hv; this.ms = 0;
    this.ext = 0; this.extChr = 0; this.prot = 0; this.sel3 = 0; this.x2 = 0; this.xa = [0, 0, 0x0F, 0]; this.i45 = 0; this.a001 = 0;
    this.x198a = 0; this.x198b = 1; this.x199 = [0xFE, 0xFF, 1, 3];
    this.er0 = 0; this.er1 = 0; this.er2 = 0; this.pp219 = [0x3C, 0x3D, 0x3E, 0x3F]; this.cc219 = [0, 1, 2, 3, 4, 5, 6, 7];
    this.x114 = 0; this.s114 = false; this.e121 = [0, 0, 0, 0x80, 0, 0, 0, 0]; this.x215a = 0; this.x215b = 3; this.x215c = 0;
    this.l165 = [0, 0];
    this.x208 = 0x11; this.i208 = 0; this.p208 = [0, 0, 0, 0]; this.u208 = -1e9;   // 208 (1.1.1)
    this.irq = new A12(this, 9); this.irq.mmc3a = id === 114;
    if (id === 208) {      // 208: el contador solo cuenta con la PPU dibujando y como mucho una vez por línea (en el Verilog:
      const pulso = this.irq.pulso.bind(this.irq);   // A13 activo y 50 M2 de espera); así los $2006/$2007 del NMI (paleta en
      this.irq.pulso = () => {                         // $3F00, A12 alto) no suman. Street Fighter IV.
        const p = this.c.ppu, ahora = this.c.ppuTime();
        if (!p.rendering || !p.rendering() || !(p.line < 240 || p.line === p.lines - 1) || ahora - this.u208 < 150) return;
        this.u208 = ahora; pulso();
      };
    }
    this.cram = new Uint8Array(0x2000);
    this.noRam = [37, 47, 115, 189, 45, 49, 205, 238, 187, 198, 114, 215, 248, 208].includes(id);
    this.g2 = [165, 192, 194, 195, 219, 248, 114, 121, 215, 208].includes(id);
    this.upd();
  }
  // ---- escrituras
  write(a, v) {
    const id = this.id, ca = a & 0x7FFF;
    if (a < 0x8000) {
      if (a < 0x4000) return;
      const lo = (ca & 0x4000) !== 0, w6 = a >= 0x6000;
      if (!lo) return;
      if ((id === 37 || id === 47) && w6) this.ext = v;
      if ((id === 115 || id === 248) && (ca & 0x3FFF) === 0x1080) this.prot = v;
      if ((id === 115 || id === 248) && (ca & 0x3F00) && (ca & 0x3FFF) !== 0x1080) { if (a & 1) this.extChr = v & 1; else this.ext = v; }
      if (id === 189 && (ca & 0x3FFF) >= 0x120) this.ext = v;
      if (id === 12 && !(ca & 0x2000) && (ca & 0x1FE0)) this.ext = v;
      if (id === 205 && w6) this.ext = v;
      if (id === 49 && w6 && this.a001 === 2) this.ext = v;
      if (id === 52 && w6 && this.a001 === 2 && !(this.ext & 0x80)) this.ext = v;
      if (id === 134 && w6 && (ca & 0x1FFF) === 1) this.ext = v;
      if (id === 187 && (ca === 0x5000 || ca === 0x6000)) this.ext = v;
      if (id === 238) this.ext = (v & 3) === 0 ? 0 : (v & 3) === 3 ? 3 : 2;
      if (id === 196 && w6 && !(ca & 0x1000)) this.x2 = 0x80 | ((v & 15) | (v >> 4));
      if (id === 45 && w6 && !(this.xa[3] & 0x40)) { this.xa[this.i45] = v; this.i45 = (this.i45 + 1) & 3; }
      if (id === 114 && (ca & 0x3000)) this.x114 = v;
      if (id === 121 && (ca & 0x3000) === 0x1000) { this.e121[4] = (v & 3) === 2 ? 0x42 : (v & 3) === 3 ? 0 : 0x83; if ((ca & 0x180) === 0x180) this.e121[3] = v; }
      if (id === 215 && (ca & 0x3FFF) === 0x1000) this.x215a = v;
      if (id === 215 && (ca & 0x3FFF) === 0x1001) this.x215b = v;
      if (id === 215 && (ca & 0x3FFF) === 0x1007) this.x215c = v;
      if (id === 208) {      // $4800/$6800: banco de 32 KiB {D4,D0} y espejado D5; $5000: índice; $5800: protección
        const z = (ca >> 11) & 7;
        if (z === 1 || z === 5) this.x208 = v;
        else if (z === 2) this.i208 = v;
        else if (z === 3) this.p208[ca & 3] = v ^ LUT208[this.i208];
      }
      // PRG-RAM
      if (w6) {
        const prot = this.g2 || id === 4;
        if (!this.noRam && (!prot || (this.a001 & 2)) && (!prot || !(this.a001 & 1))) this.wram[a & 0x1FFF] = v;
      }
      this.upd(); return;
    }
    // ---- $8000-$FFFF
    const rsIn = ((ca >> 12) & 6) | (id === 250 ? (ca >> 10) & 1 : id === 196 ? (bit(ca, 2) | bit(ca, 3) | ((!(ca & 0x4000)) & bit(ca, 1))) : ca & 1);
    let rs = rsIn, wd = id === 250 ? ca & 0xFF : v, core = true;
    if (id === 182) {
      if (rsIn === 1) rs = 2; else if (rsIn === 2) { rs = 0; wd = (v & 0xF8) | SCR[v & 7]; } else if (rsIn === 4) rs = 1;
      else if (rsIn === 5) { core = false; this.irq.latch = v; this.irq.cnt = 0; this.irq.rel = true; }
      else if (rsIn === 6 || rsIn === 7) {} else core = false;
    }
    if (id === 219 && !(ca & 0x6000)) core = false;
    if (id === 114) {
      if (rsIn === 0) core = false; else if (rsIn === 1) rs = 2; else if (rsIn === 2) { rs = 0; wd = (v & 0xC0) | SCR[v & 7]; } else if (rsIn === 3) rs = 4;
      else if (rsIn === 4) { rs = 1; if (!this.s114) core = false; }
    }
    if (id === 121 && rsIn === 1 && (ca & 2)) rs = 0;
    if (id === 215) { const t = this.x215c & 7; rs = T215A[t] ? T215A[t][rsIn] : rsIn; if (rs === 0) wd = (v & 0xC0) | (T215R[t] ? T215R[t][v & 7] : v & 7); }
    if (id === 199 && rsIn === 1 && this.sel3) core = false;
    if (id === 114 && rsIn === 2) this.s114 = true;
    if (id === 114 && rsIn === 4) this.s114 = false;
    if (id === 121 && !(ca & 0x6000) && (ca & 1)) this.cmd121(ca, v);
    if (id === 219 && !(ca & 0x6000)) this.w219(ca, v);
    if (id === 44 && rsIn === 3) this.ext = (v & 7) === 7 ? 6 : v & 7;
    if (id === 199 && rsIn === 1 && this.sel3) this.x199[this.sel & 3] = v;
    if (id === 198 && rsIn === 1 && (this.sel & 6) === 6) { if (this.sel & 1) this.x198b = v & 0x3F; else this.x198a = v & 0x3F; }
    if (core) switch (rs) {
      case 0: this.sel = wd & 7; this.sel3 = bit(wd, 3); this.pm = bit(wd, 6); this.ci = bit(wd, 7); break;
      case 1: this.r[this.sel] = this.sel >= 6 ? wd & 0x3F : wd; break;
      case 2: this.mh = wd & 1; this.ms = bit(wd, 1); break;
      case 3: this.a001 = wd >> 6; break;
      case 4: this.irq.latch = wd; break;
      case 5: this.irq.cnt = 0; this.irq.rel = true; break;
      case 6: this.irq.en = false; this.setIrq(false); break;
      case 7: this.irq.en = true; break;
    }
    this.upd();
  }
  cmd121(ca, v) {
    const e = this.e121;
    const run = (c5, v6) => {
      let n0 = e[0], n1 = e[1], n2 = e[2], n5 = c5, n7 = e[7] & 1;
      switch (c5 & 0x3F) {
        case 0x20: case 0x29: case 0x2B: case 0x3C: case 0x3F: n7 = 1; n0 = v6; break;
        case 0x26: n7 = 0; n0 = v6; break;
        case 0x2C: n7 = 1; if (v6) n0 = v6; break;
        case 0x28: n7 = 0; n1 = v6; break;
        case 0x2A: n7 = 0; n2 = v6; break;
        case 0x2F: break;
        default: n5 = 0;
      }
      e[0] = n0; e[1] = n1; e[2] = n2; e[5] = n5 & 0x7F; e[7] = n7;
    };
    if (ca & 2) run(v, e[6]);
    else { const v6 = (bit(v, 0) << 5) | (bit(v, 1) << 4) | (bit(v, 2) << 3) | (bit(v, 3) << 2) | (bit(v, 4) << 1) | bit(v, 5); e[6] = v6; if (!(e[7] & 1)) run(e[5], v6); }
  }
  w219(ca, v) {
    const k = ca & 3;
    if (k === 0) { this.er0 = 0; this.er1 = v; }
    else if (k === 2) { this.er0 = v; this.er1 = 0; }
    else if (k === 1) {
      if (this.er0 >= 0x23 && this.er0 <= 0x26) this.pp219[0x26 - this.er0] = (bit(v, 2) << 3) | (bit(v, 3) << 2) | (bit(v, 4) << 1) | bit(v, 5);
      const h = v >> 1, e2 = this.er2, c = this.cc219;
      switch (this.er1) {
        case 0x08: case 0x0a: case 0x0e: case 0x12: case 0x16: case 0x1a: case 0x1e: this.er2 = (v & 15) << 4; break;
        case 0x09: c[0] = e2 | (h & 0x0e); break;
        case 0x0b: c[1] = e2 | (h | 1); break;
        case 0x0c: case 0x0d: c[2] = e2 | (h & 0x0e); break;
        case 0x0f: c[3] = e2 | (h | 1); break;
        case 0x10: case 0x11: c[4] = e2 | (h & 0x0f); break;
        case 0x14: case 0x15: c[5] = e2 | (h & 0x0f); break;
        case 0x18: case 0x19: c[6] = e2 | (h & 0x0f); break;
        case 0x1c: case 0x1d: c[7] = e2 | (h & 0x0f); break;
      }
    }
  }
  // ---- bancos
  mbank(w) { const r = this.r; return [this.pm ? 0x3E : r[6], r[7], this.pm ? r[6] : 0x3E, 0x3F][w]; }
  prgBank(w) {
    const id = this.id, mb = this.mbank(w), ext = this.ext, a14 = w >> 1, a13 = w & 1;
    switch (id) {
      case 37: { const b = ext & 7; return b <= 2 ? mb & 7 : b === 3 ? 8 | (mb & 7) : b === 7 ? 0x20 | (mb & 7) : 0x10 | (mb & 15); }
      case 47: return (bit(ext, 0) << 4) | (mb & 15);
      case 115: case 248: return !(ext & 0x80) ? mb : (ext & 0x20) ? (((ext >> 1) & 7) << 2) | w : ((ext & 15) << 1) | a13;
      case 189: return (((ext & 7) | ((ext >> 4) & 7)) << 2) | w;
      case 44: { const b = ext & 7; return (mb & (b <= 5 ? 0x0F : 0x1F)) | ((b & 3) << 4); }
      case 45: return (mb & (0x3F ^ (this.xa[3] & 0x3F))) | (this.xa[1] & 0x3F);
      case 49: return (ext & 1) ? (((ext >> 6) & 3) << 4) | (mb & 15) : (((ext >> 4) & 3) << 2) | w;
      case 52: return (ext & 8) ? ((ext & 3) << 4) | (mb & 15) : (bit(ext, 1) << 5) | (mb & 0x1F);
      case 134: return (bit(ext, 1) << 5) | (mb & 0x1F);
      case 187: return !(ext & 0x80) ? mb : !(ext & 0x20) ? ((ext & 0x1F) << 1) | a13 : (ext & 0x40) ? (((ext >> 2) & 7) << 2) | w : (((ext >> 1) & 15) << 2) | w;
      case 196: return (this.x2 & 0x80) ? ((this.x2 & 15) << 2) | w : mb;
      case 198: return w === 0 ? this.x198a : w === 1 ? this.x198b : 0x3E | a13;
      case 199: return w === 2 ? this.x199[0] & 0x3F : w === 3 ? this.x199[1] & 0x3F : mb;
      case 205: return (mb & ((ext & 3) <= 1 ? 0x1F : 0x0F)) | ((ext & 3) << 4);
      case 249: { if (!(ext & 2)) return mb; const p = mb; return !(p & 0x20) ? (bit(p, 2) << 4) | (bit(p, 1) << 3) | (bit(p, 3) << 2) | (bit(p, 4) << 1) | bit(p, 0) : (bit(p, 2) << 5) | (bit(p, 3) << 2) | (bit(p, 1) << 1) | bit(p, 0); }
      case 219: return this.pp219[w];
      case 208: return (((bit(this.x208, 4) << 1) | bit(this.x208, 0)) << 2) | w;
      case 114: return (this.x114 & 0x80) ? ((this.x114 & 15) << 1) | a13 : mb;
      case 121: { const e = this.e121, o = (e[3] & 0x80) ? 0x20 : 0; return (((e[5] & 0x3F) === 0 || w === 0) ? (mb & 0x1F) : w === 1 ? e[2] & 0x3F : w === 2 ? e[1] & 0x3F : e[0] & 0x3F) | o; }
      case 215: {
        const xa = this.x215a, xb = this.x215b;
        const b = (xa & 0x40) ? ((xb & 3) << 4) | (bit(xb, 4) << 3) | (xa & 7) : ((xb & 3) << 4) | (xa & 15);
        if (xa & 0x80) return ((b << 1) + ((xa & 0x20) ? w : a13)) & 0x3F;
        return (((xb & 3) << 5) | ((xa & 0x40) ? ((mb & 15) | (bit(xb, 4) << 4)) : (mb & 0x1F))) & 0x3F;
      }
      default: return mb;
    }
  }
  bank1(s) { const r = this.r, k = s ^ (this.ci << 2); return [r[0] & 0xFE, r[0] | 1, r[1] & 0xFE, r[1] | 1, r[2], r[3], r[4], r[5]][k]; }
  // banco final de 1 KiB, o -1-n para la página n de la CHR-RAM extra
  chrBank(s) {
    const id = this.id, b = this.bank1(s), ext = this.ext, a12 = s >> 2;
    let cv = b;
    switch (id) {
      case 119: if (b & 0x40) return -1 - (b & 7); break;
      case 165: { const pg = a12 ? (this.l165[1] ? r(this, 4) : r(this, 2)) : (this.l165[0] ? r(this, 1) : r(this, 0)); if (pg === 0) return -1 - (s & 3); cv = ((pg >> 2) << 2) | (s & 3); break; }
      case 219: cv = this.cc219[s]; break;
      case 121: cv = ((a12 === this.ci ? 1 : 0) << 8) | b; break;
      case 215: cv = (bit(this.x215b, 2) << 8) | ((this.x215a & 0x40) ? (bit(this.x215b, 5) << 7) | (b & 0x7F) : b); break;
      case 12: cv = ((a12 ? bit(ext, 4) : bit(ext, 0)) << 8) | b; break;
      case 44: { const k = ext & 7; cv = (b & (k <= 5 ? 0x7F : 0xFF)) | ((k & 3) << 7); break; }
      case 45: { const m = this.xa[2] & 15, msk = (m & 8) ? (0xFF >> (15 - m)) : 0; cv = ((b & msk) | this.xa[0]) | (bit(this.xa[2], 4) << 8); break; }
      case 49: cv = (((ext >> 6) & 3) << 7) | (b & 0x7F); break;
      case 52: cv = (ext & 0x40) ? (bit(ext, 5) << 8) | (bit(ext, 4) << 7) | (b & 0x7F) : (bit(ext, 5) << 8) | b; break;
      case 134: cv = (bit(ext, 5) << 8) | b; break;
      case 187: cv = ((a12 === this.ci ? 1 : 0) << 8) | b; break;
      case 197: { const r0 = this.r[0], r2 = this.r[2], r3 = this.r[3]; cv = a12 ? (((this.ci ? r0 : ((s & 2) ? r3 : r2)) << 1) + (s & 1)) : (((this.ci ? r2 : r0) << 1) + (s & 3)); break; }
      case 199: { const c = a12 ? b : [this.r[0], this.x199[2], this.r[1], this.x199[3]][s & 3]; if ((c >> 3) === 0) return -1 - (c & 7); cv = c; break; }
      case 205: cv = (bit(ext, 1) << 8) | ((bit(ext, 0) | (bit(b, 7) & (bit(ext, 1) ^ 1))) << 7) | (b & 0x7F); break;
      case 249: cv = (ext & 2) ? ((bit(b, 5) << 7) | (bit(b, 4) << 6) | (bit(b, 2) << 5) | (bit(b, 6) << 4) | (bit(b, 7) << 3) | (bit(b, 3) << 2) | (bit(b, 1) << 1) | bit(b, 0)) : b; break;
      case 37: cv = ((bit(b, 7) | bit(ext, 2)) << 7) | (b & 0x7F); break;
      case 47: cv = (bit(ext, 0) << 7) | (b & 0x7F); break;
      case 115: case 248: cv = (this.extChr << 8) | b; break;
      case 74: if ((b >> 1) === 4) return -1 - (b & 1); break;
      case 191: if (b & 0x80) return -1 - (b & 1); break;
      case 192: if ((b >> 2) === 2) return -1 - (b & 3); break;
      case 194: if ((b >> 1) === 0) return -1 - (b & 1); break;
      case 195: if ((b >> 2) === 0) return -1 - (b & 3); break;
    }
    return cv;
    function r(m, i) { return m.r[i]; }
  }
  upd() {
    for (let w = 0; w < 4; w++) this.prg8(w, this.prgBank(w));
    this.xr = this.xr || new Int32Array(8);
    for (let s = 0; s < 8; s++) {
      const b = this.chrBank(s);
      this.xr[s] = b < 0 ? -1 - b : -1;
      if (this.c.chrRam && b >= 0) this.chr1(s, this.id === 245 ? ((((s >> 2) ^ this.ci) << 2) | (s & 3)) : this.bank1(s) & 7);
      else if (b >= 0) this.chr1(s, b);
    }
    if (this.id === 118) { for (let n = 0; n < 4; n++) this.ntOff[n] = (this.bank1(n) & 0x80) ? 0x400 : 0; }
    else if (this.id === 199 && this.ms) this.setMir(2 | this.mh);
    else if (this.id === 208) this.setMir(bit(this.x208, 5));      // D5 = 1 horizontal
    else this.setMir(this.mh);
  }
  read(a) {
    if (a >= 0x4000 && a < 0x8000) {
      const id = this.id, ca = a & 0x7FFF;
      if ((ca & 0x7000) === 0x5000) { if (id === 115 || id === 248) return this.prot; if (id === 187) return 0x83; if (id === 121) return this.e121[4]; }
      if (id === 238 && (ca & 0x3FE0)) return this.ext;
      if (id === 208 && (ca & 0x7800) === 0x5800) return this.p208[ca & 3];
      if (a >= 0x6000) {
        const prot = this.g2 || this.id === 4;
        if (this.noRam || (prot && !(this.a001 & 2))) return a >> 8;
        return this.wram[a & 0x1FFF];
      }
      return a >> 8;
    }
    return super.read(a);
  }
  chrRead(a) {
    const s = a >> 10, x = this.xr[s];
    const v = x >= 0 ? this.cram[(x << 10) | (a & 0x3FF)] : this.chr[this.chrOff[s] | (a & 0x3FF)];
    if (this.id === 165) {     // latches del SH2 ($xFD0-$xFD7 / $xFE8-$xFEF)
      const m = a & 0xFF8;
      if (m === 0xFD0 || m === 0xFE8) { this.l165[(a >> 12) & 1] = (a >> 3) & 1; this.upd(); }
    }
    return v;
  }
  chrWrite(a, v) {
    const s = a >> 10, x = this.xr[s];
    if (x >= 0) { this.cram[(x << 10) | (a & 0x3FF)] = v; return; }
    if (this.c.chrRam) this.chr[this.chrOff[s] | (a & 0x3FF)] = v;
  }
  a12(a) { this.irq.a12(a); }
}

// =========================================================================================== 176 (FK23C)
class FK23C extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true;
    this.pmode = 0; this.outerchr = 0; this.selram = 0; this.mmc3chr = 1; this.ext = 0; this.cnrom = 0; this.pbase = 0; this.cbase = 0; this.cnreg = 0;
    this.mirr = 0; this.wbank = 0; this.ramchr = 0; this.allowss = 0; this.wcfg = 0; this.fkregs = 0; this.wwp = 0; this.wen = 0; this.ip = 0; this.ic = 0; this.cur = 0;
    this.R = [0, 2, 4, 5, 6, 7, 0, 1, 0xFE, 0xFF, 0xFF, 0xFF]; this.ps = [0, 1, 0x3E, 0x3F];
    this.irq = new A12(this, 9, 2);
    this.cram = new Uint8Array(0x40000);
    this.upd();
  }
  write(a, v) {
    const ca = a & 0x7FFF;
    if (a < 0x8000) {
      if (a >= 0x5000 && a < 0x6000 && (ca & 0x10) && (this.fkregs || !this.wcfg)) {
        switch (a & 3) {
          case 0: this.pmode = v & 7; this.outerchr = bit(v, 4); this.selram = bit(v, 5); this.mmc3chr = bit(v, 6) ^ 1; this.pbase = (this.pbase & ~0x180) | (bit(v, 7) << 8) | (bit(v, 3) << 7); break;
          case 1: this.pbase = (this.pbase & ~0x7F) | (v & 0x7F); break;
          case 2: this.pbase = (this.pbase & ~0x200) | (bit(v, 6) << 9); this.cbase = v; this.cnreg = 0; break;
          case 3: this.ext = bit(v, 1); this.cnrom = bit(v, 6) | bit(v, 2); break;
        }
      }
      const w6 = a >= 0x6000, w45 = a >= 0x4020 && a < 0x6000;
      if (this.ramSel(a) && (w6 ? (this.wcfg || !this.wwp) : !((a & 0x1000) && this.fkregs))) this.wram[this.ramDir(a)] = v;
      this.upd(); return;
    }
    if (this.cnrom && (!(ca & 0x6000) || (ca & 0x4000))) this.cnreg = v & 3;
    switch (((ca >> 12) & 6) | (ca & 1)) {
      case 0: this.ip = bit(v, 6); this.ic = bit(v, 7); this.cur = v & 15; break;
      case 1: { const r = this.ext ? this.cur : this.cur & 7; if (r < 12) this.R[r] = v; break; }
      case 2: this.mirr = v & 3; break;
      case 3: this.wbank = (v & 0x20) ? v & 3 : 0; this.ramchr = bit(v, 5) & bit(v, 2); this.allowss = bit(v, 5) & bit(v, 3); this.wcfg = bit(v, 5); this.fkregs = bit(v, 6); this.wwp = bit(v, 6); this.wen = bit(v, 7); break;
      case 4: this.irq.latch = v; break;
      case 5: this.irq.cnt = 0; this.irq.rel = true; break;
      case 6: this.irq.en = false; this.setIrq(false); break;
      case 7: this.irq.en = true; break;
    }
    this.upd();
  }
  ramSel(a) { const w6 = a >= 0x6000 && a < 0x8000, w45 = a >= 0x4020 && a < 0x6000; return (w6 && (this.wcfg || this.wen)) || (w45 && this.wcfg); }
  ramDir(a) { const w6 = a >= 0x6000; const rb = w6 ? (this.wcfg ? this.wbank : 0) : ((this.wbank + 1) & 3); return (rb << 13) | (a & 0x1FFF); }
  read(a) {
    if (a >= 0x4020 && a < 0x8000) return this.ramSel(a) ? this.wram[this.ramDir(a)] : a >> 8;
    return super.read(a);
  }
  upd() {
    const R = this.R, pB = this.pbase << 1, pim = 0x3F >> this.pmode, pout = pB & ~pim;
    const L = r => this.ext ? (r | pB) : ((r & pim) | pout);
    const L0 = L(R[6]), L1 = L(R[7]), L2 = this.ext ? (R[8] | pB) : ((0xFE & pim) | pout), L3 = this.ext ? (R[9] | pB) : ((0xFF & pim) | pout);
    const b4 = (this.pbase & 0x3FE) << 1;
    let pc;
    if (this.pmode === 3) pc = [pB, pB | 1, pB, pB | 1];
    else if (this.pmode === 4) pc = [b4, b4 | 1, b4 | 2, b4 | 3];
    else pc = [this.ip ? L2 : L0, L1, this.ip ? L0 : L2, L3];
    if (this.pmode <= 4) this.ps = pc.map(x => x & 0x3F);
    for (let w = 0; w < 4; w++) this.prg8(w, this.ps[w]);
    // CHR
    const cB = this.cbase << 3, cim = this.outerchr ? 0x7F : 0xFF, cnin = this.cnrom ? (this.outerchr ? 1 : 3) : 0;
    const hayRam = this.c.chrRam || !!(this.c.cfg & 2);
    this.page = this.page || new Int32Array(8); this.usaRam = this.usaRam || new Uint8Array(8);
    for (let s = 0; s < 8; s++) {
      const cL = s ^ (this.ic ? 4 : 0);
      const cr = this.ext ? [R[0], R[10], R[1], R[11], R[2], R[3], R[4], R[5]][cL] : [R[0] & 0xFE, R[0] | 1, R[1] & 0xFE, R[1] | 1, R[2], R[3], R[4], R[5]][cL];
      let cp;
      if (!this.mmc3chr) cp = (((this.cnreg & cnin) | this.cbase) << 3) | s;
      else if (this.ext) cp = cr | cB;
      else cp = (cr & cim) | (cB & ~cim);
      this.page[s] = cp;
      this.usaRam[s] = (this.c.chrRam || (hayRam && (this.selram || (this.wcfg && this.ramchr && cp <= 7)))) ? 1 : 0;
      if (!this.usaRam[s]) this.chr1(s, cp);
    }
    const mm = this.mirr & (this.allowss ? 3 : 1);
    this.mirror(mm & 2 ? (mm & 1 ? '1' : '0') : (mm & 1 ? 'h' : 'v'));
  }
  chrRead(a) { const s = a >> 10; if (this.usaRam[s]) return this.cram[((this.page[s] & 0xFF) << 10) | (a & 0x3FF)]; return this.chr[this.chrOff[s] | (a & 0x3FF)]; }
  chrWrite(a, v) { const s = a >> 10; if (this.usaRam[s]) this.cram[((this.page[s] & 0xFF) << 10) | (a & 0x3FF)] = v; }
  a12(a) { this.irq.a12(a); }
  cpuClock() { this.irq.clock(); }
}

// =========================================================================================== 112 193 156 180 155
class Varios extends Base {
  constructor(c, id) { super(c, id); this.sel = 0; this.R = new Uint8Array(8); this.outer = 0; this.mh = id === 112 ? 0 : this.hv; this.hiB = new Uint8Array(8); this.p = 0; this.m156 = 2; if (id === 193) this.wramOn = false; this.upd(); }
  write(a, v) {
    const id = this.id;
    if (id === 193 && a >= 0x6000 && a < 0x8000) { const k = a & 3; if (k < 3) this.R[k] = v >> 1; else this.p = v & 0x3F; this.upd(); return; }
    super.write(a, v);
  }
  writeReg(a, v) {
    const id = this.id;
    if (id === 112) { if (a & 1) return; switch ((a >> 13) & 3) { case 0: this.sel = v & 7; break; case 1: this.R[this.sel] = v; break; case 2: this.outer = v; break; case 3: this.mh = v & 1; break; } }
    else if (id === 156) { if ((a & 0x7FE0) !== 0x4000) return; const k = a & 0x1F; if (k < 4) this.R[k] = v; else if (k < 8) this.hiB[k - 4] = v & 1; else if (k < 12) this.R[k - 4] = v; else if (k < 16) this.hiB[k - 8] = v & 1; else if (k === 0x10) this.p = v & 0x1F; else if (k === 0x14) this.m156 = v & 1; }
    else if (id === 180) this.p = v & 7;
    this.upd();
  }
  upd() {
    const id = this.id, R = this.R;
    if (id === 112) {
      this.prg8(0, R[0] & 0x3F); this.prg8(1, R[1] & 0x3F); this.prg8(2, 0x3E); this.prg8(3, 0x3F);
      [R[2], (R[2] + 1) & 0xFF, R[3], (R[3] + 1) & 0xFF].forEach((b, s) => this.c1(s, b));
      for (let s = 4; s < 8; s++) this.c1(s, (bit(this.outer, s) << 8) | R[s]);
      this.setMir(this.mh);
    } else if (id === 193) {
      this.prg8(0, this.p); this.prg8(1, 0x3D); this.prg8(2, 0x3E); this.prg8(3, 0x3F);
      const b = [R[0], (R[0] + 1) & 0x7F, R[1], R[2]];
      for (let s = 0; s < 8; s++) this.c1(s, (b[s >> 1] << 1) | (s & 1));
    } else if (id === 156) {
      this.prg16(0, this.p); this.prg16(1, 0x1F);
      for (let s = 0; s < 8; s++) this.c1(s, (this.hiB[s] << 8) | R[s]);
      this.setMir(this.m156 === 2 ? 2 : this.m156);
    } else if (id === 180) { this.prg16(0, 0); this.prg16(1, this.p); }
  }
}

const F2 = {};
for (const n of [21, 22, 23, 25, 27, 183, 252]) F2[n] = c => new VRC24(c, n);
for (const n of [75, 151]) F2[n] = c => new VRC1(c, n);
for (const n of [40, 42, 50, 56, 73, 106, 142]) F2[n] = c => new IrqCpu(c, n);
F2[32] = c => new G101(c, 32); F2[65] = c => new H3001(c, 65); F2[18] = c => new SS88006(c, 18);
for (const n of [33, 48]) F2[n] = c => new Taito33(c, n);
for (const n of [80, 207]) F2[n] = c => new X1005(c, n);
F2[82] = c => new X1017(c, 82);
for (const n of [184, 89, 93, 67, 68]) F2[n] = c => new Sunsoft(c, n);
for (const n of [76, 88, 95, 154, 206]) F2[n] = c => new N108(c, n);
F2[210] = c => new N210(c, 210);
for (const n of [64, 158]) F2[n] = c => new Rambo1(c, n);
for (const n of [16, 153, 157, 159]) F2[n] = c => new BandaiFCG(c, n);
for (const n of [12, 37, 44, 45, 47, 49, 52, 74, 114, 115, 121, 134, 165, 182, 187, 189, 191, 192, 194, 195, 196, 197, 198, 199, 205, 208, 215, 219, 238, 245, 248, 249, 250])
  F2[n] = c => new MMC3X(c, n);
F2[176] = c => new FK23C(c, 176);
for (const n of [112, 193, 156, 180]) F2[n] = c => new Varios(c, n);

const N2 = {
  12: 'MMC3 (12)', 16: 'Bandai FCG + EEPROM', 18: 'Jaleco SS88006', 21: 'Konami VRC4a/c', 22: 'Konami VRC2a', 23: 'Konami VRC2b/VRC4e',
  25: 'Konami VRC4b/d', 27: 'VRC4 pirata', 32: 'Irem G-101', 33: 'Taito TC0190', 37: 'MMC3 multicart (37)', 40: 'NTDEC 2722', 42: 'mapper 42',
  44: 'MMC3 multicart (44)', 45: 'MMC3 multicart (45)', 47: 'MMC3 multicart (47)', 48: 'Taito TC0690', 49: 'MMC3 multicart (49)',
  50: 'N-32 (SMB2j)', 52: 'MMC3 multicart (52)', 56: 'Kaiser 202', 64: 'Tengen RAMBO-1', 65: 'Irem H3001', 67: 'Sunsoft-3', 68: 'Sunsoft-4',
  73: 'Konami VRC3', 74: 'Waixing (74)', 75: 'Konami VRC1', 76: 'Namcot 3446', 80: 'Taito X1-005', 82: 'Taito X1-017', 88: 'Namcot 3443',
  89: 'Sunsoft-2 (89)', 93: 'Sunsoft-2 (93)', 95: 'Namcot 3425', 106: 'SMB3 pirata', 112: 'NTDEC 112', 114: 'MMC3 (114)', 115: 'Kasheng SFC-02B',
  121: 'Kay (121)', 134: 'MMC3 multicart (134)', 142: 'Kaiser KS7032', 151: 'VRC1 (Vs.)', 153: 'Bandai LZ93D50 + SRAM', 154: 'Namcot 3453',
  155: 'MMC1A', 156: 'Daou 156', 157: 'Bandai Datach', 158: 'Tengen 800037', 159: 'Bandai LZ93D50 + 24C01', 165: 'MMC3 + SH2 (165)',
  176: 'FK23C', 180: 'UxROM (180)', 182: 'MMC3 (182)', 183: 'VRC4 pirata (183)', 184: 'Sunsoft-1', 187: 'MMC3 (187)', 189: 'TXC (189)',
  191: 'Waixing (191)', 192: 'Waixing (192)', 193: 'NTDEC TC-112', 194: 'Waixing (194)', 195: 'Waixing (195)', 196: 'MMC3 (196)',
  197: 'MMC3 (197)', 198: 'Waixing (198)', 199: 'Waixing (199)', 205: 'MMC3 multicart (205)', 206: 'Namco 108', 207: 'Taito X1-005 (207)',
  210: 'Namco 175/340', 208: 'Gouder 37017 (Street Fighter IV)', 215: 'UNL-8237', 219: 'A9461 (219)', 238: 'MMC3 (238)', 245: 'Waixing (245)', 248: 'MMC3 (248)', 249: 'MMC3 (249)',
  250: 'MMC3 (250)', 252: 'Waixing VRC4 (252)',
};

module.exports = { F2, N2 };
