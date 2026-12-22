// EmuDrive N8 — consola + cartucho EverDrive N8 (clon) con su BIOS real. GPL-3.0-or-later.
//
// El cartucho sigue el modelo tools/bios/maquina.py del proyecto OpenFirmware (GPL-3.0):
//   CPLD  $4400 número de registro, $4401 dato, $4402 modo, $4403 estado / byte de configuración del FPGA.
//         reg 0 = dato SPI de la SD; reg 2 = control de la SD (bit 1 /CS, bit 2 ráfaga); reg 6 = nCONFIG;
//         reg 9 bit 0 = BIOS desconectada ($8000-$FFFF = PRG-RAM). La BIOS (flash) se ve en $8000-$FFFF (16 KiB, repetida).
//   FPGA  modo OS: reg 128 ventana de la SRAM PRG en $4800, reg 129 banco de PRG-RAM en $6000, reg 130 CHR.
//         Entre el pulso de nCONFIG y $4402 = 3 se está configurando: no contesta nada en $8000-$FFFF.
//         reg 132/133/134 = PRG, CHR y byte 6 del juego; reg 131 <> $FF: modo juego con ese mapper.
//         reg 141 (OpenFirmware 1.2.0) = bits 11-8 del mapper NES 2.0 (D3-D0) y submapper (D7-D4): quedan pendientes y
//         los recoge el reg 131 (mapper de 12 bits = {141 D3-D0, 131}; modo OS solo con $FF y bits altos 0).
//         reg 142/143 (1.2.0) = fila de tiles del fondo que la FPGA sirve desde la fuente roja (banco del reg 130) o
//         desde la fuente en el color 3 (reg 130 + 1); D7 = 1 apagado, en el 142 D6 = también la fila siguiente.
//   RESET de la consola: el RBF vuelve al modo OS (el OS guarda la partida y enseña el menú).
'use strict';
const { CPU } = require('./cpu');
const { PPU } = require('./ppu');
const { APU } = require('./apu');
const { MAPPERS, NOMBRES } = require('./mappers');
const { MapperReal } = require('./mapper_real');
const { Multijuego, MAX_PRG } = require('./multijuego');
const { F1, N1 } = require('./mappers_f1');
for (const k in F1) if (!MAPPERS[k]) { MAPPERS[k] = F1[k]; NOMBRES[k] = N1[k]; }
const { F2, N2 } = require('./mappers_f2');
for (const k in F2) if (!MAPPERS[k] || k === '206') { MAPPERS[k] = F2[k]; NOMBRES[k] = N2[k]; }
if (!MAPPERS[155]) { MAPPERS[155] = MAPPERS[1]; NOMBRES[155] = N2[155]; }
const { F3, N3 } = require('./mappers_f3');
for (const k in F3) if (!MAPPERS[k]) { MAPPERS[k] = F3[k]; NOMBRES[k] = N3[k]; }
if (!MAPPERS[220]) { const { MMC3 } = require('./mappers'); MAPPERS[220] = c => new MMC3(c); NOMBRES[220] = N3[220]; }
const { F4, N4 } = require('./mappers_f4');          // NES 2.0 por encima de 255 (OpenFirmware 1.2.0)
for (const k in F4) { MAPPERS[k] = F4[k]; NOMBRES[k] = N4[k]; }
// 31: el reproductor NSF del 107.RBF (nsf4), del 108.RBF (con el VRC7) o del 109.RBF (con el FDS): bancos, chips de sonido (reg 134, bits 2, 4, 5, 6), RAM en $5400
{ const { NSFX } = require('./nsf_exp'); MAPPERS[31] = c => new NSFX(c); NOMBRES[31] = 'NSF (31)'; }

// ---------------------------------------------------------------- SD en modo SPI (SDHC)
// Tiempos de una tarjeta de verdad (1.18.5): una lectura (CMD17/18) no da el token $FE hasta pasado el tiempo de acceso,
// cada bloque siguiente de una lectura múltiple espera un poco, y tras escribir un bloque la tarjeta contesta «ocupada»
// ($00) un rato. En segundos; `velocidad` en n8.setSd(): 'instantanea' (como antes), 'real' (una SanDisk de 16 GB clase 10
// como la de la consola probada: calibrado con el trozo de 512 KiB del multijuego, 4-10 s en la consola) y 'lenta'.
const SD_TIEMPOS = {
  instantanea: { acceso: 0, bloque: 0, escritura: 0 },
  real: { acceso: 0.0015, bloque: 0.0004, escritura: 0.004 },
  lenta: { acceso: 0.006, bloque: 0.0015, escritura: 0.03 },
};
class SD {
  constructor(disk) {
    this.ahora = 0; this.hz = 1789773; this.t = SD_TIEMPOS.instantanea;
    this.barrera = -1; this.listo = 0; this.relleno = 0xFF;   // hasta el ciclo `listo`, el byte `barrera` de la cola espera
    this.disk = disk; this.cmd = []; this.q = new Uint8Array(1024); this.qr = 0; this.qw = 0;
    this.idle = true; this.acmd = false; this.app41 = 0; this.modo = null; this.bloque = 0; this.wbuf = null; this.wn = 0;
    this.lecturas = 0; this.escrituras = 0;
  }
  push(b) { if (this.qw >= this.q.length) { const n = new Uint8Array(this.q.length * 2); n.set(this.q); this.q = n; } this.q[this.qw++] = b; }
  pushA(a) { for (let i = 0; i < a.length; i++) this.push(a[i]); }
  vacia() { return this.qr >= this.qw; }
  limpiar() { this.qr = this.qw = 0; this.barrera = -1; }
  pop() {
    if (this.qr >= this.qw) return -1;
    if (this.qr === this.barrera) { if (this.ahora < this.listo) return this.relleno; this.barrera = -1; }
    const v = this.q[this.qr++];
    if (this.qr === this.qw) { this.qr = this.qw = 0; this.barrera = -1; }
    return v;
  }
  // el siguiente byte de la cola espera `seg` segundos (devolviendo `relleno` mientras tanto)
  esperar(seg, relleno) { if (seg > 0) { this.barrera = this.qw; this.listo = this.ahora + Math.round(seg * this.hz); this.relleno = relleno; } }
  datos(b, seg = 0) {
    const s = this.disk ? this.disk.read(b) : null;
    this.push(0xFF); this.push(0xFF); this.esperar(seg, 0xFF); this.push(0xFE);
    for (let i = 0; i < 512; i++) this.push(s ? s[i] : 0);
    this.push(0xAA); this.push(0x55); this.lecturas++;
  }
  byte(v, cs, ciclo) {
    if (ciclo !== undefined) this.ahora = ciclo;
    if (!cs || !this.disk) return 0xFF;
    if (this.modo === 'w' || this.modo === 'wm') {
      if (this.wbuf) {
        if (this.wn >= 1 && this.wn <= 512) this.wbuf[this.wn - 1] = v;
        if (++this.wn === 515) {
          this.disk.write(this.bloque, this.wbuf); this.escrituras++;
          this.wbuf = null; this.bloque++;
          this.pushA([0x05, 0x00, 0x00]); this.esperar(this.t.escritura, 0x00); this.push(0xFF);
          if (this.modo === 'w') this.modo = null;
        }
        return 0xFF;
      }
      if (v === 0xFE || (v === 0xFC && this.modo === 'wm')) { this.wbuf = new Uint8Array(512); this.wn = 1; return 0xFF; }
      if (v === 0xFD && this.modo === 'wm') { this.modo = null; this.pushA([0xFF, 0x00, 0x00, 0xFF]); return 0xFF; }
    }
    let r = this.pop(); if (r < 0) r = 0xFF;
    if (this.modo === 'rm' && this.vacia() && !this.cmd.length && v === 0xFF) { this.datos(this.bloque, this.t.bloque); this.bloque++; }
    if (this.cmd.length || (v & 0xC0) === 0x40) {
      this.cmd.push(v);
      if (this.cmd.length === 6) { this.orden(); this.cmd = []; }
    }
    return r;
  }
  orden() {
    const k = this.cmd, c = k[0] & 0x3F, arg = ((k[1] << 24) | (k[2] << 16) | (k[3] << 8) | k[4]) >>> 0;
    const acmd = this.acmd; this.acmd = false;
    const r1 = this.idle ? 1 : 0;
    if (c === 0 || c === 12 || c === 17 || c === 18) this.limpiar();
    this.push(0xFF);
    if (c === 0) { this.idle = true; this.modo = null; this.push(1); }
    else if (c === 8) this.pushA([1, 0, 0, 1, k[4]]);
    else if (c === 55) { this.acmd = true; this.push(r1); }
    else if ((c === 41 && acmd) || c === 1) { if (++this.app41 >= 3) this.idle = false; this.push(this.idle ? 1 : 0); }
    else if (c === 58) this.pushA([r1, 0xC0, 0xFF, 0x80, 0]);
    else if (c === 16 || c === 59) this.push(r1);
    else if (c === 9 || c === 10) {
      // CSD v2 con el tamaño de la imagen (C_SIZE en unidades de 512 KiB)
      const cs = Math.max(1, Math.floor((this.disk.sectors || 0x10000) / 1024)) - 1;
      const csd = [0x40, 0x0E, 0x00, 0x32, 0x5B, 0x59, 0x00, (cs >> 16) & 0x3F, (cs >> 8) & 0xFF, cs & 0xFF, 0x7F, 0x80, 0x0A, 0x40, 0x00, 0x01];
      // CID de ejemplo, que se nota que es de EmuDrive: fabricante $00, OEM «ED», producto «EMUSD», rev. 1.0,
      // serie 00000001, fabricada en 2026/12
      if (c === 10) for (let i = 0; i < 16; i++) csd[i] = [0x00, 0x45, 0x44, 0x45, 0x4D, 0x55, 0x53, 0x44, 0x10, 0, 0, 0, 1, 0x01, 0xAC, 0x01][i];
      this.pushA([0, 0xFF, 0xFE]); this.pushA(csd); this.pushA([0xAA, 0x55]);
    }
    else if (c === 13 && acmd) {
      // SD Status (64 bytes, ACMD13): el de una SanDisk de 16 GB clase 10 U1 (como la de la consola probada)
      const st = new Array(64).fill(0); st[4] = 4; st[8] = 4; st[10] = 0x90; st[12] = 0x0F; st[13] = 0x05; st[14] = 0x1A;
      this.pushA([0, 0, 0xFF, 0xFE]); this.pushA(st); this.pushA([0xAA, 0x55]);
    }
    else if (c === 13) this.pushA([r1, 0]);                       // CMD13: R2, sin errores
    else if (c === 51 && acmd) {
      // SCR (ACMD51): SD 3.0X, bus de 1 y 4 bits (el de la SanDisk de la consola probada)
      this.pushA([0, 0xFF, 0xFE, 0x02, 0x35, 0x80, 0x01, 0, 0, 0, 0, 0xAA, 0x55]);
    }
    else if (c === 17) { this.push(0); this.datos(arg, this.t.acceso); }
    else if (c === 18) { this.bloque = arg; this.push(0); this.datos(this.bloque, this.t.acceso); this.bloque++; this.modo = 'rm'; }
    else if (c === 12) { this.modo = null; this.pushA([0xFF, 0, 0xFF]); }
    else if (c === 24) { this.bloque = arg; this.modo = 'w'; this.push(0); }
    else if (c === 25) { this.bloque = arg; this.modo = 'wm'; this.push(0); }
    else this.push(0x04 | (this.idle ? 1 : 0));
  }
}

// lo que se lee en $4402 y en los registros del FPGA (128-140): el último byte del bus, el alto de la dirección
const BUS_ABIERTO = 0x44;
// ciclos de CPU que tarda un byte del SPI en el modo lento
const SPI_LENTO = 150;

const REGIONES = {
  // reloj de la CPU (Hz) y cuadros por segundo
  ntsc: { cpu: 1789773, fps: 60.0988 },
  dendy: { cpu: 1773448, fps: 50.0070 },
};

// N8GT del OS 1.2.0 (banco 8 de la PRG-RAM, $6210-$6274): los trucos Game Genie desactivados de los últimos 16 juegos.
// En el cartucho los conserva la pila de la SRAM; EmuDrive los pasa de un encendido al siguiente y ui/app.js los guarda
// en un archivo (el resto de la PRG-RAM se borra al encender, como hasta ahora).
const GT_INI = 0x10210, GT_LEN = 0x65;
const esGT = b => b && b.length >= GT_LEN && b[0] === 0x4E && b[1] === 0x38 && b[2] === 0x47 && b[3] === 0x54;   // "N8GT"

class N8 {
  constructor() {
    this.ram = new Uint8Array(0x800);
    this.prgram = new Uint8Array(0x20000);
    this.prgrom = new Uint8Array(0x80000);
    this.chr = new Uint8Array(0x80000);
    this.ciram = new Uint8Array(0x1000);
    this.bios = null;
    this.disk = null; this.sd = new SD(null);
    this.cpld = new Uint8Array(256); this.sel = 0; this.m4402 = -1;
    this.fpga = new Uint8Array(256); this.configurando = false; this.cfgBytes = 0; this.ultimoSpi = 0xFF;
    this.mj = new Multijuego(this);    // multijuego del 110/111.RBF (src/multijuego.js)
    this.fpgaInicial();
    this.spiLibre = 0;          // ciclo en que el SPI queda libre ($4403 bit 0)
    this.mapper = null; this.mapperNum = 0xFF; this.sinMapper = null;
    this.pads = [0, 0]; this.padSr = [0, 0]; this.strobe = 0; this.mic = false;
    this.modo = 'nes';                 // 'nes' | 'famicom' | 'dendy'
    this.expAudio = false;             // sonido de expansión del cartucho
    this.expVol = 1;
    this.cpu = new CPU(this);
    this.ppu = new PPU(this);
    this.apu = new APU(this);
    this.ppuCyc = 0;                   // ciclos de CPU que ya corrieron la PPU y la APU
    this.dots = 0;                     // puntos de PPU desde el encendido (para el filtro A12 del MMC3)
    // modo «mapper real» (src/mapper_real.js): el Verilog del OpenFirmware hace de cartucho
    this.realOn = false;               // usarlo cuando haya modelo para el mapper del juego
    this.modelos = null;               // Modelos (carpeta de real/construir.py)
    this.realMhz = 0;                  // reloj clk de la FPGA (0 = automático: 50 MHz, o 25 si el mapper no lo usa)
    this.real = null;                  // MapperReal del juego en marcha
    this.irqLog = null;                // registro de IRQ del último juego en modo real
    this.ppuT = 0;                     // instante (relojes maestros) del acceso de la PPU en curso
    this.enCiclo = false;              // dentro de un ciclo de CPU del modo real (lecturas de las DMA)
    this.s = 0; this.k = 0;            // ciclo en que empezó la instrucción y accesos que lleva
    this.on = false;
    this.onEvento = null;              // (tipo, dato): 'juego', 'menu', 'sin_mapper', 'cuelgue', 'os_protegido'
    this.setModo('nes');
  }

  // ------------------------------------------------------------------ configuración
  setModo(m) {
    this.modo = m;
    const r = m === 'dendy' ? 'dendy' : 'ntsc';
    this.region = r; this.ppu.setRegion(r); this.apu.setClock(REGIONES[r].cpu); if (this.sd) this.sdTiempos();
    this.fps = REGIONES[r].fps;
    this.aplicarExp();
  }
  setExp(on) { this.expAudio = on; this.aplicarExp(); }
  aplicarExp() {
    const m = this.mapper;
    this.apu.exp = (this.expAudio && m && m.audio !== undefined && m.needsClock) ? () => m.audio() : null;
    this.apu.expGain = this.expVol;
  }
  setBios(b) {
    if (b.length === 0x8000) b = b.subarray(0x4000);
    if (b.length !== 0x4000) throw new Error('La BIOS debe medir 16 o 32 KiB');
    this.bios = new Uint8Array(b);
  }
  montar(disk) { this.disk = disk; this.sd = new SD(disk); this.sdTiempos(); }
  desmontar() { this.disk = null; this.sd = new SD(null); }
  // tiempos de la microSD (1.18.5): 'instantanea', 'real' o 'lenta' (SD_TIEMPOS)
  setSd(v) { this.sdVel = SD_TIEMPOS[v] ? v : 'real'; this.sdTiempos(); }
  sdTiempos() { this.sd.t = SD_TIEMPOS[this.sdVel || 'real']; this.sd.hz = REGIONES[this.region || 'ntsc'].cpu; }

  // ------------------------------------------------------------------ encendido / reset
  quitarReal() { if (this.real) { this.real.destruir(); this.real = null; } }
  encender() {
    this.quitarReal();
    const gt = this.trucos();
    if (esGT(gt)) this.trucosPila = gt;
    this.nResets = 0; this.ultReset = -1e12;
    this.ram.fill(0); this.cpld.fill(0); this.fpgaInicial(); this.sel = 0; this.m4402 = -1; this.spiLibre = 0;
    this.cpld[10] = 1;          // la consola lo lee a 01 al arrancar el OS (la BIOS no lo toca)
    this.prgram.fill(0); this.ciram.fill(0);
    if (esGT(this.trucosPila)) this.prgram.set(this.trucosPila.subarray(0, GT_LEN), GT_INI);
    // EEPROM serie del Bandai (16/157/159): vive en la FPGA, sobrevive al RESET y se pierde al apagar
    this.eeprom = { main: new Uint8Array(256), x: new Uint8Array(128) }; this.eepVivo = false;
    this.configurando = false; this.mapper = null; this.mapperNum = 0xFF; this.sinMapper = null;
    this.sd = new SD(this.disk); this.sdTiempos();
    this.ppu.power(); this.apu.power(); this.cpu.irqLine = 0; this.cpu.nmiPrev = false;
    this.ppu.line = this.ppu.lines - 1; this.ppu.dot = this.desfase !== undefined ? this.desfase : 339;   // fase CPU/PPU al encender
    this.ppuCyc = this.cpu.cycles = 0; this.dots = 0;
    this.on = true;
    this.cpu.power();
  }
  apagar() { this.on = false; }
  // los trucos desactivados (N8GT) tal como están ahora en la PRG-RAM; ponerTrucos los recupera de un archivo
  trucos() { return this.prgram.slice(GT_INI, GT_INI + GT_LEN); }
  ponerTrucos(b) {
    if (!esGT(b)) return false;
    this.trucosPila = Uint8Array.from(b.subarray(0, GT_LEN));
    if (!esGT(this.trucos())) this.prgram.set(this.trucosPila, GT_INI);
    return true;
  }
  // RESET de la consola. Corto: el RBF vuelve al menú, salvo los multicartuchos que cambian de juego con cada RESET
  // (mapper 60). Largo (`largo` = true): siempre al menú, como mantener el botón en el OpenFirmware.
  // OpenFirmware 1.2.1, opción «RESET reinicia el juego» (reg 136 = CART_CFG, bit 0 = 1, n8_os_iface.v): en un juego,
  // el RESET corto solo reinicia la consola (el mapper sigue como estaba, como en el cartucho original) y vuelve al menú
  // el tercero de tres RESET seguidos, cada uno a menos de 2 s (de la consola) del anterior: la ráfaga del kit Lava RGB.
  // En el menú no se cuentan. El OS escribe 0 con un NSF y sin la opción.
  reset(largo) {
    if (!this.on) return;
    const juego = !!this.mapper && this.mapperNum !== 0xFF;
    let rafaga = false;
    if (!largo && juego && (this.fpga[136] & 1)) {
      const seguido = this.cpu.cycles - this.ultReset < 2 * REGIONES[this.region || 'ntsc'].cpu;
      if (seguido && this.nResets === 2) { rafaga = true; this.nResets = 0; } else this.nResets = seguido ? this.nResets + 1 : 1;
      this.ultReset = this.cpu.cycles;
    }
    if (!largo && this.mapper && this.mapper.resetJuego && this.mapper.resetJuego()) {
      this.cpu.irqLine = 0; this.ppu.reset(); this.apu.reset(); this.cpu.reset(); return;
    }
    if (!largo && !rafaga && juego && (this.fpga[136] & 1)) {
      this.cpu.irqLine = 0; this.ppu.reset(); this.apu.reset(); this.cpu.reset(); this.evento('reinicio'); return;
    }
    this.nResets = 0; this.ultReset = -1e12;
    this.quitarReal();
    this.mapper = null; this.mapperNum = 0xFF; this.sinMapper = null; this.aplicarExp();
    this.fpga[141] = 0; this.fpga[142] = this.fpga[143] = 0xFF;     // map_reset de n8_os_iface.v
    this.mj.reset();                                                 // (y nada pendiente del multijuego)
    this.cpu.irqLine = 0;
    this.ppu.reset(); this.apu.reset();
    this.cpu.reset();
    this.evento('menu');
  }
  evento(t, d) { if (this.onEvento) this.onEvento(t, d); }
  // registros de la FPGA recién configurada (n8_os_iface.v: las filas roja y de información, apagadas)
  fpgaInicial() { if (this.mj) this.mj.apagar(); this.fpga.fill(0); this.fpga[142] = this.fpga[143] = 0xFF; this.ntFila = 0; this.ntT = -1e9; }

  // ------------------------------------------------------------------ tiempo
  // Pone la PPU, la APU y los relojes del mapper al día hasta el ciclo `hasta` de la CPU.
  sync(hasta) {
    if (this.real) return;             // en el modo real la PPU y la APU avanzan ciclo a ciclo (cicloReal)
    const ppu = this.ppu, apu = this.apu, m = this.mapper, mc = m && m.needsClock;
    while (this.ppuCyc < hasta) {
      ppu.tick(); ppu.tick(); ppu.tick(); this.dots += 3;
      apu.run(1);
      if (mc) m.cpuClock();
      this.ppuCyc++;
    }
  }
  cycles() { return this.cpu.cycles; }
  ppuTime() { return this.dots; }
  // un cuadro (hasta el principio del siguiente VBlank)
  runFrame() {
    if (!this.on) return;
    const cpu = this.cpu, ppu = this.ppu;
    ppu.frameDone = false;
    const lim = cpu.cycles + 40000;
    while (!ppu.frameDone && cpu.cycles < lim) {
      if (this.real) {
        // cada acceso de la instrucción va en su ciclo: el primero en `s`, el siguiente en `s + 1`... (las
        // interrupciones empiezan con 2 ciclos sin acceso)
        this.s = cpu.cycles;
        this.k = (cpu.stall === 0 && ((cpu.nmiPending && !cpu.nmiTarde) || (cpu.irqLine && !cpu.iPoll))) ? 2 : 0;
        cpu.step();
        if (this.real) this.syncReal(cpu.cycles); else this.sync(cpu.cycles);
      } else {
        cpu.step();
        this.sync(cpu.cycles);
      }
    }
  }

  // ------------------------------------------------------------------ interrupciones (de la PPU, APU y mapper)
  nmi(level) { this.cpu.setNmi(level, this.ppuCyc); }
  irq(level) { if (level) this.cpu.irqLine |= 1; else this.cpu.irqLine &= ~1; }
  irqMapper(level) { if (level) this.cpu.irqLine |= 4; else this.cpu.irqLine &= ~4; }
  dmcRead(a) { this.cpu.stall += 4; return this.read(a); }
  onJam(op, pc) { this.evento('cuelgue', { op, pc }); }

  // ------------------------------------------------------------------ bus de la PPU
  chrRead(a) {
    if (this.mapper) return this.mapper.chrRead(a);
    if (!(a & 0x1000)) {
      // filas roja (reg 142) y de información (reg 143): la fila es la de la última lectura de nametable, si fue hace
      // menos de 128 ciclos de la FPGA (2,56 us, unos 13 puntos de la PPU), como en n8_os_iface.v
      const r = this.fpga[142], i = this.fpga[143];
      if ((!(r & 0x80) || !(i & 0x80)) && this.dots - this.ntT <= 13) {
        const f = this.ntFila;
        if (!(r & 0x80) && (f === (r & 31) || ((r & 0x40) && f === ((r + 1) & 31))))
          return this.chr[((this.fpga[130] & 0x7F) << 12) | (a & 0xFFF)];
        if (!(i & 0x80) && f === (i & 31))
          return this.chr[(((this.fpga[130] + 1) & 0x7F) << 12) | (a & 0xFFF)];
      }
    }
    return this.chr[this.chrDir(a)];
  }
  chrWrite(a, v) {
    if (this.mapper) { this.mapper.chrWrite(a, v); return; }
    this.chr[this.chrDir(a)] = v;
  }
  chrDir(a) { let b = this.fpga[130] & 0x7F; if (!(a & 0x1000)) b = (b - 1) & 0x7F; return (b << 12) | (a & 0xFFF); }
  ntRead(a) { if (this.mapper) return this.mapper.ntRead(a); return this.ciram[a & 0x7FF]; }
  // búsquedas del fondo durante el dibujo (el MMC5 las distingue)
  ntFetch(a) {
    if (this.mapper) return this.mapper.ntFetch ? this.mapper.ntFetch(a) : this.mapper.ntRead(a);
    if ((a & 0x3C0) !== 0x3C0) { this.ntFila = (a >> 5) & 31; this.ntT = this.dots; }   // fila de tiles (A9-A5)
    return this.ciram[a & 0x7FF];
  }
  atFetch(a) { if (this.mapper) return this.mapper.atFetch ? this.mapper.atFetch(a) : this.mapper.ntRead(a); return this.ciram[a & 0x7FF]; }
  chrReadSp(a) { if (this.mapper) return this.mapper.chrReadSp ? this.mapper.chrReadSp(a) : this.mapper.chrRead(a); return this.chr[this.chrDir(a)]; }
  scanline(l) { if (this.mapper && this.mapper.scanline) this.mapper.scanline(l, this.ppu.rendering()); }
  ntWrite(a, v) { if (this.mapper) { this.mapper.ntWrite(a, v); return; } this.ciram[a & 0x7FF] = v; }
  a12(a) { if (this.mapper) this.mapper.a12(a); }

  // ------------------------------------------------------------------ modo real: un ciclo de bus cada vez
  // Un ciclo de CPU: el cartucho (el modelo) ve la dirección y M2, la PPU da sus 3 puntos y la APU uno.
  cicloReal(a, lee, v) {
    const R = this.real, c = Math.max(this.ppuCyc, this.s + this.k);
    this.k++;
    this.syncReal(c);
    if (this.real !== R) return lee ? this.read0(a) : this.write0(a, v);
    this.enCiclo = true;
    R.empezar(c, a, lee, v);
    this.ppuT = 12 * c;
    let r = 0;
    if (a < 0x4020) { if (lee) r = this.read0(a); else this.write0(a, v); }    // RAM, PPU, APU y mandos
    this.punto(c, 0);                        // el primer punto cae con M2 alto, antes de tomar el dato
    if (a >= 0x4020) { if (lee) { r = R.leer(a); if (r < 0) r = a >> 8; } else R.escribir(a, v); }
    if (lee && R.miraDato) R.dato(r);
    this.punto(c, 1); this.punto(c, 2);
    this.apu.run(1);
    this.ppuCyc = c + 1;
    this.enCiclo = false;
    return r;
  }
  // ciclos sin acceso conocido (internos de la instrucción, DMA): dirección 0, lectura
  syncReal(hasta) {
    const R = this.real;
    while (this.ppuCyc < hasta && this.real === R) {
      const c = this.ppuCyc;
      this.enCiclo = true;
      R.empezar(c, 0, true, 0);
      this.punto(c, 0); this.punto(c, 1); this.punto(c, 2);
      this.apu.run(1);
      this.ppuCyc = c + 1;
      this.enCiclo = false;
    }
  }
  punto(c, j) { this.ppuT = 12 * c + 2 + 4 * j; this.ppu.tick(); this.dots++; if (this.real) this.real.mirarIrq(); }
  // lecturas dentro de un ciclo (DMA del DMC y de sprites): el cartucho las da sin mover M2
  leerAnidado(a) { return a < 0x4020 ? this.read0(a) : this.real.mirar(a); }

  // ------------------------------------------------------------------ bus de la CPU
  read(a) {
    if (this.real) return this.enCiclo ? this.leerAnidado(a) : this.cicloReal(a, true, 0);
    if (this.mj.k === 2) { const v = this.mj.busLee(a); if (v >= 0) return v; }   // la parada del 117.RBF
    if (this.mj.k >= 3) { const v = this.mj.fk3Lee(a); if (v >= 0) return v; }    // la del 115.RBF y la del 118.RBF
    return this.read0(a);
  }
  write(a, v) {
    if (this.real) { if (this.enCiclo) { if (a < 0x4020) this.write0(a, v); return; } this.cicloReal(a, false, v); return; }
    if (this.mj.k === 2) this.mj.busEsc(a);
    if (this.mj.k >= 3) this.mj.fk3Esc(a);
    this.write0(a, v);
  }
  read0(a) {
    if (a < 0x2000) return this.ram[a & 0x7FF];
    if (a < 0x4000) { this.sync(this.cpu.cycles - 1); return this.ppu.readReg(a); }
    if (a < 0x4020) {
      if (a === 0x4015) { this.sync(this.cpu.cycles - 1); return this.apu.read4015(); }
      if (a === 0x4016 || a === 0x4017) {
        const k = a & 1; let v;
        if (this.strobe) v = this.pads[k] >> 7 & 1;
        else { v = (this.padSr[k] >> 7) & 1; this.padSr[k] = ((this.padSr[k] << 1) | 1) & 0xFF; }
        if (k === 0 && this.mic && this.modo === 'famicom') v |= 4;
        if (this.mapper && this.mapper.espia) this.mapper.espia(a, v, false);
        return v | 0x40;
      }
      return 0x40;
    }
    if (this.mapper) { if (a < 0x8000) this.sync(this.cpu.cycles - 1); return this.mapper.read(a); }
    return this.readCart(a);
  }
  write0(a, v) {
    if (a < 0x2000) { this.ram[a & 0x7FF] = v; return; }
    if (a < 0x4000) {
      this.sync(this.cpu.cycles - 1); this.ppu.writeReg(a, v);
      if (a >= 0x2010 && a < 0x2020 && this.mapper && this.mapper.__ob) this.mapper.w20(a & 15, v);   // 256 (OneBus)
      // 112: el PPUCTRL del juego (la FPGA lo mira: sprites de 8x16 y la vuelta con la NMI)
      if ((a & 7) < 2 && this.mapper && this.mapper.__fk && !this.mj.frm) { if (a & 1) this.mj.mask = v; else this.mj.ctrl = v; }
      if ((a & 7) === 0 && this.mapper && this.mapper.__c5) { this.mj.ctrl = v; this.mj.mirar5(this.mapper); }
      else if ((a & 7) === 1 && this.mapper && this.mapper.__c5) this.mj.mask = v;   // $5FFB: el PPUMASK del juego
      return;
    }
    if (a < 0x4020) {
      // el cartucho ve pasar las escrituras del sonido de la consola (el reproductor NSF del 107.RBF las copia)
      if (this.mapper && this.mapper.espiaApu) { this.sync(this.cpu.cycles - 1); this.mapper.espiaApu(a, v); }
      if (a === 0x4014) {
        this.sync(this.cpu.cycles - 1);
        const b = v << 8;
        for (let i = 0; i < 256; i++) this.ppu.writeReg(4, this.read(b | i));
        this.cpu.cycles += 513 + (this.cpu.cycles & 1);
        return;
      }
      if (a === 0x4016) {
        if (this.mapper && this.mapper.espia) this.mapper.espia(a, v, true);
        this.strobe = v & 1;
        if (this.strobe) { this.padSr[0] = this.pads[0]; this.padSr[1] = this.pads[1]; }
        return;
      }
      this.sync(this.cpu.cycles - 1);
      this.apu.write(a, v);
      return;
    }
    // el chip del cartucho ve la escritura en su ciclo: antes se ponen al día la PPU, la APU y el reloj del mapper
    // (si no, un cambio de banco o de scroll a mitad de pantalla se vería unos píxeles antes de tiempo)
    if (this.mapper) { this.sync(this.cpu.cycles - 1); this.mapper.write(a, v); return; }
    this.writeCart(a, v);
  }

  // ------------------------------------------------------------------ cartucho en modo OS / configuración
  biosOff() { return this.cpld[9] & 1; }
  cs() { return !(this.cpld[2] & 2); }
  spi(v) { this.ultimoSpi = this.sd.byte(v, this.cs(), this.cpu.cycles); return this.ultimoSpi; }
  readCart(a) {
    if (a >= 0x4400 && a <= 0x45FF) return this.ioRd(a);
    if (a >= 0x4800 && a < 0x5000) return this.prgrom[((this.fpga[128] << 11) | (a & 0x7FF)) & 0x7FFFF];
    if (a >= 0x6000 && a < 0x8000) return this.prgram[((this.fpga[129] & 0x0F) << 13) | (a & 0x1FFF)];
    if (a >= 0x5400 && a < 0x5600) return this.eepRd(a);
    if (a >= 0x5FE0 && a < 0x6000) { const v = this.mj.ventana(a); if (v >= 0) return v; }
    if (a >= 0x8000) {
      if (!this.biosOff()) return this.bios ? this.bios[a & 0x3FFF] : 0xFF;
      if (this.configurando) return 0xFF;
      const v = this.prgram[0x18000 | (a & 0x7FFF)];
      // OS de fábrica protegido (v13 y los que se basan en él): empieza por $EA en $8000 y lo descifra el cargador
      // del 255.RBF de fábrica, que EmuDrive no tiene. Sin él, la CPU correría código cifrado: se para y lo avisa.
      if (v === 0xEA && a === 0x8000 && this.cpu.pc === 0x8000 && !this.cpu.jammed) {
        this.cpu.jammed = true; this.evento('os_protegido');
      }
      return v;
    }
    return a >> 8;
  }
  writeCart(a, v) {
    if (a >= 0x4400 && a <= 0x45FF) { this.ioWr(a, v); return; }
    if (a >= 0x4800 && a < 0x5000) { this.prgrom[((this.fpga[128] << 11) | (a & 0x7FF)) & 0x7FFFF] = v; return; }
    if (a >= 0x6000 && a < 0x8000) { this.prgram[((this.fpga[129] & 0x0F) << 13) | (a & 0x1FFF)] = v; return; }
    if (a >= 0x5400 && a < 0x5600) { this.eepWr(a, v); return; }
    if (a >= 0x8000 && this.biosOff() && !this.configurando) this.prgram[0x18000 | (a & 0x7FFF)] = v;
    // con la BIOS conectada, las escrituras en $8000-$FFFF serían órdenes a la flash: se ignoran
  }
  // Ventana del OS sobre la EEPROM (mapper_bandaifcg.v): $5400-$54FF la principal, $5500-$557F la del Datach,
  // $5580-$55FF la firma $A5. Hasta que el OS escribe en ella tras encender, bus abierto (como el FPGA sin el RBF).
  eepRd(a) {
    if (!this.eepVivo) return a >> 8;
    if (a < 0x5500) return this.eeprom.main[a & 0xFF];
    return (a & 0x80) ? 0xA5 : this.eeprom.x[a & 0x7F];
  }
  eepWr(a, v) {
    this.eepVivo = true;
    if (a < 0x5500) this.eeprom.main[a & 0xFF] = v; else if (!(a & 0x80)) this.eeprom.x[a & 0x7F] = v;
  }
  ioRd(a) {
    const p = a & 3;
    if (p === 1) {
      if (this.sel === 0) return (this.cpld[2] & 4) ? this.spi(0xFF) : this.ultimoSpi;
      if (this.sel === 1) return 0;
      if (this.sel < 128) return this.cpld[this.sel];
      return BUS_ABIERTO;                     // registros del FPGA: no se leen (consola: $44)
    }
    if (p === 3) return this.cpu.cycles - 1 >= this.spiLibre ? 0x01 : 0x00;
    if (p === 2) return BUS_ABIERTO;            // $4402 (consola: $44)
    return 0xFF;
  }
  ioWr(a, v) {
    const p = a & 3;
    if (p === 0) this.sel = v;
    else if (p === 1) {
      if (this.sel === 0) {
        this.spi(v);
        // modo lento (reg 2 bit 0 a 0): el byte tarda 150 ciclos en salir (consola: Diagnóstico N8 1.1); en el rápido,
        // menos de los 11 que se pueden medir
        if (!(this.cpld[2] & 1)) this.spiLibre = this.cpu.cycles - 1 + SPI_LENTO;
      }
      else if (this.sel === 1) { /* USB: nada */ }
      else if (this.sel < 128) {
        const ant = this.cpld[this.sel]; this.cpld[this.sel] = v;
        if (this.sel === 6 && ant === 0 && v === 1) { this.configurando = true; this.cfgBytes = 0; }
      } else {
        if (this.sel === 131) {
          // el 131 recoge los bits altos y el submapper pendientes del reg 141 (NES 2.0)
          const hi = this.fpga[141] & 15, sub = this.fpga[141] >> 4;
          this.fpga[131] = v;
          if (v !== 0xFF || hi) this.entrarJuego((hi << 8) | v, sub);
          return;
        }
        this.fpga[this.sel] = v;
        if (this.sel === 144) this.mj.reg144(v);
        else if (this.sel === 145) this.mj.reg145(v);
        else if (this.sel === 146) this.mj.reg146(v);
        else if (this.sel === 147) this.mj.reg147();
        else if (this.sel === 148) this.mj.reg148(v);
        if (this.sel === 137) { this.expVol = (v & 15) / 4; this.apu.expGain = this.expVol; }
      }
    } else if (p === 2) {
      if (this.configurando && this.m4402 === 5 && v === 3) {
        this.configurando = false; this.fpgaInicial(); this.mapper = null; this.quitarReal();
      }
      this.m4402 = v;
    } else this.cfgBytes++;
  }
  // m: número de mapper de 12 bits; sub: submapper NES 2.0 (0 con iNES 1.0 o con un OS que no escribe el reg 141)
  entrarJuego(m, sub = 0) {
    const prgSize = ((this.fpga[132] & 0x1F) + 1) * 0x4000;
    const chrRam = this.fpga[133] === 0xFF;
    const chrSize = chrRam ? 0x8000 : ((this.fpga[133] & 0x3F) + 1) * 0x2000;
    const f = MAPPERS[m];
    this.mapperNum = m; this.subNum = sub;
    if (this.realOn && this.modelos) {
      // el reproductor NSF del 108.RBF (con el VRC7) o del 109.RBF (con el FDS): su modelo es el del RBF entero
      // (nsf_exp.js: NSFX.es108 / NSFX.es109)
      const X = require('./nsf_exp').NSFX;
      const nsf = m !== 31 ? 0 : X.es109(this.prgrom) ? 109 : X.es108(this.prgrom) ? 108 : 0;
      const mod = this.modelos.buscar(m, nsf);
      if (mod) {
        try {
          const regs = [[132, this.fpga[132]], [133, this.fpga[133]], [134, this.fpga[134]], [136, this.fpga[136]],
            [137, this.fpga[137]], [141, (sub << 4) | (m >> 8)], [131, m & 0xFF]];
          this.real = new MapperReal(mod, this, { mapper: m, regs }, REGIONES[this.region].cpu, this.realMhz);
          this.mapper = this.real; this.irqLog = this.real.irqLog;
          this.aplicarExp();
          this.evento('juego', { mapper: m, nombre: NOMBRES[m] || `Mapper ${m}`, real: mod });
          return;
        } catch (e) { this.real = null; this.evento('real_error', { mapper: m, error: e.message }); }
      } else this.evento('real_sin_modelo', nsf ? `31 (NSF con ${nsf === 108 ? 'VRC7' : 'FDS'}: RBF ${nsf})` : m);
    }
    if (this.mj.es(m)) {                 // multijuego: el banco entero (prgSize = 32 MiB) y la vuelta al OS
      this.mapper = this.mj.envolver(m === 256 ? this.ctx(MAX_PRG, sub === 1 || sub >= 7 ? 0x2000 : 0x80000, sub === 1 || sub >= 7) : f(this.ctx(MAX_PRG, chrSize, chrRam)), m);
      this.aplicarExp();
      this.evento('juego', { mapper: m, nombre: `${NOMBRES[m]} (multijuego)` });
      return;
    }
    if (!f) { this.sinMapper = m; this.evento('sin_mapper', m); this.mapper = new (require('./mappers').Mapper)(this.ctx(prgSize, chrSize, chrRam)); this.on = false; return; }
    this.mapper = f(this.ctx(prgSize, chrSize, chrRam));
    this.aplicarExp();
    this.evento('juego', { mapper: m, nombre: NOMBRES[m] });
  }
  ctx(prgSize, chrSize, chrRam) {
    const self = this;
    return {
      prg: this.prgrom, chr: this.chr, wram: this.prgram, ciram: this.ciram,
      prgSize, chrSize, chrRam, cfg: this.fpga[134], sub: this.subNum || 0, eeprom: this.eeprom, modo: () => self.modo,
      irq: l => self.irqMapper(l), cycles: () => self.cpu.cycles, ppuTime: () => self.dots, ppu: this.ppu,
    };
  }
}

module.exports = { SD_TIEMPOS, N8, SD, REGIONES, esGT };
