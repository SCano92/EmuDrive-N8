#!/usr/bin/env python3
"""rom_irq_mmc3.py — ROM mínima para medir la IRQ del MMC3 con real/prueba.js (modo rápido contra mapper real).

Mapper 4, 32 KB de PRG y 8 KB de CHR (vacía). Apaga la IRQ de cuadro de la APU, espera dos VBlank, pone el contador
a N ($C000 = N, $C001 recarga, $E001 activa), el fondo en $0000 y los sprites en $1000 (A12 sube una vez por línea)
y enciende la pantalla. La IRQ escribe $E000 y $E001 (atender y volver a activar) y suma 1 en $10; la NMI, en $11.

  python3 real/rom_irq_mmc3.py salida.nes [--lineas 20]
  node real/prueba.js --modelos modelos salida.nes --cuadros 60 --irq irq.csv
"""
import argparse


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("salida")
    ap.add_argument("--lineas", type=int, default=20, help="valor del contador ($C000), 0-255")
    a = ap.parse_args()
    n = a.lineas & 0xFF
    codigo = bytes([
        0x78, 0xD8, 0xA2, 0xFF, 0x9A,                    # SEI, CLD, LDX #$FF, TXS
        0xA9, 0x40, 0x8D, 0x17, 0x40,                    # LDA #$40, STA $4017 (sin IRQ de cuadro de la APU)
        0x2C, 0x02, 0x20, 0x10, 0xFB,                    # BIT $2002, BPL (VBlank)
        0x2C, 0x02, 0x20, 0x10, 0xFB,                    # otra vez
        0xA9, 0x80, 0x8D, 0x01, 0xA0,                    # LDA #$80, STA $A001 (PRG-RAM)
        0xA9, n, 0x8D, 0x00, 0xC0,                       # LDA #N, STA $C000
        0x8D, 0x01, 0xC0, 0x8D, 0x01, 0xE0,              # STA $C001, STA $E001
        0xA9, 0x88, 0x8D, 0x00, 0x20,                    # LDA #$88, STA $2000 (NMI, sprites en $1000)
        0xA9, 0x18, 0x8D, 0x01, 0x20,                    # LDA #$18, STA $2001 (pantalla)
        0x58, 0x4C, 0x2F, 0xE0,                          # CLI, JMP $E02F
        0x8D, 0x00, 0xE0, 0x8D, 0x01, 0xE0, 0xE6, 0x10, 0x40,   # IRQ ($E032): STA $E000, STA $E001, INC $10, RTI
        0xE6, 0x11, 0x40,                                # NMI ($E03B): INC $11, RTI
    ])
    assert codigo[0x2F] == 0x4C and codigo[0x32] == 0x8D and codigo[0x3B] == 0xE6
    prg = bytearray(b"\xff" * 0x8000)
    prg[0x6000:0x6000 + len(codigo)] = codigo
    prg[0x7FFA:0x8000] = bytes([0x3B, 0xE0, 0x00, 0xE0, 0x32, 0xE0])
    with open(a.salida, "wb") as f:
        f.write(b"NES\x1a" + bytes([2, 1, 0x40, 0]) + bytes(8) + prg + bytes(0x2000))
    print(f"{a.salida}: mapper 4, contador {n}")


if __name__ == "__main__":
    main()
