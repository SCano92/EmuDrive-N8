// EmuDrive N8 — mappers (lo que en el cartucho hace el RBF de la FPGA). GPL-3.0-or-later.
//
// Todos leen la PRG y la CHR que el OS copió en la SRAM del cartucho (desde 0) y usan la PRG-RAM del cartucho
// (página 0 en adelante) para la RAM de $6000: es la que el OS carga y guarda como partida.
'use strict';

class Mapper {
  // c: { prg, chr, wram, ciram, prgSize, chrSize, chrRam, cfg, irq(nivel), cycles() }
  constructor(c) {
    this.c = c;
    this.prg = c.prg; this.chr = c.chr; this.wram = c.wram; this.ciram = c.ciram;
    this.prgN = Math.max(1, c.prgSize >> 13);                 // bancos de 8 KiB
    this.chrN = Math.max(1, c.chrSize >> 10);                 // bancos de 1 KiB
    this.prgOff = new Int32Array(4); this.chrOff = new Int32Array(8); this.ntOff = new Int32Array(4);
    this.wramOn = true; this.wramWr = true; this.wramOff = 0;
    this.prg32(0); this.chr8(0);
    if (c.cfg & 8) this.mirror('4'); else this.mirror((c.cfg & 1) ? 'v' : 'h');
    this.irqOn = false;
  }
  // ---- bancos
  prg8(slot, b) { b %= this.prgN; if (b < 0) b += this.prgN; this.prgOff[slot] = b << 13; }
  prg16(slot2, b) { this.prg8(slot2 * 2, b * 2); this.prg8(slot2 * 2 + 1, b * 2 + 1); }
  prg32(b) { for (let i = 0; i < 4; i++) this.prg8(i, b * 4 + i); }
  chr1(slot, b) { b %= this.chrN; if (b < 0) b += this.chrN; this.chrOff[slot] = b << 10; }
  chr2(slot2, b) { this.chr1(slot2 * 2, b * 2); this.chr1(slot2 * 2 + 1, b * 2 + 1); }
  chr4(slot4, b) { for (let i = 0; i < 4; i++) this.chr1(slot4 * 4 + i, b * 4 + i); }
  chr8(b) { for (let i = 0; i < 8; i++) this.chr1(i, b * 8 + i); }
  mirror(m) {
    const o = this.ntOff;
    switch (m) {
      case 'v': o[0] = 0; o[1] = 0x400; o[2] = 0; o[3] = 0x400; break;
      case 'h': o[0] = 0; o[1] = 0; o[2] = 0x400; o[3] = 0x400; break;
      case '0': o[0] = o[1] = o[2] = o[3] = 0; break;
      case '1': o[0] = o[1] = o[2] = o[3] = 0x400; break;
      case '4': o[0] = 0; o[1] = 0x400; o[2] = 0x800; o[3] = 0xC00; break;
    }
  }
  setIrq(on) { if (on !== this.irqOn) { this.irqOn = on; this.c.irq(on); } }
  // ---- CPU
  read(a) {
    if (a >= 0x8000) return this.prg[this.prgOff[(a >> 13) & 3] | (a & 0x1FFF)];
    if (a >= 0x6000) return this.wramOn ? this.wram[(this.wramOff + (a & 0x1FFF)) & 0x1FFFF] : (a >> 8);
    return this.readLow(a);
  }
  readLow(a) { return a >> 8; }
  write(a, v) {
    if (a >= 0x8000) { this.writeReg(a, v); return; }
    if (a >= 0x6000) { if (this.wramOn && this.wramWr) this.wram[(this.wramOff + (a & 0x1FFF)) & 0x1FFFF] = v; this.writeWram(a, v); return; }
    this.writeLow(a, v);
  }
  writeReg(a, v) {}
  writeWram(a, v) {}
  writeLow(a, v) {}
  // ---- PPU
  chrRead(a) { return this.chr[this.chrOff[a >> 10] | (a & 0x3FF)]; }
  chrWrite(a, v) { if (this.c.chrRam) this.chr[this.chrOff[a >> 10] | (a & 0x3FF)] = v; }
  ntRead(a) { return this.ciram[this.ntOff[(a >> 10) & 3] | (a & 0x3FF)]; }
  ntWrite(a, v) { this.ciram[this.ntOff[(a >> 10) & 3] | (a & 0x3FF)] = v; }
  a12(a) {}
  // ---- reloj
  cpuClock() {}            // un ciclo de CPU (solo si needsClock)
  audio() { return 0; }    // salida del sonido de expansión (misma escala que la APU)
}

// ------------------------------------------------------------------------------------------- 0 NROM
class NROM extends Mapper {
  constructor(c) { super(c); this.prg16(0, 0); this.prg16(1, this.prgN > 2 ? 1 : 0); }
}

// ------------------------------------------------------------------------------------------- 1 MMC1
class MMC1 extends Mapper {
  constructor(c) {
    super(c); this.sh = 0x10; this.ctl = 0x0C; this.c0 = 0; this.c1 = 0; this.pr = 0; this.last = -10;
    this.upd();
  }
  writeReg(a, v) {
    const cy = this.c.cycles();
    if (cy - this.last < 2) { this.last = cy; return; }      // escrituras en ciclos seguidos (RMW): solo la primera
    this.last = cy;
    if (v & 0x80) { this.sh = 0x10; this.ctl |= 0x0C; this.upd(); return; }
    const done = this.sh & 1; this.sh = (this.sh >> 1) | ((v & 1) << 4);
    if (!done) return;
    const r = this.sh; this.sh = 0x10; this.ultReg = (a >> 13) & 3;
    switch ((a >> 13) & 3) { case 0: this.ctl = r; break; case 1: this.c0 = r; break; case 2: this.c1 = r; break; case 3: this.pr = r; break; }
    this.upd();
  }
  upd() {
    this.mirror(['0', '1', 'v', 'h'][this.ctl & 3]);
    const big = this.c.chrRam && this.prgN > 32;                                // SUROM: 512 KiB, el bit 4 de la CHR elige la mitad
    const hi = big ? (this.c0 & 0x10) : 0, p = (this.pr & 0x0F) | hi, n16 = this.prgN >> 1;
    switch ((this.ctl >> 2) & 3) {
      case 0: case 1: this.prg16(0, (p & ~1)); this.prg16(1, (p & ~1) + 1); break;
      case 2: this.prg16(0, hi); this.prg16(1, p); break;
      case 3: this.prg16(0, p); this.prg16(1, big ? (hi | 0x0F) : Math.min(n16, 16) - 1); break;
    }
    if (this.ctl & 0x10) { this.chr4(0, this.c0); this.chr4(1, this.c1); }
    else { this.chr4(0, this.c0 & ~1); this.chr4(1, (this.c0 & ~1) + 1); }
    // SXROM/SOROM: bits 2-3 de la CHR eligen el banco de 8 KiB de la PRG-RAM (con CHR-RAM)
    this.wramOff = this.c.chrRam ? ((this.c0 >> 2) & 3) << 13 : 0;
    // el bit 4 de la PRG (apagar la RAM en el MMC1B) no se respeta: los juegos del MMC1A no lo esperan
  }
}

// ------------------------------------------------------------------------------------------- 2 UxROM, 71 Camerica
class UxROM extends Mapper {
  constructor(c) { super(c); this.prg16(0, 0); this.prg16(1, -1); }
  writeReg(a, v) { this.prg16(0, v); }
}
class Camerica extends UxROM {
  writeReg(a, v) {
    if (a >= 0xC000) this.prg16(0, v);
    else if ((a & 0xF000) === 0x9000) this.mirror((v & 0x10) ? '1' : '0');   // Fire Hawk
  }
}
// ------------------------------------------------------------------------------------------- 3 CNROM
class CNROM extends NROM { writeReg(a, v) { this.chr8(v); } }
// ------------------------------------------------------------------------------------------- 7 AxROM
class AxROM extends Mapper {
  constructor(c) { super(c); this.mirror('0'); }
  writeReg(a, v) { this.prg32(v & 0x0F); this.mirror((v & 0x10) ? '1' : '0'); }
}
// ------------------------------------------------------------------------------------------- 11 Color Dreams, 66 GxROM
class ColorDreams extends Mapper { writeReg(a, v) { this.prg32(v & 3); this.chr8(v >> 4); } }
class GxROM extends Mapper { writeReg(a, v) { this.prg32((v >> 4) & 3); this.chr8(v & 3); } }
// ------------------------------------------------------------------------------------------- 34 BNROM / NINA-001
class M34 extends Mapper {
  constructor(c) { super(c); this.nina = !c.chrRam && c.chrSize > 0x2000; }
  writeReg(a, v) { if (!this.nina) this.prg32(v); }
  writeWram(a, v) {
    if (!this.nina) return;
    if (a === 0x7FFD) this.prg32(v & 1); else if (a === 0x7FFE) this.chr4(0, v & 15); else if (a === 0x7FFF) this.chr4(1, v & 15);
  }
}
// ------------------------------------------------------------------------------------------- 31 (NSF)
class M31 extends Mapper {
  constructor(c) { super(c); this.r = new Uint8Array(8); this.r[7] = 0xFF; this.r[3] = 0xFF; this.n4 = Math.max(1, c.prgSize >> 12); this.upd4(); }
  upd4() { this.o4 = Array.from(this.r, b => (b % this.n4) << 12); }
  read(a) {
    if (a >= 0x8000) return this.prg[this.o4[(a >> 12) & 7] | (a & 0xFFF)];
    return super.read(a);
  }
  writeLow(a, v) { if (a >= 0x5000) { this.r[a & 7] = v; this.o4[a & 7] = (v % this.n4) << 12; } }
}

// ------------------------------------------------------------------------------------------- 4 MMC3
class MMC3 extends Mapper {
  constructor(c) {
    super(c); this.sel = 0; this.R = new Uint8Array(8); this.R[6] = 0; this.R[7] = 1;
    this.R[0] = 0; this.R[1] = 2; this.R[2] = 4; this.R[3] = 5; this.R[4] = 6; this.R[5] = 7;
    this.latch = 0; this.cnt = 0; this.reload = false; this.en = false; this.lowSince = 0; this.a12v = 0;
    this.four = !!(c.cfg & 8);
    this.upd();
  }
  writeReg(a, v) {
    switch (a & 0xE001) {
      case 0x8000:
        this.sel = v; this.upd();
        if (this.protA001 && (v & 0x20)) { this.protA001 = false; this.wramOn = this.wramWr = true; }   // MMC6
        break;
      case 0x8001: this.R[this.sel & 7] = v; this.upd(); break;
      case 0xA000: if (!this.four) this.mirror((v & 1) ? 'h' : 'v'); break;
      case 0xA001: if (this.protA001 !== false) { this.wramOn = !!(v & 0x80); this.wramWr = !(v & 0x40); } break;
      case 0xC000: this.latch = v; break;
      case 0xC001: this.cnt = 0; this.reload = true; this.acCnt = 0; break;
      case 0xE000: this.en = false; this.setIrq(false); break;
      case 0xE001: this.en = true; break;
    }
  }
  upd() {
    const R = this.R;
    if (this.sel & 0x40) { this.prg8(0, -2); this.prg8(2, R[6]); } else { this.prg8(0, R[6]); this.prg8(2, -2); }
    this.prg8(1, R[7]); this.prg8(3, -1);
    const x = (this.sel & 0x80) ? 4 : 0;
    this.chr1(0 ^ x, R[0] & 0xFE); this.chr1(1 ^ x, R[0] | 1); this.chr1(2 ^ x, R[1] & 0xFE); this.chr1(3 ^ x, R[1] | 1);
    this.chr1(4 ^ x, R[2]); this.chr1(5 ^ x, R[3]); this.chr1(6 ^ x, R[4]); this.chr1(7 ^ x, R[5]);
  }
  a12(a) {
    const hi = (a & 0x1000) !== 0, now = this.c.ppuTime();
    if (this.mcacc) {
      // MC-ACC (mapper 4, submapper 3; OpenFirmware 1.2.0): una de cada 8 bajadas de A12, la primera tras $C001
      if (hi) this.a12v = 1;
      else if (this.a12v) { this.a12v = 0; if (!this.acCnt) this.clock(); this.acCnt = (this.acCnt + 1) & 7; }
      return;
    }
    if (hi) {
      if (!this.a12v && now - this.lowSince >= 9) this.clock();
      this.a12v = 1;
    } else if (this.a12v) { this.a12v = 0; this.lowSince = now; }
  }
  clock() {
    if (this.cnt === 0 || this.reload) { this.cnt = this.latch; this.reload = false; } else this.cnt--;
    if (this.cnt === 0 && this.en) this.setIrq(true);
  }
}

// ------------------------------------------------------------------------------------------- 9 MMC2, 10 MMC4
class MMC2 extends Mapper {
  constructor(c, mmc4) {
    super(c); this.mmc4 = mmc4; this.b = [0, 0, 0, 0]; this.l0 = 0xFE; this.l1 = 0xFE;
    if (mmc4) { this.prg16(0, 0); this.prg16(1, -1); } else { this.prg8(0, 0); this.prg8(1, -3); this.prg8(2, -2); this.prg8(3, -1); }
    this.upd();
  }
  writeReg(a, v) {
    switch (a & 0xF000) {
      case 0xA000: if (this.mmc4) this.prg16(0, v & 15); else this.prg8(0, v & 15); break;
      case 0xB000: this.b[0] = v & 31; this.upd(); break;
      case 0xC000: this.b[1] = v & 31; this.upd(); break;
      case 0xD000: this.b[2] = v & 31; this.upd(); break;
      case 0xE000: this.b[3] = v & 31; this.upd(); break;
      case 0xF000: this.mirror((v & 1) ? 'h' : 'v'); break;
    }
  }
  upd() { this.chr4(0, this.l0 === 0xFD ? this.b[0] : this.b[1]); this.chr4(1, this.l1 === 0xFD ? this.b[2] : this.b[3]); }
  chrRead(a) {
    const v = this.chr[this.chrOff[a >> 10] | (a & 0x3FF)];
    if (this.mmc4 ? (a & 0x1FF8) === 0x0FD8 : a === 0x0FD8) { this.l0 = 0xFD; this.upd(); }
    else if (this.mmc4 ? (a & 0x1FF8) === 0x0FE8 : a === 0x0FE8) { this.l0 = 0xFE; this.upd(); }
    else if ((a & 0x1FF8) === 0x1FD8) { this.l1 = 0xFD; this.upd(); }
    else if ((a & 0x1FF8) === 0x1FE8) { this.l1 = 0xFE; this.upd(); }
    return v;
  }
}

// ------------------------------------------------------------------------------------------- 69 FME-7 + Sunsoft 5B
class FME7 extends Mapper {
  constructor(c) {
    super(c); this.cmd = 0; this.r8 = 0; this.cnt = 0xFFFF; this.irqEn = false; this.cntEn = false; this.needsClock = true;
    this.prg8(3, -1); this.wramOn = false;
    this.aAddr = 0; this.ay = new Uint8Array(16); this.tc = [0, 0, 0]; this.tq = [0, 0, 0];
  }
  read(a) {
    if (a >= 0x6000 && a < 0x8000) {
      if (this.r8 & 0x40) return (this.r8 & 0x80) ? this.wram[((this.r8 & 3) << 13) | (a & 0x1FFF)] : (a >> 8);
      return this.prg[(((this.r8 & 0x3F) % this.prgN) << 13) | (a & 0x1FFF)];
    }
    return super.read(a);
  }
  write(a, v) {
    if (a >= 0x6000 && a < 0x8000) { if ((this.r8 & 0xC0) === 0xC0) this.wram[((this.r8 & 3) << 13) | (a & 0x1FFF)] = v; return; }
    super.write(a, v);
  }
  writeReg(a, v) {
    switch (a & 0xE000) {
      case 0x8000: this.cmd = v & 15; break;
      case 0xA000: {
        const c = this.cmd;
        if (c < 8) this.chr1(c, v);
        else if (c === 8) this.r8 = v;
        else if (c < 12) this.prg8(c - 9, v & 0x3F);
        else if (c === 12) this.mirror(['v', 'h', '0', '1'][v & 3]);
        else if (c === 13) { this.irqEn = !!(v & 1); this.cntEn = !!(v & 0x80); this.setIrq(false); }
        else if (c === 14) this.cnt = (this.cnt & 0xFF00) | v;
        else this.cnt = (this.cnt & 0xFF) | (v << 8);
        break;
      }
      case 0xC000: this.aAddr = v & 15; break;
      case 0xE000: this.ay[this.aAddr] = v; break;
    }
  }
  cpuClock() {
    if (this.cntEn) { this.cnt = (this.cnt - 1) & 0xFFFF; if (this.cnt === 0xFFFF && this.irqEn) this.setIrq(true); }
    // tonos del 5B: el AY divide el reloj (CPU/2) entre 16
    for (let k = 0; k < 3; k++) {
      const per = (this.ay[k * 2] | ((this.ay[k * 2 + 1] & 15) << 8)) || 1;
      if (++this.tc[k] >= per * 16) { this.tc[k] = 0; this.tq[k] ^= 1; }
    }
  }
  audio() {
    let s = 0;
    for (let k = 0; k < 3; k++) {
      if (this.ay[7] & (1 << k)) continue;                     // tono apagado
      const vol = this.ay[8 + k] & 15;
      if (this.tq[k]) s += AY_VOL[vol];
    }
    return s;
  }
}
const AY_VOL = new Float32Array(16);
for (let i = 1; i < 16; i++) AY_VOL[i] = 0.12 * Math.pow(10, -(15 - i) * 3 / 20);

// ------------------------------------------------------------------------------------------- 24/26 VRC6
class VRC6 extends Mapper {
  constructor(c, swap) {
    super(c); this.swap = swap; this.needsClock = true;
    this.prg16(0, 0); this.prg8(2, 0); this.prg8(3, -1); this.chrB = new Uint8Array(8);
    this.latch = 0; this.ctl = 0; this.cnt = 0; this.pre = 341;
    this.pv = [0, 0]; this.pd = [0, 0]; this.pm = [0, 0]; this.pp = [0, 0]; this.pe = [0, 0]; this.pt = [0, 0]; this.ps = [0, 0];
    this.sr = 0; this.sp = 0; this.se = 0; this.st = 0; this.sacc = 0; this.sstep = 0; this.halt = false;
  }
  writeReg(a, v) {
    if (this.swap) a = (a & 0xFFFC) | ((a & 1) << 1) | ((a & 2) >> 1);
    const r = a & 0xF003;
    switch (r & 0xF000) {
      case 0x8000: this.prg16(0, v & 15); return;
      case 0xC000: this.prg8(2, v & 31); return;
      case 0xD000: this.chr1(r & 3, v); return;
      case 0xE000: this.chr1(4 + (r & 3), v); return;
      case 0x9000: case 0xA000: {
        if (r === 0x9003) { this.halt = !!(v & 1); return; }
        const k = (r >> 12) - 9, s = r & 3;
        if (s === 0) { this.pv[k] = v & 15; this.pd[k] = (v >> 4) & 7; this.pm[k] = v >> 7; }
        else if (s === 1) this.pp[k] = (this.pp[k] & 0xF00) | v;
        else { this.pp[k] = (this.pp[k] & 0xFF) | ((v & 15) << 8); this.pe[k] = v >> 7; if (!this.pe[k]) this.ps[k] = 15; }
        return;
      }
      case 0xB000:
        if (r === 0xB000) this.sr = v & 0x3F;
        else if (r === 0xB001) this.sp = (this.sp & 0xF00) | v;
        else if (r === 0xB002) { this.sp = (this.sp & 0xFF) | ((v & 15) << 8); this.se = v >> 7; if (!this.se) { this.sacc = 0; this.sstep = 0; } }
        else { this.mirror(['v', 'h', '0', '1'][(v >> 2) & 3]); this.wramOn = !!(v & 0x80); }
        return;
      case 0xF000:
        if (r === 0xF000) this.latch = v;
        else if (r === 0xF001) { this.ctl = v & 7; if (v & 2) { this.cnt = this.latch; this.pre = 341; } this.setIrq(false); }
        else if (r === 0xF002) { this.ctl = (this.ctl & ~2) | ((this.ctl & 1) << 1); this.setIrq(false); }
        return;
    }
  }
  irqStep() { if (this.cnt === 0xFF) { this.cnt = this.latch; this.setIrq(true); } else this.cnt++; }
  cpuClock() {
    if (this.ctl & 2) {
      if (this.ctl & 4) this.irqStep();
      else { this.pre -= 3; if (this.pre <= 0) { this.pre += 341; this.irqStep(); } }
    }
    if (this.halt) return;
    for (let k = 0; k < 2; k++) {
      if (!this.pe[k]) continue;
      if (this.pt[k] === 0) { this.pt[k] = this.pp[k]; this.ps[k] = (this.ps[k] - 1) & 15; } else this.pt[k]--;
    }
    if (this.se) {
      if (this.st === 0) {
        this.st = this.sp;
        if (++this.sstep >= 14) { this.sstep = 0; this.sacc = 0; } else if (!(this.sstep & 1)) this.sacc = (this.sacc + this.sr) & 0xFF;
      } else this.st--;
    }
  }
  audio() {
    let s = 0;
    for (let k = 0; k < 2; k++) if (this.pe[k] && (this.pm[k] || this.ps[k] <= this.pd[k])) s += this.pv[k];
    if (this.se) s += this.sacc >> 3;
    return s * 0.0056;
  }
}

// ------------------------------------------------------------------------------------------- 19 Namco 163
class N163 extends Mapper {
  constructor(c) {
    super(c); this.needsClock = true;
    this.prg8(3, -1); this.chrR = new Uint8Array(12); this.cnt = 0; this.irqEnable = false;
    this.snd = new Uint8Array(128); this.sAddr = 0; this.sInc = false; this.sOff = false; this.lowRam = 0; this.hiRam = 0;
    this.div = 0; this.ch = 7; this.out = new Float32Array(8);
    this.mirrorN();
  }
  readLow(a) {
    if (a >= 0x4800 && a < 0x5000) { const v = this.snd[this.sAddr]; if (this.sInc) this.sAddr = (this.sAddr + 1) & 0x7F; return v; }
    if (a >= 0x5000 && a < 0x5800) { return this.cnt & 0xFF; }
    if (a >= 0x5800 && a < 0x6000) { return ((this.cnt >> 8) & 0x7F) | (this.irqEnable ? 0x80 : 0); }
    return a >> 8;
  }
  writeLow(a, v) {
    if (a >= 0x4800 && a < 0x5000) { this.snd[this.sAddr] = v; if (this.sInc) this.sAddr = (this.sAddr + 1) & 0x7F; }
    else if (a >= 0x5000 && a < 0x5800) { this.cnt = (this.cnt & 0x7F00) | v; this.setIrq(false); }
    else if (a >= 0x5800 && a < 0x6000) { this.cnt = (this.cnt & 0xFF) | ((v & 0x7F) << 8); this.irqEnable = !!(v & 0x80); this.setIrq(false); }
  }
  writeReg(a, v) {
    const r = (a >> 11) & 0x0F;          // $8000, $8800 ... $F800
    if (r < 8) { this.chrR[r] = v; return; }
    if (r < 12) { this.chrR[r] = v; this.mirrorN(); return; }
    if (r === 12) { this.prg8(0, v & 0x3F); this.sOff = !!(v & 0x40); return; }
    if (r === 13) { this.prg8(1, v & 0x3F); this.lowRam = v & 0x40; this.hiRam = v & 0x80; return; }
    if (r === 14) { this.prg8(2, v & 0x3F); return; }
    this.sAddr = v & 0x7F; this.sInc = !!(v & 0x80);
  }
  mirrorN() {}
  // CHR: $E0-$FF en un banco de patrones = la CIRAM (si su mitad no lo desactiva)
  chrRead(a) {
    const s = a >> 10, b = this.chrR[s];
    if (b >= 0xE0 && !(s < 4 ? this.lowRam : this.hiRam)) return this.ciram[((b & 1) << 10) | (a & 0x3FF)];
    return this.chr[((b % this.chrN) << 10) | (a & 0x3FF)];
  }
  chrWrite(a, v) {
    const s = a >> 10, b = this.chrR[s];
    if (b >= 0xE0 && !(s < 4 ? this.lowRam : this.hiRam)) this.ciram[((b & 1) << 10) | (a & 0x3FF)] = v;
    else if (this.c.chrRam) this.chr[((b % this.chrN) << 10) | (a & 0x3FF)] = v;
  }
  ntRead(a) {
    const b = this.chrR[8 + ((a >> 10) & 3)];
    if (b >= 0xE0) return this.ciram[((b & 1) << 10) | (a & 0x3FF)];
    return this.chr[((b % this.chrN) << 10) | (a & 0x3FF)];
  }
  ntWrite(a, v) {
    const b = this.chrR[8 + ((a >> 10) & 3)];
    if (b >= 0xE0) this.ciram[((b & 1) << 10) | (a & 0x3FF)] = v;
  }
  cpuClock() {
    if (this.irqEnable && this.cnt < 0x7FFF) { if (++this.cnt === 0x7FFF) this.setIrq(true); }
    if (this.sOff) return;
    if (++this.div < 15) return;
    this.div = 0;
    const n = ((this.snd[0x7F] >> 4) & 7) + 1, k = this.ch, r = 0x40 + k * 8, S = this.snd;
    const freq = S[r] | (S[r + 2] << 8) | ((S[r + 4] & 3) << 16);
    let ph = S[r + 1] | (S[r + 3] << 8) | (S[r + 5] << 16);
    const len = (256 - (S[r + 4] & 0xFC)) << 16;
    ph = (ph + freq) % len;
    S[r + 1] = ph & 0xFF; S[r + 3] = (ph >> 8) & 0xFF; S[r + 5] = (ph >> 16) & 0xFF;
    const idx = ((ph >> 16) + S[r + 6]) & 0xFF, smp = (S[idx >> 1] >> ((idx & 1) * 4)) & 15;
    this.out[k] = (smp - 8) * (S[r + 7] & 15);
    this.ch = k <= 8 - n ? 7 : k - 1;
    for (let i = 0; i < 8 - n; i++) this.out[i] = 0;
    this.nAct = n;
  }
  audio() {
    let s = 0;
    for (let i = 0; i < 8; i++) s += this.out[i];
    return s / (this.nAct || 1) * 0.0045;
  }
}

// ------------------------------------------------------------------------------------------- 118 TxSROM, 119 TQROM
// MMC3 con el bit 7 de los bancos de CHR eligiendo la página de la CIRAM de cada nametable (118),
// o con el bit 6 eligiendo 8 KiB de CHR-RAM en vez de la CHR-ROM (119).
class TxSROM extends MMC3 {
  writeReg(a, v) { if ((a & 0xE001) === 0xA000) return; super.writeReg(a, v); }
  upd() {
    super.upd();
    const R = this.R, o = this.ntOff;
    if (!(this.sel & 0x80)) { o[0] = o[1] = (R[0] & 0x80) ? 0x400 : 0; o[2] = o[3] = (R[1] & 0x80) ? 0x400 : 0; }
    else for (let i = 0; i < 4; i++) o[i] = (R[2 + i] & 0x80) ? 0x400 : 0;
  }
}
class TQROM extends MMC3 {
  constructor(c) { super(c); this.cram = new Uint8Array(0x2000); }
  upd() {
    super.upd();
    const R = this.R, x = (this.sel & 0x80) ? 4 : 0, val = [R[0] & 0xFE, R[0] | 1, R[1] & 0xFE, R[1] | 1, R[2], R[3], R[4], R[5]];
    this.esRam = this.esRam || new Uint8Array(8);
    for (let i = 0; i < 8; i++) { const sl = i ^ x, b = val[i]; this.esRam[sl] = (b & 0x40) ? 1 : 0; if (b & 0x40) this.chrOff[sl] = (b & 7) << 10; }
  }
  chrRead(a) { const s = a >> 10; return this.esRam[s] ? this.cram[this.chrOff[s] | (a & 0x3FF)] : this.chr[this.chrOff[s] | (a & 0x3FF)]; }
  chrWrite(a, v) { const s = a >> 10; if (this.esRam[s]) this.cram[this.chrOff[s] | (a & 0x3FF)] = v; }
}
// ------------------------------------------------------------------------------------------- 206 DxROM / Namco 118
class DxROM extends Mapper {
  constructor(c) { super(c); this.sel = 0; this.R = new Uint8Array([0, 2, 4, 5, 6, 7, 0, 1]); this.upd(); }
  writeReg(a, v) {
    if (a >= 0xA000) return;
    if (a & 1) { this.R[this.sel & 7] = v; this.upd(); } else this.sel = v;
  }
  upd() {
    const R = this.R;
    this.prg8(0, R[6] & 0x0F); this.prg8(1, R[7] & 0x0F); this.prg8(2, -2); this.prg8(3, -1);
    this.chr1(0, R[0] & 0x3E); this.chr1(1, (R[0] & 0x3E) | 1); this.chr1(2, R[1] & 0x3E); this.chr1(3, (R[1] & 0x3E) | 1);
    this.chr1(4, R[2] & 0x3F); this.chr1(5, R[3] & 0x3F); this.chr1(6, R[4] & 0x3F); this.chr1(7, R[5] & 0x3F);
  }
}
// ------------------------------------------------------------------------------------------- 13 CPROM
class CPROM extends Mapper {
  constructor(c) { super(c); this.chr4(0, 0); this.chr4(1, 0); }
  writeReg(a, v) { this.chr4(1, v & 3); }
}
// ------------------------------------------------------------------------------------------- 185 CNROM con protección
// Los juegos escriben un valor «bueno» para ver la CHR; con otro, las lecturas dan basura (lo comprueban al empezar).
// Submapper NES 2.0 4-7 (OpenFirmware 1.2.0): la CHR se ve solo si D1-D0 = submapper - 4; con 0, la regla de NESdev.
class CNROM185 extends NROM {
  constructor(c) { super(c); this.chrOn = true; this.sub = c.sub || 0; }
  writeReg(a, v) {
    const s = this.sub;
    this.chrOn = s === 0 ? (v & 0x0F) !== 0 && v !== 0x13 : (s >> 2) === 1 && (v & 3) === (s & 3);
  }
  chrRead(a) { return this.chrOn ? super.chrRead(a) : 0xFF; }
}
// ------------------------------------------------------------------------------------------- 105 NES-EVENT
// Nintendo World Championships 1990: MMC1 con dos zonas de PRG y un temporizador que lanza la IRQ.
class Event105 extends MMC1 {
  constructor(c) { super(c); this.estado = 0; this.cuenta = 0; this.needsClock = true; this.dip = 4; this.upd(); }
  upd() {
    this.mirror(['0', '1', 'v', 'h'][this.ctl & 3]);
    this.chr8(0);
    if (this.estado < 2) { this.prg32(0); return; }
    if (!(this.c0 & 8)) this.prg32((this.c0 >> 1) & 3);
    else {
      const p = this.pr & 7;
      switch ((this.ctl >> 2) & 3) {
        case 0: case 1: this.prg16(0, 8 | (p & ~1)); this.prg16(1, 8 | (p & ~1) | 1); break;
        case 2: this.prg16(0, 8); this.prg16(1, 8 | p); break;
        case 3: this.prg16(0, 8 | p); this.prg16(1, 15); break;
      }
    }
  }
  writeReg(a, v) {
    this.ultReg = -1;
    super.writeReg(a, v);
    if (this.ultReg === 1) {
      if (this.estado === 0 && (this.c0 & 0x10)) this.estado = 1;
      else if (this.estado === 1 && !(this.c0 & 0x10)) this.estado = 2;
      if (this.c0 & 0x10) { this.cuenta = 0; this.setIrq(false); }
      this.upd();
    }
  }
  cpuClock() {
    if (this.c0 & 0x10) return;
    if (++this.cuenta === (0x20000000 | (this.dip << 25)) >>> 0) this.setIrq(true);
  }
}

// ------------------------------------------------------------------------------------------- 5 MMC5
class MMC5 extends Mapper {
  constructor(c) {
    super(c); this.needsClock = true;
    this.prgMode = 3; this.chrMode = 0; this.p1 = 0; this.p2 = 0; this.exMode = 0; this.ntMap = 0; this.fillT = 0; this.fillA = 0;
    this.pr = new Uint8Array([0, 0, 0, 0, 0xFF]); this.pr[4] = 0xFF;      // $5113-$5117
    this.ca = new Uint16Array(8); this.cb = new Uint16Array(4); this.hiChr = 0; this.ultB = false;
    this.ex = new Uint8Array(1024);
    this.irqT = 0; this.irqEn = false; this.pend = false; this.inFrame = false; this.cnt = 0;
    this.m1 = 0xFF; this.m2 = 0xFF;
    this.exIdx = 0;
    // sonido: 2 pulsos (como los de la APU, sin barrido) y PCM
    this.sq = [this.nuevoPulso(), this.nuevoPulso()]; this.pcm = 0; this.fc = 0; this.par = 0;
    this.offA = new Int32Array(8); this.offB = new Int32Array(8);
    this.updPrg(); this.updChr();
  }
  nuevoPulso() { return { duty: 0, halt: false, cv: false, vol: 0, per: 0, tmr: 0, seq: 0, len: 0, en: false, eS: false, eD: 0, eDec: 0 }; }
  // ---- PRG
  updPrg() {
    // se resuelve al leer (puede ser RAM o ROM por ventana de 8 KiB)
  }
  ventana(slot) {           // slot 0-3 = $8000/$A000/$C000/$E000. Devuelve [esRam, banco8]
    const P = this.pr, m = this.prgMode;
    let r, b;
    if (m === 0) { r = P[4]; b = (r & 0x7C) | slot; return [false, b]; }
    if (m === 1) { if (slot < 2) { r = P[2]; b = (r & 0x7E) | slot; } else { r = P[4]; b = (r & 0x7E) | (slot - 2); return [false, b]; } return [!(r & 0x80), b]; }
    if (m === 2) {
      if (slot < 2) { r = P[2]; b = (r & 0x7E) | slot; return [!(r & 0x80), b]; }
      if (slot === 2) { r = P[3]; return [!(r & 0x80), r & 0x7F]; }
      return [false, P[4] & 0x7F];
    }
    r = P[1 + slot]; if (slot === 3) return [false, r & 0x7F];
    return [!(r & 0x80), r & 0x7F];
  }
  read(a) {
    if (a >= 0x8000) {
      const [ram, b] = this.ventana((a >> 13) & 3);
      if (ram) return this.wram[((b & 7) << 13) | (a & 0x1FFF)];
      return this.prg[((b % this.prgN) << 13) | (a & 0x1FFF)];
    }
    if (a >= 0x6000) return this.wram[((this.pr[0] & 7) << 13) | (a & 0x1FFF)];
    return this.readLow(a);
  }
  ramOk() { return this.p1 === 2 && this.p2 === 1; }
  write(a, v) {
    if (a >= 0x8000) {
      const [ram, b] = this.ventana((a >> 13) & 3);
      if (ram && this.ramOk()) this.wram[((b & 7) << 13) | (a & 0x1FFF)] = v;
      return;
    }
    if (a >= 0x6000) { if (this.ramOk()) this.wram[((this.pr[0] & 7) << 13) | (a & 0x1FFF)] = v; return; }
    this.writeLow(a, v);
  }
  readLow(a) {
    if (a >= 0x5C00 && a < 0x6000) return this.exMode >= 2 ? this.ex[a & 0x3FF] : (a >> 8);
    if (a === 0x5204) { const v = (this.pend ? 0x80 : 0) | (this.inFrame ? 0x40 : 0); this.pend = false; this.setIrq(false); return v; }
    if (a === 0x5205) return (this.m1 * this.m2) & 0xFF;
    if (a === 0x5206) return ((this.m1 * this.m2) >> 8) & 0xFF;
    if (a === 0x5015) return (this.sq[0].len ? 1 : 0) | (this.sq[1].len ? 2 : 0);
    return a >> 8;
  }
  writeLow(a, v) {
    if (a >= 0x5C00 && a < 0x6000) { if (this.exMode !== 3) this.ex[a & 0x3FF] = (this.exMode < 2 && !this.inFrame) ? 0 : v; return; }
    if (a >= 0x5000 && a <= 0x5015) { this.audioWr(a, v); return; }
    switch (a) {
      case 0x5100: this.prgMode = v & 3; break;
      case 0x5101: this.chrMode = v & 3; this.updChr(); break;
      case 0x5102: this.p1 = v & 3; break;
      case 0x5103: this.p2 = v & 3; break;
      case 0x5104: this.exMode = v & 3; break;
      case 0x5105: this.ntMap = v; break;
      case 0x5106: this.fillT = v; break;
      case 0x5107: this.fillA = (v & 3) * 0x55; break;
      case 0x5113: case 0x5114: case 0x5115: case 0x5116: case 0x5117: this.pr[a - 0x5113] = v; break;
      case 0x5130: this.hiChr = v & 3; break;
      case 0x5203: this.irqT = v; break;
      case 0x5204: this.irqEn = !!(v & 0x80); this.setIrq(this.irqEn && this.pend); break;
      case 0x5205: this.m1 = v; break;
      case 0x5206: this.m2 = v; break;
      default:
        if (a >= 0x5120 && a <= 0x5127) { this.ca[a - 0x5120] = v | (this.hiChr << 8); this.ultB = false; this.updChr(); }
        else if (a >= 0x5128 && a <= 0x512B) { this.cb[a - 0x5128] = v | (this.hiChr << 8); this.ultB = true; this.updChr(); }
    }
  }
  // ---- CHR: juego A (sprites, y todo con sprites de 8x8 si fue el último escrito) y juego B (fondo con 8x16)
  updChr() {
    const A = this.ca, B = this.cb, oa = this.offA, ob = this.offB, n = this.chrN;
    const k = (b, u) => (((b * u) % n) + n) % n << 10;    // banco b de u KiB -> desplazamiento del primer KiB
    for (let i = 0; i < 8; i++) {
      switch (this.chrMode) {
        case 0: oa[i] = k(A[7], 8) + (i << 10); ob[i] = k(B[3], 8) + ((i & 3) << 10); break;
        case 1: oa[i] = k(A[i < 4 ? 3 : 7], 4) + ((i & 3) << 10); ob[i] = k(B[3], 4) + ((i & 3) << 10); break;
        case 2: oa[i] = k(A[(i >> 1) * 2 + 1], 2) + ((i & 1) << 10); ob[i] = k(B[((i & 3) >> 1) * 2 + 1], 2) + ((i & 1) << 10); break;
        case 3: oa[i] = k(A[i], 1); ob[i] = k(B[i & 3], 1); break;
      }
    }
    for (let i = 0; i < 8; i++) { oa[i] %= this.chr.length; ob[i] %= this.chr.length; }
  }
  sp16() { return (this.c.ppu.ctrl & 0x20) !== 0; }
  bgOff() { return (this.sp16() || this.ultB) ? this.offB : this.offA; }
  chrRead(a) {                                   // fondo (y $2007)
    if (this.exMode === 1 && this.exLeido) { const b = (this.exBank | (this.hiChr << 6)) % (this.chrN >> 2); return this.chr[(b << 12) | (a & 0xFFF)]; }
    const o = (this.sp16() ? (this.c.ppu.rendering() && this.c.ppu.line < 240 ? this.offB : (this.ultB ? this.offB : this.offA)) : (this.ultB ? this.offB : this.offA));
    return this.chr[o[a >> 10] | (a & 0x3FF)];
  }
  chrReadSp(a) { return this.chr[(this.sp16() ? this.offA : (this.ultB ? this.offB : this.offA))[a >> 10] | (a & 0x3FF)]; }
  chrWrite(a, v) { if (this.c.chrRam) this.chr[this.offA[a >> 10] | (a & 0x3FF)] = v; }
  // ---- nametables
  ntSel(a) { return (this.ntMap >> (((a >> 10) & 3) * 2)) & 3; }
  ntRead(a) {
    switch (this.ntSel(a)) {
      case 0: return this.ciram[a & 0x3FF];
      case 1: return this.ciram[0x400 | (a & 0x3FF)];
      case 2: return this.exMode < 2 ? this.ex[a & 0x3FF] : 0;
      default: return (a & 0x3FF) >= 0x3C0 ? this.fillA : this.fillT;
    }
  }
  ntWrite(a, v) {
    switch (this.ntSel(a)) {
      case 0: this.ciram[a & 0x3FF] = v; break;
      case 1: this.ciram[0x400 | (a & 0x3FF)] = v; break;
      case 2: if (this.exMode < 2) this.ex[a & 0x3FF] = v; break;
    }
  }
  ntFetch(a) {
    this.exLeido = false;
    if (this.exMode === 1) { const e = this.ex[a & 0x3FF]; this.exBank = e & 0x3F; this.exPal = (e >> 6) * 0x55; }
    return this.ntRead(a);
  }
  atFetch(a) {
    if (this.exMode === 1) { this.exLeido = true; return this.exPal; }
    return this.ntRead(a);
  }
  // ---- IRQ por línea
  scanline(l, ren) {
    if (!ren || l >= 240) { this.inFrame = false; this.exLeido = false; return; }
    if (l === 0) { this.inFrame = true; this.cnt = 0; return; }
    this.cnt++;
    if (this.cnt === this.irqT && this.irqT) { this.pend = true; if (this.irqEn) this.setIrq(true); }
  }
  // ---- sonido
  audioWr(a, v) {
    if (a === 0x5010) return;
    if (a === 0x5011) { this.pcm = v; return; }
    if (a === 0x5015) { for (let k = 0; k < 2; k++) { this.sq[k].en = !!(v & (1 << k)); if (!this.sq[k].en) this.sq[k].len = 0; } return; }
    const k = (a >> 2) & 1, q = this.sq[k];
    switch (a & 3) {
      case 0: q.duty = v >> 6; q.halt = !!(v & 0x20); q.cv = !!(v & 0x10); q.vol = v & 15; break;
      case 2: q.per = (q.per & 0x700) | v; break;
      case 3: q.per = (q.per & 0xFF) | ((v & 7) << 8); if (q.en) q.len = LEN5[v >> 3]; q.seq = 0; q.eS = true; break;
    }
  }
  cpuClock() {
    if (++this.fc >= 7457) {                      // 240 Hz: envolvente y longitud a la vez
      this.fc = 0;
      for (const q of this.sq) {
        if (q.eS) { q.eS = false; q.eDec = 15; q.eD = q.vol; } else if (q.eD === 0) { q.eD = q.vol; if (q.eDec) q.eDec--; else if (q.halt) q.eDec = 15; } else q.eD--;
        if (!q.halt && q.len) q.len--;
      }
    }
    this.par ^= 1;
    if (this.par) for (const q of this.sq) { if (q.tmr === 0) { q.tmr = q.per; q.seq = (q.seq + 1) & 7; } else q.tmr--; }
  }
  audio() {
    let p = 0;
    for (const q of this.sq) if (q.len && DUTY5[q.duty][q.seq]) p += q.cv ? q.vol : q.eDec;
    return (p ? 95.52 / (8128 / p + 100) : 0) + this.pcm * 0.0008;
  }
}
const LEN5 = [10,254,20,2,40,4,80,6,160,8,60,10,14,12,26,14,12,16,24,18,48,20,96,22,192,24,72,26,16,28,32,30];
const DUTY5 = [[0,1,0,0,0,0,0,0],[0,1,1,0,0,0,0,0],[0,1,1,1,1,0,0,0],[1,0,0,1,1,1,1,1]];

// Mapper 4, como el Verilog del OpenFirmware (mapper_mmc3.v: a001 = 0 al encender, prot_a001 = M4 && !mmc6): la
// PRG-RAM de $6000 empieza apagada hasta que el juego escribe $A001 con el bit 7. Si escribe $8000 con el bit 5 (MMC6,
// StarTropics), queda encendida y $A001 ya no la toca. Los demás mappers que usan esta clase no cambian.
function mmc3PrgRamApagada(m) { m.wramOn = false; m.protA001 = true; return m; }

const MAPPERS = {
  0: c => new NROM(c), 1: c => new MMC1(c), 2: c => new UxROM(c), 3: c => new CNROM(c), 4: c => { const m = mmc3PrgRamApagada(new MMC3(c)); m.mcacc = c.sub === 3; m.acCnt = 0; return m; },
  7: c => new AxROM(c), 9: c => new MMC2(c, false), 10: c => new MMC2(c, true), 11: c => new ColorDreams(c),
  19: c => new N163(c), 24: c => new VRC6(c, false), 26: c => new VRC6(c, true), 31: c => new M31(c),
  34: c => new M34(c), 66: c => new GxROM(c), 69: c => new FME7(c), 71: c => new Camerica(c),
  5: c => new MMC5(c), 13: c => new CPROM(c), 105: c => new Event105(c), 118: c => new TxSROM(c), 119: c => new TQROM(c),
  185: c => new CNROM185(c), 206: c => new DxROM(c),
};
const NOMBRES = { 0: 'NROM', 1: 'MMC1', 2: 'UxROM', 3: 'CNROM', 4: 'MMC3', 7: 'AxROM', 9: 'MMC2', 10: 'MMC4', 11: 'Color Dreams',
  19: 'Namco 163', 24: 'VRC6a', 26: 'VRC6b', 31: 'NSF (31)', 34: 'BNROM/NINA-001', 66: 'GxROM', 69: 'FME-7 / 5B', 71: 'Camerica',
  5: 'MMC5', 13: 'CPROM', 105: 'NES-EVENT', 118: 'TxSROM', 119: 'TQROM', 185: 'CNROM protegido', 206: 'DxROM / Namco 118' };

module.exports = { MAPPERS, NOMBRES, Mapper, MMC3 };
