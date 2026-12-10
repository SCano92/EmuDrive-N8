#!/usr/bin/env node
// EmuDrive N8 — compara el modo rápido (mappers en JavaScript) con el modo «mapper real» (Verilog del OpenFirmware)
// con una ROM iNES, sin BIOS ni microSD: la carga en el cartucho como lo haría el OS y corre N cuadros en los dos.
// GPL-3.0-or-later.
//
//   node real/prueba.js --modelos CARPETA ROM.nes [--cuadros 300] [--mhz 50] [--irq archivo.csv] [--ciclo0 5000000]
//
// --ciclo0: ciclo de CPU en que se lanza el juego (por defecto 5 millones, como tras ~3 s en el menú del OS).
//
// Dice cuánto tarda cada modo por cuadro, el primer cuadro con la imagen distinta, las IRQ (cuadro, línea y punto
// en que sube y baja la línea) y la RAM al final. Con las ROM de tools/n8sim/fuzz/romgen.py del OpenFirmware, los
// pasos que deja en $0600-$0672 (bancos de PRG/CHR y espejado tras cada escritura) se comparan uno a uno.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { N8 } = require('../src/n8');
const { Modelos } = require('../src/mapper_real');

function args() {
  const a = { cuadros: 300, mhz: 0, ciclo0: 5000000, modelos: path.join(__dirname, '..', 'modelos'), rom: '', irq: '' };
  const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '--cuadros') a.cuadros = +v[++i];
    else if (v[i] === '--mhz') a.mhz = +v[++i];
    else if (v[i] === '--modelos') a.modelos = v[++i];
    else if (v[i] === '--irq') a.irq = v[++i];
    else if (v[i] === '--ciclo0') a.ciclo0 = +v[++i];
    else a.rom = v[i];
  }
  if (!a.rom) { console.error('uso: node real/prueba.js --modelos CARPETA ROM.nes [--cuadros N] [--mhz 50|25] [--irq archivo.csv]'); process.exit(2); }
  return a;
}

function cargarRom(n8, rom, a) {
  if (rom.toString('latin1', 0, 4) !== 'NES\x1a') throw new Error('no es una ROM iNES');
  const prg16 = rom[4] || 1, chr8 = rom[5], b6 = rom[6], b7 = rom[7];
  // NES 2.0 (byte 7 D3-D2 = 10): byte 8 = bits 11-8 del mapper (D3-D0) y submapper (D7-D4), lo que el OS 1.2.0 manda en el reg 141
  const n20 = (b7 & 0x0C) === 0x08, b8 = n20 ? rom[8] : 0;
  const mapper = (b6 >> 4) | (b7 & 0xF0) | ((b8 & 15) << 8);
  const ini = 16 + ((b6 & 4) ? 512 : 0);
  n8.encender();
  n8.prgrom.fill(0xFF); n8.chr.fill(0);
  n8.prgrom.set(rom.subarray(ini, ini + Math.min(prg16 * 0x4000, 0x80000)));
  if (chr8) n8.chr.set(rom.subarray(ini + prg16 * 0x4000, ini + prg16 * 0x4000 + Math.min(chr8 * 0x2000, 0x80000)));
  if (a.ciclo0) { n8.cpu.cycles = n8.ppuCyc = a.ciclo0; }   // como si el OS lanzara el juego tras un rato en el menú
  n8.cpld[9] = 1;                                     // BIOS desconectada: el juego manda en $8000-$FFFF
  n8.fpga[132] = prg16 - 1; n8.fpga[133] = chr8 ? chr8 - 1 : 0xFF; n8.fpga[134] = b6 & 0x1B; n8.fpga[137] = 4;
  n8.fpga[141] = b8; n8.fpga[131] = mapper & 0xFF; n8.entrarJuego(mapper, b8 >> 4);
  n8.cpu.irqLine = 0; n8.cpu.reset();
  return mapper;
}

function correr(romBuf, real, a, modelos) {
  const n8 = new N8();
  n8.realOn = real; n8.modelos = modelos; n8.realMhz = a.mhz;
  const eventos = [];
  n8.onEvento = (t, d) => eventos.push([t, d]);
  // IRQ del mapper (en los dos modos, para compararlas)
  const irqs = [];
  const irqMapper = n8.irqMapper.bind(n8);
  let nivel = false;
  n8.irqMapper = l => { l = !!l; if (l !== nivel) { nivel = l; irqs.push([l ? 1 : 0, n8.ppu.frame, n8.ppu.line, n8.ppu.dot]); } irqMapper(l); };
  // pasos de las ROM de romgen.py: escritura en $07FF = paso listo
  const pasos = [];
  const write0 = n8.write0.bind(n8);
  n8.write0 = (ad, v) => { if (ad === 0x07FF) pasos.push(Buffer.from(n8.ram.subarray(0x600, 0x673)).toString('hex')); write0(ad, v); };
  const mapper = cargarRom(n8, romBuf, a);
  if (real && !n8.real) throw new Error(`no hay modelo para el mapper ${mapper} en ${a.modelos} (${eventos.map(e => e[0]).join(', ')})`);
  const hashes = [];
  const t0 = process.hrtime.bigint();
  for (let f = 0; f < a.cuadros; f++) {
    n8.runFrame();
    hashes.push(crypto.createHash('md5').update(n8.ppu.fb).digest('hex'));
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / a.cuadros;
  return { n8, mapper, irqs, pasos, hashes, ms, ram: Buffer.from(n8.ram), wram: Buffer.from(n8.prgram.subarray(0, 0x2000)),
    evals: n8.real ? n8.real.evals : 0, archivo: n8.real ? n8.real.modelo.archivo : '', mhz: n8.real ? n8.real.mhz : 0 };
}

async function main() {
  const a = args();
  const rom = fs.readFileSync(a.rom);
  const modelos = new Modelos();
  await modelos.cargar(a.modelos);
  for (const e of modelos.errores) console.log('aviso:', e);
  const r = correr(rom, false, a, modelos);
  const v = correr(rom, true, a, modelos);
  console.log(`ROM ${path.basename(a.rom)} · mapper ${r.mapper} · ${a.cuadros} cuadros`);
  console.log(`  rápido: ${r.ms.toFixed(2)} ms/cuadro`);
  console.log(`  real:   ${v.ms.toFixed(2)} ms/cuadro (${(1000 / v.ms).toFixed(1)} fps como mucho; ${v.archivo}, clk ${v.mhz} MHz, ` +
    `${Math.round(v.evals / a.cuadros)} evaluaciones por cuadro)`);
  let difImg = -1;
  for (let i = 0; i < a.cuadros; i++) if (r.hashes[i] !== v.hashes[i]) { difImg = i; break; }
  console.log(difImg < 0 ? '  imagen: igual en todos los cuadros' : `  imagen: distinta desde el cuadro ${difImg}`);
  if (r.pasos.length || v.pasos.length) {
    const n = Math.min(r.pasos.length, v.pasos.length);
    let d = -1;
    for (let i = 0; i < n; i++) if (r.pasos[i] !== v.pasos[i]) { d = i; break; }
    // qué partes de la muestra difieren (romgen.py: 40 ventanas de PRG de $6000 a $FC00, 8 de CHR, espejado, IRQ)
    const partes = new Map();
    let nd = 0;
    for (let i = 0; i < n; i++) {
      if (r.pasos[i] === v.pasos[i]) continue;
      nd++;
      const x = Buffer.from(r.pasos[i], 'hex'), y = Buffer.from(v.pasos[i], 'hex');
      for (let b = 0; b < x.length; b++) if (x[b] !== y[b]) {
        const p = b < 80 ? `PRG $${(0x6000 + (b >> 1) * 0x400).toString(16).toUpperCase()}`
          : b < 96 ? `CHR $${(((b - 80) >> 1) * 0x400).toString(16).toUpperCase()}`
          : b < 100 ? 'espejado' : b < 105 ? 'IRQ' : 'escritura';
        partes.set(p, (partes.get(p) || 0) + 1);
      }
    }
    console.log(d < 0 ? `  pasos de romgen: ${n} iguales (rápido ${r.pasos.length}, real ${v.pasos.length})`
      : `  pasos de romgen: ${nd} de ${n} distintos, el primero el ${d}; difieren: ${[...partes.keys()].join(', ')}\n    rápido ${r.pasos[d]}\n    real   ${v.pasos[d]}`);
  }
  // IRQ: subidas emparejadas por cuadro y línea; desfase en puntos de PPU y bajadas (lo que tarda el juego en atenderla)
  const subidas = x => { const m = new Map(); for (const q of x) if (q[0]) m.set(`${q[1]}:${q[2]}`, q[3]); return m; };
  const duracion = x => { const d = []; for (let i = 0; i + 1 < x.length; i++) if (x[i][0] && !x[i + 1][0]) d.push(((x[i + 1][1] - x[i][1]) * 262 + x[i + 1][2] - x[i][2]) * 341 + x[i + 1][3] - x[i][3]); return d; };
  const sr = subidas(r.irqs), sv = subidas(v.irqs);
  const desf = new Map(), soloR = [], soloV = [];
  for (const [k, d] of sr) { if (sv.has(k)) { const x = sv.get(k) - d; desf.set(x, (desf.get(x) || 0) + 1); } else soloR.push(k); }
  for (const k of sv.keys()) if (!sr.has(k)) soloV.push(k);
  const media = d => d.length ? (d.reduce((s, x) => s + x, 0) / d.length).toFixed(1) : '-';
  console.log(`  IRQ: rápido ${sr.size} subidas, real ${sv.size}; en la misma línea ${[...desf.values()].reduce((s, x) => s + x, 0)}`);
  if (desf.size) console.log(`    desfase de la subida (real - rápido, en puntos): ${[...desf].sort((p, q) => p[0] - q[0]).map(([x, n]) => `${x > 0 ? '+' : ''}${x} (${n})`).join(', ')}`);
  console.log(`    línea alta (de la subida a la bajada, en puntos): rápido ${media(duracion(r.irqs))}, real ${media(duracion(v.irqs))}`);
  if (soloR.length) console.log(`    solo en el rápido (cuadro:línea): ${soloR.slice(0, 12).join(' ')}${soloR.length > 12 ? ' …' : ''}`);
  if (soloV.length) console.log(`    solo en el real (cuadro:línea): ${soloV.slice(0, 12).join(' ')}${soloV.length > 12 ? ' …' : ''}`);
  console.log(`  RAM al final: ${r.ram.equals(v.ram) ? 'igual' : 'distinta'}; PRG-RAM ($6000): ${r.wram.equals(v.wram) ? 'igual' : 'distinta'}`);
  if (process.env.IRQ_TRAZA) { const [f0, f1] = process.env.IRQ_TRAZA.split('-').map(Number); for (const [n, x] of [['rápido', r.irqs], ['real', v.irqs]]) console.log(`    ${n}: ${x.filter(q => q[1] >= f0 && q[1] <= f1).map(q => `${q[0] ? '↑' : '↓'}${q[1]}:${q[2]}:${q[3]}`).join(' ')}`); }
  if (a.irq) { fs.writeFileSync(a.irq, v.n8.real ? v.n8.real.csv() : ''); console.log(`  registro de IRQ del modo real: ${a.irq}`); }
}

main().catch(e => { console.error(e.message); process.exit(1); });
