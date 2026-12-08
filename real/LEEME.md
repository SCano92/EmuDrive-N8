# Modo «mapper real»

EmuDrive tiene dos formas de hacer de cartucho:

- **Rápido** (la de siempre): los mappers están reescritos a mano en JavaScript (`src/mappers*.js`).
- **Real**: el Verilog del [OpenFirmware](https://github.com/LuiskAycardi/OpenFirmware-EverDrive-N8-ChinaVersion)
  (`hdl/rtl/n8_top.v`, el mismo que Quartus convierte en los `.RBF`) pasado por **Verilator** a C++ y por
  **Emscripten** a WebAssembly. EmuDrive lo mueve pin a pin: M2, /ROMSEL, R/W y el bus de la CPU en cada ciclo, la
  dirección de la PPU (A12 incluida) y /RD en cada lectura, y el reloj `clk` de la FPGA entre medias. Sirve para probar
  un cambio del Verilog sin compilarlo con Quartus ni pasarlo a la microSD, y para ver **en qué ciclo** sube y baja la
  IRQ.

Lo que **no** hace: no lee los `.RBF` (son el bitstream de la FPGA); simula el Verilog de un commit. Los fallos que solo
salen al sintetizar con Quartus (tiempos, recursos) no se ven. El resto de la consola (CPU, PPU, APU) es el de
EmuDrive, con su misma precisión (ver la tabla de blargg del README). **La prueba final sigue siendo la consola.**

## 1. Crear los modelos

Hace falta python3, **Verilator 5** y **Emscripten** (`em++`). En Linux o WSL:

```
sudo apt install verilator                    # Ubuntu 24.04 trae la 5.020
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk
~/emsdk/emsdk install latest && ~/emsdk/emsdk activate latest
source ~/emsdk/emsdk_env.sh
python3 real/construir.py --of RUTA_DEL_OPENFIRMWARE --mapper 0 --mapper 1 --mapper 4
```

Deja en `modelos/` un `mNNN-HUELLA.js` (con el WebAssembly dentro, ~100 KB) y su `.json` por mapper. Tarda unos
segundos por mapper; si el Verilog no cambió, no lo repite. Con `--rbf 101` se construye un RBF entero (todos sus
mappers a la vez): es lo más fiel a un `.RBF`, pero mucho más lento.

Sin instalar nada: en GitHub, **Actions → Modelos del mapper real → Run workflow** (repositorio, rama y mappers) y
descarga el artefacto `modelos-mapper-real`. No publica ninguna versión.

## 2. Usarlo

*Consola → Mapper real*:

- **Usar el mapper real cuando haya modelo** (Ctrl+Mayús+V). Al lanzar un juego, si hay modelo para su mapper se usa
  ese (en la barra de abajo sale «REAL»); si no, el modo rápido de siempre, con un aviso.
- **Elegir la carpeta de modelos** (por defecto, `modelos/` junto al programa) y **Volver a cargar los modelos** tras
  construir uno nuevo.
- **Reloj de la FPGA**: automático (50 MHz como el oscilador del cartucho; 25 MHz en los mappers que no usan `clk`,
  igual que `--clk-auto` del banco de pruebas del OpenFirmware), o fijo a 50 o 25 MHz. A 25 MHz el MMC3 va más
  rápido, pero su filtro de A12 cuenta con `clk` y la IRQ sale 2 o 3 puntos más tarde.
- **Guardar el registro de IRQ (CSV)**: cada subida (1) y bajada (0) de la IRQ del cartucho con el ciclo de CPU, el
  cuadro, la línea y el punto de la PPU.

RESET vuelve al menú en modo rápido, como siempre; el siguiente juego vuelve a usar el modelo.

## 3. Comparar los dos modos sin BIOS

```
node real/prueba.js --modelos modelos ROM.nes --cuadros 300 [--irq irq.csv]
```

Carga la ROM como lo haría el OS y la corre en los dos modos: velocidad de cada uno, primer cuadro con la imagen
distinta, IRQ emparejadas por línea (con el desfase en puntos) y RAM al final. Con las ROM sintéticas de
`tools/n8sim/fuzz/romgen.py` del OpenFirmware compara además, paso a paso, los bancos de PRG y CHR y el espejado.

## Velocidad (medida en la nube, un núcleo, Node 22)

| Mapper | Rápido | Real | Real, en fps |
|---|---|---|---|
| NROM (0), 25 MHz | 1,7 ms/cuadro | 41 ms/cuadro | ~24 |
| MMC1 (1), 25 MHz | 1,7 ms/cuadro | 44 ms/cuadro | ~23 |
| MMC3 (4), 50 MHz | 2,6 ms/cuadro | 114 ms/cuadro | ~9 |
| MMC3 (4), 25 MHz | 2,6 ms/cuadro | 71 ms/cuadro | ~14 |

Casi todo el tiempo se va en el modelo: cada flanco de `clk` recalcula todo lo que lleva el top (~28 flancos por ciclo
de CPU a 50 MHz). Por debajo de 60 fps el juego va a cámara lenta y el sonido se corta. El sonido de expansión sale
del nivel que entra al DAC del cartucho, con una escala aproximada.

## Resultados de las primeras pruebas

- **NROM y MMC1**: con las ROM de `romgen.py` (300 escrituras al azar), bancos, espejado, imagen y RAM iguales en los
  dos modos.
- **MMC3, bancos**: iguales en las 300 escrituras. La PRG-RAM de `$6000` también desde que el modo rápido la deja
  apagada al encender hasta que el juego escribe `$A001` con el bit 7, como el Verilog (y encendida del todo si
  escribe `$8000` con el bit 5, el MMC6).
- **MMC3, IRQ** (`rom_irq_mmc3.py`: contador a 20, BG en `$0000` y sprites en `$1000`, 60 cuadros): las 642 IRQ caen en la misma línea
  en los dos modos. En el real suben **1 punto más tarde** (punto 262 en lugar de 261: el filtro de A12 del Verilog) y
  la línea queda alta ~2,5 puntos más.

## Archivos

- `construir.py`: Verilog → Verilator → Emscripten (usa `tools/n8sim/simtop.py`, `n8_sim_top.v` y `n8model.cpp` del
  OpenFirmware, sin cambiarlos).
- `puente.cpp`: lo que le falta a `n8model.cpp` para que JavaScript lea los pines en la memoria del WebAssembly.
- `prueba.js`: la comparación de los dos modos; `rom_irq_mmc3.py`: la ROM de la prueba de IRQ del MMC3.
- `../src/mapper_real.js`: carga de los modelos y el puente de tiempos (sigue al de Mesen2 del OpenFirmware,
  `tools/n8sim/N8FpgaMapper.cpp`).
