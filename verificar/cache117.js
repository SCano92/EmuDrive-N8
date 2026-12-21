// verificar/cache117.js — La caché del 117.RBF (MMC5 de más de 512 KiB; src/multijuego.js) con el OS de verdad, sin la
// BIOS (la imagen del OS en la PRG-RAM, como verificar/multijuego.js). GPL-3.0-or-later.
//
//   node verificar/cache117.js --img SD.img --os OS.BIN --rom "Mega Man 7" --orig mm7.nes [--sd real] [--cuadros 3600]
//        [--guion mm7] [--png fin.png]
//
// La tarjeta lleva EDFC (OS.BIN, OSX.BIN, LANG.BIN, NSFPLAY.BIN, MAPROUT.BIN, MAPS/117.RBF y 255.RBF: su contenido da
// igual, EmuDrive no los ejecuta), el perfil en EDFC/CACHE si se quiere, y la ROM en la raíz. Trabaja sobre una copia.
// Lanza la ROM desde el menú, juega con el guion (mm7: Start, Start, abajo = Burst Man, Start y a la derecha saltando)
// y comprueba:
//   - que va por el 117 (páginas de PRG por encima de la 63 en la tabla);
//   - que cada hueco cargado de la caché (PRG y CHR) tiene los bytes de su página de la ROM;
//   - que no hay lecturas de la PRG sin su página (basura) fuera de las paradas;
//   - cuántas paradas hay y cuánto duran (tiempo de la consola, con los tiempos de la microSD de --sd).
'use strict';
const fs = require('fs');
const { N8, REGIONES } = require('../src/n8');
const { Disco } = require('../src/disco');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const img = arg('--img'), osb = arg('--os'), nombre = arg('--rom', 'Mega Man 7'), orig = fs.readFileSync(arg('--orig'));
const N = +arg('--cuadros', 3600), sdv = arg('--sd', 'real'), png = arg('--png');
const copia = img + '.tmp';
fs.copyFileSync(img, copia);

const PRG = orig.subarray(16, 16 + orig[4] * 16384), CHR = orig.subarray(16 + orig[4] * 16384);
const n8 = new N8();
n8.setSd(sdv);
const disco = new Disco(copia);
n8.montar(disco);
n8.encender();
{ const o = fs.readFileSync(osb); n8.prgram.set(o, 0x20000 - o.length); }   // como la BIOS: acaba en 0x1FFFF
n8.cpld[9] = 1;
n8.cpu.reset();

let fallos = 0;
const comprobar = (c, t) => { if (!c) fallos++; console.log((c ? 'bien ' : 'FALLO') + '  ' + t); };
const cuadros = n => { for (let i = 0; i < n; i++) n8.runFrame(); };
const toca = b => { n8.pads[0] = b; cuadros(4); n8.pads[0] = 0; cuadros(4); };
const fila = f => Array.from(n8.ciram.subarray(f * 32, f * 32 + 32), c => (c >= 32 && c < 127) ? String.fromCharCode(c) : ' ').join('');
const cursor = () => { const r = n8.fpga[142]; return (r & 0x80) ? '' : fila(r & 31); };
const enJuego = () => n8.mapper !== null;
const hasta = (cond, max) => { for (let i = 0; i < max; i++) { if (cond()) return true; n8.runFrame(); } return cond(); };

cuadros(120);
for (let i = 0; i < 12 && !cursor().includes(nombre); i++) toca(0x04);
comprobar(cursor().includes(nombre), `el cursor del OS está en la ROM («${cursor().trim()}»)`);
n8.pads[0] = 0x80; cuadros(4); n8.pads[0] = 0;
comprobar(hasta(() => enJuego() && n8.mapperNum === 5, 6000), 'lanzada con la caché del MMC5');
comprobar(n8.mj.c5 && n8.mj.k === 2, `por el 117 (PRG en páginas de 8 KiB): k = ${n8.mj.k}`);

// el guion (los cuadros cuentan desde que el juego empieza, como tools/multijuego/simular_c5.py --guion mm7)
const guion = [[300, 0x10], [306, 0], [500, 0x10], [506, 0], [700, 0x04], [706, 0], [800, 0x10], [806, 0]];
for (let k = 0; k < 400; k++) { const f = 1500 + 20 * k; guion.push([f, 0x01 | (k % 3 === 0 ? 0x80 : 0) | (k % 2 ? 0x40 : 0)], [f + 15, 0x01]); }
const hz = REGIONES.ntsc.cpu;
const paradas = [];                     // { cuadro, pagina, ciclos }
let enParada = null, basura = 0, f = 0, gi = 0;
const leerP = () => n8.mj.pedido;
while (f < N) {
  while (gi < guion.length && guion[gi][0] <= f) n8.pads[0] = guion[gi++][1];
  const antes = n8.mapper, c0 = n8.cpu.cycles;
  n8.runFrame();
  if (enJuego()) f++;
  if (antes && !enJuego() && !enParada) enParada = { cuadro: f, pagina: leerP(), c: c0, l: n8.sd.lecturas, e: n8.sd.escrituras };
  if (enParada && enJuego()) { enParada.ciclos = n8.cpu.cycles - enParada.c; enParada.l = n8.sd.lecturas - enParada.l; enParada.e = n8.sd.escrituras - enParada.e; paradas.push(enParada); enParada = null; }
  if (paradas.length > 2000) break;
}
// lecturas de basura: una ventana en uso sin su página que no paró (no debería pasar)
const mp = n8.mapper;
if (mp) for (let w = 0; w < 4; w++) { const [ram, b] = mp.ventana(w); if (!ram && !(n8.mj.tabla[b & 0x7F] & 0x80)) basura++; }

// la caché: cada hueco con los bytes de su página
const T = n8.mj.tabla;
let malP = [], malC = [], cargP = 0, cargC = 0;
for (let i = 0; i < 128; i++) {
  const t = T[i];
  if (t & 0x80) { cargP++; const h = t & 0x3F, pg = i % (PRG.length >> 13); if (Buffer.compare(n8.prgrom.subarray(h << 13, (h + 1) << 13), PRG.subarray(pg << 13, (pg + 1) << 13))) malP.push(i); }
  const u = T[128 + i];
  if (u & 0x80) { cargC++; const h = u & 0x3F, pg = i % (CHR.length >> 13); if (Buffer.compare(n8.chr.subarray(h << 13, (h + 1) << 13), CHR.subarray(pg << 13, (pg + 1) << 13))) malC.push(i); }
}
comprobar(!malP.length && !malC.length, `la caché: ${cargP} páginas de PRG y ${cargC} de CHR, cada una con sus bytes (mal: ${malP} / ${malC})`);
comprobar(basura === 0, 'ninguna ventana de la PRG en uso sin su página al final');
comprobar(enJuego(), `el juego sigue corriendo tras ${f} cuadros (PC $${n8.cpu.pc.toString(16)}, nivel $CC = ${n8.ram[0xCC]})`);
const seg = c => c / hz;
const tot = paradas.reduce((s, p) => s + p.ciclos, 0);
const largas = paradas.slice().sort((a, b) => b.ciclos - a.ciclos).slice(0, 5);
console.log(`   microSD «${sdv}»: ${paradas.length} paradas, ${seg(tot).toFixed(2)} s en total; las más largas: ` +
  largas.map(p => `${seg(p.ciclos).toFixed(2)} s (cuadro ${p.cuadro}, página ${p.pagina})`).join(', '));
console.log('   PARADAS [cuadro, página, s, sectores leídos, escritos] ' + JSON.stringify(paradas.map(p => [p.cuadro, p.pagina, +seg(p.ciclos).toFixed(3), p.l, p.e])));
if (png) require('/home/claude/emudrive/tests/rom').pantalla(n8, png);
disco.cerrar();
fs.unlinkSync(copia);
console.log(`fallos: ${fallos}`);
process.exit(fallos ? 1 : 0);
