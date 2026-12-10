// EmuDrive N8 — modo «mapper real»: el Verilog del OpenFirmware (n8_top.v) compilado con Verilator a WebAssembly
// (real/construir.py) hace de cartucho, pin a pin. GPL-3.0-or-later.
//
// El puente sigue al de Mesen2 del OpenFirmware (tools/n8sim/N8FpgaMapper.cpp). Tiempo en relojes maestros, 12 por
// ciclo de CPU y 4 por punto de PPU:
//   - ciclo de CPU c: en 12c se ponen la dirección, R/W y /ROMSEL y sube M2; M2 baja en 12c + 6 (los registros se
//     capturan en esa bajada, con /ROMSEL todavía bajo). El dato de una lectura se toma en 12c + 5,5.
//   - los 3 puntos de PPU del ciclo van en 12c + 2, 12c + 6 y 12c + 10 (el dato de la CPU se toma entre el primero y
//     el segundo). Cada lectura de la PPU pone la dirección (A12 incluida) en T, baja /RD en T + 1,5 y lo sube en
//     T + 3,5.
//   - entre medias corre clk (50 MHz, o 25 MHz en los mappers que no lo usan, como `--clk-auto` del OpenFirmware).
// Las memorias son las del cartucho de EmuDrive: SRAM PRG (512 KiB), SRAM CHR (512 KiB), PRG-RAM (128 KiB) y la
// CIRAM de la consola. Antes de empezar se configura la FPGA como lo hace el OS (registros 132-134, 136, 137 y 131).
'use strict';
const fs = require('fs');
const path = require('path');

// campos de N8Pins, en el orden de n8r_offset() (real/puente.cpp); los de 16 bits van aparte
const CAMPOS = ['bios_off', 'cpu_romsel_n', 'cpu_rw', 'cpu_m2', 'ppu_rd_n', 'ppu_wr_n', 'cpu_a', 'cpu_din',
  'ppu_a', 'ppu_din', 'ppu_dout', 'ppu_doe', 'cpu_irq', 'ciram_ce_n', 'ciram_a10', 'prg_ce_n', 'prg_we_n', 'chr_ce_n',
  'chr_we_n', 'ram_ce', 'ram_we_n', 'os_mode', 'prg_map', 'chr_map', 'snd_level', 'snd_on', 'cpu_dout', 'cpu_doe'];
const DE16 = new Set(['cpu_a', 'ppu_a', 'prg_map', 'chr_map', 'snd_level']);
const API = 4;

const ALTO_M2 = 6;        // relojes maestros con M2 alto
const LIMITE_IRQ = 20000; // entradas como mucho en el registro de IRQ (las más recientes)

// ------------------------------------------------------------------------------------------- modelos
// Carpeta con los NOMBRE.js / NOMBRE.json de real/construir.py. Al cargar la carpeta solo se leen los .json; cada .js
// (WebAssembly) se abre la primera vez que hace falta (abrir) y de él salen las instancias del modelo (n8_create).
// Así una carpeta con los 196 mappers no ocupa memoria hasta que se usa uno.
class Modelos {
  constructor() { this.lista = []; this.carpeta = ''; this.errores = []; }
  async cargar(carpeta) {
    this.lista = []; this.errores = []; this.carpeta = carpeta || '';
    if (!carpeta || !fs.existsSync(carpeta)) return this.lista;
    for (const f of fs.readdirSync(carpeta).filter(n => n.endsWith('.json')).sort()) {
      const js = path.join(carpeta, f.replace(/\.json$/, '.js'));
      if (!fs.existsSync(js)) continue;
      let info;
      try { info = JSON.parse(fs.readFileSync(path.join(carpeta, f), 'utf8')); } catch (e) { this.errores.push(`${f}: ${e.message}`); continue; }
      if (info.api !== API) { this.errores.push(`${f}: hecho para otra versión de la interfaz (${info.api})`); continue; }
      this.lista.push({ archivo: path.basename(js), ruta: js, info, mod: null });
    }
    return this.lista;
  }
  // abre el WebAssembly de un modelo (síncrono: los modelos se compilan con WASM_ASYNC_COMPILATION=0)
  static abrir(x) {
    if (x.mod) return x.mod;
    delete require.cache[require.resolve(x.ruta)];
    const mod = {};
    const p = require(x.ruta)(mod);
    if (p && p.catch) p.catch(() => {});
    if (typeof mod._n8_create !== 'function') throw new Error(`${x.archivo}: no se pudo abrir`);
    if (mod._n8_api_version() !== API) throw new Error(`${x.archivo}: interfaz distinta`);
    x.mod = mod;
    return mod;
  }
  // el modelo para un mapper: primero el de ese mapper solo (el más reciente), si no un RBF entero que lo lleve.
  // nsf: 108 o 109, el reproductor NSF del 108.RBF (con el VRC7) o del 109.RBF (con el FDS), que solo sale de su RBF
  // entero (--rbf 108 / --rbf 109); esos dos no sirven para el resto del mapper 31.
  buscar(m, nsf = 0) {
    const fecha = x => x.info.fecha || '';
    if (nsf === true) nsf = 108;
    if (nsf) return this.lista.filter(x => x.info.tipo === 'rbf' && x.info.rbf === nsf).sort((a, b) => fecha(b).localeCompare(fecha(a)))[0] || null;
    const solo = this.lista.filter(x => x.info.tipo === 'mapper' && x.info.mapper === m).sort((a, b) => fecha(b).localeCompare(fecha(a)));
    if (solo.length) return solo[0];
    const rbf = this.lista.filter(x => x.info.tipo === 'rbf' && x.info.rbf !== 108 && x.info.rbf !== 109 && (x.info.mappers || []).includes(m)).sort((a, b) => fecha(b).localeCompare(fecha(a)));
    return rbf[0] || null;
  }
  resumen() {
    return this.lista.map(x => x.info.tipo === 'rbf' ? `RBF ${x.info.rbf}${x.info.rbf === 108 ? ' (NSF con VRC7)' : x.info.rbf === 109 ? ' (NSF con FDS)' : ''}` : `mapper ${x.info.mapper}`).join(', ');
  }
}

// ------------------------------------------------------------------------------------------- puente
class MapperReal {
  // modelo: entrada de Modelos; n8: la máquina; cfg: { mapper, regs: [[registro, valor]...] } (los del OS, el 131 el último);
  // cpuHz: reloj de la CPU; mhz: reloj clk de la FPGA (0 = automático)
  constructor(modelo, n8, cfg, cpuHz, mhz) {
    this.modelo = modelo; this.info = modelo.info; this.n8 = n8;
    const M = this.M = Modelos.abrir(modelo);
    this.h = M._n8_create();
    this.p = M._n8r_pins_new();
    this.o = {};
    CAMPOS.forEach((c, i) => { this.o[c] = this.p + M._n8r_offset(i); });
    this.prg = n8.prgrom; this.chr = n8.chr; this.wram = n8.prgram; this.ciram = n8.ciram;
    this.mhz = mhz || (this.info.usa_clk === false ? 25 : 50);
    this.clkPer = 12 * cpuHz / (this.mhz * 1e6);       // relojes maestros por ciclo de clk
    this.now = 0; this.nextClk = 0;
    this.m2Alto = false; this.bajada = 0;
    this.rdBajo = false; this.rdSube = 0;
    this.ppuRam = cfg.mapper === 5 || cfg.mapper === 253;   // RAM síncrona en el bus de la PPU (MMC5, 253)
    this.miraDato = cfg.mapper === 5;                        // el MMC5 mira el dato de las lecturas (PCM)
    this.irq = false; this.irqLog = []; this.evals = 0;
    this.needsClock = true;                                  // para que la APU le pida el sonido (n8.aplicarExp)
    this.c = 0;
    // pines en reposo y configuración como el OS (tiempo negativo)
    this.set('bios_off', 1); this.set('cpu_romsel_n', 1); this.set('cpu_rw', 1); this.set('cpu_m2', 0);
    this.set('ppu_rd_n', 1); this.set('ppu_wr_n', 1); this.set('cpu_a', 0); this.set('ppu_a', 0);
    this.eval();
    this.now = this.nextClk = -1e6;
    for (let i = 0; i < 4; i++) this.cicloInicial(0x0000, true, 0);
    for (const [r, v] of cfg.regs) { this.cicloInicial(0x4400, false, r); this.cicloInicial(0x4401, false, v); }
    for (let i = 0; i < 4; i++) this.cicloInicial(0x0000, true, 0);
    this.enOs = !!this.get('os_mode');
    const t0 = 12 * n8.ppuCyc;   // el tiempo del modelo empieza en el ciclo actual (si no, recorre de golpe todo lo anterior)
    this.now = t0; this.nextClk = t0; this.m2Alto = false; this.rdBajo = false;
  }
  destruir() { if (this.h) { this.M._n8_destroy(this.h); this.M._free(this.p); this.h = 0; } }

  // ---- pines
  set(c, v) { if (DE16.has(c)) this.M.HEAPU16[this.o[c] >> 1] = v; else this.M.HEAPU8[this.o[c]] = v; }
  get(c) { return DE16.has(c) ? this.M.HEAPU16[this.o[c] >> 1] : this.M.HEAPU8[this.o[c]]; }
  eval() { this.M._n8_eval(this.h, this.p); this.evals++; }

  // ---- tiempo: flancos de clk hasta t, con la bajada de M2 y la subida de /RD en su instante
  avanzar(t) {
    const M = this.M;
    for (;;) {
      const fall = this.m2Alto ? this.bajada : Infinity;
      const rd = this.rdBajo ? this.rdSube : Infinity;
      const lim = Math.min(t, fall, rd);
      if (this.nextClk <= lim) {
        const n = Math.floor((lim - this.nextClk) / this.clkPer) + 1;
        M._n8_tick(this.h, this.p, n); this.evals += 2 * n;
        this.nextClk += n * this.clkPer;
        this.now = this.nextClk - this.clkPer;
        continue;
      }
      if (rd <= t && rd <= fall) { if (rd > this.now) this.now = rd; this.subirRd(); continue; }
      if (fall <= t) { this.now = fall; this.bajarM2(); continue; }
      break;
    }
    if (t > this.now) this.now = t;
  }
  bajarM2() {
    // los registros se capturan en la bajada de M2 con /ROMSEL todavía bajo; /ROMSEL sube justo después
    this.set('cpu_m2', 0); this.eval();
    this.set('cpu_romsel_n', 1); this.set('cpu_rw', 1); this.eval();
    this.m2Alto = false;
  }
  subirRd() { this.rdBajo = false; this.set('ppu_rd_n', 1); this.eval(); }
  terminarLectura() { if (this.rdBajo) { if (this.rdSube > this.now) this.avanzar(this.rdSube); if (this.rdBajo) this.subirRd(); } }

  cicloInicial(a, lee, d) {
    // ciclo de bus aislado (configuración): fase baja y fase alta
    this.avanzar(this.now + 12 - ALTO_M2);
    this.set('cpu_a', a & 0x7FFF); this.set('cpu_rw', lee ? 1 : 0); this.set('cpu_din', d); this.set('cpu_romsel_n', 1); this.eval();
    this.set('cpu_m2', 1); this.set('cpu_romsel_n', (a & 0x8000) ? 0 : 1); this.eval();
    this.m2Alto = true; this.bajada = this.now + ALTO_M2;
    this.avanzar(this.bajada + 0.01);
  }

  // ---- bus de la CPU (un ciclo cada vez, en orden)
  empezar(c, a, lee, d) {
    this.c = c;
    const t = 12 * c;
    this.avanzar(t);                         // bajada de M2 del ciclo anterior y fase baja
    this.set('cpu_a', a & 0x7FFF); this.set('cpu_rw', lee ? 1 : 0); this.set('cpu_din', lee ? 0 : d);
    this.set('cpu_romsel_n', (a & 0x8000) ? 0 : 1);
    this.set('cpu_m2', 1); this.eval();
    this.m2Alto = true; this.bajada = t + ALTO_M2;
  }
  // dato de una lectura del cartucho (-1 si nadie conduce el bus)
  leer(a) {
    this.avanzar(12 * this.c + ALTO_M2 - 0.5);
    const low = a & 0x3FF;
    let v = -1;
    if (!this.get('prg_ce_n')) v = this.prg[((this.get('prg_map') & 0x1FF) << 10) | low];
    else if (this.get('ram_ce')) v = this.wram[((this.get('prg_map') & 0x7F) << 10) | low];
    const doe = this.get('cpu_doe');
    if (doe) v = ((v < 0 ? (a >> 8) : v) & ~doe) | (this.get('cpu_dout') & doe);
    return v;
  }
  // escritura: las memorias la toman con M2 alto
  escribir(a, d) {
    this.avanzar(12 * this.c + ALTO_M2 - 0.5);
    const low = a & 0x3FF;
    if (this.get('ram_ce') && !this.get('ram_we_n')) this.wram[((this.get('prg_map') & 0x7F) << 10) | low] = d;
    if (!this.get('prg_ce_n') && !this.get('prg_we_n')) this.prg[((this.get('prg_map') & 0x1FF) << 10) | low] = d;
  }
  // el dato que quedó en el bus (el MMC5 lo mira para el PCM)
  dato(v) { this.set('cpu_din', v & 0xFF); this.eval(); }
  // lectura dentro de otro ciclo (DMA del DMC o de sprites desde el cartucho): sin mover M2 ni el tiempo
  mirar(a) {
    const a0 = this.get('cpu_a'), r0 = this.get('cpu_romsel_n'), w0 = this.get('cpu_rw');
    this.set('cpu_a', a & 0x7FFF); this.set('cpu_romsel_n', (a & 0x8000) ? 0 : 1); this.set('cpu_rw', 1); this.eval();
    const low = a & 0x3FF;
    let v = a >> 8;
    if (!this.get('prg_ce_n')) v = this.prg[((this.get('prg_map') & 0x1FF) << 10) | low];
    else if (this.get('ram_ce')) v = this.wram[((this.get('prg_map') & 0x7F) << 10) | low];
    this.set('cpu_a', a0); this.set('cpu_romsel_n', r0); this.set('cpu_rw', w0); this.eval();
    return v;
  }
  // IRQ: avisa al cambiar y la apunta en el registro
  mirarIrq() {
    const on = this.get('cpu_irq') !== 0;
    if (on !== this.irq) {
      this.irq = on;
      const ppu = this.n8.ppu;
      this.irqLog.push([on ? 1 : 0, this.c, ppu.frame, ppu.line, ppu.dot]);
      if (this.irqLog.length > LIMITE_IRQ) this.irqLog.splice(0, this.irqLog.length - LIMITE_IRQ);
      this.n8.irqMapper(on);
    }
  }

  // ---- bus de la PPU (t = instante del acceso, lo pone n8)
  ppuLeer(a, t) {
    this.terminarLectura();
    this.avanzar(t);
    this.set('ppu_a', a & 0x3FFF); this.eval();                 // dirección (A12 incluida)
    this.avanzar(t + 1.5);
    this.set('ppu_rd_n', 0); this.eval();
    if (this.ppuRam) this.avanzar(t + 2.5);
    let v;
    if (!this.get('chr_ce_n')) v = this.chr[((this.get('chr_map') & 0x1FF) << 10) | (a & 0x3FF)];
    else if (!this.get('ciram_ce_n')) v = this.ciram[((this.get('ciram_a10') & 1) << 10) | (a & 0x3FF)];
    else v = 0xFF;                                               // nadie conduce: pull-up en ppu_d
    const doe = this.get('ppu_doe');
    if (doe) v = (v & ~doe) | (this.get('ppu_dout') & doe);
    this.rdBajo = true; this.rdSube = t + 3.5;
    return v;
  }
  ppuEscribir(a, v, t) {
    this.terminarLectura();
    this.avanzar(t);
    this.set('ppu_a', a & 0x3FFF); this.set('ppu_din', v); this.set('ppu_wr_n', 0); this.eval();
    if (this.ppuRam) this.avanzar(t + 2.5);
    if (!this.get('chr_ce_n')) { if (!this.get('chr_we_n')) this.chr[((this.get('chr_map') & 0x1FF) << 10) | (a & 0x3FF)] = v; }
    else if (!this.get('ciram_ce_n')) this.ciram[((this.get('ciram_a10') & 1) << 10) | (a & 0x3FF)] = v;
    this.set('ppu_wr_n', 1); this.eval();
  }
  ppuDireccion(a, t) {
    this.terminarLectura();
    this.avanzar(t);
    if ((a & 0x3FFF) !== this.get('ppu_a')) { this.set('ppu_a', a & 0x3FFF); this.eval(); }
  }

  // ---- la misma interfaz que los mappers de JavaScript (la usan la PPU y n8)
  chrRead(a) { return this.ppuLeer(a, this.n8.ppuT); }
  chrReadSp(a) { return this.ppuLeer(a, this.n8.ppuT); }
  chrWrite(a, v) { this.ppuEscribir(a, v, this.n8.ppuT); }
  ntRead(a) { return this.ppuLeer(0x2000 | (a & 0xFFF), this.n8.ppuT); }
  ntFetch(a) { return this.ntRead(a); }
  atFetch(a) { return this.ntRead(a); }
  ntWrite(a, v) { this.ppuEscribir(0x2000 | (a & 0xFFF), v, this.n8.ppuT); }
  a12(a) { this.ppuDireccion(a, this.n8.ppuT); }
  cpuClock() {}
  // sonido de expansión: el nivel que entra al DAC del cartucho (0-1023), en la escala aproximada de la APU
  audio() { return this.get('snd_on') ? this.get('snd_level') / 1023 * 0.5 : 0; }

  // registro de IRQ en CSV
  csv() {
    const filas = ['irq,ciclo_cpu,cuadro,linea,punto'];
    for (const r of this.irqLog) filas.push(r.join(','));
    return filas.join('\n') + '\n';
  }
}

module.exports = { Modelos, MapperReal };
