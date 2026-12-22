// EmuDrive N8 — mappers de la fase 3: VRC7 (85) con su FM, Famicom Disk System (254 del N8), J.Y. Company (90/209/211),
// 35, 116, los piratas 59/83/253 y los de IRQ por líneas 91/117/222. Siguen hdl/rtl/*.v del OpenFirmware 1.1.0.
// GPL-3.0-or-later.
'use strict';
const { Mapper } = require('./mappers');
const { VRC7FM } = require('./vrc7');
const { FDSSnd } = require('./fds_snd');

const MIR = ['v', 'h', '0', '1'];
const bit = (x, n) => (x >> n) & 1;
// unidad del sonido de expansión de EmuDrive por (nivel de 10 bits x ganancia de n8_top.v): el VRC6 da 0,0056 por
// paso de 6 bits (8 niveles) con ganancia 339
const U = 0.0056 / 8 / 339;

class Base extends Mapper {
  constructor(c, id) { super(c, id); this.id = id; this.hv = (c.cfg & 1) ? 0 : 1; }
  // con CHR-RAM: fija (la mayoría) o con los 3 bits bajos del banco (VRC7 y piratas), como el Verilog
  chr1(s, b) { super.chr1(s, this.c.chrRam ? (this.ramBanca ? b & 7 : s) : b); }
  setMir(m) { if (this.c.cfg & 8) this.mirror('4'); else this.mirror(MIR[m & 3]); }
}
// filtro de A12 como a12_filter.v (A12 baja ≥ 9 puntos); `raw` cuenta todas las subidas
class A12 {
  constructor(m, umbral) { this.m = m; this.u = umbral; this.v = 0; this.low = -1e9; }
  ve(a) {
    const hi = (a & 0x1000) !== 0, now = this.m.c.ppuTime(); let r = 0;
    if (hi) { if (!this.v && now - this.low >= this.u) r = 1; this.v = 1; }
    else if (this.v) { this.v = 0; this.low = now; }
    return r;
  }
}

// =========================================================================================== 85 (VRC7)
class VRC7 extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true; this.ramBanca = true;
    this.p = [0, 0, 0]; this.cc = new Uint8Array(8); this.ctl = 0; this.fmReg = 0; this.div = 0; this.fm = new VRC7FM();
    this.rl = 0; this.cnt = 0; this.en = false; this.ack = false; this.cyc = false; this.pre = 341;
    this.wramOn = false; this.upd();
  }
  writeReg(a, v) {
    const page = (a >> 12) & 7, sub = bit(a, 3) | bit(a, 4);
    if (page === 1 && (a & 0x10) && !(this.ctl & 0x40)) { if (a & 0x20) this.fm.write(this.fmReg, v); else this.fmReg = v; }
    if ((a & 0x20) || (page === 1 && (a & 0x10))) return;
    switch ((page << 1) | sub) {
      case 0: this.p[0] = v & 0x3F; break; case 1: this.p[1] = v & 0x3F; break; case 2: this.p[2] = v & 0x3F; break;
      case 4: case 5: case 6: case 7: case 8: case 9: case 10: case 11: this.cc[((page - 2) << 1) | sub] = v; break;
      case 12: this.ctl = v; break;
      case 13: this.rl = v; break;
      case 14: this.ack = !!(v & 1); this.cyc = !!(v & 4); this.en = !!(v & 2); if (v & 2) { this.cnt = this.rl; this.pre = 341; } this.setIrq(false); break;
      case 15: this.en = this.ack; this.setIrq(false); break;
    }
    this.upd();
  }
  upd() { for (let w = 0; w < 3; w++) this.prg8(w, this.p[w]); this.prg8(3, 0x3F); for (let s = 0; s < 8; s++) this.chr1(s, this.cc[s]); this.wramOn = !!(this.ctl & 0x80); this.setMir(this.ctl & 3); }
  cpuClock() {
    if (this.en) {
      if (this.cyc || this.pre <= 3) { if (this.cnt === 0xFF) { this.cnt = this.rl; this.setIrq(true); } else this.cnt++; this.pre += 338; }
      else this.pre -= 3;
    }
    if (++this.div === 36) { this.div = 0; this.fm.tick(); }
  }
  audio() { if (this.ctl & 0x40) return 0; let l = 512 + (this.fm.sample >> 4); l = l < 0 ? 0 : l > 1023 ? 1023 : l; return (l - 512) * 547 * U; }
}

// =========================================================================================== 254 (FDS del N8)
// Memoria (mapper_fds.v): SRAM PRG con las caras del disco (64 KiB cada una), el parche en 0x7D000 y la BIOS del
// usuario en 0x7E000; RAM del FDS de 32 KiB en los bancos 0-3 de la PRG-RAM ($6000-$DFFF).
const FOTOGRAMA = 29781;
class FDS extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true; this.snd = new FDSSnd();
    this.recarga = 0; this.cuenta = 0; this.rep = 0; this.act = 0; this.irqf = 0; this.disco = 1; this.sonido = 1; this.mh = 0;
    this.ventana = 0; this.cabeza = 0; this.apoyo = 0; this.boton = 0; this.sinBoton = 0; this.visto = 0; this.padB = 0; this.padI = 0;
    this.nCaras = 1; this.cara = 0; this.pre = 0; this.espera = 77; this.hueco = 100; this.fueraCta = 0; this.lecturas = 0; this.fuera = 0;
    this.wsnd = -1; this.mirror('v');
  }
  famicom() { return this.c.modo ? this.c.modo() !== 'nes' : true; }   // en la Famicom y los famiclones sí llegan
  dirPrg(a) {
    if (a >= 0xE000) return 0x7E000 | (a & 0x1FFF);
    if (a >= 0x5000 && a < 0x6000) return 0x7D000 | (a & 0xFFF);
    return -1;
  }
  dirRam(a) { return a >= 0x6000 && a < 0xE000 ? (((a < 0x8000 ? 0 : ((a >> 13) & 3) + 1) << 13) | (a & 0x1FFF)) : -1; }
  dirVentana(a) { return (this.ventana && a >= 0x4800 && a < 0x4C00) ? (this.cara << 16) | (this.cabeza & 0xFC00) | (a & 0x3FF) : -1; }
  read(a) {
    let o = this.dirPrg(a); if (o >= 0) return this.prg[o];
    o = this.dirRam(a); if (o >= 0) return this.wram[o];
    o = this.dirVentana(a); if (o >= 0) return this.prg[o];
    return this.readLow(a);
  }
  readLow(a) {
    const ob = a >> 8, lo = a & 0xFF;
    if (ob === 0x40) {
      // $40xx: en el N8 de NES estas lecturas no llegan a la CPU (bus abierto), pero la FPGA las ve igual
      let v = ob, conduce = false;
      if (lo === 0x30 && this.disco) { v = (ob & 0x24) | (this.mh << 3) | this.irqf; conduce = true; }
      else if (lo === 0x32 && this.disco) { v = ob & 0xF8; conduce = true; }
      else if (lo === 0x33 && this.disco) { v = 0x80 | (ob & 0x7F); conduce = true; }
      else if (this.sonido && ((lo >> 6) === 1 || lo === 0x90 || lo === 0x92)) { v = (ob & 0xC0) | this.snd.lee(lo); conduce = true; }
      if (lo === 0x30) { this.irqf = 0; this.setIrq(false); }
      return conduce && this.famicom() ? v : ob;
    }
    if (ob === 0x42) {
      switch (lo) {
        case 0x12: return this.cara;
        case 0x13: return this.cabeza & 0xFF;
        case 0x14: return this.cabeza >> 8;
        case 0x16: return this.apoyo;
        case 0x17: return this.boton;
        case 0x2E: { const v = (ob & 0x24) | (this.mh << 3) | this.irqf; this.irqf = 0; this.setIrq(false); return v; }
        case 0x30: this.lee4230(); return 0x40 | (this.fuera ? 7 : 0);
        case 0x31: return 0x80 | (ob & 0x7F);
      }
    }
    return ob;
  }
  lee4230() {
    if (this.fuera) return;
    const h = this.hueco; this.hueco = 0;
    if (h === 100) this.lecturas = 0;
    else if (this.lecturas === 20) { if (this.espera === 0) this.sacar(); }
    else this.lecturas++;
  }
  sacar() { this.fuera = 1; this.fueraCta = 77; this.lecturas = 0; this.hueco = 100; }
  write(a, v) {
    let o = this.dirRam(a); if (o >= 0) { this.wram[o] = v; return; }
    o = this.dirVentana(a); if (o >= 0) { this.prg[o] = v; return; }
    const ob = a >> 8, lo = a & 0xFF;
    if (ob === 0x40) {
      switch (lo) {
        case 0x20: this.recarga = (this.recarga & 0xFF00) | v; break;
        case 0x21: this.recarga = (this.recarga & 0xFF) | (v << 8); break;
        case 0x22: this.rep = v & 1; this.act = (v & 2) && this.disco ? 1 : 0; if (this.act) this.cuenta = this.recarga; else { this.irqf = 0; this.setIrq(false); } this.saltar = 1; break;
        case 0x23: this.disco = v & 1; this.sonido = (v >> 1) & 1; if (!(v & 1)) { this.act = 0; this.irqf = 0; this.setIrq(false); } break;
        case 0x25: if (this.disco) { this.mh = (v >> 3) & 1; this.mirror(this.mh ? 'h' : 'v'); } break;
        case 0x16: this.padI = 0; break;
      }
      if (this.sonido && lo >= 0x40) this.snd.escribir(lo, v);   // la escritura del ciclo va antes de su reloj
    } else if (ob === 0x42) {
      switch (lo) {
        case 0x10: this.ventana = v & 1; break;
        case 0x12: this.cara = v & 7; break;
        case 0x13: this.cabeza = (this.cabeza & 0xFF00) | v; this.espera = 77; break;
        case 0x14: this.cabeza = (this.cabeza & 0xFF) | (v << 8); this.espera = 77; break;
        case 0x15: this.cabeza = (this.cabeza + 1) & 0xFFFF; this.espera = 77; break;
        case 0x16: this.apoyo = v; break;
        case 0x17: this.visto = 1; break;
        case 0x18: this.sacar(); break;
        case 0x19: this.nCaras = v & 7; break;
      }
    }
  }
  // el mando 1, espiado (n8.js): B es la 2.ª lectura de $4016 tras el strobe y Select la 3.ª
  espia(a, v, esc) {
    if (a !== 0x4016) return;
    if (esc) { this.padI = 0; return; }
    if (this.padI === 8) return;
    const b = (v & 3) ? 1 : 0;
    if (this.padI === 1) this.padB = b;
    if (this.padI === 2 && this.padB && b) this.visto = 1;
    this.padI++;
  }
  chrRead(a) { return this.chr[a & 0x1FFF]; }
  chrWrite(a, v) { this.chr[a & 0x1FFF] = v; }
  cpuClock() {
    if (this.pre === FOTOGRAMA - 1) {
      this.pre = 0;
      if (this.espera) this.espera--;
      if (this.hueco !== 100) this.hueco++;
      if (this.fuera) { if (this.fueraCta === 0) { this.fuera = 0; this.espera = 234; } else this.fueraCta--; }
      const v = this.visto; this.visto = 0;
      if (v) {
        this.sinBoton = 0;
        if (this.boton !== 45) { if (this.boton === 44) { this.cara = this.cara + 1 >= this.nCaras ? 0 : this.cara + 1; this.sacar(); } this.boton++; }
      } else if (this.sinBoton === 10) this.boton = 0; else this.sinBoton++;
    } else this.pre++;
    // temporizador (la escritura en $4022 de este ciclo ya lo cargó)
    if (this.saltar) this.saltar = 0;
    else if (this.act) { if (this.cuenta === 0) { this.irqf = 1; this.setIrq(true); this.cuenta = this.recarga; if (!this.rep) this.act = 0; } else this.cuenta--; }
    this.snd.reloj();
  }
  audio() { return this.snd.out * 16 * 43 * U; }
}

// =========================================================================================== 90 209 211 (J.Y. Company)
class JY extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = true;
    this.pb = new Uint8Array(4); this.cb = new Uint16Array(8); this.nb = new Uint16Array(4);
    this.mode = 0; this.mirr = 0; this.memctl = 0; this.outer = 0; this.mul0 = 0; this.mul1 = 0; this.scratch = 0; this.chrblk = 0;
    this.ramBanca = true;
    this.imode = 0; this.pre = 0; this.count = 0; this.ixor = 0; this.en = 0; this.pend = 0; this.latch = [0, 0]; this.a12v = 0;
    this.upd();
  }
  tick() {
    const d = this.imode >> 6; if (d !== 1 && d !== 2) return;
    const pm = (this.imode & 4) ? 7 : 0xFF, up = d === 1;
    const wrap = up ? (this.pre & pm) === pm : (this.pre & pm) === 1;
    const np = up ? this.pre + 1 : this.pre - 1;
    this.pre = ((this.pre & ~pm) | (np & pm)) & 0xFF;
    if (wrap) {
      if (up) { if (this.count === 0xFF && this.en) this.pend = 1; this.count = (this.count + 1) & 0xFF; }
      else { if (this.count === 0 && this.en) this.pend = 1; this.count = (this.count - 1) & 0xFF; }
      this.setIrq(!!this.pend);
    }
  }
  write(a, v) {
    if ((this.imode & 3) === 3) this.tick();
    if (a >= 0x8000) {
      const k = a & 7;
      switch ((a >> 12) & 7) {
        case 0: this.pb[a & 3] = v & 0x7F; break;
        case 1: this.cb[k] = (this.cb[k] & 0xFF00) | v; break;
        case 2: this.cb[k] = (this.cb[k] & 0xFF) | (v << 8); break;
        case 3: { const n = a & 3; if (a & 4) this.nb[n] = (this.nb[n] & 0xFF) | (v << 8); else this.nb[n] = (this.nb[n] & 0xFF00) | v; break; }
        case 4:
          switch (k) {
            case 0: this.en = v & 1; if (!(v & 1)) { this.pend = 0; this.pre = 0; } break;
            case 1: this.imode = v; break;
            case 2: this.en = 0; this.pend = 0; this.pre = 0; break;
            case 3: this.en = 1; break;
            case 4: this.pre = v ^ this.ixor; break;
            case 5: this.count = v ^ this.ixor; break;
            case 6: this.ixor = v; break;
          }
          this.setIrq(!!this.pend); break;
        case 5: if (!(a & 4)) switch (a & 3) { case 0: this.mode = v; break; case 1: this.mirr = v; break; case 2: this.memctl = v; break; case 3: this.outer = v; this.chrblk = (v & 0x20) ? 0 : 1; break; } break;
      }
      this.upd(); return;
    }
    if (a >= 0x5000 && a < 0x6000) { if (a & 0x800) switch (a & 3) { case 0: this.mul0 = v; break; case 1: this.mul1 = v; break; case 3: this.scratch = v; break; } return; }
    if (a >= 0x6000 && !(this.mode & 0x80) && (this.c.cfg & 2)) this.wram[a & 0x1FFF] = v;
  }
  read(a) {
    if (a >= 0x8000) return super.read(a);
    if (a >= 0x6000) {
      if (this.mode & 0x80) return this.prg[((this.b6 % this.prgN) << 13) | (a & 0x1FFF)];
      return (this.c.cfg & 2) ? this.wram[a & 0x1FFF] : a >> 8;
    }
    if (a >= 0x5000) {
      if (!(a & 0x800)) return 0;
      const p = this.mul0 * this.mul1;
      switch (a & 3) { case 0: return p & 0xFF; case 1: return p >> 8; case 3: return this.scratch; default: return a >> 8; }
    }
    return a >> 8;
  }
  inv(b) { return (bit(b, 0) << 6) | (bit(b, 1) << 5) | (bit(b, 2) << 4) | (bit(b, 4) << 2) | (bit(b, 5) << 1) | bit(b, 6); }
  bancoChr(s) {
    const m = (this.mode >> 3) & 3, a12 = s >> 2;
    let idx, cm, sh;
    if (m === 0) { idx = 0; cm = 0x1F; sh = 5; }
    else if (m === 1) { idx = this.id === 209 ? (a12 << 2) | (this.latch[a12] << 1) : a12 ? 4 : 0; cm = 0x3F; sh = 6; }
    else if (m === 2) { idx = (s >> 1) << 1; cm = 0x7F; sh = 7; }
    else { idx = s; cm = 0xFF; sh = 8; }
    if (m >= 2 && (this.outer & 0x80) && (idx === 2 || idx === 3)) idx -= 2;
    const blk = (((this.outer >> 2) & 6) | (this.outer & 1));
    const r = this.chrblk ? ((this.cb[idx] & 0xFF & cm) | (blk << sh)) : this.cb[idx];
    return (m === 0 ? ((r & 63) << 3) | s : m === 1 ? ((r & 127) << 2) | (s & 3) : m === 2 ? ((r & 255) << 1) | (s & 1) : r) & 0x1FF;
  }
  upd() {
    const inv = (this.mode & 3) === 3, p = [0, 1, 2, 3].map(i => inv ? this.inv(this.pb[i]) : this.pb[i]), m2 = this.mode & 4;
    for (let w = 0; w < 4; w++) {
      let b;
      switch (this.mode & 3) {
        case 0: b = (m2 ? p[3] : 0x3C) + w; break;
        case 1: b = (w & 2) ? (m2 ? p[3] : 0x3E) + (w & 1) : (p[1] << 1) + (w & 1); break;
        default: b = w === 3 ? (m2 ? p[3] : 0x3F) : p[w];
      }
      this.prg8(w, b & 0x3F);
    }
    const p3 = p[3];
    this.b6 = ((this.mode & 3) === 0 ? (p3 << 2) + 3 : (this.mode & 3) === 1 ? (p3 << 1) + 1 : p3) & 0x3F;
    for (let s = 0; s < 8; s++) this.chr1(s, this.bancoChr(s));
    this.ext = (this.id === 211 || (this.mode & 0x20)) && this.id !== 90;
    if (this.ext) for (let n = 0; n < 4; n++) this.ntOff[n] = (this.nb[n] & 1) << 10;
    else if (this.mirr & 2) this.mirror((this.mirr & 1) ? '1' : '0');
    else this.mirror((this.mirr & 1) ? 'h' : 'v');
  }
  chrRead(a) {
    if ((this.imode & 3) === 2) this.tick();
    const v = this.chr[this.chrOff[a >> 10] | (a & 0x3FF)];
    if (this.id === 209) { const m = a & 0xFF8; if (m === 0xFD8 || m === 0xFE8) { this.latch[(a >> 12) & 1] = m === 0xFE8 ? 1 : 0; this.upd(); } }
    return v;
  }
  chrWrite(a, v) { if (this.c.chrRam && (this.memctl & 0x40)) this.chr[this.chrOff[a >> 10] | (a & 0x3FF)] = v; }
  ntRead(a) {
    if ((this.imode & 3) === 2) this.tick();
    if (this.ext) { const n = (a >> 10) & 3; if ((this.mode & 0x40) || bit(this.nb[n], 7) !== bit(this.memctl, 7)) return this.chr[(((this.nb[n] & 0x1FF) % this.chrN) << 10) | (a & 0x3FF)]; }
    return super.ntRead(a);
  }
  a12(a) { const h = (a >> 12) & 1; if (h && !this.a12v && (this.imode & 3) === 1) this.tick(); this.a12v = h; }
  cpuClock() { if ((this.imode & 3) === 0) this.tick(); }
}

// =========================================================================================== 35
class M35 extends Base {
  constructor(c, id) { super(c, id); this.pr = [0xFF, 0xFF, 0xFF, 0xFF]; this.ch = new Uint8Array(8); this.mh = this.hv; this.rl = 0; this.cnt = 0; this.en = 0; this.f = new A12(this, 9); this.upd(); }
  writeReg(a, v) {
    const x = a & 0x7007;
    if ((x >> 12) === 0 && !(x & 4)) this.pr[x & 3] = v;
    else if ((x >> 12) === 1) this.ch[x & 7] = v;
    else if (x === 0x4002) { this.en = 0; this.setIrq(false); }
    else if (x === 0x4003) this.en = 1;
    else if (x === 0x4005) { this.rl = v; this.cnt = v; }
    else if (x === 0x5001) this.mh = v & 1;
    this.upd();
  }
  read(a) { if (a >= 0x6000 && a < 0x8000 && !(this.c.cfg & 2)) return a >> 8; return super.read(a); }
  write(a, v) { if (a >= 0x6000 && a < 0x8000) { if (this.c.cfg & 2) this.wram[a & 0x1FFF] = v; return; } super.write(a, v); }
  upd() { for (let w = 0; w < 4; w++) this.prg8(w, this.pr[w] & 0x3F); for (let s = 0; s < 8; s++) this.chr1(s, this.ch[s]); this.setMir(this.mh); }
  a12(a) { if (this.f.ve(a) && this.en) { if (this.cnt === 1) { this.setIrq(true); this.en = 0; } this.cnt = (this.cnt - 1) & 0xFF; } }
}

// =========================================================================================== 91 117 222
class Scan4 extends Base {
  constructor(c, id) { super(c, id); this.pr = [0xFC, 0xFD, 0xFE, 0xFF]; this.ch = new Uint8Array(8); this.outer = 0; this.mh = this.hv; this.en = 0; this.rl = 0; this.cnt = 0; this.armed = 0; this.f = new A12(this, 9); this.upd(); }
  load() { this.cnt = this.rl; this.armed = 1; }
  write(a, v) {
    const id = this.id;
    if (a < 0x6000) return;
    if (id === 91) {
      if (a >= 0x8000) { if (a < 0xA000) this.outer = (v >> 1) & 3; }
      else if (!(a & 0x1000)) this.ch[a & 3] = v;
      else switch (a & 3) { case 0: this.pr[0] = v & 15; break; case 1: this.pr[1] = v & 15; break; case 2: this.en = 0; this.setIrq(false); break; case 3: this.en = 1; this.rl = 7; this.load(); break; }
    } else if (a < 0x8000) { if (id === 117) this.wram[a & 0x1FFF] = v; return; }
    else if (id === 117) {
      const x = a & 0x7FFF;
      if ((x >> 2) === 0) this.pr[x & 3] = v;
      else if ((x >> 3) === 0x400) this.ch[x & 7] = v;
      else switch (x) { case 0x4001: this.rl = v; break; case 0x4002: this.setIrq(false); break; case 0x4003: this.load(); break; case 0x5000: this.mh = v & 1; break; case 0x6000: this.en = v & 1; this.setIrq(false); break; }
    } else {
      const x = a & 0x7FFF, pg = x >> 12;
      switch ((pg << 2) | (x & 3)) { case 0: this.pr[0] = v; break; case 4: this.mh = v & 1; break; case 8: this.pr[1] = v; break; case 28: this.rl = v; this.load(); this.setIrq(false); break; }
      if (pg >= 3 && pg <= 6 && !(x & 1)) this.ch[((pg - 3) << 1) | ((x >> 1) & 1)] = v;
    }
    this.upd();
  }
  read(a) { if (a >= 0x6000 && a < 0x8000) return this.id === 117 ? this.wram[a & 0x1FFF] : a >> 8; return super.read(a); }
  upd() {
    const id = this.id;
    for (let w = 0; w < 4; w++) this.prg8(w, id === 117 ? this.pr[w] & 0x3F : id === 91 ? (this.outer << 4) | ((w & 2) ? 0xE | (w & 1) : this.pr[w] & 15) : (w & 2) ? 0x3E | (w & 1) : this.pr[w] & 0x3F);
    for (let s = 0; s < 8; s++) this.chr1(s, id === 91 ? (this.ch[s >> 1] << 1) | (s & 1) : this.ch[s]);
    this.setMir(id === 91 ? this.hv : this.mh);
  }
  a12(a) {
    if (!this.f.ve(a)) return;
    const id = this.id;
    if (id === 91) { if (this.cnt === 0 || this.armed) { this.cnt = this.rl; this.armed = 0; } else { if (this.cnt === 1 && this.en) this.setIrq(true); this.cnt--; } }
    else if (id === 117) { if (this.en && this.armed && this.cnt) { if (this.cnt === 1) { this.setIrq(true); this.armed = 0; } this.cnt--; } }
    else if (this.cnt) { if (this.cnt >= 239) { this.setIrq(true); this.cnt = 0; } else this.cnt++; }
  }
}

// =========================================================================================== 59 83 253
class Pirata extends Base {
  constructor(c, id) {
    super(c, id); this.needsClock = id !== 59; this.ramBanca = true;
    this.l59 = 0; this.r83 = new Uint8Array(11); this.x83 = new Uint8Array(4); this.mode83 = 0; this.bank83 = 0; this.k2 = 0; this.nk2 = 0; this.c83 = 0; this.e83 = 0;
    this.pa = 0; this.pb = 0; this.cl = new Uint8Array(8); this.chh = new Uint8Array(8); this.mir253 = this.hv; this.force = 0; this.rl = 0; this.c253 = 0; this.sc = 0; this.e253 = 0;
    this.cram = new Uint8Array(0x800);
    this.upd();
  }
  write(a, v) {
    const id = this.id;
    if (a < 0x8000) {
      if (id === 83 && a >= 0x5100 && a <= 0x5103) this.x83[a & 3] = v;
      if (a >= 0x6000 && id !== 59) this.wram[a & 0x1FFF] = v;
      return;
    }
    if (id === 59) this.l59 = a & 0x1FF;
    else if (id === 83) {
      if (a >= 0x8300 && a <= 0x8302) { this.mode83 &= ~0x40; this.r83[8 + (a & 3)] = v; }
      else if ((a >> 3) === 0x1062) { this.r83[a & 7] = v; const k = a & 15; if (k >= 2 && k <= 5) this.nk2 = 1; }
      else switch (a) {
        case 0x8000: this.k2 = 1; this.bank83 = v; this.mode83 |= 0x40; break;
        case 0xB000: case 0xB0FF: case 0xB1FF: this.bank83 = v; this.mode83 |= 0x40; break;
        case 0x8100: this.mode83 = (v & 0x80) | ((v | this.mode83) & 0x40) | (v & 0x3F); break;
        case 0x8200: this.c83 = (this.c83 & 0xFF00) | v; this.setIrq(false); break;
        case 0x8201: this.e83 = this.mode83 >> 7; this.c83 = (this.c83 & 0xFF) | (v << 8); break;
      }
    } else {
      if (a >= 0xB000 && a <= 0xE00C) {
        const s = ((((a >> 12) & 3) << 1) | (bit(a, 11) | bit(a, 3))) + 2 & 7;
        const nl = (a & 4) ? ((v & 15) << 4) | (this.cl[s] & 15) : (this.cl[s] & 0xF0) | v;
        this.cl[s] = nl; if (a & 4) this.chh[s] = v >> 4;
        if (s === 0 && nl === 0xC8) this.force = 0;
        if (s === 0 && nl === 0x88) this.force = 1;
      } else switch (a) {
        case 0x8010: this.pa = v; break; case 0xA010: this.pb = v; break; case 0x9400: this.mir253 = v & 3; break;
        case 0xF000: this.rl = (this.rl & 0xF0) | (v & 15); this.setIrq(false); break;
        case 0xF004: this.rl = (this.rl & 15) | ((v & 15) << 4); this.setIrq(false); break;
        case 0xF008: this.c253 = this.rl; this.e253 = (v >> 1) & 1; this.sc = 0; this.setIrq(false); break;
      }
    }
    this.upd();
  }
  read(a) {
    const id = this.id;
    if (a >= 0x8000) return (id === 59 && (this.l59 & 0x100)) ? 0 : super.read(a);
    if (a >= 0x6000) return id === 59 ? a >> 8 : this.wram[a & 0x1FFF];
    if (id === 83) { if (a === 0x5000) return (a >> 8) & 0xFC; if (a >= 0x5100 && a <= 0x5103) return this.x83[a & 3]; }
    return a >> 8;
  }
  upd() {
    const id = this.id;
    if (id === 59) {
      const l = this.l59;
      for (let w = 0; w < 4; w++) this.prg8(w, (l & 0x80) ? (((l >> 4) & 7) << 1) | (w & 1) : (((l >> 5) & 3) << 2) | w);
      this.chr8(l & 7);
      this.setMir((l >> 3) & 1);
    } else if (id === 83) {
      const m = this.mode83, b = this.bank83, r = this.r83;
      for (let w = 0; w < 4; w++) this.prg8(w, (m & 0x40) ? ((w & 2) ? (bit(b, 4) << 5) | 0x1E | (w & 1) : ((b & 0x1F) << 1) | (w & 1)) : [r[8], r[9], r[10], 0x3F][w] & 0x3F);
      for (let s = 0; s < 8; s++) this.chr1(s, (this.k2 && !this.nk2) ? ([r[0], r[1], r[6], r[7]][s >> 1] << 1) | (s & 1) : (bit(b, 4) << 8) | r[s]);
      this.setMir(m & 3);
    } else {
      this.prg8(0, this.pa & 0x3F); this.prg8(1, this.pb & 0x3F); this.prg8(2, 0x3E); this.prg8(3, 0x3F);
      for (let s = 0; s < 8; s++) this.chr1(s, ((this.chh[s] & 1) << 8) | this.cl[s]);
      this.setMir(this.mir253);
    }
  }
  ram253(s) { return this.id === 253 && !this.force && (this.cl[s] === 4 || this.cl[s] === 5); }
  chrRead(a) { const s = a >> 10; if (this.ram253(s)) return this.cram[((this.cl[s] & 1) << 10) | (a & 0x3FF)]; return super.chrRead(a); }
  chrWrite(a, v) { const s = a >> 10; if (this.ram253(s)) { this.cram[((this.cl[s] & 1) << 10) | (a & 0x3FF)] = v; return; } super.chrWrite(a, v); }
  cpuClock() {
    if (this.id === 83) { if (this.e83) { this.c83 = (this.c83 - 1) & 0xFFFF; if (this.c83 === 0) { this.e83 = 0; this.c83 = 0xFFFF; this.setIrq(true); } } }
    else if (this.e253) { if (this.sc >= 113) { this.sc = 0; this.c253 = (this.c253 + 1) & 0xFF; if (this.c253 === 0) { this.c253 = this.rl; this.setIrq(true); } } else this.sc++; }
  }
}

// =========================================================================================== 116 (SOMARI-P / Huang Di)
class M116 extends Base {
  constructor(c, id) {
    super(c, id); this.mode = 0; this.vc = [0xFF, 0xFF, 0xFF, 0xFF, 4, 5, 6, 7]; this.vp0 = 0; this.vp1 = 1; this.vmir = 0;
    this.mr = [0, 2, 4, 5, 6, 7, 0xFC, 0xFD]; this.mctl = 0; this.mmir = 0; this.lat = 0; this.ien = 0; this.cnt = 0; this.rel = 0;
    this.m1 = [0x0C, 0, 0, 0]; this.buf = 0; this.sh = 0; this.f = new A12(this, 9); this.upd();
  }
  write(a, v) {
    if (a >= 0x4000 && a < 0x8000) { if ((a & 0x4100) === 0x4100) { this.mode = v; if (a & 1) { this.m1[0] = 0x0C; this.m1[3] = 0; this.buf = 0; this.sh = 0; } this.upd(); } return; }
    if (a < 0x8000) return;
    switch (this.mode & 3) {
      case 0:
        if (a >= 0xB000 && a <= 0xE003) { const s = ((((a >> 12) & 3) << 1) | (bit(a, 11) | bit(a, 1))) + 2 & 7; this.vc[s] = (a & 1) ? ((v & 15) << 4) | (this.vc[s] & 15) : (this.vc[s] & 0xF0) | (v & 15); }
        else switch ((a >> 12) & 7) { case 0: this.vp0 = v; break; case 2: this.vp1 = v; break; case 1: this.vmir = v; break; }
        break;
      case 1:
        switch (((a >> 12) & 6) | (a & 1)) {
          case 0: this.mctl = v; break; case 1: this.mr[this.mctl & 7] = v; break; case 2: this.mmir = v; break;
          case 4: this.lat = v; break; case 5: this.rel = 1; break; case 6: this.ien = 0; this.setIrq(false); break; case 7: this.ien = 1; break;
        }
        break;
      default:
        if (v & 0x80) { this.m1[0] |= 0x0C; this.buf = 0; this.sh = 0; }
        else { const nb = this.buf | ((v & 1) << this.sh); if (this.sh === 4) { this.m1[(a >> 13) & 3] = nb; this.buf = 0; this.sh = 0; } else { this.buf = nb; this.sh++; } }
    }
    this.upd();
  }
  read(a) { if (a >= 0x6000 && a < 0x8000) return this.wram[a & 0x1FFF]; return super.read(a); }
  upd() {
    const md = this.mode & 3, hi = bit(this.mode, 2) << 8;
    if (md === 0) {
      [this.vp0, this.vp1, 0x3E, 0x3F].forEach((b, w) => this.prg8(w, b & 0x3F));
      for (let s = 0; s < 8; s++) this.chr1(s, hi | this.vc[s]);
      this.setMir(this.vmir & 1);
    } else if (md === 1) {
      const r = this.mr, p = this.mctl & 0x40;
      [p ? 0x3E : r[6], r[7], p ? r[6] : 0x3E, 0x3F].forEach((b, w) => this.prg8(w, b & 0x3F));
      for (let s = 0; s < 8; s++) { const k = s ^ ((this.mctl >> 7) << 2); this.chr1(s, hi | [r[0] & 0xFE, r[0] | 1, r[1] & 0xFE, r[1] | 1, r[2], r[3], r[4], r[5]][k]); }
      this.setMir(this.mmir & 1);
    } else {
      const c = this.m1[0], b = this.m1[3] & 15;
      for (let w = 0; w < 4; w++) {
        const a14 = w >> 1, a13 = w & 1;
        this.prg8(w, (c & 8) ? ((c & 4) ? (a14 ? 0x1E | a13 : (b << 1) | a13) : (a14 ? (b << 1) | a13 : a13)) : ((b >> 1) << 2) | w);
      }
      for (let s = 0; s < 8; s++) this.chr1(s, (c & 0x10) ? (((s >> 2) ? this.m1[2] : this.m1[1]) << 2) | (s & 3) : ((this.m1[1] >> 1) << 3) | s);
      this.mirror(['0', '1', 'v', 'h'][c & 3]);
    }
  }
  a12(a) {
    if (!this.f.ve(a) || (this.mode & 3) !== 1) return;
    const next = (this.cnt === 0 || this.rel) ? this.lat : this.cnt - 1;
    this.cnt = next; this.rel = 0;
    if (next === 0 && this.ien) this.setIrq(true);
  }
}

const F3 = {};
F3[85] = c => new VRC7(c, 85);
F3[254] = c => new FDS(c, 254);
for (const n of [90, 209, 211]) F3[n] = c => new JY(c, n);
F3[35] = c => new M35(c, 35);
for (const n of [91, 117, 222]) F3[n] = c => new Scan4(c, n);
for (const n of [59, 83, 253]) F3[n] = c => new Pirata(c, n);
F3[116] = c => new M116(c, 116);
const N3 = {
  85: 'Konami VRC7', 254: 'Famicom Disk System', 90: 'J.Y. Company (90)', 209: 'J.Y. Company (209)', 211: 'J.Y. Company (211)',
  35: 'J.Y. Company (35)', 91: 'mapper 91', 117: 'Future Media (117)', 222: 'mapper 222', 59: 'BMC-T3H53 (59)', 83: 'Cony/Yoko (83)',
  253: 'Waixing (253)', 116: 'SOMARI-P (116)', 220: 'MMC3 (220)',
};
module.exports = { F3, N3, JY };
