// Los chips de sonido de EmuDrive con los mismos estímulos que tb_fm.v, tb_fds.v y tb_nsf.v.
// Uso: node js_sonido.js fm|fds|nsf <estímulo>
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const [, , que, archivo] = process.argv;
const lineas = fs.readFileSync(archivo, 'utf8').split('\n').map(l => l.trim().split(/\s+/));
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
}
console.log(out.join('\n'));
