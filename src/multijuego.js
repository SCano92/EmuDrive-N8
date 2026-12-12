// EmuDrive N8 — multijuego del OpenFirmware (110.RBF: mapper 228 / Action 52; 111.RBF: COOLBOY 268 hasta 32 MiB).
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
// EmuDrive no sabe qué RBF cargó el OS (no ejecuta los .RBF): el multijuego se activa cuando el OS escribe el reg 144 en
// un RBF recién cargado (solo lo hace el lanzador del multijuego) y se apaga con la siguiente carga de un RBF.
'use strict';

const TROZO = 0x80000;
const MAX_PRG = 0x2000000;                     // 32 MiB: 64 trozos

class Multijuego {
  constructor(n8) { this.n8 = n8; this.apagar(); }
  apagar() {                                   // RBF nuevo (o encendido)
    this.rbf = false; this.ext = false; this.trozo = 0;
    this.borrar();
    this.guardado = null;                      // el mapper 268 congelado mientras el OS carga un trozo
  }
  borrar() { this.pend = 0; this.vuelta = 0; this.pet = 0; this.vs = 0; this.pedido = 0; this.wa = 0; this.wd = 0; this.pc = 0; }
  // RESET de la consola (map_reset): nada pendiente y los registros del 268, a cero
  reset() { this.borrar(); this.guardado = null; }

  // reg 144 en el modo OS
  reg144(v) { this.rbf = true; this.trozo = v & 0x3F; this.pend = 0; }
  es(m) { return this.rbf && (m === 228 || m === 268); }

  // ventana del modo OS ($5FF8-$5FFF); -1 = no es nuestra
  ventana(a) {
    if (!this.rbf || a < 0x5FF8 || a > 0x5FFF) return -1;
    const pc = this.pc;
    switch (a & 7) {
      case 0: return this.pend ? 0x4D : 0x00;
      case 1: return (this.pet ? 0x80 : 0) | this.pedido;
      case 2: return this.wa & 0xFF;
      case 3: return 0x80 | ((this.wa >> 8) & 0x7F);
      case 4: return this.wd;
      case 5: return pc & 0xFF;
      case 6: return (this.pet ? 0 : 0x80) | ((pc >> 8) & 0x7F);
      default: return this.trozo;
    }
  }

  // El mapper del juego (ya creado por n8.js con prgSize = 32 MiB, así prgOff lleva el banco entero). Devuelve el que
  // hay que usar: el 268 guardado si vuelve de una carga.
  envolver(mp, m) {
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
    this.guardado = m === 268 ? mp : null;
    n8.mapper = null; n8.mapperNum = 0xFF; n8.fpga[131] = 0xFF; n8.fpga[141] = 0; n8.fpga[142] = n8.fpga[143] = 0xFF;
    n8.irqMapper(false);
    n8.aplicarExp();
  }
}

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
