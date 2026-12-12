// Analiza una medición de bancos de EmuDrive (Herramientas → Medir los bancos de una ROM). GPL-3.0-or-later.
// Uso: node verificar/analizar_bancos.js medicion.bancos.gz [otra.gz ...]
// Simula una caché de bancos en la SRAM del cartucho (512 KiB de PRG y 512 KiB de CHR) con varios tamaños de página
// y reemplazo LRU, y cuenta cuántas veces habría que cargar una página de la microSD.
'use strict';
const fs = require('fs'), zlib = require('zlib');

const SRAM = 0x80000;
function leer(f) {
  let b = fs.readFileSync(f);
  if (b[0] === 0x1F && b[1] === 0x8B) b = zlib.gunzipSync(b);
  const l = b.toString('utf8').split('\n').filter(Boolean);
  const cab = JSON.parse(l[0]);
  const filas = l.slice(1).map(s => { const [n, p, c, m] = s.split(' '); return { n: +n, p: bits(p), c: bits(c), m: bits(m) }; });
  return { cab, filas };
}
function bits(hex) { const r = []; for (let i = 0; i < hex.length / 2; i++) { const v = parseInt(hex.substr(i * 2, 2), 16); for (let k = 0; k < 8; k++) if (v & (1 << k)) r.push(i * 8 + k); } return r; }
// páginas de `tam` bytes a partir de bancos de `u` bytes
const paginas = (bs, u, tam) => [...new Set(bs.map(b => Math.floor(b * u / tam)))];

function simular(filas, campo, u, tam, fps) {
  const slots = SRAM / tam, lru = new Map();
  let f = 0, fallos = 0, frio = 0; const porSeg = new Map(); let maxCuadro = 0;
  for (const r of filas) {
    const ps = paginas(r[campo], u, tam);
    let k = 0;
    for (const p of ps) {
      if (lru.has(p)) { lru.delete(p); lru.set(p, f); continue; }
      if (lru.size < slots) frio++; else { fallos++; k++; const s = Math.floor(f / fps); porSeg.set(s, (porSeg.get(s) || 0) + 1); lru.delete(lru.keys().next().value); }
      lru.set(p, f);
    }
    maxCuadro = Math.max(maxCuadro, k);
    f += r.n;                                   // las repeticiones no cambian nada
  }
  return { slots, frio, fallos, maxSeg: Math.max(0, ...porSeg.values()), segConFallos: porSeg.size, maxCuadro };
}

for (const f of process.argv.slice(2)) {
  const { cab, filas } = leer(f);
  const fps = cab.fps || 60, min = cab.fotogramas / fps / 60;
  console.log(`\n== ${f}: ${cab.rom}, mapper ${cab.mapper}, PRG ${cab.prg >> 10} KiB, CHR ${cab.chr >> 10} KiB, ${cab.fotogramas} fotogramas (${min.toFixed(1)} min de juego)`);
  const tot = k => new Set(filas.flatMap(r => r[k]));
  const P = tot('p'), C = tot('c'), M = tot('m');
  console.log(`PRG leída: ${P.size} bancos de 8 KiB (${P.size * 8} KiB) de ${cab.prg >> 13}`);
  console.log(`CHR leída: ${C.size} KiB; CHR mapeada en los registros: ${M.size} KiB (de ${cab.chr >> 10})`);
  const mx = k => Math.max(...filas.map(r => r[k].length));
  console.log(`Por fotograma, como mucho: PRG ${mx('p')} bancos de 8 KiB, CHR leída ${mx('c')} KiB, CHR mapeada ${mx('m')} KiB`);
  const dist = (k, u) => { const s = new Set(); for (const b of tot(k)) s.add(Math.floor(b * u / SRAM)); return [...s].sort().join(','); };
  console.log(`Mitades de 512 KiB tocadas: PRG ${dist('p', 0x2000)}; CHR ${dist('m', 0x400)}`);
  for (const [campo, u, nom, tams] of [['p', 0x2000, 'PRG', [0x2000, 0x4000]], ['m', 0x400, 'CHR mapeada', [0x400, 0x1000, 0x2000]], ['c', 0x400, 'CHR leída', [0x400, 0x1000]]]) {
    for (const t of tams) {
      const r = simular(filas, campo, u, t, fps);
      console.log(`  caché ${nom}, páginas de ${t >> 10} KiB (${r.slots}): ${r.fallos} cargas tras llenarla` +
        ` (${(r.fallos / Math.max(min, 1e-9)).toFixed(1)}/min, como mucho ${r.maxSeg} en un segundo y ${r.maxCuadro} en un fotograma; ${r.frio} para llenarla)`);
    }
  }
}
