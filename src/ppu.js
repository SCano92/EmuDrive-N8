// EmuDrive N8 — PPU 2C02 por puntos (341 por línea). GPL-3.0-or-later.
//
// Recorre las líneas como el chip: busca tiles cada 8 puntos (dirección real en el bus de la PPU, que es lo que
// mira el MMC3 para su contador), evalúa los sprites de la línea siguiente, busca sus patrones en 257-320 y saca
// un píxel por punto en 1-256 con la prioridad y el «sprite 0 hit». Regiones:
//   NTSC (NES/Famicom): 262 líneas, VBlank en la 241, la línea previa se acorta un punto en los cuadros impares.
//   Dendy: 312 líneas, VBlank en la 291 (50 líneas «muertas» después de la imagen), sin el punto de menos.
'use strict';

class PPU {
  constructor(bus) {
    this.bus = bus;                 // { chrRead(a), chrWrite(a,v), ntRead(a), ntWrite(a,v), a12(a, punto) }
    this.pal = new Uint8Array(32);
    this.oam = new Uint8Array(256);
    this.sec = new Uint8Array(32);  // OAM secundaria (8 sprites de la línea siguiente)
    this.fb = new Uint16Array(256 * 240);   // color NES (6 bits) | énfasis << 6
    this.setRegion('ntsc');
    this.power();
  }
  setRegion(r) {
    this.region = r;
    this.lines = r === 'dendy' ? 312 : 262;
    this.vblLine = r === 'dendy' ? 291 : 241;
  }
  power() {
    this.supVbl = false;
    this.ctrl = 0; this.mask = 0; this.status = 0; this.oamAddr = 0;
    this.v = 0; this.t = 0; this.x = 0; this.w = 0; this.buf = 0; this.openBus = 0;
    this.line = 0; this.dot = 0; this.odd = false; this.frame = 0; this.frameDone = false;
    this.nmiOut = false;
    this.supVbl = false;       // $2002 leído justo antes del VBlank: ese cuadro no hay bandera ni NMI
    // tubería del fondo
    this.ntB = 0; this.atB = 0; this.loB = 0; this.hiB = 0;
    this.bgLo = 0; this.bgHi = 0; this.atLo = 0; this.atHi = 0;
    // sprites de la línea en curso
    this.spN = 0; this.spX = new Uint8Array(8); this.spA = new Uint8Array(8);
    this.spLo = new Uint8Array(8); this.spHi = new Uint8Array(8); this.sp0Line = false; this.sp0Next = false;
    this.secN = 0;
    for (let i = 0; i < 32; i++) this.pal[i] = 0x0F;
  }
  reset() { this.ctrl = 0; this.mask = 0; this.w = 0; this.buf = 0; this.odd = false; this.updNmi(); }

  rendering() { return (this.mask & 0x18) !== 0; }
  updNmi() { const o = !!((this.ctrl & 0x80) && (this.status & 0x80)); if (o !== this.nmiOut) { this.nmiOut = o; this.bus.nmi(o); } }

  // ------------------------------------------------------------------ bus de la PPU
  vread(a) {
    a &= 0x3FFF;
    if (a < 0x2000) return this.bus.chrRead(a);
    if (a < 0x3F00) return this.bus.ntRead(a & 0x0FFF);
    return this.pal[this.palIdx(a)];
  }
  vwrite(a, v) {
    a &= 0x3FFF;
    if (a < 0x2000) { this.bus.chrWrite(a, v); return; }
    if (a < 0x3F00) { this.bus.ntWrite(a & 0x0FFF, v); return; }
    this.pal[this.palIdx(a)] = v & 0x3F;
  }
  antesVbl() {
    return (this.line === this.vblLine && this.dot <= 1) || (this.line === this.vblLine - 1 && this.dot === 340);
  }
  palIdx(a) { let p = a & 0x1F; if ((p & 0x13) === 0x10) p &= 0x0F; return p; }
  // patrón con aviso de A12 (para el MMC3)
  pat(a) { this.bus.a12(a); return this.bus.chrRead(a); }
  patS(a) { this.bus.a12(a); return this.bus.chrReadSp(a); }      // patrón de sprite (el MMC5 usa otros bancos)

  // ------------------------------------------------------------------ registros (CPU)
  readReg(r) {
    switch (r & 7) {
      case 2: {
        const s = (this.status & 0xE0) | (this.openBus & 0x1F);
        // leerlo en los 3 puntos (un ciclo de CPU) antes de que empiece el VBlank lo anula: se lee a 0 y en ese cuadro
        // ni se pone la bandera ni sale el NMI. Así lo hace la consola probada (Diagnóstico N8 1.1); en una NES original
        // es solo el punto de antes (blargg 02-vbl_set_time)
        if (this.antesVbl()) { this.supVbl = true; this.status &= 0x7F; this.updNmi(); this.openBus = s & 0x7F; this.w = 0; return s & 0x7F; }
        this.status &= 0x7F; this.updNmi(); this.w = 0; this.openBus = s; return s;
      }
      case 4: { const v = this.oam[this.oamAddr]; this.openBus = (this.oamAddr & 3) === 2 ? v & 0xE3 : v; return this.openBus; }
      case 7: {
        const a = this.v & 0x3FFF; let val;
        if (a >= 0x3F00) { val = (this.pal[this.palIdx(a)] & 0x3F) | (this.openBus & 0xC0); this.buf = this.vread(a - 0x1000); }
        else { val = this.buf; this.buf = this.vread(a); }
        this.incV(); this.openBus = val; return val;
      }
    }
    return this.openBus;
  }
  writeReg(r, val) {
    this.openBus = val;
    switch (r & 7) {
      case 0: this.ctrl = val; this.t = (this.t & 0xF3FF) | ((val & 3) << 10); this.updNmi(); break;
      case 1: this.mask = val; break;
      case 3: this.oamAddr = val; break;
      case 4:
        if (this.rendering() && (this.line < 240 || this.line === this.lines - 1)) { this.oamAddr = (this.oamAddr + 4) & 0xFF; break; }
        this.oam[this.oamAddr] = val; this.oamAddr = (this.oamAddr + 1) & 0xFF; break;
      case 5:
        if (!this.w) { this.t = (this.t & 0x7FE0) | (val >> 3); this.x = val & 7; }
        else this.t = (this.t & 0x0C1F) | ((val & 7) << 12) | ((val & 0xF8) << 2);
        this.w ^= 1; break;
      case 6:
        if (!this.w) this.t = (this.t & 0x00FF) | ((val & 0x3F) << 8);
        else { this.t = (this.t & 0x7F00) | val; this.v = this.t; this.bus.a12(this.v & 0x3FFF); }
        this.w ^= 1; break;
      case 7: this.vwrite(this.v, val); this.incV(); break;
    }
  }
  incV() {
    // durante el dibujo, $2007 mueve v como los incrementos de la tubería (Burai Fighter, etc.)
    if (this.rendering() && (this.line < 240 || this.line === this.lines - 1)) { this.incX(); this.incY(); }
    else this.v = (this.v + ((this.ctrl & 4) ? 32 : 1)) & 0x7FFF;
    this.bus.a12(this.v & 0x3FFF);
  }
  incX() { if ((this.v & 0x1F) === 31) { this.v &= ~0x1F; this.v ^= 0x400; } else this.v++; }
  incY() {
    if ((this.v & 0x7000) !== 0x7000) { this.v += 0x1000; return; }
    this.v &= ~0x7000; let y = (this.v >> 5) & 0x1F;
    if (y === 29) { y = 0; this.v ^= 0x800; } else if (y === 31) y = 0; else y++;
    this.v = (this.v & ~0x03E0) | (y << 5);
  }

  // ------------------------------------------------------------------ un punto
  tick() {
    const line = this.line, dot = this.dot, pre = line === this.lines - 1, vis = line < 240;
    const ren = (this.mask & 0x18) !== 0;
    if (vis || pre) {
      if (ren) {
        if ((dot >= 2 && dot <= 257) || (dot >= 322 && dot <= 337)) {
          this.bgLo = (this.bgLo << 1) & 0xFFFF; this.bgHi = (this.bgHi << 1) & 0xFFFF;
          this.atLo = (this.atLo << 1) & 0xFFFF; this.atHi = (this.atHi << 1) & 0xFFFF;
          if (((dot - 1) & 7) === 0) {
            this.bgLo |= this.loB; this.bgHi |= this.hiB;
            this.atLo |= (this.atB & 1) ? 0xFF : 0; this.atHi |= (this.atB & 2) ? 0xFF : 0;
          }
        }
        if ((dot >= 1 && dot <= 256) || (dot >= 321 && dot <= 336)) {
          switch ((dot - 1) & 7) {
            case 0: this.ntB = this.bus.ntFetch(this.v & 0x0FFF); break;
            case 2: {
              const at = this.bus.atFetch(0x3C0 | (this.v & 0x0C00) | ((this.v >> 4) & 0x38) | ((this.v >> 2) & 7));
              this.atB = (at >> (((this.v >> 4) & 4) | (this.v & 2))) & 3; break;
            }
            case 4: this.loB = this.pat(((this.ctrl & 0x10) << 8) | (this.ntB << 4) | ((this.v >> 12) & 7)); break;
            case 6: this.hiB = this.pat(((this.ctrl & 0x10) << 8) | (this.ntB << 4) | ((this.v >> 12) & 7) | 8); break;
            case 7: this.incX(); break;
          }
        }
        if (vis && dot >= 1 && dot <= 256) this.pixel(dot - 1);
        if (dot === 256) this.incY();
        else if (dot === 257) {
          this.v = (this.v & ~0x041F) | (this.t & 0x041F);
          this.evalSprites(pre ? -1 : line);
        }
        if (dot >= 257 && dot <= 320) { this.oamAddr = 0; if (((dot - 257) & 7) === 4) this.fetchSprite((dot - 257) >> 3, pre ? -1 : line); }
        if (pre && dot >= 280 && dot <= 304) this.v = (this.v & ~0x7BE0) | (this.t & 0x7BE0);
        if (dot === 337 || dot === 339) this.bus.ntRead(this.v & 0x0FFF);
      } else if (vis && dot >= 1 && dot <= 256) {
        // sin dibujo: color de fondo (o el de la paleta a la que apunta v, como el chip)
        const a = this.v & 0x3FFF, c = a >= 0x3F00 ? this.pal[this.palIdx(a)] : this.pal[0];
        this.fb[line * 256 + dot - 1] = this.color(c);
      }
      if (pre && dot === 1) { this.status &= 0x1F; this.updNmi(); }
    }
    if (line === this.vblLine && dot === 1) { if (this.supVbl) this.supVbl = false; else { this.status |= 0x80; this.updNmi(); } this.frameDone = true; }
    // avanzar
    this.dot++;
    if (pre && dot === 339 && this.odd && ren && this.region !== 'dendy') this.dot = 341;
    if (this.dot > 340) {
      this.dot = 0; this.line++;
      if (this.line >= this.lines) { this.line = 0; this.odd = !this.odd; this.frame++; }
      if (this.bus.scanline) this.bus.scanline(this.line);
    }
  }
  color(c) {
    if (this.mask & 1) c &= 0x30;
    return c | ((this.mask & 0xE0) << 1);
  }
  pixel(x) {
    let bg = 0, sp = 0, spPal = 0, spPri = 0, sp0 = false;
    if ((this.mask & 0x08) && (x >= 8 || (this.mask & 0x02))) {
      const s = 15 - this.x;
      const p = ((this.bgLo >> s) & 1) | (((this.bgHi >> s) & 1) << 1);
      if (p) bg = p | ((((this.atLo >> s) & 1) | (((this.atHi >> s) & 1) << 1)) << 2);
    }
    if ((this.mask & 0x10) && (x >= 8 || (this.mask & 0x04))) {
      for (let i = 0; i < this.spN; i++) {
        const o = x - this.spX[i];
        if (o < 0 || o > 7) continue;
        const b = 7 - o, p = ((this.spLo[i] >> b) & 1) | (((this.spHi[i] >> b) & 1) << 1);
        if (!p) continue;
        if (i === 0 && this.sp0Line) sp0 = true;
        sp = p; spPal = (this.spA[i] & 3) << 2; spPri = this.spA[i] & 0x20;
        break;
      }
    }
    if (sp0 && bg && x !== 255) this.status |= 0x40;
    let c;
    if (sp && (!bg || !spPri)) c = this.pal[0x10 | spPal | sp];
    else if (bg) c = this.pal[bg];
    else c = this.pal[0];
    this.fb[this.line * 256 + x] = this.color(c);
  }
  // evaluación de sprites para la línea siguiente (de una vez, en el punto 257)
  evalSprites(line) {
    const h = (this.ctrl & 0x20) ? 16 : 8, next = line + 1;
    let n = 0; this.sp0Next = false;
    if (line >= 0 && line < 239 || line === -1) {
      for (let i = 0; i < 64; i++) {
        const y = this.oam[i * 4];
        const row = next - (y + 1);
        if (row < 0 || row >= h) continue;
        if (n < 8) {
          for (let k = 0; k < 4; k++) this.sec[n * 4 + k] = this.oam[i * 4 + k];
          if (i === 0) this.sp0Next = true;
          n++;
        } else { this.status |= 0x20; break; }
      }
    }
    if (line === -1) n = 0;           // la línea previa no dibuja la 0 con sprites de la anterior
    this.secN = n;
    for (let k = n * 4; k < 32; k++) this.sec[k] = 0xFF;
  }
  // patrón del sprite i (busca también los huecos, con el tile $FF, como el chip: lo nota el MMC3)
  fetchSprite(i, line) {
    const h = (this.ctrl & 0x20) ? 16 : 8, next = line + 1;
    const y = this.sec[i * 4], tile = this.sec[i * 4 + 1], at = this.sec[i * 4 + 2], x = this.sec[i * 4 + 3];
    let row = (next - (y + 1)) & 0xFF;
    if (i >= this.secN) row = 0;
    if (at & 0x80) row = h - 1 - row;
    let addr;
    if (h === 16) addr = ((tile & 1) << 12) | ((tile & 0xFE) << 4) | ((row & 8) << 1) | (row & 7);
    else addr = ((this.ctrl & 0x08) << 9) | (tile << 4) | (row & 7);
    let lo = this.patS(addr), hi = this.patS(addr | 8);
    if (i === 0) { this.spN = 0; this.sp0Line = this.sp0Next; }
    if (i < this.secN) {
      if (at & 0x40) { lo = REV[lo]; hi = REV[hi]; }
      this.spLo[i] = lo; this.spHi[i] = hi; this.spX[i] = x; this.spA[i] = at;
      this.spN = i + 1;
    }
  }
}
const REV = new Uint8Array(256);
for (let i = 0; i < 256; i++) { let r = 0; for (let b = 0; b < 8; b++) if (i & (1 << b)) r |= 0x80 >> b; REV[i] = r; }

module.exports = { PPU };
