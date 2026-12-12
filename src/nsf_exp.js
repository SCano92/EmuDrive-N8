// EmuDrive N8 — el reproductor NSF del 107.RBF (OpenFirmware nsf4): mapper 31 + los chips de sonido que declare el
// NSF, como hdl/rtl/mapper_nsf.v. El OS pasa los chips en el reg 134: bit 2 VRC6, 4 MMC5, 5 N163, 6 5B.
// Para el reproductor: 1 KiB de RAM en $5400-$57FF (PRG-RAM 0x2400) y, en $5800-$5802, los canales de los chips que
// suenan (copias de los registros, la misma lógica que el Verilog).
// 109.RBF (OpenFirmware, NSF con el chip del FDS): el mismo reproductor con el FDS (fds_snd.js) en lugar de los otros
// chips, RAM en $6000-$DFFF (la SRAM PRG) y bancos también en $5FF6/$5FF7. EmuDrive no sabe qué RBF cargó el OS: lo
// reconoce porque el OS deja la cabecera del NSF en 0x7FE80 y, en 0x7FF00, los chips que suenan con el FDS.
// Cada chip es una instancia de su mapper de EmuDrive que solo recibe las escrituras de sus registros de sonido.
//
// El 108.RBF (OpenFirmware, mapper_nsf_vrc7.v) es el mismo reproductor con el VRC7 en lugar de los otros cuatro chips:
// el OS lo carga para los NSF que solo declaran el VRC7 y deja en la SRAM, en 0x7FF00, los chips que suenan con el RBF
// elegido: $02 (el VRC7) solo con el 108. Así lo reconoce EmuDrive (además de la cabecera NESM en 0x7FE80). Con él:
// $9010 índice / $9030 dato al VRC7 de EmuDrive (vrc7.js, el del mapper 85), $5803 canales FM que suenan y
// $5838-$583D nivel de los canales FM (tecla y volumen de $20-$25 / $30-$35, como mapper_nsf.v con VRC7 = 1).
//
// $5804 (escritura, OpenFirmware PR #5 de SCano92, en los tres RBF): D0 = 1 es el silencio de la pausa del
// reproductor. La salida de los chips de expansión se queda en su nivel de reposo (en EmuDrive, 0: todos los chips
// dan 0 en silencio) pero los chips siguen andando, así que al quitar la pausa la música sigue donde estaba. El
// NSFPLAY.BIN lo pone en la pausa y lo quita al seguir y al cambiar de pista; el RESET lo borra (EmuDrive vuelve al
// menú y el mapper se crea de nuevo).
// GPL-3.0-or-later.
'use strict';
const { MAPPERS, Mapper } = require('./mappers');
const { NsfNiveles, nivel } = require('./nsf_niveles');
const { FDSSnd } = require('./fds_snd');
const U_FDS = 0.0056 / 8 / 339 * 16 * 43;        // como el 254 (mappers_f3.js): ganancia base del FDS

class NSFX extends Mapper {
  constructor(c) {
    super(c); this.needsClock = true;
    this.r = new Uint8Array(8); this.r[3] = 0xFF; this.r[7] = 0xFF;
    this.n4 = Math.max(1, c.prgSize >> 12); this.o4 = Array.from(this.r, b => (b % this.n4) << 12);
    this.exram = new Uint8Array(0x400); this.ma = 0xFF; this.mb = 0xFF;
    this.niv = new NsfNiveles(); this.pend = null; this.nv = new Uint8Array(8);
    this.v6 = null; this.a = { v6v: [0, 0], v6r: 0, v6e: 0, v6h: 0, sel: 0, mix: 0x3F, b5v: [0, 0, 0], m5c: [0, 0], m5en: 0, pcm: 0, nch: 0, nvol: 0 };
    const cfg = c.cfg;
    this.eF = NSFX.es109(c.prg); this.e7 = !this.eF && NSFX.es108(c.prg);
    const otro = this.eF || this.e7;
    this.eV6 = !otro && !!(cfg & 4); this.eM5 = !otro && !!(cfg & 0x10); this.eN = !otro && !!(cfg & 0x20); this.e5B = !otro && !!(cfg & 0x40);
    this.fr = 0; this.fkey = 0; this.fvol = new Uint8Array(6).fill(15);
    this.o67 = [0, 0]; this.fds = this.eF ? new FDSSnd() : null; this.mudo = 0;
    const sub = id => MAPPERS[id]({ prg: new Uint8Array(0x8000), chr: new Uint8Array(0x2000), wram: new Uint8Array(0x20000),
      ciram: new Uint8Array(0x1000), prgSize: 0x8000, chrSize: 0x2000, chrRam: true, cfg: 0, irq: () => {},
      cycles: c.cycles, ppuTime: c.ppuTime, ppu: c.ppu });
    this.chips = [];
    if (this.eV6) this.chips.push(this.v6 = sub(24));
    if (this.eM5) this.chips.push(this.m5 = sub(5));
    if (this.eN) this.chips.push(this.n1 = sub(19));
    if (this.e5B) this.chips.push(this.b5 = sub(69));
    if (this.e7) this.chips.push(this.v7 = sub(85));
  }
  // ¿el 108.RBF? La cabecera del NSF en 0x7FE80 y, en 0x7FF00, los chips que suenan: solo el VRC7 ($02)
  static es108(prg) {
    if (!prg || prg.length < 0x80000) return false;
    const f = [0x4E, 0x45, 0x53, 0x4D, 0x1A];
    for (let i = 0; i < 5; i++) if (prg[0x7FE80 + i] !== f[i]) return false;
    return prg[0x7FF00] === 0x02;
  }
  // ¿el 109.RBF? La misma cabecera y, en 0x7FF00, el FDS (bit 2) entre los chips que suenan
  static es109(prg) {
    if (!prg || prg.length < 0x80000) return false;
    const f = [0x4E, 0x45, 0x53, 0x4D, 0x1A];
    for (let i = 0; i < 5; i++) if (prg[0x7FE80 + i] !== f[i]) return false;
    return !!(prg[0x7FF00] & 4);
  }
  read(a) {
    if (a >= 0x8000) return this.prg[this.o4[(a >> 12) & 7] | (a & 0xFFF)];
    if (this.eF && a >= 0x6000) return this.prg[this.o67[(a >> 12) & 1] | (a & 0xFFF)];
    if (a >= 0x6000) return this.wram[a & 0x1FFF];
    if (a >= 0x5400 && a < 0x5800) return this.wram[0x2400 | (a & 0x3FF)];
    if (a >= 0x5800 && a < 0x5804) return this.act(a & 3);
    if (a >= 0x5810 && a < 0x5840) return this.nivelCanal(a & 0x3F);
    if (this.eM5) {
      if (a >= 0x5C00) return this.exram[a & 0x3FF];
      if (a === 0x5205) return (this.ma * this.mb) & 0xFF;
      if (a === 0x5206) return (this.ma * this.mb) >> 8;
      if (a === 0x5010 || a === 0x5015) return this.m5.read(a);
    }
    if (this.eN && a >= 0x4800 && a < 0x5000) return this.n1.read(a);
    return a >> 8;                    // (FDS: sus lecturas de $40xx no llegan a la CPU en el N8 de NES)
  }
  // escrituras en el sonido de la consola ($4000-$401F): el cartucho las ve pasar (n8.js)
  espiaApu(a, v) { this.pend = [a, v]; }
  write(a, v) {
    if (a === 0x5804) { this.mudo = v & 1; return; }                      // el silencio de la pausa
    if (this.eF) {
      if (a >= 0x6000 && a < 0xE000) { this.prg[a < 0x8000 ? this.o67[(a >> 12) & 1] | (a & 0xFFF) : this.o4[(a >> 12) & 7] | (a & 0xFFF)] = v; return; }
      if (a === 0x5FF6 || a === 0x5FF7) { this.o67[a & 1] = (v % this.n4) << 12; return; }
      if (a >= 0x4040 && a < 0x4100) { this.fds.escribir(a, v); return; }
    }
    this.sombra(a, v);
    if (this.eM5 && a >= 0x5000 && a <= 0x5015) this.pend = [a, v];
    if (a >= 0x8000) {
      if (this.eV6 && a >= 0x9000 && a < 0xC000) this.v6.write(a, v);
      if (this.eN && a >= 0xF800) this.n1.write(a, v);
      if (this.e5B && a >= 0xC000) this.b5.write(a & 0xE000, v);
      if (this.e7 && (a & 0xF010) === 0x9010) this.v7.write(a, v);        // $9010 / $9030
      return;
    }
    if (a >= 0x6000) { this.wram[a & 0x1FFF] = v; return; }
    if (a >= 0x5400 && a < 0x5800) { this.wram[0x2400 | (a & 0x3FF)] = v; return; }
    if (a >= 0x5FF8) { this.r[a & 7] = v; this.o4[a & 7] = (v % this.n4) << 12; return; }
    if (this.eM5) {
      if (a >= 0x5C00) { this.exram[a & 0x3FF] = v; return; }
      if (a === 0x5205) { this.ma = v; return; }
      if (a === 0x5206) { this.mb = v; return; }
      if (a >= 0x5000 && a <= 0x5015) { this.m5.write(a, v); return; }
    }
    if (this.eN && a >= 0x4800 && a < 0x5000) this.n1.write(a, v);
  }
  // copias de los registros para $5800-$5802 (como mapper_nsf.v y snd_n163.v)
  sombra(a, v) {
    const A = this.a;
    if (this.e7 && (a & 0xF010) === 0x9010) {
      if (!(a & 0x20)) this.fr = v;
      else if ((this.fr & 15) < 6) {
        const k = this.fr & 7;
        if ((this.fr >> 4) === 2) this.fkey = (v & 0x10) ? this.fkey | (1 << k) : this.fkey & ~(1 << k);
        else if ((this.fr >> 4) === 3) this.fvol[k] = v & 15;
      }
    }
    if (this.eV6 && a >= 0x9000 && a < 0xC000) {
      const k = ((a >> 12) << 2) | (a & 3);
      switch (k) {
        case 0x24: A.v6v[0] = v & 15; break; case 0x26: A.v6e = (A.v6e & 6) | (v >> 7); break; case 0x27: A.v6h = v & 1; break;
        case 0x28: A.v6v[1] = v & 15; break; case 0x2A: A.v6e = (A.v6e & 5) | ((v >> 7) << 1); break;
        case 0x2C: A.v6r = v & 0x3F; break; case 0x2E: A.v6e = (A.v6e & 3) | ((v >> 7) << 2); break;
      }
    }
    if (this.e5B && a >= 0xC000) {
      if (a < 0xE000) A.sel = v & 15;
      else if (A.sel === 7) A.mix = v & 0x3F; else if (A.sel >= 8 && A.sel <= 10) A.b5v[A.sel - 8] = v & 0x1F;
    }
    if (this.eM5) {
      if (a === 0x5000) A.m5c[0] = v & 0x1F; else if (a === 0x5004) A.m5c[1] = v & 0x1F;
      else if (a === 0x5015) A.m5en = v & 3; else if (a === 0x5011) A.pcm = v ? 1 : 0;
    }
    if (this.eN && a >= 0x4800 && a < 0x5000) {
      const p = this.n1.sAddr;
      if (p === 0x7F) A.nch = (v >> 4) & 7;
      if ((p & 0x40) && (p & 7) === 7) { const k = (p >> 3) & 7; A.nvol = (v & 15) ? A.nvol | (1 << k) : A.nvol & ~(1 << k); this.nv[k] = v & 15; }
    }
  }
  act(r) {
    const A = this.a;
    if (r === 0) {
      let b = 0;
      if (this.eV6 && !A.v6h) b |= ((A.v6e & 1) && A.v6v[0] ? 1 : 0) | ((A.v6e & 2) && A.v6v[1] ? 2 : 0) | ((A.v6e & 4) && A.v6r ? 4 : 0);
      if (this.e5B) for (let k = 0; k < 3; k++) if ((!((A.mix >> k) & 1) || !((A.mix >> (k + 3)) & 1)) && A.b5v[k]) b |= 8 << k;
      if (this.eM5) for (let k = 0; k < 2; k++) if (((A.m5en >> k) & 1) && (!(A.m5c[k] & 0x10) || (A.m5c[k] & 15))) b |= 0x40 << k;
      return b;
    }
    if (r === 1) return this.eM5 ? A.pcm : 0;
    if (r === 3) { if (!this.e7) return 0; let b = 0; for (let k = 0; k < 6; k++) if (((this.fkey >> k) & 1) && this.fvol[k] !== 15) b |= 1 << k; return b; }
    if (r === 2) { if (!this.eN) return 0; let b = 0; for (let k = 0; k < 8; k++) if (((A.nvol >> k) & 1) && k >= 7 - A.nch) b |= 1 << k; return b; }
    return 0;
  }
  // $5810-$583F: nivel 0-3 de cada canal (mapper_nsf.v)
  nivelCanal(k) {
    const A = this.a;
    if (k >= 0x10 && k <= 0x14 || k >= 0x23 && k <= 0x25) return this.niv.leer(k, this.eM5);
    const v6 = (b, val) => (this.eV6 && !A.v6h && ((A.v6e >> b) & 1)) ? nivel(val) : 0;
    const b5 = c => (this.e5B && (!((A.mix >> c) & 1) || !((A.mix >> (c + 3)) & 1))) ? ((A.b5v[c] & 16) ? 3 : nivel(A.b5v[c] & 15)) : 0;
    switch (k) {
      case 0x20: return v6(0, A.v6v[0]);
      case 0x21: return v6(1, A.v6v[1]);
      case 0x22: return v6(2, A.v6r >> 2);
      case 0x26: return b5(0); case 0x27: return b5(1); case 0x28: return b5(2);
    }
    if (k >= 0x38 && k <= 0x3D) { const c = k - 0x38; return (this.e7 && ((this.fkey >> c) & 1)) ? nivel(15 - this.fvol[c]) : 0; }
    if (k >= 0x30 && k <= 0x37) { const c = k & 7; return (this.eN && c >= 7 - A.nch) ? nivel(this.nv[c]) : 0; }
    if (k === 0x3E && this.eF) { const g = this.fds.onda_parada ? 0 : this.fds.v_gan; return nivel(g > 30 ? 15 : g >> 1); }
    return 0;
  }
  cpuClock() {
    if (this.pend) { this.niv.ciclo(this.pend[0], this.pend[1], this.eM5); this.pend = null; } else this.niv.ciclo(-1, 0, this.eM5); for (const s of this.chips) if (s.needsClock) s.cpuClock(); if (this.fds) this.fds.reloj(); }
  // la salida de 10 bits del Verilog (snd de mapper_nsf.v) en el 108 y el 109: para verificar/js_sonido.js
  salida() {
    if (this.e7) { if (this.mudo) return 512; const l = 512 + (this.v7.fm.sample >> 4); return l < 0 ? 0 : l > 1023 ? 1023 : l; }
    if (this.eF) return this.mudo ? 0 : this.fds.out << 4;
    return 0;
  }
  audio() { if (this.mudo) return 0; let s = 0; for (const k of this.chips) s += k.audio(); if (this.fds) s += this.fds.out * U_FDS; return s; }
}
module.exports = { NSFX };
