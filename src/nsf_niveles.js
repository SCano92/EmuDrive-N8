// EmuDrive N8 — niveles 0-3 de los canales para las barras del reproductor NSF: traducción ciclo a ciclo de
// hdl/rtl/nsf_niveles.v (copia de envolventes, duraciones, contador lineal del triángulo y bytes del DMC, con el
// secuenciador de 240 Hz). Cada ciclo de CPU: `ciclo(w)` con la escritura de ese ciclo (o null), que se aplica a la
// vez que el reloj, como las asignaciones no bloqueantes del Verilog. GPL-3.0-or-later.
'use strict';
const DUR = [10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14, 12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30];
const DPER = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];
const nivel = v => v === 0 ? 0 : v < 6 ? 1 : v < 11 ? 2 : 3;

class Env {
  constructor() { this.halt = 0; this.cvol = 0; this.start = 0; this.v = 0; this.dv = 0; this.dec = 0; this.len = 0; }
  // w0 / w3: dato escrito en el registro 0 / 3 en este ciclo (o -1)
  ciclo(w0, w3, en, qf, hf) {
    const o = { halt: this.halt, v: this.v, start: this.start, dv: this.dv, dec: this.dec, len: this.len };
    if (w0 >= 0) { this.halt = (w0 >> 5) & 1; this.cvol = (w0 >> 4) & 1; this.v = w0 & 15; }
    if (qf) {
      if (o.start) { this.start = 0; this.dec = 15; this.dv = o.v; }
      else if (o.dv === 0) { this.dv = o.v; if (o.dec !== 0) this.dec = o.dec - 1; else if (o.halt) this.dec = 15; }
      else this.dv = o.dv - 1;
    }
    if (hf && !o.halt && o.len !== 0) this.len = o.len - 1;
    if (w3 >= 0 && en) { this.len = DUR[w3 >> 3]; this.start = 1; }
    if (!en) this.len = 0;
  }
  vol() { return this.len === 0 ? 0 : this.cvol ? this.v : this.dec; }
}

class NsfNiveles {
  constructor() {
    this.fc = 0; this.fh = 0; this.en = 0; this.m5en = 0;
    this.p1 = new Env(); this.p2 = new Env(); this.ns = new Env(); this.m1 = new Env(); this.m2 = new Env();
    this.tctl = 0; this.trl = 0; this.tval = 0; this.tlin = 0; this.tlen = 0; this.tper = 0;
    this.drate = 0; this.dloop = 0; this.dlenr = 0; this.draw = 0; this.dq = 0; this.m5raw = 0;
  }
  // a = dirección de la escritura de este ciclo ($4000-$401F, o $5000-$5015 con el MMC5), v = dato; a < 0: ninguna
  ciclo(a, v, eM5) {
    const apu = a >= 0x4000 && a < 0x4020, r = a & 0x1F, m5 = eM5 && a >= 0x5000 && a < 0x5010;
    const qf = this.fc === 7456, hf = qf && this.fh;
    const en = this.en, m5en = this.m5en, tl = { ctl: this.tctl, rl: this.trl, lin: this.tlin, len: this.tlen };
    const dq = this.dq, dtotal = (this.dlenr * 16 + 1) * DPER[this.drate] * 8;
    // secuenciador
    if (apu && r === 0x17) { this.fc = 0; this.fh = 0; } else if (qf) { this.fc = 0; this.fh ^= 1; } else this.fc++;
    if (apu && r === 0x15) this.en = v & 31;
    if (eM5 && a === 0x5015) this.m5en = v & 3;
    const W = (c, k) => c && (r === k) ? v : -1;
    this.p1.ciclo(W(apu, 0x00), W(apu, 0x03), en & 1, qf, hf);
    this.p2.ciclo(W(apu, 0x04), W(apu, 0x07), (en >> 1) & 1, qf, hf);
    this.ns.ciclo(W(apu, 0x0C), W(apu, 0x0F), (en >> 3) & 1, qf, hf);
    const M = k => m5 && (a & 15) === k ? v : -1;
    this.m1.ciclo(M(0), M(3), m5en & 1, qf, hf);
    this.m2.ciclo(M(4), M(7), (m5en >> 1) & 1, qf, hf);
    // triángulo
    if (apu && r === 0x08) { this.tctl = v >> 7; this.tval = v & 0x7F; }
    if (apu && r === 0x0A) this.tper = (this.tper & 0x700) | v;
    if (qf) { if (tl.rl) this.tlin = this.tval; else if (tl.lin !== 0) this.tlin = tl.lin - 1; if (!tl.ctl) this.trl = 0; }
    if (hf && !tl.ctl && tl.len !== 0) this.tlen = tl.len - 1;
    if (apu && r === 0x0B) { this.tper = (this.tper & 0xFF) | ((v & 7) << 8); this.trl = 1; if ((en >> 2) & 1) this.tlen = DUR[v >> 3]; }
    if (!((en >> 2) & 1)) this.tlen = 0;
    // DMC
    if (apu && r === 0x10) { this.drate = v & 15; this.dloop = (v >> 6) & 1; }
    if (apu && r === 0x11) this.draw = v & 0x7F;
    if (apu && r === 0x13) this.dlenr = v;
    if (apu && r === 0x15) { if (!(v & 16)) this.dq = 0; else if (dq === 0) this.dq = dtotal; }
    else if (dq !== 0) this.dq = (dq === 1 && this.dloop) ? dtotal : dq - 1;
    if (eM5 && a === 0x5011) this.m5raw = v;
  }
  // nivel del registro $5810-$5814 / $5823-$5825 (los demás los da el mapper)
  leer(k, eM5) {
    switch (k) {
      case 0x10: return nivel(this.p1.vol());
      case 0x11: return nivel(this.p2.vol());
      case 0x12: return (this.tlen !== 0 && this.tlin !== 0 && this.tper > 1) ? 3 : 0;
      case 0x13: return nivel(this.ns.vol());
      case 0x14: return this.dq !== 0 ? 3 : nivel(this.draw >> 3);
      case 0x23: return eM5 ? nivel(this.m1.vol()) : 0;
      case 0x24: return eM5 ? nivel(this.m2.vol()) : 0;
      case 0x25: return eM5 ? nivel(this.m5raw >> 4) : 0;
    }
    return 0;
  }
}
module.exports = { NsfNiveles, nivel };
