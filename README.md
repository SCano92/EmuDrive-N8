# EmuDrive N8

**ES** · [EN](#english)

Emulador del cartucho **EverDrive N8 (clon chino)** y de la Famicom/NES, hecho para probar el
[OpenFirmware para el EverDrive N8 chino](https://github.com/LuiskAycardi/OpenFirmware-EverDrive-N8-ChinaVersion)
en el PC antes de pasarlo a la consola, sin tener que sacar y meter la microSD cada vez.

Arranca con **tu** BIOS, monta la microSD (la unidad del lector, una carpeta del PC con el contenido de la SD o una
imagen `.img`) y hace lo mismo que la consola: la BIOS carga el OS, el menú lanza los juegos y RESET vuelve al menú.
Las partidas se guardan en la tarjeta como en el cartucho real.

> **Proyecto no oficial.** No tiene relación con Krikzz (EverDrive) ni con el autor del OpenFirmware.

## Qué necesitas

- **El OpenFirmware**: descárgalo de la página de su autor, en
  [Releases](https://github.com/LuiskAycardi/OpenFirmware-EverDrive-N8-ChinaVersion/releases), y cópialo a la SD
  (o a una carpeta del PC) como dice su LEEME.
- **Una copia de la BIOS de tu cartucho** (`N8BIOS.BIN`, 16 o 32 KB). **No viene con EmuDrive ni se puede
  descargar de aquí**: es software del fabricante del cartucho.
- Para el Famicom Disk System, tu `EDFC/DISKSYS.ROM`, como en el cartucho.
- Tus juegos. EmuDrive no incluye ninguno.

## Usarlo

**Windows:** descarga el `.zip` de [Releases](https://github.com/SCano92/EmuDrive-N8/releases), descomprímelo y abre
`EmuDrive N8.exe`. No se instala. Windows puede avisar con SmartScreen porque no está firmado: «Más información» →
«Ejecutar de todas formas».

1. Archivo → Elegir la BIOS.
2. Archivo → Montar unidad o carpeta (la microSD o una carpeta con su contenido), o Montar imagen (`.img`).

Todo lo demás (mandos, modos NES/Famicom/Dendy, vídeo, mappers) está en [LEEME.txt](LEEME.txt).

**Archivos en trozos:** el cartucho lee `EDFC\OS.BIN`, `EDFC\OSX.BIN`, los `.RBF` y los save states (`EDFC\STATES`) de un tirón, así que si están fragmentados en la
tarjeta falla («RBF fragmentado en la SD»). Al montar la unidad de la tarjeta, EmuDrive lo revisa y ofrece juntarlos
sin formatear, con la desfragmentación de Windows (pide permiso de administrador). También en
*Herramientas → Revisar la microSD*.

**Desde el código** (con Node.js, versión LTS actual):

```
npm install
npm start
npm run empaquetar     # crea dist/EmuDrive N8-win32-x64
```

## Qué emula

- CPU 6502, PPU y sonido de la consola; modos NES, Famicom (con el sonido de expansión y el micrófono) y Dendy.
- El cartucho tal como lo usa el OpenFirmware (hasta la **1.2.0**): BIOS, SD, la carga de los RBF y **199 mappers**,
  cada uno con la lógica de su RBF, incluidos los NES 2.0 por encima de 255 (268, 286 y 319) y el submapper de los que
  lo usan (VRC2/VRC4, 78, 185 y el MC-ACC del MMC3). Se comprobaron contra el Verilog del OpenFirmware 1.2.0 simulado
  (551 secuencias, todas iguales).
- Los registros de la FPGA del menú de la 1.2.0: la fila elegida en rojo y la línea de información del juego.
- Sonido de VRC6, VRC7 (FM), Namco 163, Sunsoft 5B, MMC5 y FDS; EEPROM de Bandai; Famicom Disk System.
- El reproductor NSF del OpenFirmware (107.RBF), con los niveles de canal iguales al Verilog muestra a muestra, y los
  del VRC7 (108.RBF) y del FDS (109.RBF), comprobados contra el Verilog en `verificar/`.
- El multijuego del OpenFirmware (en pruebas): ROMs de más de 512 KiB por trozos, Action 52 (228, 110.RBF) y los
  COOLBOY de hasta 32 MiB (268, 111.RBF; Pocket Games convertida con `tools/multijuego/unif_a_nes.py`). Solo en el modo
  rápido (`src/multijuego.js`).

Los `.RBF` de la SD no se ejecutan: los mappers van programados dentro de EmuDrive. Los sistemas de fábrica del
cartucho (Krikzz 1.24, vtx 1.25/1.26) arrancan pero no lanzan juegos. El v13 de fábrica y los OS basados en él
(como MGR NES OS) no arrancan: van cifrados y los descifra el 255.RBF de fábrica. EmuDrive lo detecta y lo avisa.

## Precisión

EmuDrive es un **emulador**: reproduce el comportamiento del hardware para ejecutar su software real. No es una
simulación del circuito. Pruebas públicas de la comunidad NES (blargg) que se pueden comprobar solas:

| Área | Resultado |
|---|---|
| Instrucciones de la CPU (y lecturas fantasma) | 22 de 22 |
| Sonido de la consola (APU) | 8 de 8 |
| MMC3 (contador de líneas) | 4 de 6 |
| Interrupciones al ciclo exacto (NMI/IRQ) | 1 de 5 |
| Vblank y NMI de la PPU al ciclo | 4 de 10 |
| **Total** | **39 de 51** |

Lo que falla son tiempos de uno o pocos ciclos entre la CPU y la PPU: solo afecta a efectos de pantalla muy al
límite. Mejorarlo está previsto para próximas versiones. **La prueba final siempre es en la consola.**

Comparado con una consola real (NTSC, con el EverDrive N8 chino) mediante el Diagnóstico N8 1.1, un OS.BIN que mide
tiempos al ciclo, coinciden 26 de 30 medidas: duración del cuadro con la pantalla apagada y encendida, fin del VBlank,
IRQ de cuadro de la APU, contador de longitud, OAM DMA, instrucciones y SPI de la SD. Las otras 4 difieren en 1 o 2
ciclos (sprite 0, la lectura de `$2002` justo al empezar el VBlank y una muestra DMC).

**Modo «mapper real» (opcional):** en lugar de los mappers de EmuDrive, el Verilog del OpenFirmware pasado por
Verilator a WebAssembly, pin a pin y con el reloj de la FPGA. Sirve para probar un cambio del Verilog sin Quartus ni
microSD y para medir en qué ciclo sube la IRQ (se guarda en CSV). Va bastante más lento (de ~9 a ~24 fps). Cómo crear
los modelos y usarlo: [real/LEEME.md](real/LEEME.md).

Cada lunes, GitHub compara automáticamente los mappers y el sonido de EmuDrive con el Verilog de la última versión del
OpenFirmware ([verificar](verificar/LEEME.md)); si algo deja de coincidir, abre un issue en este repositorio.

## Licencia

GPL-3.0-or-later ([LICENSE](LICENSE)).

---

## English

Emulator of the **EverDrive N8 (Chinese clone)** cartridge and the Famicom/NES, made to test the
[OpenFirmware for the Chinese EverDrive N8](https://github.com/LuiskAycardi/OpenFirmware-EverDrive-N8-ChinaVersion)
on a PC before taking it to the console, without swapping the microSD every time.

It boots with **your** BIOS, mounts the microSD (the card reader drive, a PC folder with the card's contents or an
`.img` image) and does what the console does: the BIOS loads the OS, the menu launches games and RESET returns to the
menu. Saves are written to the card like on the real cartridge.

> **Unofficial project.** Not affiliated with Krikzz (EverDrive) or with the OpenFirmware author.

### What you need

- **OpenFirmware**: download it from its author's
  [Releases](https://github.com/LuiskAycardi/OpenFirmware-EverDrive-N8-ChinaVersion/releases) page and copy it to the
  SD card (or a PC folder) as its readme says.
- **A dump of your cartridge's BIOS** (`N8BIOS.BIN`, 16 or 32 KB). **It is not included and cannot be downloaded
  here**: it belongs to the cartridge's maker.
- For the Famicom Disk System, your `EDFC/DISKSYS.ROM`, as on the cartridge.
- Your own games. None are included.

### Using it

**Windows:** download the `.zip` from [Releases](https://github.com/SCano92/EmuDrive-N8/releases), unzip it and run
`EmuDrive N8.exe` (no installer). File → Choose BIOS, then File → Mount drive or folder (or Mount image). When you
mount the card's drive, EmuDrive checks that `EDFC\OS.BIN`, `EDFC\OSX.BIN`, the `.RBF` files and the save states (`EDFC\STATES`) are not fragmented (the cartridge
reads them in one go) and can defragment them with Windows' own defragmentation API (admin prompt). The rest is
in [LEEME.txt](LEEME.txt) (Spanish). From source: `npm install`, `npm start`, `npm run empaquetar`.

### Accuracy

EmuDrive is an **emulator**, not a circuit simulation. On the public blargg test ROMs that can be checked
automatically it passes 39 of 51: all CPU instruction and APU tests; the misses are 1-few-cycle CPU/PPU timing
(interrupts, vblank, MMC3 scanline timing), which only matters for edge-case raster effects. Its 199 mappers
(OpenFirmware 1.2.0, NES 2.0 mappers 268, 286 and 319 and submappers included) were checked against the OpenFirmware
Verilog. Against a real NTSC console with the Chinese N8 (measured with a cycle-timing
diagnostic OS.BIN), 26 of 30 timing measurements match exactly and the other 4 are within 1-2 cycles. **Always do the
final test on the console.**

Optional **"real mapper" mode**: instead of EmuDrive's own mappers, the OpenFirmware Verilog compiled with Verilator
to WebAssembly and driven pin by pin, with the FPGA clock. Useful to test Verilog changes without Quartus or the
microSD and to log the exact cycle of each IRQ (CSV). Much slower (about 9 to 24 fps). See
[real/LEEME.md](real/LEEME.md) (Spanish).

### License

GPL-3.0-or-later.
