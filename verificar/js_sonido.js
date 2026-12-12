// Los chips de sonido de EmuDrive con los mismos estímulos que tb_fm.v, tb_fds.v, tb_nsf.v, tb_nsf7.v y tb_nsf9.v.
// Uso: node js_sonido.js fm|fds|nsf|nsf7|nsf9 <estímulo> [sin5804]
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const [, , que, archivo, opcion] = process.argv;
// sin5804: el OpenFirmware no tiene la pausa del reproductor ($5804): esas escrituras se cambian por un ciclo sin nada
const lineas = fs.readFileSync(archivo, 'utf8').split('\n').map(l => l.trim().split(/\s+/))
  .map(t => (opcion === 'sin5804' && t[0] === 'W' && parseInt(t[1], 16) === 0x5804) ? ['I', '1'] : t);
const out = [];
if (que === 'fm') {
  const { VRC7FM } = require(path.join(SRC, 'vrc7'));
  const fm = new VRC7FM();
  for (const t of lineas) {
    if (t[0] === 'W') fm.write(parseInt(t[1], 16), parseInt(t[2], 16));
    else if (t[0] === 'T') for (let k = 0; k < +t[1]; k++) out.push('S ' + fm.tick());
  }
} else if (que === 'fds') {
  const { FDSSnd } = require(path.join(SRC, 'fds_snd'));
  const s = new FDSSnd();
  for (const t of lineas) {
    if (t[0] === 'W') { s.escribir(parseInt(t[1], 16), parseInt(t[2], 16)); s.reloj(); out.push(`O ${s.out} ${s.lee(parseInt(t[1], 16))}`); }
    else if (t[0] === 'C') for (let k = 0; k < +t[1]; k++) { s.reloj(); if (k % 64 === 0) out.push(`O ${s.out} ${s.lee(0x90)}`); }
  }
} else if (que === 'nsf') {
  const { NSFX } = require(path.join(SRC, 'nsf_exp')); require(path.join(SRC, 'n8'));
  const c = { prg: new Uint8Array(0x80000), chr: new Uint8Array(0x2000), wram: new Uint8Array(0x20000), ciram: new Uint8Array(0x1000),
    prgSize: 0x80000, chrSize: 0x2000, chrRam: true, cfg: 0x74, irq: () => {}, cycles: () => 0, ppuTime: () => 0, ppu: {} };
  const m = new NSFX(c);
  for (const t of lineas) {
    if (t[0] === 'W') { const a = parseInt(t[1], 16), v = parseInt(t[2], 16); if (a < 0x4020) m.espiaApu(a, v); else m.write(a, v); m.cpuClock(); }
    else if (t[0] === 'I') for (let k = 0; k < +t[1]; k++) m.cpuClock();
    else if (t[0] === 'R') {
      const q = [];
      for (let k = 0; k < 64; k++) if ((k >= 16 && k <= 20) || (k >= 32 && k <= 40) || (k >= 48 && k <= 55)) q.push(m.read(0x5800 + k));
      out.push('R ' + q.join(' '));
    }
  }
} else if (que === 'nsf7') {
  // el 108.RBF: la cabecera NESM en 0x7FE80 y $02 (el VRC7) en 0x7FF00, como los deja el OS
  const { NSFX } = require(path.join(SRC, 'nsf_exp')); require(path.join(SRC, 'n8'));
  const prg = new Uint8Array(0x80000); prg.set([0x4E, 0x45, 0x53, 0x4D, 0x1A], 0x7FE80); prg[0x7FF00] = 0x02;
  const c = { prg, chr: new Uint8Array(0x2000), wram: new Uint8Array(0x20000), ciram: new Uint8Array(0x1000),
    prgSize: 0x80000, chrSize: 0x2000, chrRam: true, cfg: 0x80, irq: () => {}, cycles: () => 0, ppuTime: () => 0, ppu: {} };
  const m = new NSFX(c);
  if (!m.e7) throw new Error('no reconoce el 108.RBF');
  let ultimo = 512;
  const muestra = () => { const l = m.salida(); if (l !== ultimo) { ultimo = l; out.push('S ' + l); } };
  for (const t of lineas) {
    if (t[0] === 'W') { m.write(parseInt(t[1], 16), parseInt(t[2], 16)); m.cpuClock(); muestra(); }
    else if (t[0] === 'I') for (let k = 0; k < +t[1]; k++) { m.cpuClock(); muestra(); }
    else if (t[0] === 'R') { const q = []; for (let k = 0; k < 6; k++) q.push(m.read(0x5838 + k)); q.push(m.read(0x5803)); out.push('R ' + q.join(' ')); }
  }
} else if (que === 'nsf9') {
  // el 109.RBF: la cabecera NESM en 0x7FE80 y $04 (el FDS) en 0x7FF00, como los deja el OS
  const { NSFX } = require(path.join(SRC, 'nsf_exp')); require(path.join(SRC, 'n8'));
  const prg = new Uint8Array(0x80000); prg.set([0x4E, 0x45, 0x53, 0x4D, 0x1A], 0x7FE80); prg[0x7FF00] = 0x04;
  const c = { prg, chr: new Uint8Array(0x2000), wram: new Uint8Array(0x20000), ciram: new Uint8Array(0x1000),
    prgSize: 0x80000, chrSize: 0x2000, chrRam: true, cfg: 0x00, irq: () => {}, cycles: () => 0, ppuTime: () => 0, ppu: {} };
  const m = new NSFX(c);
  if (!m.eF) throw new Error('no reconoce el 109.RBF');
  let ultimo = 0;
  const muestra = () => { const l = m.salida(); if (l !== ultimo) { ultimo = l; out.push('S ' + l); } };
  for (const t of lineas) {
    if (t[0] === 'W') { m.write(parseInt(t[1], 16), parseInt(t[2], 16)); m.cpuClock(); muestra(); }
    else if (t[0] === 'I') for (let k = 0; k < +t[1]; k++) { m.cpuClock(); muestra(); }
    else if (t[0] === 'R') out.push('R ' + m.read(0x583E));
    else if (t[0] === 'P') {
      const q = [];
      for (let k = 6; k < 16; k++) q.push(((k < 8 ? m.o67[k & 1] : m.o4[k - 8]) >> 10) | 3);
      out.push('P ' + q.join(' '));
    }
  }
}
console.log(out.join('\n'));
