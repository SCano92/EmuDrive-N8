// Paletas de 64 colores (0xRRGGBB). NES: la 2C02 habitual (la misma que usa el simulador).
'use strict';
const NES = [0x666666,0x002A88,0x1412A7,0x3B00A4,0x5C007E,0x6E0040,0x6C0600,0x561D00,0x333500,0x0B4800,0x005200,0x004F08,0x00404D,0,0,0,
  0xADADAD,0x155FD9,0x4240FF,0x7527FE,0xA01ACC,0xB71E7B,0xB53120,0x994E00,0x6B6D00,0x388700,0x0C9300,0x008F32,0x007C8D,0,0,0,
  0xFFFEFF,0x64B0FF,0x9290FF,0xC676FF,0xF36AFF,0xFE6ECC,0xFE8170,0xEA9E22,0xBCBE00,0x88D800,0x5CE430,0x45E082,0x48CDDE,0x4F4F4F,0,0,
  0xFFFEFF,0xC0DFFF,0xD3D2FF,0xE8C8FF,0xFBC2FF,0xFEC4EA,0xFECCC5,0xF7D8A5,0xE4E594,0xCFEF96,0xBDF4AB,0xB3F3CC,0xB5EBF2,0xB8B8B8,0,0];
// tabla de 512 colores (64 x 8 énfasis) en el formato de ImageData (0xAABBGGRR)
function tabla(pal) {
  const t = new Uint32Array(512);
  for (let e = 0; e < 8; e++) for (let i = 0; i < 64; i++) {
    let c = pal[i], r = c >> 16, g = (c >> 8) & 255, b = c & 255;
    if (e && (i & 0x0F) < 0x0E) {
      const k = 0.816;
      if (!(e & 1)) r *= k; if (!(e & 2)) g *= k; if (!(e & 4)) b *= k;   // el énfasis oscurece los otros dos
    }
    t[e * 64 + i] = 0xFF000000 | (Math.round(b) << 16) | (Math.round(g) << 8) | Math.round(r);
  }
  return t;
}
// paleta de 192 bytes (.pal)
function desdePal(buf) { const p = []; for (let i = 0; i < 64; i++) p.push((buf[i * 3] << 16) | (buf[i * 3 + 1] << 8) | buf[i * 3 + 2]); return p; }
module.exports = { NES, tabla, desdePal };
