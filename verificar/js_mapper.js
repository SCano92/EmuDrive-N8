// La secuencia de estimulo.txt (carpeta de trabajo) en el mapper de EmuDrive: escribe "P ..." con los bancos en unidades
// de 1 KiB, igual que tb.v con el Verilog. Uso: node js_mapper.js <mapper> <cfg> [submapper]
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const { MAPPERS } = require(path.join(SRC, 'mappers')); require(path.join(SRC, 'n8'));
const id = +process.argv[2], cfg = +process.argv[3], sub = +(process.argv[4] || 0), chrRam = !!(cfg & 0x80);
const prg = new Uint8Array(0x80000), chr = new Uint8Array(0x80000);
const c = { prg, chr, wram: new Uint8Array(0x20000), ciram: new Uint8Array(0x1000), prgSize: 0x80000, chrSize: chrRam ? 0x8000 : 0x80000,
  chrRam, cfg: cfg & 0x7F, sub, irq: () => {}, cycles: (() => { let k = 0; return () => (k += 4); })(), ppuTime: () => 0,
  ppu: { ctrl: 0, rendering: () => false, line: 0 } };
const m = MAPPERS[id](c);
const out = [];
for (const l of fs.readFileSync('estimulo.txt', 'utf8').split('\n')) {
  const t = l.trim().split(/\s+/);
  if (t[0] === 'W') m.write(parseInt(t[1], 16), parseInt(t[2], 16));
  else if (t[0] === 'R') m.read(parseInt(t[1], 16));
  else if (t[0] === 'P') {
    const p = [], q = [], n = [];
    for (let w = 0; w < 4; w++) p.push(((m.o4 ? m.o4[w * 2] : m.prgOff[w]) >> 10) & 0x1FF);
    for (let s = 0; s < 8; s++) q.push(m.xr && m.xr[s] >= 0 ? 0x1F0 | m.xr[s] : m.usaRam && m.usaRam[s] ? 0x100 | (m.page[s] & 0xFF) : (m.chrOff[s] >> 10) & 0x1FF);
    for (let k = 0; k < 4; k++) n.push((m.ntOff[k] >> 10) & 1);
    out.push('P ' + p.map(x => x.toString(16)).join(' ') + ' ' + q.map(x => x.toString(16)).join(' ') + ' ' + n.join(' '));
  }
}
console.log(out.join('\n'));
