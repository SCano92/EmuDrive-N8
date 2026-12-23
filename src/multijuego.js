// EmuDrive N8 — multijuego del OpenFirmware (112.RBF, antes 110: Action 52; 111.RBF: COOLBOY; 117.RBF: MMC5 con caché).
// GPL-3.0-or-later. Sigue hdl/rtl/n8_os_iface.v («multijuego»), mapper_multi_b.v y mapper_coolboy.v (MJ = 1) y
// docs/multijuego.md del OpenFirmware.
//
// La SRAM PRG (512 KiB) tiene un trozo de la PRG; el OS escribe su número en el reg 144. El mapper calcula el banco
// entero y, si una lectura de $8000-$FFFF va a otro trozo, esa lectura y las dos siguientes dan JMP ($FFFC) = $6C $FC $FF
// y el cartucho vuelve al modo OS con lo pendiente en $5FF8-$5FFF:
//   $5FF8 $4D si hay trozo pendiente   $5FF9 trozo (bit 7: pedido desde la RAM)   $5FFA/$5FFB última escritura (bit 15 = 1)
//   $5FFC su dato   $5FFD/$5FFE por dónde seguía (bit 15 = 1; desde la RAM, la dirección tal cual)   $5FFF trozo cargado
// 111.RBF: el juego también puede pedir el trozo de $8000 desde la RAM: $5FF2/$5FF3 = vuelta y luego $5FF1 (el cartucho
// pasa al modo OS en esa escritura). Los registros del 268 se conservan en el modo OS (solo RESET los borra); los del 228
// vuelven a cero (el OS repite la escritura que eligió el banco).
// El 112.RBF de antes de la 1.3.0.63 (MMC5 de hasta 1 MiB de PRG y 1 MiB de CHR, mapper_mmc5.v con CACHE = 1; docs/cache-bancos.md del
// OpenFirmware): caché de bancos. Una tabla de 256 (regs 145/146 del OS: 0-63 PRG en páginas de 16 KiB, 128-255 CHR en
// páginas de 8 KiB; bit 7 = cargada, bits 5-0 = hueco) dice dónde está cada página en la SRAM. Tras escribir un registro
// de banco (o el PPUCTRL, o al volver al juego), si a uno en uso le falta su página, la siguiente lectura de la ROM (no
// la de un vector) para el juego como una falta: $5FF9 = la página, $5FFA = el PPUCTRL del juego. Bits de uso (un bit
// por hueco de los registros en uso) en $5FE0-$5FEB; el reg 147 los borra.
// 117.RBF (1.18.5; mapper_mmc5.v con CACHE = 2, el que usa el OS desde la 1.3.0.43 para los MMC5 de más de 512 KiB):
// la PRG en páginas de 8 KiB (tabla 0-127, 64 huecos) por ventana de la CPU (los cuatro modos; las cuatro ventanas en uso),
// bits de uso $5FE0-$5FE7 PRG y $5FE8-$5FEF CHR. Se reconoce porque el OS pone una página PRG por encima de la 63.
// ExRAM en modo 1 (112 y 117; Mega Man 7): cada tile del fondo busca su página de 8 KiB ({1, $5130, ExRAM[5:1]}) en la
// tabla; si no está, basura y una parada con esa página (se borra cuando el OS la carga); si está, su bit de uso.
// EmuDrive no sabe qué RBF cargó el OS (no ejecuta los .RBF): el multijuego se activa cuando el OS escribe el reg 144 en
// un RBF recién cargado (solo lo hace el lanzador del multijuego) y se apaga con la siguiente carga de un RBF.
// 115.RBF (1.19.0; mapper_fk23c_cache.v y n8_os_iface.v con c_ram, c_ram5 y c_gan, OpenFirmware 1.3.0.66): el 176 (FK23C)
// de más de 512 KiB: páginas de 16 KiB en 32 huecos, hasta 16 MiB (bits 6-5 de la tabla = el bloque de 4 MiB de la página),
// el lanzador en la RAM y el gancho de $5FF4. fk3Lee / fk3Esc siguen cada ciclo de bus de la CPU.
// 118.RBF (1.19.0; OpenFirmware 1.3.0.67): el 256 (OneBus, src/onebus.js) con dos tablas (reg 148: 0 PRG, 1 CHR) y, encima
// (1.3.0.68: el 119.RBF, el 90 grande, va igual; se distingue por el reg 133, que en el OneBus dice CHR-RAM)
// de lo del 115, los vectores: si falta su página se leen como $8000 y la parada vuelve a $5FF8 (JMP al mismo vector).
'use strict';

const TROZO = 0x80000;
const MAX_PRG = 0x2000000;                     // 32 MiB: 64 trozos

class Multijuego {
  constructor(n8) { this.n8 = n8; this.apagar(); }
  apagar() {                                   // RBF nuevo (o encendido)
    this.rbf = false; this.ext = false; this.trozo = 0;
    this.borrar();
    this.guardado = null;                      // el mapper 268 (o el MMC5) congelado mientras el OS carga un trozo
    this.c5 = false; this.tabla = new Uint8Array(256); this.cidx = 0; this.refs = new Uint8Array(16); this.ctrl = 0; this.mask = 0;
    this.tablaC = new Uint8Array(256); this.lado = 0; this.jv = false; this.vb = 0;
    this.k = 1;                                // 1 = 112 (PRG en páginas de 16 KiB), 2 = 117 (de 8 KiB)
    this.eFalta = false; this.ePag = 0;        // ExRAM en modo 1: la página de un tile que no estaba (e_falta, e_pag)
    this.paradas = 0;                          // paradas de la caché (para verificar/ y el aviso)
    this.kn = 0; this.kOp = false; this.kVec = false; this.kVta = false; this.kRep = -1;   // la parada del 117 (busLee)
    this.kUlt = 0; this.kA0 = 0; this.kPed = 0;
    this.cargas = 0;                           // páginas cargadas (para verificar/)
  }
  borrar() { this.kn = 0; this.kVta = true; this.pend = 0; this.vuelta = 0; this.pet = 0; this.vs = 0; this.pedido = 0; this.wa = 0; this.wd = 0; this.pc = 0; this.req = -1; }
  // RESET de la consola (map_reset): nada pendiente y los registros del 268, a cero
  reset() { this.borrar(); this.guardado = null; }

  // reg 144 en el modo OS
  reg144(v) { this.rbf = true; this.trozo = v & 0x3F; this.pend = 0; }
  es(m) { return this.rbf && (m === 228 || m === 268 || ((m === 5 || m === 176 || m === 256) && this.c5)); }
  // 112: la tabla y los bits de uso (modo OS)
  reg145(v) { this.cidx = v; }
  reg148(v) { this.lado = v & 1; }
  reg146(v) {
    this.c5 = true; this.rbf = true;
    if (this.lado) { this.tablaC[this.cidx] = v; this.cidx = (this.cidx + 1) & 255; if (this.guardado && this.guardado.__ob) this.guardado.mirar(); return; }
    if (this.k < 3 && this.cidx >= 64 && this.cidx < 128 && (v & 0x80)) this.k = 2;
    if (this.eFalta && this.cidx === this.ePag && (v & 0x80)) this.eFalta = false;   // el OS la cargó
    this.tabla[this.cidx] = v; this.cidx = (this.cidx + 1) & 255;
    if (this.guardado && this.guardado.__ob) this.guardado.mirar();
  }
  reg147() { this.refs.fill(0); if (this.guardado && this.guardado.__fk) this.mirarFk(this.guardado); if (this.guardado && this.guardado.__c5) this.mirar5(this.guardado); }

  // 117.RBF desde la 1.3.0.63 (n8_os_iface.v, c_op): cada ciclo de bus de la CPU pasa por aquí. La parada solo empieza en
  // un opcode seguro (tras una escritura que no es de la pila, tras un vector o la primera lectura al volver del OS), en
  // la ROM o en la WRAM: JMP ($6C6C), el puntero $8000 y el modo OS. Antes, la falta de un tile paraba en cualquier
  // lectura y el juego se perdía (Mega Man 7). -1 = la FPGA no conduce esta lectura.
  busLee(a) {
    const juego = this.n8.mapper && this.n8.mapper.__c5;
    if (this.kn === 5) {
      if (a === 0x6C6D) return 0x80;
      if (a === 0x8000) this.kn = 0;
      if (!juego) { this.kVta = true; return -1; }
    }
    if (!juego) { this.kVta = true; this.kOp = this.kVec = false; this.kRep = -1; return -1; }
    const vector = a >= 0xFFFA, zona = a >= 0x6000;
    const salto = this.saltoRam(a);
    const seguro = zona && !vector && (this.kOp || a === this.kRep || this.kVta || salto);
    this.kOp = this.kVec && vector && (a & 1) === 1;
    this.kVec = vector && !(a & 1);
    if (zona) this.kVta = false;
    this.kRep = seguro ? a : -1;
    if (this.kn === 0) {
      if (!seguro || this.req < 0) return -1;
      this.kn = 1; this.kUlt = this.kA0 = a; this.kPed = this.req;
      return 0x6C;
    }
    if (this.kn <= 3 && a === this.kUlt) return 0x6C;                       // repetida por un DMA
    if (this.kn <= 2 && a === ((this.kUlt + 1) & 0xFFFF)) { this.kn++; this.kUlt = a; return 0x6C; }
    if (this.kn >= 3 && a === 0x6C6C) { this.kn = 4; return 0x00; }
    if (this.kn === 4 && a === 0x6C6D) {
      this.kn = 5; this.pc = this.kA0 & 0x7FFF; this.pet = this.kA0 < 0x8000 ? 1 : 0;
      this.pedido = this.kPed; this.vuelta = 0; this.pend = 1; this.paradas++;
      this.alOs(this.n8.mapper, 5);
      return 0x80;
    }
    return -1;
  }
  // OpenFirmware 1.3.0.74 (n8_os_iface.v, r_*): ¿esta lectura es el destino de un JMP, JSR o RTS que corre en la RAM? La
  // CPU de EmuDrive no hace las lecturas de relleno (ni la de la pila del JSR ni las dos del RTS): JSR = $20, bajo, alto y dos
  // escrituras en la pila; RTS = $60, [pila+1], [pila+2]. El orden de la consola lo prueba hdl/sim/tb_parada117.v.
  saltoRam(a) {
    const R = this.rj || (this.rj = { h1a: -1, h1: 0, h2: 0, ad: false, st: 0, lo: 0, pa: 0, dst: -1, go: false });
    const es = R.go && a === R.dst;
    R.go = false;
    if (a >= 0x2000) { R.h1a = -1; R.ad = false; R.st = 0; return es; }
    const d = this.n8.ram[a & 0x7FF], sig = a === R.h1a + 1, h1 = R.h1, h2 = R.h2, ad = R.ad, st = R.st;
    R.st = 0;
    if (st === 1 && a === R.pa + 1) { R.go = true; R.dst = (((d << 8) | R.lo) + 1) & 0xFFFF; }
    else if (sig && ad && (h2 === 0x4C || h2 === 0x20)) { R.go = true; R.dst = (d << 8) | h1; }
    else if (h1 === 0x60 && R.h1a >= 0 && a >= 0x100 && a < 0x200) { R.st = 1; R.lo = d; R.pa = a; }
    R.h2 = h1; R.h1 = d; R.ad = sig; R.h1a = a;
    return es;
  }
  busEsc(a) {
    if (this.rj && !(a >= 0x100 && a < 0x200)) this.rj.go = false;
    this.kVec = false; this.kRep = -1;
    this.kOp = !(a >= 0x100 && a < 0x200) && !(a >= 0x2000 && a < 0x4000 && (a & 7) === 4);
    if (this.kn === 1) this.kn = 0;                                         // era el relleno de una interrupción
  }

  // 115.RBF: un ciclo de lectura de la CPU en el modo juego. -1 = la FPGA no conduce (o la ROM, por el mapper)
  fk3Lee(a) {
    const mp = this.n8.mapper; if (!mp || !mp.__fk) { this.jn = 0; this.jp = this.frm = this.fg = this.fsu = this.fvd = false; return -1; }
    const f = this.req >= 0; if (this.frm && !f && !this.fsu) this.frm = false;
    if (a >= 0x5FF8 && a <= 0x5FFB) return (a & 3) === 0 ? 0x6C : (a & 3) === 1 ? 0xF8 | this.vb : 0xFF;
    const rom = a >= 0x8000, urw = this.furw, uw = this.fuw; this.furw = this.fuw = false;
    if (a >= 0x5FF4 && a <= 0x5FF7) {
      if (a === 0x5FF4) {
        this.fg = f; if (!f) return 0xAD;
        this.pc = 0x5FF4; this.pedido = this.req & 0xFF; this.fkInfo(mp); return 0x6C;
      }
      if (a === 0x5FF5) return this.fg ? 0xFC : 0x02;
      if (a === 0x5FF6) { if (!this.fg) return 0x20; this.jn = 0; this.fkVuelta(mp, true); return 0xFF; }
      return 0x60;
    }
    this.fg = false;
    // la parada: $6C en la primera lectura y en cada una de las siguientes (hasta cuatro), y el puntero en $6C6C
    if (this.jn) {
      if (this.jp) { if (a === 0x6C6D) { this.fkVuelta(mp); return 0x80; } }
      else if (this.jn < 4 && a === this.ju + 1) { this.jn++; this.ju = a; return 0x6C; }
      else if (this.jn >= 3 && a === 0x6C6C) { this.jp = true; return 0x00; }
      this.jn = 0; this.jp = false; if (this.frm) this.fsu = true;           // era un dato
      this.fvd = false; return -1;
    }
    const vd = this.fvd; this.fvd = false;
    if (rom && a >= 0xFFFA) {
      if (!this.fkFalta(mp, a)) return -1;                                  // (el 115, desde la 1.3.0.69, como el 118)
      this.fvd = true; this.vb = a & 6; return (a & 1) ? 0x80 : 0x00;
    }
    if (rom && (this.frm ? ((uw && f) || vd || this.fkFalta(mp, a)) : f)) {
      this.jn = 1; this.jp = false; this.jv = vd; this.ju = this.j0 = a; this.pedido = this.req & 0xFF; this.fkInfo(mp); return 0x6C;
    }
    if (!this.frm && urw && f && a < 0x2000) { this.frm = true; this.frpc = a; }
    return -1;
  }
  fk3Esc(a) {
    if (!this.n8.mapper || !this.n8.mapper.__fk) return;
    if (this.frm && this.req < 0 && !this.fsu) this.frm = false;
    if (this.jn) { this.jn = 0; this.jp = false; if (this.frm) this.fsu = true; }
    this.fg = this.fvd = false; this.furw = a >= 0x8000 || (this.n8.mapper.__ob ? (a >= 0x4100 && a < 0x4110) || (a >= 0x2010 && a < 0x2020) : a >= 0x5000 && a < 0x6000); this.fuw = !(a >= 0x100 && a < 0x200);
  }
  fkInfo(mp) { this.wd = mp.__ob ? mp.info : 0; if (!mp.__ob) this.wd = 0x80 | (((this.req >> 8) & 3) << 5) | mp.pmode; }
  fkVuelta(mp, gancho) {
    if (gancho) this.pet = 1;
    else if (this.jv) { this.pc = 0x5FF8; this.pet = 1; }
    else if (this.fsu) { this.pc = this.frpc; this.pet = 1; }
    else { this.pc = (this.jn === 4 ? this.j0 + 1 : this.j0) & 0x7FFF; this.pet = 0; }
    this.jn = 0; this.jp = this.frm = this.fg = this.fsu = this.fvd = false; this.pend = 1; this.paradas++; this.jv = false; this.alOs(mp, mp.__ob ? 256 : 176);
  }
  fkFalta(mp, a) {
    if (mp.__ob) return mp.falta(mp.pp[(a >> 13) & 3]);
    const pg = mp.pg11[(a >> 13) & 3] >> 1, t = this.tabla[pg & 255]; return !(t & 0x80) || ((t >> 5) & 3) !== (pg >> 8); }

  // ventana del modo OS ($5FF8-$5FFF); -1 = no es nuestra
  ventana(a) {
    if (this.k === 4 && a >= 0x5FE8 && a < 0x5FF0) {                        // 118: lo que falta ahora
      const g = this.guardado; return (a & 3) === 0 ? (this.req >= 0 ? 0x80 : 0) : (a & 3) === 1 ? this.req & 0xFF : g ? g.info : 0;
    }
    if (this.c5 && a >= 0x5FE0 && a < 0x5FF0) return (a & 15) < (this.k === 2 ? 16 : 12) ? this.refs[a & 15] : 0;
    if (!this.rbf || a < 0x5FF8 || a > 0x5FFF) return -1;
    const pc = this.pc;
    switch (a & 7) {
      case 0: return this.pend ? 0x4D : 0x00;
      case 1: return this.c5 ? this.pedido : (this.pet ? 0x80 : 0) | this.pedido;
      case 2: return this.c5 ? this.ctrl : this.wa & 0xFF;
      case 3: return this.c5 ? this.mask : 0x80 | ((this.wa >> 8) & 0x7F);
      case 4: return this.wd;
      case 5: return pc & 0xFF;
      case 6: return (this.pet ? 0 : 0x80) | ((pc >> 8) & 0x7F);
      default: return this.trozo;
    }
  }

  // El mapper del juego (ya creado por n8.js con prgSize = 32 MiB, así prgOff lleva el banco entero). Devuelve el que
  // hay que usar: el 268 guardado si vuelve de una carga.
  envolver(mp, m) {
    if (m === 5) return this.envolver5(mp);
    if (m === 256) return this.envolverOb(mp);
    if (m === 176) return this.envolverFk(mp);
    if (m === 268) {
      if (this.guardado) { mp = this.guardado; if (mp.irqOn) this.n8.irqMapper(true); }   // la IRQ vuelve a verse
      else mesen268(mp);
      this.ext = true;
    } else { this.ext = false; chip228(mp); }
    if (mp.__mj) return mp;
    mp.__mj = true;
    const leer0 = mp.read.bind(mp), escribir0 = mp.write.bind(mp), self = this, n8 = this.n8;
    mp.read = a => {
      if (a < 0x8000) return leer0(a);
      if (self.vs) {
        const v = [0x6C, 0xFC, 0xFF][self.vs - 1];
        if (self.vs === 3) { self.vs = 0; self.pend = self.vuelta; self.vuelta = 0; self.alOs(mp, m); }
        else self.vs++;
        return v;
      }
      const off = mp.prgOff[(a >> 13) & 3] | (a & 0x1FFF), t = (off / TROZO) | 0;
      if (t !== self.trozo) {                  // otro trozo: esta lectura ya es el $6C
        self.pc = a & 0x7FFF; self.pedido = t; self.vuelta = 1; self.pet = 0; self.vs = 2;
        return 0x6C;
      }
      return n8.prgrom[off & (TROZO - 1)];
    };
    mp.write = (a, v) => {
      if (a >= 0x8000) { self.wa = a & 0x7FFF; self.wd = v; }
      else if (self.ext && a >= 0x5FF1 && a <= 0x5FF3) {
        if (a === 0x5FF2) self.pc = (self.pc & 0x7F00) | v;
        else if (a === 0x5FF3) self.pc = (self.pc & 0xFF) | ((v & 0x7F) << 8);
        else {                                 // petición desde la RAM: el trozo de $8000, ya
          self.pedido = (mp.prgOff[0] / TROZO) | 0; self.pend = 1; self.pet = 1; self.vuelta = 0;
          self.alOs(mp, m);
        }
        return;
      }
      escribir0(a, v);
    };
    return mp;
  }
  // vuelta al modo OS (vs_ret): mapper $FF, reg 141 y filas a cero
  alOs(mp, m) {
    const n8 = this.n8;
    this.guardado = (m === 268 || m === 5 || m === 176 || m === 256) ? mp : null;
    n8.mapper = null; n8.mapperNum = 0xFF; n8.fpga[131] = 0xFF; n8.fpga[141] = 0; n8.fpga[142] = n8.fpga[143] = 0xFF;
    n8.irqMapper(false);
    n8.aplicarExp();
  }
}

// ---------------------------------------------------------------- 112: el MMC5 de mappers.js con la caché
Multijuego.prototype.envolver5 = function (mp) {
  if (this.guardado) { mp = this.guardado; if (mp.irqOn) this.n8.irqMapper(true); }
  this.guardado = null; this.ext = false;
  if (!mp.__c5) {
    mp.__c5 = true;
    const self = this, n8 = this.n8, leer0 = mp.read.bind(mp), escribir0 = mp.write.bind(mp);
    mp.chr = n8.chr;
    mp.updChr = function () { self.chr5(this); };
    mp.read = a => {
      if (a < 0x8000) return leer0(a);
      if (self.vs) {
        const v = [0x6C, 0xFC, 0xFF][self.vs - 1];
        if (self.vs === 3) { self.vs = 0; self.pend = self.vuelta; self.vuelta = 0; self.alOs(mp, 5); }
        else self.vs++;
        return v;
      }
      if (self.k !== 2 && self.req >= 0 && a < 0xFFFA) {   // parada (112; la del 117, en busLee): esta lectura ya es el $6C
        self.pc = a & 0x7FFF; self.pedido = self.req; self.vuelta = 1; self.pet = 0; self.vs = 2; self.paradas++;
        return 0x6C;
      }
      const [ram, b] = mp.ventana((a >> 13) & 3);
      if (ram) return leer0(a);
      if (self.k === 2) {
        const t = self.tabla[b & 0x7F];
        return (t & 0x80) ? n8.prgrom[((t & 0x3F) << 13) | (a & 0x1FFF)] : 0xFF;
      }
      const t = self.tabla[(b >> 1) & 0x3F];
      return (t & 0x80) ? n8.prgrom[((((t & 0x1F) << 1) | (b & 1)) << 13) | (a & 0x1FFF)] : 0xFF;
    };
    // ExRAM en modo 1: el tile busca su página en la tabla (mapper_mmc5.v, tabla_e)
    const chrRead0 = mp.chrRead.bind(mp);
    mp.chrRead = function (a) {
      if (this.exMode !== 1 || !this.exLeido) return chrRead0(a);
      const idx = 0x80 | ((this.hiChr & 3) << 5) | (this.exBank >> 1), t = self.tabla[idx];
      if (!(t & 0x80)) {
        if (!self.eFalta) { self.eFalta = true; self.ePag = idx; if (self.req < 0) self.req = idx; }
        return 0xFF;
      }
      const h = (self.k === 2 ? 64 : 32) + (t & 0x3F);
      self.refs[h >> 3] |= 1 << (h & 7);
      return this.chr[((t & 0x3F) << 13) | ((this.exBank & 1) << 12) | (a & 0xFFF)];
    };
    mp.write = (a, v) => {
      escribir0(a, v);
      if (a >= 0x5100 && a <= 0x5130) { if (a === 0x5101 || (a >= 0x5120 && a <= 0x512B)) mp.updChr(); self.mirar5(mp); }
    };
  }
  mp.updChr(); this.mirar5(mp);
  return mp;
};
// CHR: el banco lógico de 1 KiB de cada ventana, al hueco de la tabla (sin la página: 0)
Multijuego.prototype.chr5 = function (mp) {
  const A = mp.ca, B = mp.cb, oa = mp.offA, ob = mp.offB, T = this.tabla;
  const tr = L => { const t = T[0x80 | ((L >> 3) & 0x7F)]; return (t & 0x80) ? ((((t & 0x3F) << 3) | (L & 7)) << 10) : 0; };
  for (let i = 0; i < 8; i++) {
    switch (mp.chrMode) {
      case 0: oa[i] = tr(A[7] * 8 + i); ob[i] = tr(B[3] * 8 + (i & 3)); break;
      case 1: oa[i] = tr(A[i < 4 ? 3 : 7] * 4 + (i & 3)); ob[i] = tr(B[3] * 4 + (i & 3)); break;
      case 2: oa[i] = tr(A[(i >> 1) * 2 + 1] * 2 + (i & 1)); ob[i] = tr(B[((i & 3) >> 1) * 2 + 1] * 2 + (i & 1)); break;
      default: oa[i] = tr(A[i]); ob[i] = tr(B[i & 3]); break;
    }
  }
};
// Los registros en uso: ¿a alguno le falta su página? (req, el primero como la FPGA: PRG $5114-$5117, CHR A y B) y los
// bits de uso de los que sí están
Multijuego.prototype.mirar5 = function (mp) {
  const T = this.tabla, pm = mp.prgMode, cm = mp.chrMode, sp = (this.ctrl & 0x20) !== 0, k2 = this.k === 2;
  let req = -1;
  const ve = (pg, base, mk) => { const t = T[pg]; if (t & 0x80) { const h = base + (t & mk); this.refs[h >> 3] |= 1 << (h & 7); } else if (req < 0) req = pg; };
  if (k2) {                                    // 117: las cuatro ventanas de la CPU, por su banco de 8 KiB
    for (let w = 0; w < 4; w++) { const [ram, b] = mp.ventana(w); if (!ram) ve(b & 0x7F, 0, 0x3F); }
  } else {
    const usP = [pm === 3, pm !== 0, (pm & 2) !== 0, true];
    for (let i = 0; i < 4; i++) {
      const v = mp.pr[i + 1];
      if (usP[i] && (i === 3 || (v & 0x80))) ve((v & 0x7F) >> 1, 0, 0x1F);
    }
  }
  const pc = v => 0x80 | (((cm === 0 ? v : cm === 1 ? v >> 1 : cm === 2 ? v >> 2 : v >> 3)) & 0x7F);
  // en uso: con sprites de 8x16 los dos juegos; con 8x8, el último escrito (como el MMC5 y mapper_mmc5.v)
  const usA = !(sp || !mp.ultB) ? [] : cm === 0 ? [7] : cm === 1 ? [3, 7] : cm === 2 ? [1, 3, 5, 7] : [0, 1, 2, 3, 4, 5, 6, 7];
  const usB = !(sp || mp.ultB) ? [] : cm <= 1 ? [3] : cm === 2 ? [1, 3] : [0, 1, 2, 3];
  const cb = k2 ? 64 : 32;
  for (const i of usA) ve(pc(mp.ca[i]), cb, 0x3F);
  for (const j of usB) ve(pc(mp.cb[j]), cb, 0x3F);
  if (req < 0 && this.eFalta && mp.exMode === 1) req = this.ePag;
  this.req = req;
};

// ---------------------------------------------------------------- 115: el 176 de mappers_f2.js con la caché
Multijuego.prototype.envolverFk = function (mp) {
  if (this.guardado) { mp = this.guardado; if (mp.irqOn) this.n8.irqMapper(true); }
  this.guardado = null; this.ext = false; this.k = 3; this.jn = 0; this.jp = this.frm = this.fg = this.furw = this.fuw = this.fsu = this.fvd = false;
  if (!mp.__fk) {
    mp.__fk = true;
    mp.c.chrRam = (this.n8.fpga[133] & 0x80) !== 0;   // con CHR-ROM (1.3.0.69), además 8 KiB de RAM que enciende el juego
    if (!mp.c.chrRam) mp.c.cfg |= 2;
    const self = this, n8 = this.n8, leer0 = mp.read.bind(mp), upd0 = mp.upd.bind(mp), esc0 = mp.write.bind(mp), sub3 = n8.subNum === 3;
    mp.msb = 0; mp.pg11 = [0, 1, sub3 ? 0xFE : 0x3E, sub3 ? 0xFF : 0x3F];
    mp.upd = function () {
      upd0();
      const R = this.R, pB = sub3 ? (this.msb << 8) | ((this.pbase & 0x7F) << 1) : this.pbase << 1;
      const pim = sub3 && this.pmode === 0 ? 0xFF : 0x3F >> this.pmode, L = r => (this.ext ? r | pB : (r & pim) | (pB & ~pim)) & 0x7FF;
      const L0 = L(R[6]), L1 = L(R[7]), L2 = L(this.ext ? R[8] : 0xFE), L3 = L(this.ext ? R[9] : 0xFF), b4 = pB & 0x7FC;
      if (this.pmode === 3) this.pg11 = [pB, pB | 1, pB, pB | 1].map(x => x & 0x7FF);
      else if (this.pmode === 4) this.pg11 = [b4, b4 | 1, b4 | 2, b4 | 3];
      else if (this.pmode < 3) this.pg11 = this.ip ? [L2, L1, L0, L3] : [L0, L1, L2, L3];
    };
    mp.write = (a, v) => {
      if (sub3 && a >= 0x5000 && a < 0x6000 && (a & 0x10) && (mp.fkregs || !mp.wcfg)) {   // JX9003B: A2-A0
        const n = a & 7; if (n === 5) mp.msb = v & 15; if (n < 4 || n === 7) esc0((a & ~7) | (n & 3), n === 0 ? v & 0x77 : n === 2 ? v & 0xBF : v);
        mp.upd();
      } else esc0(a, v);
      self.mirarFk(mp);
    };
    mp.read = a => {
      if (a < 0x8000) return leer0(a);
      const b = mp.pg11[(a >> 13) & 3], t = self.tabla[(b >> 1) & 255];
      if (!(t & 0x80) || ((t >> 5) & 3) !== (b >> 9)) return 0xFF;
      return n8.prgrom[((((t & 0x1F) << 1) | (b & 1)) << 13) | (a & 0x1FFF)];
    };
    mp.upd();
  }
  this.mirarFk(mp);
  return mp;
};
// 118: el OneBus (el c de mp, del que solo vale su contexto)
Multijuego.prototype.envolverOb = function (c) {
  let mp = this.guardado;
  if (mp) { if (mp.irqOn) this.n8.irqMapper(true); } else { const X = require('./onebus'); mp = new (this.n8.subNum === 1 ? X.SV53 : this.n8.subNum >= 2 ? X.Varios : this.n8.fpga[133] & 0x80 ? X.OneBus : X.JYCache)(c, this, this.n8); }   // 119.RBF: el 90, con CHR-ROM
  this.guardado = null; this.ext = false; this.k = 4; this.jn = 0; this.jp = this.frm = this.fg = this.furw = this.fuw = this.fsu = this.fvd = false;
  mp.mirar();
  return mp;
};
Multijuego.prototype.mirarFk = function (mp) {
  if (mp.__ob) { mp.mirar(); return; }
  let req = -1;
  for (let w = 0; w < 4; w++) {
    const pg = mp.pg11[w] >> 1, t = this.tabla[pg & 255];
    if ((t & 0x80) && ((t >> 5) & 3) === (pg >> 8)) this.refs[(t & 31) >> 3] |= 1 << (t & 7); else if (req < 0) req = pg;
  }
  this.req = req;
};

// El PRG del COOLBOY con el banco entero de 12 bits (Mesen2, MMC3_Coolboy::SelectPrgPage; mapper_coolboy.v con MJ = 1).
// El CHR, el espejado y la IRQ siguen siendo los de mappers_f4.js.
function mesen268(mp) {
  const upd0 = mp.upd.bind(mp);
  mp.upd = function () {
    upd0();
    const x = this.x || [0, 0, 0, 0], R = this.R, pm = (this.sel >> 6) & 1;
    const mask0 = ((0x3F | (x[1] & 0x40) | ((x[1] & 0x20) << 2)) ^ ((x[0] & 0x40) >> 2)) ^ ((x[1] & 0x80) >> 2);
    const base = (x[0] & 7) | ((x[1] & 0x10) >> 1) | ((x[1] & 0x0C) << 2) | ((x[0] & 0x30) << 2);
    for (let w = 0; w < 4; w++) {
      let p = [pm ? 0xFE : R[6], R[7], pm ? R[6] : 0xFE, 0xFF][w];
      if ((x[3] & 0x40) && pm && ((w === 1 && (R[7] >> 1) === 0x7F) || w === 3)) p = 0;
      let pg;
      if (!(x[3] & 0x10)) pg = ((base << 4) & ~mask0) | (p & mask0);
      else {
        const mk = mask0 & 0xF0;
        const em = (x[1] & 2) ? ((x[3] & 0x0C) | ((w >> 1) << 1)) : (x[3] & 0x0E);
        pg = ((base << 4) & ~mk) | (p & mk) | em | (w & 1);
      }
      this.prgOff[w] = (pg & 0xFFF) << 13;
    }
  };
  mp.upd();
}

// El 228 de mappers_f1.js (MultiB) da el banco dentro de 512 KiB; el chip (A12-A11 de la dirección escrita; el 3 es el
// 2) es el trozo: mapper_multi_b.v, prg_hi.
function chip228(mp) {
  const upd0 = mp.upd.bind(mp);
  mp.upd = function () {
    upd0();
    const c = (this.ra >> 6) & 3, chip = c === 3 ? 2 : c;
    for (let w = 0; w < 4; w++) this.prgOff[w] = (this.prgOff[w] & (TROZO - 1)) + chip * TROZO;
  };
  mp.upd();
}

module.exports = { Multijuego, MAX_PRG };
