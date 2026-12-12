#!/usr/bin/env python3
"""Compara EmuDrive con el Verilog del OpenFirmware y escribe un informe (Markdown).

Uso:  python3 verificar/comparar.py --of RUTA_DEL_OPENFIRMWARE [--informe informe.md] [--titulo "..."]

  1. Mappers: la misma secuencia de escrituras al azar (250 por mapper y configuración) en el Verilog (iverilog, tb.v)
     y en EmuDrive (js_mapper.js); después de cada una, los bancos de PRG, CHR y el espejado tienen que coincidir. Los
     mappers con submapper NES 2.0 (OpenFirmware 1.2.0) se comparan también con cada submapper de SUBS.
  2. Sonido: VRC7 (FM), FDS y los niveles de canal del reproductor NSF (si el OpenFirmware lo tiene), muestra a muestra.
  3. Cobertura: los mappers que el OpenFirmware manda a algún RBF (hdl/tools/gen_maprout.py) y EmuDrive no tiene.

Sale con 1 si algo no coincide. Necesita python3, node e iverilog. GPL-3.0-or-later.
"""
import argparse, os, random, re, shutil, subprocess, sys, tempfile

AQUI = os.path.dirname(os.path.abspath(__file__))

MODS = {
 'mapper_latch': [13,15,28,30,38,51,57,58,61,77,94,97,101,103,107,108,145,149,164,168,171,175,177,178,188,190,200,201,202,203,212,213,214,216,221,227,229,231,240,242,244,246],
 'mapper_bandai70': [70], 'mapper_bandai152': [152], 'mapper_jaleco72': [72, 92], 'mapper_jaleco78': [78], 'mapper_jaleco86': [86],
 'mapper_jaleco87': [87], 'mapper_jaleco140': [140], 'mapper_nina03': [79, 146], 'mapper_hes': [113], 'mapper_quattro': [232],
 'mapper_colordreams': [11, 144], 'mapper_sachen133': [133], 'mapper_sachen148': [148], 'mapper_multi_b': [41, 46, 228, 241],
 'mapper_misc4': [99, 234], 'mapper_sachen243': [243, 150], 'mapper_sachen8259': [137, 138, 139, 141],
 'mapper_txc': [36, 132, 136, 143, 147, 172, 173],
 # fase 2
 'mapper_vrc24': [21, 22, 23, 25, 27, 183, 252], 'mapper_vrc1': [75, 151], 'mapper_irqcpu': [40, 42, 50, 73, 106, 142], 'mapper_kaiser56': [56],
 'mapper_iremg101': [32], 'mapper_iremh3001': [65], 'mapper_ss88006': [18], 'mapper_taito33': [33, 48], 'mapper_taitox1005': [80, 207],
 'mapper_taitox1017': [82], 'mapper_sunsoft1': [184], 'mapper_sunsoft2': [89, 93], 'mapper_sunsoft3': [67], 'mapper_sunsoft4': [68],
 'mapper_namco108': [76, 88, 95, 154, 206], 'mapper_namco210': [210], 'mapper_rambo1': [64, 158], 'mapper_bandaifcg': [16, 153, 157, 159],
 'mapper_fk23c': [176], 'mapper_ntdec112': [112], 'mapper_ntdec193': [193], 'mapper_daou156': [156], 'mapper_uxrom': [180], 'mapper_mmc1': [155],
 'mapper_mmc3:0': [37, 47, 115, 189],
 'mapper_mmc3:1': [12, 44, 45, 49, 52, 74, 134, 182, 187, 191, 196, 197, 198, 199, 205, 238, 245, 249, 250],
 'mapper_mmc3:2': [192, 194, 195, 219, 248, 114, 121, 215, 208],
 # fase 3
 'mapper_scan4': [91, 117, 222], 'mapper35': [35], 'mapper_jy': [90, 209, 211], 'mapper_pirate': [59, 83, 253], 'mapper116': [116], 'mapper_vrc7': [85],
 # NES 2.0 (OpenFirmware 1.2.0): mappers por encima de 255 y el CNROM con protección (submapper 4-7)
 'mapper_hp898f': [319], 'mapper_bs5': [286], 'mapper_coolboy': [268], 'mapper_cnrom': [185],
}
# submapper que se prueban además del 0 (solo si el módulo tiene la entrada `submapper`)
SUBS = {21: [1, 2], 23: [1, 2, 3], 25: [1, 2, 3], 78: [1, 3], 185: [4, 5, 6, 7, 1], 268: [1]}
AYUDA = ['a12_filter.v', 'vrc_irq.v', 'eeprom_24c0x.v', 'vrc7_fm.v', 'vrc7_tables.v']
CHRSIZE = {'mapper_latch', 'mapper_misc4', 'mapper_txc', 'mapper_sachen243', 'mapper_bandaifcg', 'mapper_mmc3'}

def corre(cmd, cwd):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)


def mappers(rtl, tmp, inf):
    bien = mal = 0
    fallos, sin_modulo = [], []
    for mod, ids in MODS.items():
        base, _, grp = mod.partition(':')
        if not os.path.exists(f'{rtl}/{base}.v'):
            sin_modulo.append(f'{base}.v ({", ".join(map(str, ids))})'); continue
        sm = re.search(r'input\s+wire\s+\[3:0\]\s+submapper', open(f'{rtl}/{base}.v').read()) is not None
        defs = ['-DMODULO=' + base] + (['-DCHRSIZE'] if base in CHRSIZE else []) + ([f'-DGRUPO={grp}'] if grp else []) + (['-DSUBMAP'] if sm else [])
        vvp = f'{tmp}/tb_{base}{grp}.vvp'
        extra = [f'{rtl}/{x}' for x in AYUDA if os.path.exists(f'{rtl}/{x}')] + ([f'{rtl}/mapper_irqcpu.v'] if base == 'mapper_kaiser56' else [])
        r = corre(['iverilog', '-g2005', *defs, '-o', vvp, f'{AQUI}/tb.v', f'{rtl}/{base}.v', *extra], tmp)
        if r.returncode:
            fallos.append(f'`{base}.v` no compila: `{r.stderr.strip()[:300]}`'); mal += len(ids); continue
        for mid, sub, cfg in [(m, s, c) for m in ids for s in [0] + (SUBS.get(m, []) if sm else []) for c in (0x00, 0x01, 0x80)]:
                if cfg == 0x80 and mid in (99, 234, 41, 46, 228, 133, 148, 79, 146, 113, 232, 11, 144): continue
                random.seed(mid * 7 + cfg + sub * 1000)
                lin = []
                for k in range(250):
                    z = random.random()
                    if z < 0.55: a = random.randrange(0x8000, 0x10000)
                    elif z < 0.75: a = random.randrange(0x6000, 0x8000)
                    elif z < 0.92: a = random.choice([0x4100, 0x4101, 0x4102, 0x4103, 0x4200, 0x5000, 0x5100, 0x4800, 0x4801, 0x4802, 0x4803]) | random.choice([0, 0x100, 0x1000, 0x10, 0x600])
                    else: a = random.randrange(0x4020, 0x6000)
                    if mid in (175,) and random.random() < 0.15: lin.append(f'R {random.choice([0xFFFC, 0xFF80, 0xFFE8, 0xFF90, 0xFFF0]):04x}')
                    if mid in (132, 173, 172, 136, 147, 36) and random.random() < 0.1: lin.append(f'R {0x4100:04x}')
                    lin.append(f'W {a:04x} {random.randrange(256):02x}'); lin.append('P')
                open(f'{tmp}/estimulo.txt', 'w').write('\n'.join(lin) + '\n')
                v = [x for x in corre(['vvp', '-n', vvp, f'+id={mid & 0xFF}', f'+cfg={cfg}', f'+sub={sub}'], tmp).stdout.split('\n') if x.startswith('P')]
                j = corre(['node', f'{AQUI}/js_mapper.js', str(mid), str(cfg), str(sub)], tmp)
                if j.returncode:
                    fallos.append(f'mapper {mid}: EmuDrive da un error: `{j.stderr.strip()[:200]}`'); mal += 1; continue
                j = [x for x in j.stdout.split('\n') if x.startswith('P')]
                mal = 0; prim = None
                for n, (a, b) in enumerate(zip(v, j)):
                    va, jb = a.split()[1:], b.split()[1:]
                    if cfg == 0x80:
                        msk = 0x3F if mid == 168 else 0x0F if mid == 13 else 0x07 if mid in (90, 209, 211, 59, 253) else 0x1F   # sin máscara en el Verilog: la pone el OS (8 KiB)
                        va = va[:4] + ['%x' % (int(x, 16) & msk) for x in va[4:12]] + va[12:]
                        jb = jb[:4] + ['%x' % (int(x, 16) & msk) for x in jb[4:12]] + jb[12:]
                    if mid in (77,) : va = va[:6] + va[12:]; jb = jb[:6] + jb[12:]
                    if mid == 103: va[2] = jb[2]          # $C000 cae en la RAM de $B800-$D7FF (EmuDrive la resuelve al leer)
                    if mid == 99: va = va[:12]; jb = jb[:12]  # 4 pantallas con RAM propia
                    if va != jb:
                        mal += 1
                        if prim is None: prim = (n, lin[max(0, 2*n - 3):2*n + 1], a, b)
                ok = mal == 0 and len(v) == len(j) and len(v) > 0
                if ok: bien += 1
                else:
                    mal_txt = f'mapper **{mid}**{f" submapper {sub}" if sub else ""} (cfg ${cfg:02X}): {mal} de {len(v)} pasos distintos'
                    if prim: mal_txt += f'; el primero, el paso {prim[0]} (`{" ; ".join(prim[1])}`): Verilog `{prim[2]}`, EmuDrive `{prim[3]}`'
                    fallos.append(mal_txt)
    inf.append(f'### Mappers\n\n{bien} comparaciones iguales, {len(fallos)} distintas.\n')
    inf += [f'- {f}' for f in fallos]
    if sin_modulo: inf.append('\nNo están en este OpenFirmware (no se comparan): ' + ', '.join(sin_modulo))
    inf.append('')
    return not fallos


def sonido(rtl, tmp, inf, nombre, tb, mods, que, estimulo, pref):
    faltan = [m for m in mods if not os.path.exists(f'{rtl}/{m}')]
    if faltan:
        inf.append(f'- {nombre}: no está en este OpenFirmware ({", ".join(faltan)}): no se compara.'); return True
    shutil.copy(f'{AQUI}/{estimulo}', tmp)
    vvp = f'{tmp}/{que}.vvp'
    otros = [f'{rtl}/{x}' for x in sorted(os.listdir(rtl)) if x.endswith('.v') and x != 'n8_top.v' and x not in mods] if que in ('nsf', 'nsf7', 'nsf9') else []
    r = corre(['iverilog', '-g2012', '-o', vvp, f'{AQUI}/{tb}', *[f'{rtl}/{m}' for m in mods], *otros], tmp)
    if r.returncode:
        inf.append(f'- {nombre}: **el Verilog no compila**: `{r.stderr.strip()[:300]}`'); return False
    v = [x for x in corre(['vvp', '-n', vvp], tmp).stdout.split('\n') if x.startswith(pref)]
    # la pausa del reproductor ($5804, PR #5 del fork de SCano92): si este OpenFirmware no la tiene, EmuDrive tampoco
    sin = [] if '5804' in open(f'{rtl}/mapper_nsf.v', encoding='utf-8', errors='replace').read() else ['sin5804']
    j = corre(['node', f'{AQUI}/js_sonido.js', que, estimulo, *sin], tmp)
    j = [x for x in j.stdout.split('\n') if x.startswith(pref)]
    dif = [n for n, (a, b) in enumerate(zip(v, j)) if a.split() != b.split()]
    if not v or len(v) != len(j) or dif:
        n = dif[0] if dif else 0
        inf.append(f'- {nombre}: **distinto**: {len(dif)} de {len(v)} muestras (EmuDrive {len(j)})' +
                   (f'; la primera, la {n}: Verilog `{v[n]}`, EmuDrive `{j[n]}`' if dif else '')); return False
    inf.append(f'- {nombre}: {len(v)} muestras iguales.'); return True


def cobertura(of, tmp, inf):
    gen = f'{of}/hdl/tools/gen_maprout.py'
    if not os.path.exists(gen):
        inf.append('### Mappers del OpenFirmware que EmuDrive no tiene\n\nNo encuentro `hdl/tools/gen_maprout.py`: no se comprueba.\n'); return True
    r = corre([sys.executable, '-I', gen, f'{tmp}/MAPROUT.BIN', '--fds'], tmp)
    if r.returncode:
        inf.append(f'### Mappers del OpenFirmware que EmuDrive no tiene\n\n`gen_maprout.py` falla: `{r.stderr.strip()[:300]}`\n'); return False
    d = open(f'{tmp}/MAPROUT.BIN', 'rb').read()
    rbf = {m: d[m] for m in range(256) if d[m] != 0xFF}
    if len(d) >= 1024:          # sector 1 (OpenFirmware 1.2.0): mappers NES 2.0 256-767 en el byte 512 + mapper - 256
        rbf.update({m: d[512 + m - 256] for m in range(256, 768) if d[512 + m - 256] != 0xFF})
    emu = set(int(x) for x in corre(['node', f'{AQUI}/lista_mappers.js'], tmp).stdout.split())
    falta = sorted(m for m in rbf if m not in emu)
    inf.append('### Mappers del OpenFirmware que EmuDrive no tiene\n')
    inf.append(f'El OpenFirmware usa {len(rbf)} mappers; EmuDrive tiene {len(emu)}. ' +
               ('No falta ninguno.' if not falta else 'Faltan: ' + ', '.join(f'**{m}** ({rbf[m]}.RBF)' for m in falta) + '.'))
    inf.append('')
    return not falta


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--of', required=True, help='carpeta del OpenFirmware (la del repositorio, con hdl/rtl)')
    ap.add_argument('--informe', default='informe.md')
    ap.add_argument('--titulo', default='OpenFirmware')
    a = ap.parse_args()
    of = os.path.abspath(a.of); rtl = f'{of}/hdl/rtl'
    inf = [f'## {a.titulo}\n']
    paso = lambda t: print('...', t, file=sys.stderr, flush=True)
    with tempfile.TemporaryDirectory() as tmp:
        paso('mappers'); ok = mappers(rtl, tmp, inf)
        paso('sonido')
        inf.append('### Sonido\n')
        ok &= sonido(rtl, tmp, inf, 'VRC7 (FM)', 'tb_fm.v', ['vrc7_fm.v', 'vrc7_tables.v'], 'fm', 'fm.txt', 'S')
        ok &= sonido(rtl, tmp, inf, 'FDS', 'tb_fds.v', ['snd_fds.v'], 'fds', 'fds.txt', 'O')
        ok &= sonido(rtl, tmp, inf, 'Niveles del reproductor NSF', 'tb_nsf.v', ['mapper_nsf.v', 'nsf_niveles.v', 'snd_n163.v'], 'nsf', 'nsf.txt', 'R')
        ok &= sonido(rtl, tmp, inf, 'Reproductor NSF con VRC7 (108.RBF): sonido', 'tb_nsf7.v', ['mapper_nsf_vrc7.v', 'mapper_nsf.v'], 'nsf7', 'nsf7.txt', 'S')
        ok &= sonido(rtl, tmp, inf, 'Reproductor NSF con VRC7 (108.RBF): niveles F1-F6 y $5803', 'tb_nsf7.v', ['mapper_nsf_vrc7.v', 'mapper_nsf.v'], 'nsf7', 'nsf7.txt', 'R')
        ok &= sonido(rtl, tmp, inf, 'Reproductor NSF con FDS (109.RBF): sonido', 'tb_nsf9.v', ['mapper_nsf_fds.v', 'mapper_nsf.v'], 'nsf9', 'nsf9.txt', 'S')
        ok &= sonido(rtl, tmp, inf, 'Reproductor NSF con FDS (109.RBF): nivel del FDS ($583E)', 'tb_nsf9.v', ['mapper_nsf_fds.v', 'mapper_nsf.v'], 'nsf9', 'nsf9.txt', 'R')
        ok &= sonido(rtl, tmp, inf, 'Reproductor NSF con FDS (109.RBF): bancos de $6000-$FFFF', 'tb_nsf9.v', ['mapper_nsf_fds.v', 'mapper_nsf.v'], 'nsf9', 'nsf9.txt', 'P')
        inf.append('')
        paso('cobertura'); ok &= cobertura(of, tmp, inf)
    inf.append('**Resultado: todo coincide.**' if ok else '**Resultado: hay diferencias.** EmuDrive no se comporta igual que este OpenFirmware en lo marcado arriba.')
    texto = '\n'.join(inf) + '\n'
    open(a.informe, 'w', encoding='utf-8').write(texto)
    print(texto)
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
