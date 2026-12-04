// EmuDrive N8 — sonido del Famicom Disk System (2C33): traducción de hdl/rtl/snd_fds.v del OpenFirmware 1.1.0.
// Una llamada a `ciclo(wr, a, d)` por ciclo de CPU: primero la escritura del ciclo y después el reloj. GPL-3.0-or-later.
'use strict';
const PASO = [0, 1, 2, 4, 0, -4, -2, -1];
const s7 = x => ((x & 0x7F) ^ 0x40) - 0x40;
const s10 = x => ((x & 0x3FF) ^ 0x200) - 0x200;
const periodo = (vel, gen) => ((((vel + 1) * gen) & 0x3FFF) << 3);
function desvio(c, g, p) {
  const t = s7(c) * g;                               // 14 bits con signo
  let u = s10(t >> 4);
  if ((t & 15) !== 0 && !(u & 0x80)) u = s10(u + ((c & 0x40) ? -1 : 2));
  if (u >= 192) u -= 256; else if (u < -64) u += 256;
  const w = p * u;
  let r = Math.floor(w / 64);
  if ((w & 63) >= 32) r += 1;
  return ((r & 0xFFFF) ^ 0x8000) - 0x8000;
}
function nivel(w, g, mv) {
  const g32 = g > 32 ? 32 : g, tv = [36, 24, 17, 14][mv];
  const x = (w * g32 * tv) & 0x1FFFF;
  return (((x >> 7) * 911) >> 13) & 63;
}
class FDSSnd {
  constructor() { this.reset(); }
  reset() {
    this.onda = new Uint8Array(64); this.tmod = new Uint8Array(64);
    this.v_vel = 0; this.v_gan = 0; this.m_vel = 0; this.m_gan = 0; this.v_off = 0; this.v_sube = 0; this.m_off = 0; this.m_sube = 0;
    this.v_t = 0; this.m_t = 0; this.frec = 0; this.m_frec = 0; this.cont = 0; this.m_parado = 0; this.env_parada = 0;
    this.onda_parada = 0; this.escribe = 0; this.m_pos = 0; this.o_pos = 0; this.m_acc = 0; this.o_acc = 0; this.mvol = 0;
    this.general = 0xE8; this.out = 0;
  }
  lee(a) {
    a &= 0xFF;
    if ((a >> 6) === 1) return this.escribe ? this.onda[a & 63] : this.onda[this.o_pos];
    return a === 0x90 ? this.v_gan : a === 0x92 ? this.m_gan : 0;
  }
  escribir(a, d) {
    a &= 0xFF;
    if ((a >> 6) === 1) { if (this.escribe) this.onda[a & 63] = d & 63; return; }
    switch (a) {
      case 0x80: this.v_vel = d & 63; this.v_sube = (d >> 6) & 1; this.v_off = d >> 7; this.v_t = periodo(d & 63, this.general); if (d & 0x80) this.v_gan = d & 63; break;
      case 0x82: this.frec = (this.frec & 0xF00) | d; break;
      case 0x83:
        this.env_parada = (d >> 6) & 1; this.onda_parada = d >> 7;
        if (d & 0x80) this.o_pos = 0;
        if (d & 0x40) { this.v_t = periodo(this.v_vel, this.general); this.m_t = periodo(this.m_vel, this.general); }
        this.frec = (this.frec & 0xFF) | ((d & 15) << 8); break;
      case 0x84: this.m_vel = d & 63; this.m_sube = (d >> 6) & 1; this.m_off = d >> 7; this.m_t = periodo(d & 63, this.general); if (d & 0x80) this.m_gan = d & 63; break;
      case 0x85: this.cont = d & 0x7F; break;
      case 0x86: this.m_frec = (this.m_frec & 0xF00) | d; break;
      case 0x87: this.m_frec = (this.m_frec & 0xFF) | ((d & 15) << 8); this.m_parado = d >> 7; if (d & 0x80) this.m_acc = 0; break;
      case 0x88: if (this.m_parado) { this.tmod[this.m_pos] = d & 7; this.tmod[(this.m_pos + 1) & 63] = d & 7; this.m_pos = (this.m_pos + 2) & 63; } break;
      case 0x89: this.mvol = d & 3; this.escribe = d >> 7; break;
      case 0x8A: this.general = d; break;
    }
  }
  reloj() {
    if (!this.onda_parada && !this.env_parada) {
      if (!this.v_off && this.general && this.v_t) {
        this.v_t--;
        if (this.v_t === 0) { this.v_t = periodo(this.v_vel, this.general); if (this.v_sube && this.v_gan < 32) this.v_gan++; else if (!this.v_sube && this.v_gan) this.v_gan--; }
      }
      if (!this.m_off && this.general && this.m_t) {
        this.m_t--;
        if (this.m_t === 0) { this.m_t = periodo(this.m_vel, this.general); if (this.m_sube && this.m_gan < 32) this.m_gan++; else if (!this.m_sube && this.m_gan) this.m_gan--; }
      }
    }
    if (!this.m_parado && this.m_frec) {
      const s = this.m_acc + this.m_frec; this.m_acc = s & 0xFFFF;
      if (s > 0xFFFF) { const t = this.tmod[this.m_pos]; this.cont = t === 4 ? 0 : (this.cont + PASO[t]) & 0x7F; this.m_pos = (this.m_pos + 1) & 63; }
    }
    if (!this.escribe) this.out = nivel(this.onda[this.o_pos], this.v_gan, this.mvol);
    const ft = this.frec + desvio(this.cont, this.m_gan, this.frec);   // 17 bits con signo (no se desborda)
    if (!this.onda_parada && ft > 0) { const s = this.o_acc + (ft & 0xFFFF); this.o_acc = s & 0xFFFF; if (s > 0xFFFF) this.o_pos = (this.o_pos + 1) & 63; }
  }
}
module.exports = { FDSSnd };
