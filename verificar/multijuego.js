// verificar/multijuego.js — El multijuego del OpenFirmware (src/multijuego.js) con el OS de verdad, sin la BIOS (la
// imagen del OS se pone en la PRG-RAM como la deja ella). GPL-3.0-or-later.
//
//   node verificar/multijuego.js --img SD.img --os OS.BIN --rom "Pocket" [--juegos 0,1,7]   (COOLBOY, 111.RBF)
//   node verificar/multijuego.js --img SD.img --os OS.BIN --rom "Action 52"                  (228, 112.RBF)
//
// La tarjeta tiene que llevar EDFC (OS.BIN, LANG.BIN, NSFPLAY.BIN, MAPROUT.BIN y los RBF; su contenido da igual: EmuDrive
// no los ejecuta) y la ROM en la raíz; Pocket Games, ya convertida con tools/multijuego/unif_a_nes.py del OpenFirmware.
// Trabaja sobre una copia de la imagen. Abre la ROM desde el menú y sigue las vueltas al OS: con Pocket Games, para cada
// juego (el cursor del menú de la ROM está en $074B y Start lo lanza) tiene que haber una petición desde la RAM (los
// gráficos) y una falta (el juego), y después el juego corre sin más; con Action 52, las vueltas del arranque y luego su
// menú sin más.
'use strict';
const fs = require('fs');
const { N8 } = require('../src/n8');
const { Disco } = require('../src/disco');

const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const img = arg('--img'), osb = arg('--os'), nombre = arg('--rom') || 'Pocket';
const juegos = (arg('--juegos') || '0,1,7').split(',').map(Number);
const copia = img + '.tmp';
fs.copyFileSync(img, copia);

const n8 = new N8();
const disco = new Disco(copia);
n8.montar(disco);
n8.encender();
{ const o = fs.readFileSync(osb); n8.prgram.set(o, 0x20000 - o.length); }   // como la BIOS: acaba en 0x1FFFF
n8.cpld[9] = 1;
n8.cpu.reset();

const vueltas = [];
const alOs0 = n8.mj.alOs.bind(n8.mj);
n8.mj.alOs = (mp, m) => { vueltas.push({ trozo: n8.mj.pedido, ram: n8.mj.pet, pc: n8.mj.pc }); alOs0(mp, m); };

let fallos = 0;
const comprobar = (c, t) => { if (!c) fallos++; console.log((c ? 'bien ' : 'FALLO') + '  ' + t); };
const cuadros = n => { for (let i = 0; i < n; i++) n8.runFrame(); };
const toca = b => { n8.pads[0] = b; cuadros(4); n8.pads[0] = 0; cuadros(4); };
const fila = f => Array.from(n8.ciram.subarray(f * 32, f * 32 + 32), c => (c >= 32 && c < 127) ? String.fromCharCode(c) : ' ').join('');
const cursor = () => { const r = n8.fpga[142]; return (r & 0x80) ? '' : fila(r & 31); };
const enJuego = () => n8.mapper !== null;
const hasta = (cond, max) => { for (let i = 0; i < max; i++) { if (cond()) return true; n8.runFrame(); } return cond(); };

function lanzar() {
  for (let i = 0; i < 10 && !cursor().includes(nombre); i++) toca(0x04);
  comprobar(cursor().includes(nombre), `el cursor del OS está en la ROM («${cursor().trim()}»)`);
  n8.pads[0] = 0x80; cuadros(4); n8.pads[0] = 0;
  return hasta(enJuego, 3000);
}

cuadros(120);
if (nombre.startsWith('Action')) {
  comprobar(lanzar() && n8.mapperNum === 228, 'lanzada con el multijuego (228)');
  cuadros(1500);                                    // el arranque (CHR, chip 0 y sus vueltas) y su menú
  console.log('   vueltas:', JSON.stringify(vueltas));
  comprobar(vueltas.length >= 3 && vueltas[0].trozo === 1 && vueltas.every(v => !v.ram), 'las vueltas del arranque (chip 1, 0, 1)');
  const n = vueltas.length;
  cuadros(600);
  comprobar(enJuego() && vueltas.length === n, `su menú corre sin más vueltas (PC $${n8.cpu.pc.toString(16)})`);
} else {
  juegos.forEach((j, k) => {
    if (k) { n8.reset(true); cuadros(150); comprobar(!enJuego() && n8.mj.pend === 0, 'RESET: el menú del OS, nada pendiente'); }
    vueltas.length = 0;
    comprobar(lanzar() && n8.mapperNum === 268, 'lanzada con el multijuego (268)');
    cuadros(200);
    comprobar(enJuego() && vueltas.length === 0, 'el menú de la ROM corre en el trozo 0');
    n8.ram[0x74B] = j;
    n8.pads[0] = 0x10; cuadros(3); n8.pads[0] = 0;
    hasta(() => vueltas.length >= 2 && enJuego(), 3000);
    console.log(`   juego ${j}: vueltas`, JSON.stringify(vueltas));
    comprobar(vueltas.length === 2 && vueltas[0].ram === 1 && vueltas[0].pc === 0x02FF && vueltas[1].ram === 0,
              `juego ${j}: petición desde la RAM (gráficos, trozo ${vueltas[0] && vueltas[0].trozo}) y falta del juego (trozo ${vueltas[1] && vueltas[1].trozo})`);
    cuadros(600);
    comprobar(enJuego() && vueltas.length === 2, `juego ${j}: corre sin más vueltas (PC $${n8.cpu.pc.toString(16)})`);
  });
}
disco.cerrar();
fs.unlinkSync(copia);
console.log(`fallos: ${fallos}`);
process.exit(fallos ? 1 : 0);
