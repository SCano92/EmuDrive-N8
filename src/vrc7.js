// EmuDrive N8 — sonido FM del Konami VRC7 (6 canales de 2 operadores, derivado del YM2413).
// Traducción a JS, muestra a muestra, de hdl/rtl/vrc7_fm.v del OpenFirmware 1.1.0. GPL-3.0-or-later.
'use strict';
const { SIN, EXP, PATCH, KL, AM } = require('./vrc7_tablas');

const ATTACK = 0, DECAY = 1, SUSTAIN = 2, RELEASE = 3, DAMP = 4;
const ML = [1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 20, 24, 24, 30, 30];
const s14 = x => ((x & 0x3FFF) ^ 0x2000) - 0x2000;
const s16 = x => ((x & 0xFFFF) ^ 0x8000) - 0x8000;
function step(l, i) {
  switch (l) {
    case 0: return i & 1;
    case 1: return (i & 1) | (i === 4 ? 1 : 0);
    case 2: return (i & 1) | ((i >> 1) & 1);
    default: return i !== 0 ? 1 : 0;
  }
}
function pmOff(row, col) {
  const a = row >> 1;
  switch (col) { case 1: case 3: return a; case 2: return row; case 5: case 7: return -a; case 6: return -row; default: return 0; }
}

class VRC7FM {
  constructor() { this.reset(); }
  reset() {
    this.up = new Uint8Array(8); this.r10 = new Uint8Array(6); this.r20 = new Uint8Array(6); this.r30 = new Uint8Array(6);
    this.test = 0; this.kst = 0;
    const n = 12;
    this.ph = new Int32Array(n); this.eo = new Int32Array(n).fill(127); this.st = new Int32Array(n).fill(RELEASE);
    this.pend = new Int32Array(n).fill(15); this.rh = new Int32Array(n); this.rl = new Int32Array(n); this.sh = new Int32Array(n);
    this.tll = new Int32Array(n); this.rks = new Int32Array(n); this.ws = new Int32Array(n); this.keyf = new Int32Array(n); this.susf = new Int32Array(n);
    this.o0 = new Int32Array(6); this.o1 = new Int32Array(6);
    this.pmph = 0; this.amsub = 0; this.amidx = 0; this.egcnt = 0; this.sample = 0;
  }
  b(ch, i) { const inst = this.r30[ch] >> 4; return inst === 0 ? this.up[i] : PATCH[((inst - 1) << 3) | i]; }
  write(r, d) {
    if ((r >= 0x19 && r <= 0x1F) || (r >= 0x29 && r <= 0x2F) || (r >= 0x39 && r <= 0x3F)) r -= 9;
    const P = this.pend;
    if (r <= 7) {
      this.up[r] = d;
      for (let c = 0; c < 6; c++) if ((this.r30[c] >> 4) === 0) switch (r) {
        case 0: P[c * 2] |= 12; break;
        case 1: P[c * 2 + 1] |= 12; break;
        case 2: P[c * 2] |= 2; break;
        case 3: P[c * 2] |= 3; P[c * 2 + 1] |= 3; break;
        case 4: case 6: P[c * 2] |= 8; break;
        default: P[c * 2 + 1] |= 8;
      }
    } else if (r === 0x0F) this.test = d;
    else if (r >= 0x10 && r <= 0x15) { const c = r & 7; this.r10[c] = d; P[c * 2] |= 14; P[c * 2 + 1] |= 14; }
    else if (r >= 0x20 && r <= 0x25) {
      const c = r & 7; this.r20[c] = d; this.susf[c * 2 + 1] = (d >> 5) & 1; P[c * 2] |= 14; P[c * 2 + 1] |= 14;
      const k = (d >> 4) & 1;
      if (k !== ((this.kst >> c) & 1)) {
        this.kst = (this.kst & ~(1 << c)) | (k << c);
        this.keyf[c * 2] = k; this.keyf[c * 2 + 1] = k;
        this.st[c * 2 + 1] = k ? DAMP : RELEASE;
        if (k) this.st[c * 2] = DAMP;
      }
    } else if (r >= 0x30 && r <= 0x35) { const c = r & 7; this.r30[c] = d; P[c * 2] = 15; P[c * 2 + 1] = 15; }
  }
  // un paso de envolvente y fase de la ranura i (canal ch, sl 0 modulador / 1 portadora); devuelve la fase >> 9
  slot(ch, sl) {
    const i = ch * 2 + sl, egcnt = this.egcnt;
    const b0 = this.b(ch, 0), b1 = this.b(ch, 1), b2 = this.b(ch, 2), b3 = this.b(ch, 3), b4 = this.b(ch, 4), b5 = this.b(ch, 5), b6 = this.b(ch, 6), b7 = this.b(ch, 7);
    const bs = sl ? b1 : b0;
    const q_pm = (bs >> 6) & 1, q_eg = (bs >> 5) & 1, q_kr = (bs >> 4) & 1, q_ml = bs & 15;
    const fkl = sl ? b3 >> 6 : b2 >> 6;
    const q_tl = sl ? (this.r30[ch] & 15) << 2 : b2 & 63;
    const q_ws = sl ? (b3 >> 4) & 1 : (b3 >> 3) & 1;
    const q_ar = sl ? b5 >> 4 : b4 >> 4, q_dr = sl ? b5 & 15 : b4 & 15, q_sl = sl ? b7 >> 4 : b6 >> 4, q_rr = sl ? b7 & 15 : b6 & 15;
    const fnum = ((this.r20[ch] & 1) << 8) | this.r10[ch], blk = (this.r20[ch] >> 1) & 7;
    const q_klp = KL[(fkl << 7) | (blk << 4) | (fnum >> 5)];
    let w_ph = this.ph[i], w_eo = this.eo[i], w_st = this.st[i], w_pend = this.pend[i], w_rh = this.rh[i], w_rl = this.rl[i], w_sh = this.sh[i];
    let w_tll = this.tll[i], w_rks = this.rks[i], w_ws = this.ws[i];
    const w_key = this.keyf[i], w_sus = this.susf[i];
    // ---- commit
    if (w_pend !== 0) {
      let c_pend = w_pend;
      if (w_pend & 1) w_ws = q_ws;
      if (w_pend & 2) w_tll = ((q_tl << 1) + q_klp) & 0xFF;
      if (w_pend & 4) w_rks = q_kr ? (blk << 1) | (fnum >> 8) : blk >> 1;
      if (w_pend & 12) {
        let prate = 0;
        if (!sl && !w_key) prate = 0;
        else switch (w_st) {
          case ATTACK: prate = q_ar; break;
          case DECAY: prate = q_dr; break;
          case SUSTAIN: prate = q_eg ? 0 : q_rr; break;
          case RELEASE: prate = w_sus ? 5 : (q_eg ? q_rr : 7); break;
          case DAMP: prate = 12; break;
        }
        if (prate === 0) { w_sh = 0; w_rh = 0; w_rl = 0; }
        else {
          const rsum = prate + (w_rks >> 2), rr = rsum > 15 ? 15 : rsum;
          w_rh = rr; w_rl = w_rks & 3;
          if (w_st === ATTACK) w_sh = (rr !== 0 && rr < 12) ? 13 - rr : 0;
          else w_sh = rr < 13 ? 13 - rr : 0;
          c_pend = 0;
        }
      } else c_pend = 0;
      w_pend = c_pend;
    }
    // ---- incremento de fase
    const epm = q_pm ? pmOff(fnum >> 6, (this.pmph >> 10) & 7) : 0;
    const ex = ((fnum << 1) + epm) & 0xFFF;
    const inc = ((((ex * ML[q_ml]) * (1 << blk)) & 0x3FFFFF) >>> 2) & 0x7FFFF;   // 22 bits, como e_inc
    // ---- envolvente
    const mask = (1 << w_sh) - 1;
    let v = w_eo, s = 0;
    if (w_st === ATTACK) {
      if (w_eo !== 0 && w_rh !== 0 && (egcnt & mask & ~3) === 0) {
        const idx = ((egcnt >> 2) & 3) << 1;
        switch (w_rh) {
          case 12: s = 4 - step(w_rl, idx); break;
          case 13: s = 3 - step(w_rl, idx); break;
          case 14: s = 2 - step(w_rl, idx); break;
          case 0: case 15: s = 0; break;
          default: s = step(w_rl, (egcnt >> w_sh) & 7) ? 4 : 0;
        }
        if (s) v = v > (v >> s) + 1 ? v - (v >> s) - 1 : 0;
      }
    } else if (w_rh !== 0 && (egcnt & mask) === 0) {
      switch (w_rh) {
        case 13: s = step(w_rl, (((egcnt >> 2) & 3) << 1) | (egcnt & 1)); break;
        case 14: s = step(w_rl, ((egcnt >> 2) & 3) << 1) + 1; break;
        case 15: s = 2; break;
        default: s = step(w_rl, (egcnt >> w_sh) & 7);
      }
      v = Math.min(127, v + s);
    }
    let e_eo = v & 127, e_st = w_st, egreq = 0, reset = 0;
    const ars = q_ar + (w_rks >> 2);
    if (w_st === DAMP) { if (e_eo >= 123 && (egcnt & mask) === 0) { if (ars >= 15) { e_st = DECAY; e_eo = 0; } else e_st = ATTACK; egreq = 1; reset = sl; } }
    else if (w_st === ATTACK) { if (e_eo === 0) { e_st = DECAY; egreq = 1; } }
    else if (w_st === DECAY) { if ((e_eo >> 3) === q_sl) { e_st = SUSTAIN; egreq = 1; } }
    if (this.test & 1) e_eo = 0;
    if (egreq) w_pend |= 8;
    w_ph = (((reset || (this.test & 4)) ? 0 : w_ph) + inc) & 0x7FFFF;
    this.ph[i] = w_ph; this.eo[i] = e_eo; this.st[i] = e_st; this.pend[i] = w_pend; this.rh[i] = w_rh; this.rl[i] = w_rl;
    this.sh[i] = w_sh; this.tll[i] = w_tll; this.rks[i] = w_rks; this.ws[i] = w_ws;
    if (reset) this.ph[ch * 2] = 0;
    return w_ph >> 9;
  }
  op(ch, sl, wx, amOn) {
    const i = ch * 2 + sl, ws = this.ws[i], eo = this.eo[i];
    let a = eo + this.tll[i] + (amOn ? AM[this.amidx] : 0);
    const att = (a > 127 ? 127 : a & 127) << 4;
    const mute = eo > 123;
    const sinA = (wx & 0x100) ? (~wx) & 0xFF : wx & 0xFF;
    const hhalf = ws & (wx >> 9) & 1, h15 = ((wx >> 9) & 1) & (ws ^ 1);
    const sq = SIN[sinA];
    const hi = ((hhalf ? 0x0FFF : (h15 << 15) | sq) + att) & 0xFFFF;
    const expA = (((hhalf ? 0xFF : sq & 0xFF) + (att & 0xFF)) ^ 0xFF) & 0xFF;
    const lt = EXP[expA] + 1024, sft = (hi >> 8) & 127;
    const lr = sft >= 11 ? 0 : (lt >> sft) & 0x7FF;
    const lpos = lr << 1;
    return mute ? 0 : s14((hi & 0x8000) ? -lpos - 2 : lpos);
  }
  // una muestra (49 716 Hz); devuelve el valor de 16 bits con signo
  tick() {
    const t = this.test;
    if (t & 2) { this.pmph = 0; this.amsub = 0; this.amidx = 0; }
    else if (t & 8) { this.pmph = (this.pmph + 1024) & 0x1FFF; this.amidx = this.amidx === 209 ? 0 : this.amidx + 1; }
    else { this.pmph = (this.pmph + 1) & 0x1FFF; if (this.amsub === 63) this.amidx = this.amidx === 209 ? 0 : this.amidx + 1; this.amsub = (this.amsub + 1) & 63; }
    this.egcnt = (this.egcnt + 1) & 0xFFFF;
    let acc = 0;
    for (let ch = 0; ch < 6; ch++) {
      const pgm = this.slot(ch, 0), pgc = this.slot(ch, 1);
      const b0 = this.b(ch, 0), b1 = this.b(ch, 1), fb = this.b(ch, 3) & 7;
      const fmv = fb ? ((this.o1[ch] + this.o0[ch]) >> (9 - fb)) & 0x3FF : 0;
      const m = this.op(ch, 0, (pgm + fmv) & 0x3FF, b0 >> 7);
      this.o1[ch] = this.o0[ch]; this.o0[ch] = m;
      const c = this.op(ch, 1, (pgc + (this.o0[ch] & 0x3FF)) & 0x3FF, b1 >> 7);
      acc = s16(acc + ((-c) >> 1));
    }
    this.sample = acc;
    return acc;
  }
}
module.exports = { VRC7FM };
