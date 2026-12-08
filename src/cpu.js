// EmuDrive N8 — CPU 2A03 (6502 sin modo decimal), con los opcodes no oficiales que usan los juegos.
// GPL-3.0-or-later.
//
// Cada instrucción suma sus ciclos (con los de cruce de página y de salto) en `cycles` ANTES de los accesos a
// la E/S, y el bus pone al día la PPU hasta el ciclo del acceso (`cycles - 1`, el último ciclo de la instrucción,
// que es donde caen casi todas las lecturas y escrituras de registros). Es la aproximación habitual: basta para
// los juegos y para las pruebas de temporización gruesas.
'use strict';

// ciclos base por opcode (sin cruce de página)
const CYC = new Uint8Array([
  7,6,2,8,3,3,5,5,3,2,2,2,4,4,6,6, 2,5,2,8,4,4,6,6,2,4,2,7,4,4,7,7,
  6,6,2,8,3,3,5,5,4,2,2,2,4,4,6,6, 2,5,2,8,4,4,6,6,2,4,2,7,4,4,7,7,
  6,6,2,8,3,3,5,5,3,2,2,2,3,4,6,6, 2,5,2,8,4,4,6,6,2,4,2,7,4,4,7,7,
  6,6,2,8,3,3,5,5,4,2,2,2,5,4,6,6, 2,5,2,8,4,4,6,6,2,4,2,7,4,4,7,7,
  2,6,2,6,3,3,3,3,2,2,2,2,4,4,4,4, 2,6,2,6,4,4,4,4,2,5,2,5,5,5,5,5,
  2,6,2,6,3,3,3,3,2,2,2,2,4,4,4,4, 2,5,2,5,4,4,4,4,2,4,2,4,4,4,4,4,
  2,6,2,8,3,3,5,5,2,2,2,2,4,4,6,6, 2,5,2,8,4,4,6,6,2,4,2,7,4,4,7,7,
  2,6,2,8,3,3,5,5,2,2,2,2,4,4,6,6, 2,5,2,8,4,4,6,6,2,4,2,7,4,4,7,7]);

class CPU {
  constructor(bus) {
    this.bus = bus;
    this.a = 0; this.x = 0; this.y = 0; this.sp = 0xFD; this.pc = 0;
    this.c = 0; this.z = 0; this.i = 1; this.d = 0; this.v = 0; this.n = 0;
    this.cycles = 0; this.iPoll = 1;
    this.nmiLine = false; this.nmiPrev = false; this.nmiPending = false;
    this.irqLine = 0;          // bits: 1 = APU frame, 2 = DMC, 4 = mapper
    this.stall = 0;            // ciclos que roban las DMA
    this.jammed = false;
  }
  rd(a) { return this.bus.read(a & 0xFFFF); }
  wr(a, v) { this.bus.write(a & 0xFFFF, v & 0xFF); }
  rd16(a) { return this.rd(a) | (this.rd((a + 1) & 0xFFFF) << 8); }
  push(v) { this.wr(0x100 | this.sp, v); this.sp = (this.sp - 1) & 0xFF; }
  pop() { this.sp = (this.sp + 1) & 0xFF; return this.rd(0x100 | this.sp); }
  getP(b) { return (this.n << 7) | (this.v << 6) | 0x20 | (b ? 0x10 : 0) | (this.d << 3) | (this.i << 2) | (this.z << 1) | this.c; }
  setP(p) { this.n = (p >> 7) & 1; this.v = (p >> 6) & 1; this.d = (p >> 3) & 1; this.i = (p >> 2) & 1; this.z = (p >> 1) & 1; this.c = p & 1; }
  nz(v) { this.z = v === 0 ? 1 : 0; this.n = (v >> 7) & 1; return v; }

  power() { this.a = this.x = this.y = 0; this.sp = 0xFD; this.setP(0x34); this.jammed = false; this.reset(); }
  reset() {
    this.sp = (this.sp - 3) & 0xFF; this.i = 1; this.jammed = false;
    this.nmiPending = false;
    this.pc = this.rd16(0xFFFC); this.cycles += 7;
  }
  // flanco de la NMI (la PPU baja la línea)
  // `ciclo`: ciclo de CPU en que la PPU subió la línea. La CPU mira la NMI antes del último ciclo de cada instrucción:
  // un flanco en el último ciclo se atiende después de la instrucción siguiente.
  setNmi(level, ciclo) {
    if (level && !this.nmiPrev) { this.nmiPending = true; this.nmiTarde = ciclo !== undefined && ciclo >= this.cycles - 1; }
    this.nmiPrev = level;
  }
  interrupt(vec, brk) {
    this.push(this.pc >> 8); this.push(this.pc & 0xFF); this.push(this.getP(brk));
    this.i = 1; this.iPoll = 1; this.pc = this.rd16(vec); this.cycles += 7;
  }

  // modos: devuelven la dirección efectiva
  imm() { const a = this.pc; this.pc = (this.pc + 1) & 0xFFFF; return a; }
  zp() { const a = this.rd(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return a; }
  zpx() { const a = (this.rd(this.pc) + this.x) & 0xFF; this.pc = (this.pc + 1) & 0xFFFF; return a; }
  zpy() { const a = (this.rd(this.pc) + this.y) & 0xFF; this.pc = (this.pc + 1) & 0xFFFF; return a; }
  abs() { const a = this.rd16(this.pc); this.pc = (this.pc + 2) & 0xFFFF; return a; }
  // p = 1: lectura (cruce de página = +1 ciclo, con lectura falsa); 0: escritura/RMW (siempre lectura falsa)
  abx(p) {
    const b = this.rd16(this.pc); this.pc = (this.pc + 2) & 0xFFFF; const a = (b + this.x) & 0xFFFF;
    if ((a ^ b) & 0x100) { if (p) this.cycles++; this.dummy((b & 0xFF00) | (a & 0xFF)); } else if (!p) this.dummy(a);
    return a;
  }
  aby(p) {
    const b = this.rd16(this.pc); this.pc = (this.pc + 2) & 0xFFFF; const a = (b + this.y) & 0xFFFF;
    if ((a ^ b) & 0x100) { if (p) this.cycles++; this.dummy((b & 0xFF00) | (a & 0xFF)); } else if (!p) this.dummy(a);
    return a;
  }
  izx() { const z = (this.rd(this.pc) + this.x) & 0xFF; this.pc = (this.pc + 1) & 0xFFFF; return this.rd(z) | (this.rd((z + 1) & 0xFF) << 8); }
  izy(p) {
    const z = this.rd(this.pc); this.pc = (this.pc + 1) & 0xFFFF;
    const b = this.rd(z) | (this.rd((z + 1) & 0xFF) << 8), a = (b + this.y) & 0xFFFF;
    if ((a ^ b) & 0x100) { if (p) this.cycles++; this.dummy((b & 0xFF00) | (a & 0xFF)); } else if (!p) this.dummy(a);
    return a;
  }
  // lectura falsa: solo importa en la E/S ($2007, $4015... y los mappers que la miran)
  // (en el modo «mapper real» todas: el cartucho ve cada ciclo de bus, y así cada acceso cae en su ciclo)
  dummy(a) { if ((a >= 0x2000 && a < 0x4020) || this.bus.real) this.rd(a); }

  adc(m) { const r = this.a + m + this.c; this.v = (~(this.a ^ m) & (this.a ^ r) & 0x80) ? 1 : 0; this.c = r > 0xFF ? 1 : 0; this.a = this.nz(r & 0xFF); }
  cmp(r, m) { const t = r - m; this.c = t >= 0 ? 1 : 0; this.nz(t & 0xFF); }
  branch(cond) {
    const off = this.rd(this.pc); this.pc = (this.pc + 1) & 0xFFFF;
    if (cond) {
      const o = this.pc, n = (this.pc + (off & 0x80 ? off - 256 : off)) & 0xFFFF;
      this.cycles += ((o ^ n) & 0x100) ? 2 : 1; this.pc = n;
    }
  }
  asl(m) { this.c = (m >> 7) & 1; return this.nz((m << 1) & 0xFF); }
  lsr(m) { this.c = m & 1; return this.nz(m >> 1); }
  rol(m) { const t = this.c; this.c = (m >> 7) & 1; return this.nz(((m << 1) | t) & 0xFF); }
  ror(m) { const t = this.c; this.c = m & 1; return this.nz((m >> 1) | (t << 7)); }
  // lee-modifica-escribe: escribe dos veces (el valor viejo y el nuevo), como el 6502 (lo notan MMC1 y otros)
  rmw(a, f) { const m = this.rd(a); this.wr(a, m); const r = f.call(this, m); this.wr(a, r); return r; }

  step() {
    if (this.stall > 0) { const s = this.stall; this.stall = 0; this.cycles += s; return; }
    if (this.nmiPending) { if (this.nmiTarde) this.nmiTarde = false; else { this.nmiPending = false; this.interrupt(0xFFFA, false); return; } }
    if (this.irqLine && !this.iPoll) { this.interrupt(0xFFFE, false); this.iPoll = 1; return; }
    if (this.jammed) { this.cycles += 2; return; }
    const op = this.rd(this.pc); this.pc = (this.pc + 1) & 0xFFFF;
    this.cycles += CYC[op];
    const iOld = this.i;
    let a, m, t;
    switch (op) {
      // ---- cargas
      case 0xA9: this.a = this.nz(this.rd(this.imm())); break;
      case 0xA5: this.a = this.nz(this.rd(this.zp())); break;
      case 0xB5: this.a = this.nz(this.rd(this.zpx())); break;
      case 0xAD: this.a = this.nz(this.rd(this.abs())); break;
      case 0xBD: this.a = this.nz(this.rd(this.abx(1))); break;
      case 0xB9: this.a = this.nz(this.rd(this.aby(1))); break;
      case 0xA1: this.a = this.nz(this.rd(this.izx())); break;
      case 0xB1: this.a = this.nz(this.rd(this.izy(1))); break;
      case 0xA2: this.x = this.nz(this.rd(this.imm())); break;
      case 0xA6: this.x = this.nz(this.rd(this.zp())); break;
      case 0xB6: this.x = this.nz(this.rd(this.zpy())); break;
      case 0xAE: this.x = this.nz(this.rd(this.abs())); break;
      case 0xBE: this.x = this.nz(this.rd(this.aby(1))); break;
      case 0xA0: this.y = this.nz(this.rd(this.imm())); break;
      case 0xA4: this.y = this.nz(this.rd(this.zp())); break;
      case 0xB4: this.y = this.nz(this.rd(this.zpx())); break;
      case 0xAC: this.y = this.nz(this.rd(this.abs())); break;
      case 0xBC: this.y = this.nz(this.rd(this.abx(1))); break;
      // ---- almacenes
      case 0x85: this.wr(this.zp(), this.a); break;
      case 0x95: this.wr(this.zpx(), this.a); break;
      case 0x8D: this.wr(this.abs(), this.a); break;
      case 0x9D: this.wr(this.abx(0), this.a); break;
      case 0x99: this.wr(this.aby(0), this.a); break;
      case 0x81: this.wr(this.izx(), this.a); break;
      case 0x91: this.wr(this.izy(0), this.a); break;
      case 0x86: this.wr(this.zp(), this.x); break;
      case 0x96: this.wr(this.zpy(), this.x); break;
      case 0x8E: this.wr(this.abs(), this.x); break;
      case 0x84: this.wr(this.zp(), this.y); break;
      case 0x94: this.wr(this.zpx(), this.y); break;
      case 0x8C: this.wr(this.abs(), this.y); break;
      // ---- transferencias
      case 0xAA: this.x = this.nz(this.a); break;
      case 0xA8: this.y = this.nz(this.a); break;
      case 0x8A: this.a = this.nz(this.x); break;
      case 0x98: this.a = this.nz(this.y); break;
      case 0xBA: this.x = this.nz(this.sp); break;
      case 0x9A: this.sp = this.x; break;
      // ---- pila
      case 0x48: this.push(this.a); break;
      case 0x68: this.a = this.nz(this.pop()); break;
      case 0x08: this.push(this.getP(true)); break;
      case 0x28: this.setP(this.pop()); break;
      // ---- lógica
      case 0x29: this.a = this.nz(this.a & this.rd(this.imm())); break;
      case 0x25: this.a = this.nz(this.a & this.rd(this.zp())); break;
      case 0x35: this.a = this.nz(this.a & this.rd(this.zpx())); break;
      case 0x2D: this.a = this.nz(this.a & this.rd(this.abs())); break;
      case 0x3D: this.a = this.nz(this.a & this.rd(this.abx(1))); break;
      case 0x39: this.a = this.nz(this.a & this.rd(this.aby(1))); break;
      case 0x21: this.a = this.nz(this.a & this.rd(this.izx())); break;
      case 0x31: this.a = this.nz(this.a & this.rd(this.izy(1))); break;
      case 0x09: this.a = this.nz(this.a | this.rd(this.imm())); break;
      case 0x05: this.a = this.nz(this.a | this.rd(this.zp())); break;
      case 0x15: this.a = this.nz(this.a | this.rd(this.zpx())); break;
      case 0x0D: this.a = this.nz(this.a | this.rd(this.abs())); break;
      case 0x1D: this.a = this.nz(this.a | this.rd(this.abx(1))); break;
      case 0x19: this.a = this.nz(this.a | this.rd(this.aby(1))); break;
      case 0x01: this.a = this.nz(this.a | this.rd(this.izx())); break;
      case 0x11: this.a = this.nz(this.a | this.rd(this.izy(1))); break;
      case 0x49: this.a = this.nz(this.a ^ this.rd(this.imm())); break;
      case 0x45: this.a = this.nz(this.a ^ this.rd(this.zp())); break;
      case 0x55: this.a = this.nz(this.a ^ this.rd(this.zpx())); break;
      case 0x4D: this.a = this.nz(this.a ^ this.rd(this.abs())); break;
      case 0x5D: this.a = this.nz(this.a ^ this.rd(this.abx(1))); break;
      case 0x59: this.a = this.nz(this.a ^ this.rd(this.aby(1))); break;
      case 0x41: this.a = this.nz(this.a ^ this.rd(this.izx())); break;
      case 0x51: this.a = this.nz(this.a ^ this.rd(this.izy(1))); break;
      case 0x24: m = this.rd(this.zp()); this.z = (this.a & m) ? 0 : 1; this.n = (m >> 7) & 1; this.v = (m >> 6) & 1; break;
      case 0x2C: m = this.rd(this.abs()); this.z = (this.a & m) ? 0 : 1; this.n = (m >> 7) & 1; this.v = (m >> 6) & 1; break;
      // ---- aritmética
      case 0x69: this.adc(this.rd(this.imm())); break;
      case 0x65: this.adc(this.rd(this.zp())); break;
      case 0x75: this.adc(this.rd(this.zpx())); break;
      case 0x6D: this.adc(this.rd(this.abs())); break;
      case 0x7D: this.adc(this.rd(this.abx(1))); break;
      case 0x79: this.adc(this.rd(this.aby(1))); break;
      case 0x61: this.adc(this.rd(this.izx())); break;
      case 0x71: this.adc(this.rd(this.izy(1))); break;
      case 0xE9: case 0xEB: this.adc(this.rd(this.imm()) ^ 0xFF); break;
      case 0xE5: this.adc(this.rd(this.zp()) ^ 0xFF); break;
      case 0xF5: this.adc(this.rd(this.zpx()) ^ 0xFF); break;
      case 0xED: this.adc(this.rd(this.abs()) ^ 0xFF); break;
      case 0xFD: this.adc(this.rd(this.abx(1)) ^ 0xFF); break;
      case 0xF9: this.adc(this.rd(this.aby(1)) ^ 0xFF); break;
      case 0xE1: this.adc(this.rd(this.izx()) ^ 0xFF); break;
      case 0xF1: this.adc(this.rd(this.izy(1)) ^ 0xFF); break;
      case 0xC9: this.cmp(this.a, this.rd(this.imm())); break;
      case 0xC5: this.cmp(this.a, this.rd(this.zp())); break;
      case 0xD5: this.cmp(this.a, this.rd(this.zpx())); break;
      case 0xCD: this.cmp(this.a, this.rd(this.abs())); break;
      case 0xDD: this.cmp(this.a, this.rd(this.abx(1))); break;
      case 0xD9: this.cmp(this.a, this.rd(this.aby(1))); break;
      case 0xC1: this.cmp(this.a, this.rd(this.izx())); break;
      case 0xD1: this.cmp(this.a, this.rd(this.izy(1))); break;
      case 0xE0: this.cmp(this.x, this.rd(this.imm())); break;
      case 0xE4: this.cmp(this.x, this.rd(this.zp())); break;
      case 0xEC: this.cmp(this.x, this.rd(this.abs())); break;
      case 0xC0: this.cmp(this.y, this.rd(this.imm())); break;
      case 0xC4: this.cmp(this.y, this.rd(this.zp())); break;
      case 0xCC: this.cmp(this.y, this.rd(this.abs())); break;
      // ---- incrementos
      case 0xE6: this.rmw(this.zp(), m => this.nz((m + 1) & 0xFF)); break;
      case 0xF6: this.rmw(this.zpx(), m => this.nz((m + 1) & 0xFF)); break;
      case 0xEE: this.rmw(this.abs(), m => this.nz((m + 1) & 0xFF)); break;
      case 0xFE: this.rmw(this.abx(0), m => this.nz((m + 1) & 0xFF)); break;
      case 0xC6: this.rmw(this.zp(), m => this.nz((m - 1) & 0xFF)); break;
      case 0xD6: this.rmw(this.zpx(), m => this.nz((m - 1) & 0xFF)); break;
      case 0xCE: this.rmw(this.abs(), m => this.nz((m - 1) & 0xFF)); break;
      case 0xDE: this.rmw(this.abx(0), m => this.nz((m - 1) & 0xFF)); break;
      case 0xE8: this.x = this.nz((this.x + 1) & 0xFF); break;
      case 0xC8: this.y = this.nz((this.y + 1) & 0xFF); break;
      case 0xCA: this.x = this.nz((this.x - 1) & 0xFF); break;
      case 0x88: this.y = this.nz((this.y - 1) & 0xFF); break;
      // ---- desplazamientos
      case 0x0A: this.a = this.asl(this.a); break;
      case 0x4A: this.a = this.lsr(this.a); break;
      case 0x2A: this.a = this.rol(this.a); break;
      case 0x6A: this.a = this.ror(this.a); break;
      case 0x06: this.rmw(this.zp(), this.asl); break;
      case 0x16: this.rmw(this.zpx(), this.asl); break;
      case 0x0E: this.rmw(this.abs(), this.asl); break;
      case 0x1E: this.rmw(this.abx(0), this.asl); break;
      case 0x46: this.rmw(this.zp(), this.lsr); break;
      case 0x56: this.rmw(this.zpx(), this.lsr); break;
      case 0x4E: this.rmw(this.abs(), this.lsr); break;
      case 0x5E: this.rmw(this.abx(0), this.lsr); break;
      case 0x26: this.rmw(this.zp(), this.rol); break;
      case 0x36: this.rmw(this.zpx(), this.rol); break;
      case 0x2E: this.rmw(this.abs(), this.rol); break;
      case 0x3E: this.rmw(this.abx(0), this.rol); break;
      case 0x66: this.rmw(this.zp(), this.ror); break;
      case 0x76: this.rmw(this.zpx(), this.ror); break;
      case 0x6E: this.rmw(this.abs(), this.ror); break;
      case 0x7E: this.rmw(this.abx(0), this.ror); break;
      // ---- saltos
      case 0x4C: this.pc = this.abs(); break;
      case 0x6C: a = this.abs(); this.pc = this.rd(a) | (this.rd((a & 0xFF00) | ((a + 1) & 0xFF)) << 8); break;
      case 0x20: a = this.abs(); t = (this.pc - 1) & 0xFFFF; this.push(t >> 8); this.push(t & 0xFF); this.pc = a; break;
      case 0x60: t = this.pop(); t |= this.pop() << 8; this.pc = (t + 1) & 0xFFFF; break;
      case 0x40: this.setP(this.pop()); t = this.pop(); t |= this.pop() << 8; this.pc = t; break;
      case 0x00: this.pc = (this.pc + 1) & 0xFFFF; this.cycles -= 7; this.interrupt(this.nmiPending ? 0xFFFA : 0xFFFE, true); this.nmiPending = false; break;
      case 0x10: this.branch(!this.n); break;
      case 0x30: this.branch(this.n); break;
      case 0x50: this.branch(!this.v); break;
      case 0x70: this.branch(this.v); break;
      case 0x90: this.branch(!this.c); break;
      case 0xB0: this.branch(this.c); break;
      case 0xD0: this.branch(!this.z); break;
      case 0xF0: this.branch(this.z); break;
      // ---- banderas
      case 0x18: this.c = 0; break;
      case 0x38: this.c = 1; break;
      case 0x58: this.i = 0; break;
      case 0x78: this.i = 1; break;
      case 0xB8: this.v = 0; break;
      case 0xD8: this.d = 0; break;
      case 0xF8: this.d = 1; break;
      case 0xEA: break;
      // ---- NOP no oficiales (leen su operando)
      case 0x1A: case 0x3A: case 0x5A: case 0x7A: case 0xDA: case 0xFA: break;
      case 0x80: case 0x82: case 0x89: case 0xC2: case 0xE2: this.imm(); break;
      case 0x04: case 0x44: case 0x64: this.rd(this.zp()); break;
      case 0x14: case 0x34: case 0x54: case 0x74: case 0xD4: case 0xF4: this.rd(this.zpx()); break;
      case 0x0C: this.rd(this.abs()); break;
      case 0x1C: case 0x3C: case 0x5C: case 0x7C: case 0xDC: case 0xFC: this.rd(this.abx(1)); break;
      // ---- LAX / SAX
      case 0xA7: this.a = this.x = this.nz(this.rd(this.zp())); break;
      case 0xB7: this.a = this.x = this.nz(this.rd(this.zpy())); break;
      case 0xAF: this.a = this.x = this.nz(this.rd(this.abs())); break;
      case 0xBF: this.a = this.x = this.nz(this.rd(this.aby(1))); break;
      case 0xA3: this.a = this.x = this.nz(this.rd(this.izx())); break;
      case 0xB3: this.a = this.x = this.nz(this.rd(this.izy(1))); break;
      case 0xAB: this.a = this.x = this.nz(this.rd(this.imm())); break;               // LXA (inestable: como la mayoría de las consolas)
      case 0x87: this.wr(this.zp(), this.a & this.x); break;
      case 0x97: this.wr(this.zpy(), this.a & this.x); break;
      case 0x8F: this.wr(this.abs(), this.a & this.x); break;
      case 0x83: this.wr(this.izx(), this.a & this.x); break;
      // ---- RMW combinados: SLO RLA SRE RRA DCP ISC
      case 0x07: case 0x17: case 0x0F: case 0x1F: case 0x1B: case 0x03: case 0x13:
        a = this.modo(op); this.a = this.nz(this.a | this.rmw(a, this.asl)); break;
      case 0x27: case 0x37: case 0x2F: case 0x3F: case 0x3B: case 0x23: case 0x33:
        a = this.modo(op); this.a = this.nz(this.a & this.rmw(a, this.rol)); break;
      case 0x47: case 0x57: case 0x4F: case 0x5F: case 0x5B: case 0x43: case 0x53:
        a = this.modo(op); this.a = this.nz(this.a ^ this.rmw(a, this.lsr)); break;
      case 0x67: case 0x77: case 0x6F: case 0x7F: case 0x7B: case 0x63: case 0x73:
        a = this.modo(op); this.adc(this.rmw(a, this.ror)); break;
      case 0xC7: case 0xD7: case 0xCF: case 0xDF: case 0xDB: case 0xC3: case 0xD3:
        a = this.modo(op); this.cmp(this.a, this.rmw(a, m => (m - 1) & 0xFF)); break;
      case 0xE7: case 0xF7: case 0xEF: case 0xFF: case 0xFB: case 0xE3: case 0xF3:
        a = this.modo(op); this.adc(this.rmw(a, m => (m + 1) & 0xFF) ^ 0xFF); break;
      // ---- inmediatos raros
      case 0x0B: case 0x2B: this.a = this.nz(this.a & this.rd(this.imm())); this.c = this.n; break;          // ANC
      case 0x4B: this.a = this.lsr(this.a & this.rd(this.imm())); break;                                       // ALR
      case 0x6B: m = this.a & this.rd(this.imm()); this.a = this.nz((m >> 1) | (this.c << 7));                 // ARR
        this.c = (this.a >> 6) & 1; this.v = ((this.a >> 6) ^ (this.a >> 5)) & 1; break;
      case 0xCB: m = this.rd(this.imm()); t = (this.a & this.x) - m; this.c = t >= 0 ? 1 : 0; this.x = this.nz(t & 0xFF); break;  // AXS
      case 0xBB: this.a = this.x = this.sp = this.nz(this.rd(this.aby(1)) & this.sp); break;                 // LAS
      case 0x9C: this.sh(this.x, this.y); break;                                                         // SHY
      case 0x9E: this.sh(this.y, this.x); break;                                                         // SHX
      case 0x9F: a = this.aby(0); this.wr(a, this.a & this.x & (((a >> 8) + 1) & 0xFF)); break;              // AHX
      case 0x93: a = this.izy(0); this.wr(a, this.a & this.x & (((a >> 8) + 1) & 0xFF)); break;
      case 0x9B: this.sp = this.a & this.x; a = this.aby(0); this.wr(a, this.sp & (((a >> 8) + 1) & 0xFF)); break; // TAS
      case 0x8B: this.a = this.nz(this.x & this.rd(this.imm())); break;                                       // XAA
      default:   // KIL/JAM: la CPU se para
        this.jammed = true; this.pc = (this.pc - 1) & 0xFFFF;
        if (this.bus.onJam) this.bus.onJam(op, this.pc);
    }
    // CLI, SEI y PLP cambian la I después de mirar la IRQ: la siguiente instrucción aún usa la vieja
    this.iPoll = (op === 0x58 || op === 0x78 || op === 0x28) ? iOld : this.i;
  }
  // SHY/SHX: escribe R & (byte alto de la base + 1); si cruza de página, ese valor es también el byte alto
  sh(idx, r) {
    const b = this.rd16(this.pc); this.pc = (this.pc + 2) & 0xFFFF;
    const a = (b + idx) & 0xFFFF, v = r & (((b >> 8) + 1) & 0xFF);
    this.dummy((b & 0xFF00) | (a & 0xFF));
    this.wr(((a ^ b) & 0x100) ? ((v << 8) | (a & 0xFF)) : a, v);
  }
  // dirección de los RMW no oficiales según la columna del opcode
  modo(op) {
    switch (op & 0x1F) {
      case 0x07: return this.zp();
      case 0x17: return this.zpx();
      case 0x0F: return this.abs();
      case 0x1F: return this.abx(0);
      case 0x1B: return this.aby(0);
      case 0x03: return this.izx();
      case 0x13: return this.izy(0);
    }
    return 0;
  }
}

module.exports = { CPU };
