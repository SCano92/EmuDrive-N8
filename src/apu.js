// EmuDrive N8 — APU del 2A03: 2 pulsos, triángulo, ruido, DMC (con DMA e IRQ) y contador de cuadros (IRQ).
// Mezcla no lineal como el chip, filtros de paso alto (90 y 440 Hz) y bajo (14 kHz) y salida a la frecuencia de
// la tarjeta de sonido. El sonido de expansión del cartucho (VRC6, N163, 5B) se suma con `exp` (el mapper).
// GPL-3.0-or-later.
'use strict';

const LEN = [10,254,20,2,40,4,80,6,160,8,60,10,14,12,26,14,12,16,24,18,48,20,96,22,192,24,72,26,16,28,32,30];
const DUTY = [[0,1,0,0,0,0,0,0],[0,1,1,0,0,0,0,0],[0,1,1,1,1,0,0,0],[1,0,0,1,1,1,1,1]];
const TRI = [15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15];
const NOISE = [4,8,16,32,64,96,128,160,202,254,380,508,762,1016,2034,4068];
const DMC = [428,380,340,320,286,254,226,214,190,160,142,128,106,84,72,54];
const PULSE_T = new Float32Array(31), TND_T = new Float32Array(203);
for (let i = 1; i < 31; i++) PULSE_T[i] = 95.52 / (8128 / i + 100);
for (let i = 1; i < 203; i++) TND_T[i] = 163.67 / (24329 / i + 100);

class Pulse {
  constructor(n) { this.n = n; this.reset(); }
  reset() { this.en = false; this.duty = 0; this.halt = false; this.cv = false; this.vol = 0; this.per = 0; this.tmr = 0; this.seq = 0;
    this.len = 0; this.eStart = false; this.eDiv = 0; this.eDec = 0; this.swEn = false; this.swP = 0; this.swNeg = false; this.swSh = 0; this.swDiv = 0; this.swRel = false; }
  w0(v) { this.duty = v >> 6; this.halt = !!(v & 0x20); this.cv = !!(v & 0x10); this.vol = v & 15; }
  w1(v) { this.swEn = !!(v & 0x80); this.swP = (v >> 4) & 7; this.swNeg = !!(v & 8); this.swSh = v & 7; this.swRel = true; }
  w2(v) { this.per = (this.per & 0x700) | v; }
  w3(v) { this.per = (this.per & 0xFF) | ((v & 7) << 8); if (this.en) this.len = LEN[v >> 3]; this.seq = 0; this.eStart = true; }
  target() { const c = this.per >> this.swSh; return this.swNeg ? this.per - c - (this.n === 1 ? 1 : 0) : this.per + c; }
  clock() { if (this.tmr === 0) { this.tmr = this.per; this.seq = (this.seq + 1) & 7; } else this.tmr--; }   // cada 2 ciclos
  env() { if (this.eStart) { this.eStart = false; this.eDec = 15; this.eDiv = this.vol; } else if (this.eDiv === 0) { this.eDiv = this.vol; if (this.eDec) this.eDec--; else if (this.halt) this.eDec = 15; } else this.eDiv--; }
  half() {
    if (!this.halt && this.len) this.len--;
    const t = this.target();
    if (this.swDiv === 0 && this.swEn && this.swSh && this.per >= 8 && t <= 0x7FF) this.per = t;
    if (this.swDiv === 0 || this.swRel) { this.swDiv = this.swP; this.swRel = false; } else this.swDiv--;
  }
  out() { if (!this.len || this.per < 8 || this.target() > 0x7FF || !DUTY[this.duty][this.seq]) return 0; return this.cv ? this.vol : this.eDec; }
}

class APU {
  constructor(bus) {
    this.bus = bus;            // { dmcRead(a), irq(level) }
    this.p1 = new Pulse(1); this.p2 = new Pulse(2);
    this.rate = 48000; this.clockHz = 1789773;
    this.out = null; this.exp = null; this.expGain = 1; this.mute = false; this.volume = 1;
    this.power();
  }
  setClock(hz) { this.clockHz = hz; this.step = this.rate / hz; }
  setRate(r) { this.rate = r; this.step = r / this.clockHz;
    // filtros de un polo
    const rc = f => 1 / (2 * Math.PI * f);
    const dt = 1 / r;
    this.hp1a = rc(90) / (rc(90) + dt); this.hp2a = rc(440) / (rc(440) + dt); this.lpa = dt / (rc(14000) + dt);
  }
  power() {
    this.p1.reset(); this.p2.reset();
    this.tEn = false; this.tLen = 0; this.tHalt = false; this.tLin = 0; this.tLinR = 0; this.tLinF = false; this.tPer = 0; this.tTmr = 0; this.tSeq = 0;
    this.nEn = false; this.nLen = 0; this.nHalt = false; this.nCv = false; this.nVol = 0; this.nMode = false; this.nPer = 4; this.nTmr = 0; this.nSh = 1;
    this.nES = false; this.nED = 0; this.nEDec = 0;
    this.dIrqEn = false; this.dLoop = false; this.dPer = DMC[0]; this.dTmr = 0; this.dOut = 0; this.dAddr = 0xC000; this.dLenR = 1;
    this.dCur = 0xC000; this.dLeft = 0; this.dBuf = -1; this.dSh = 0; this.dBits = 8; this.dSil = true; this.dIrq = false;
    this.fMode = 0; this.fIrqOff = false; this.fIrq = false; this.fCyc = 0; this.fReset = -1;
    this.cyc = 0; this.acc = 0; this.accN = 0; this.frac = 0;
    this.hp1x = 0; this.hp1y = 0; this.hp2x = 0; this.hp2y = 0; this.lp = 0;
    this.setRate(this.rate);
  }
  reset() { this.write(0x4015, 0); this.fIrq = false; this.dIrq = false; this.updIrq(); }
  updIrq() { this.bus.irq(this.fIrq || this.dIrq); }

  read4015() {
    const r = (this.p1.len ? 1 : 0) | (this.p2.len ? 2 : 0) | (this.tLen ? 4 : 0) | (this.nLen ? 8 : 0) | (this.dLeft ? 16 : 0) |
      (this.fIrq ? 0x40 : 0) | (this.dIrq ? 0x80 : 0);
    this.fIrq = false; this.updIrq();
    return r;
  }
  write(a, v) {
    switch (a) {
      case 0x4000: this.p1.w0(v); break; case 0x4001: this.p1.w1(v); break; case 0x4002: this.p1.w2(v); break; case 0x4003: this.p1.w3(v); break;
      case 0x4004: this.p2.w0(v); break; case 0x4005: this.p2.w1(v); break; case 0x4006: this.p2.w2(v); break; case 0x4007: this.p2.w3(v); break;
      case 0x4008: this.tHalt = !!(v & 0x80); this.tLinR = v & 0x7F; break;
      case 0x400A: this.tPer = (this.tPer & 0x700) | v; break;
      case 0x400B: this.tPer = (this.tPer & 0xFF) | ((v & 7) << 8); if (this.tEn) this.tLen = LEN[v >> 3]; this.tLinF = true; break;
      case 0x400C: this.nHalt = !!(v & 0x20); this.nCv = !!(v & 0x10); this.nVol = v & 15; break;
      case 0x400E: this.nMode = !!(v & 0x80); this.nPer = NOISE[v & 15]; break;
      case 0x400F: if (this.nEn) this.nLen = LEN[v >> 3]; this.nES = true; break;
      case 0x4010: this.dIrqEn = !!(v & 0x80); this.dLoop = !!(v & 0x40); this.dPer = DMC[v & 15]; if (!this.dIrqEn) { this.dIrq = false; this.updIrq(); } break;
      case 0x4011: this.dOut = v & 0x7F; break;
      case 0x4012: this.dAddr = 0xC000 | (v << 6); break;
      case 0x4013: this.dLenR = (v << 4) | 1; break;
      case 0x4015:
        this.p1.en = !!(v & 1); if (!this.p1.en) this.p1.len = 0;
        this.p2.en = !!(v & 2); if (!this.p2.en) this.p2.len = 0;
        this.tEn = !!(v & 4); if (!this.tEn) this.tLen = 0;
        this.nEn = !!(v & 8); if (!this.nEn) this.nLen = 0;
        this.dIrq = false;
        if (v & 16) { if (!this.dLeft) { this.dCur = this.dAddr; this.dLeft = this.dLenR; if (this.dBuf < 0) this.dmcFetch(); } } else this.dLeft = 0;
        this.updIrq(); break;
      case 0x4017:
        this.fMode = v >> 7; this.fIrqOff = !!(v & 0x40); if (this.fIrqOff) { this.fIrq = false; this.updIrq(); }
        this.fReset = (this.cyc & 1) ? 4 : 3; break;
    }
  }
  dmcFetch() {
    if (!this.dLeft || this.dBuf >= 0) return;
    this.dBuf = this.bus.dmcRead(this.dCur);
    this.dCur = this.dCur === 0xFFFF ? 0x8000 : this.dCur + 1;
    if (--this.dLeft === 0) { if (this.dLoop) { this.dCur = this.dAddr; this.dLeft = this.dLenR; } else if (this.dIrqEn) { this.dIrq = true; this.updIrq(); } }
  }
  quarter() {
    this.p1.env(); this.p2.env();
    if (this.nES) { this.nES = false; this.nEDec = 15; this.nED = this.nVol; } else if (this.nED === 0) { this.nED = this.nVol; if (this.nEDec) this.nEDec--; else if (this.nHalt) this.nEDec = 15; } else this.nED--;
    if (this.tLinF) this.tLin = this.tLinR; else if (this.tLin) this.tLin--;
    if (!this.tHalt) this.tLinF = false;
  }
  half() { this.p1.half(); this.p2.half(); if (!this.tHalt && this.tLen) this.tLen--; if (!this.nHalt && this.nLen) this.nLen--; }
  frameStep() {
    const c = this.fCyc;
    if (this.fMode === 0) {
      if (c === 7457) this.quarter();
      else if (c === 14913) { this.quarter(); this.half(); }
      else if (c === 22371) this.quarter();
      else if (c === 29828) { if (!this.fIrqOff) { this.fIrq = true; this.updIrq(); } }
      else if (c === 29829) { this.quarter(); this.half(); if (!this.fIrqOff) { this.fIrq = true; this.updIrq(); } }
      else if (c === 29830) { if (!this.fIrqOff) { this.fIrq = true; this.updIrq(); } this.fCyc = 1; return; }
    } else {
      if (c === 7457) this.quarter();
      else if (c === 14913) { this.quarter(); this.half(); }
      else if (c === 22371) this.quarter();
      else if (c === 37281) { this.quarter(); this.half(); }
      else if (c === 37282) { this.fCyc = 1; return; }
    }
    this.fCyc++;
  }
  // n ciclos de CPU
  run(n) {
    for (let k = 0; k < n; k++) {
      if (this.fReset >= 0 && --this.fReset < 0) { this.fCyc = 1; if (this.fMode) { this.quarter(); this.half(); } }
      this.frameStep();
      // triángulo (cada ciclo)
      if (this.tTmr === 0) { this.tTmr = this.tPer; if (this.tLen && this.tLin && this.tPer > 1) this.tSeq = (this.tSeq + 1) & 31; } else this.tTmr--;
      if (this.cyc & 1) {
        this.p1.clock(); this.p2.clock();
        if (this.nTmr === 0) { this.nTmr = this.nPer >> 1; const b = (this.nSh ^ (this.nSh >> (this.nMode ? 6 : 1))) & 1; this.nSh = (this.nSh >> 1) | (b << 14); } else this.nTmr--;
      }
      // DMC
      if (this.dTmr === 0) {
        this.dTmr = this.dPer - 1;
        if (!this.dSil) { if (this.dSh & 1) { if (this.dOut <= 125) this.dOut += 2; } else if (this.dOut >= 2) this.dOut -= 2; }
        this.dSh >>= 1;
        if (--this.dBits === 0) {
          this.dBits = 8;
          if (this.dBuf < 0) this.dSil = true; else { this.dSil = false; this.dSh = this.dBuf; this.dBuf = -1; this.bus.dmcStall && this.bus.dmcStall(); this.dmcFetch(); }
        }
      } else this.dTmr--;
      this.cyc++;
      // muestra
      const p = this.p1.out() + this.p2.out();
      const ns = (this.nLen && !(this.nSh & 1)) ? (this.nCv ? this.nVol : this.nEDec) : 0;
      let s = PULSE_T[p] + TND_T[3 * TRI[this.tSeq] + 2 * ns + this.dOut];
      if (this.exp) s += this.exp() * this.expGain;
      this.acc += s; this.accN++;
      this.frac += this.step;
      if (this.frac >= 1) { this.frac -= 1; this.emit(this.acc / this.accN); this.acc = 0; this.accN = 0; }
    }
  }
  emit(x) {
    const y1 = this.hp1a * (this.hp1y + x - this.hp1x); this.hp1x = x; this.hp1y = y1;
    const y2 = this.hp2a * (this.hp2y + y1 - this.hp2x); this.hp2x = y1; this.hp2y = y2;
    this.lp += this.lpa * (y2 - this.lp);
    if (this.out) this.out(this.mute ? 0 : this.lp * this.volume);
  }
  // canales sonando (para el reproductor: los mismos bits que $4015 sin tocar las IRQ)
  status() { return (this.p1.len ? 1 : 0) | (this.p2.len ? 2 : 0) | (this.tLen ? 4 : 0) | (this.nLen ? 8 : 0) | (this.dLeft ? 16 : 0); }
}

module.exports = { APU };
