# verificar

Compara EmuDrive con el Verilog del [OpenFirmware](https://github.com/LuiskAycardi/OpenFirmware-EverDrive-N8-ChinaVersion):

- **Mappers** (`tb.v` / `js_mapper.js`): la misma secuencia de escrituras al azar en el Verilog (iverilog) y en EmuDrive;
  después de cada una, los bancos de PRG y CHR y el espejado tienen que coincidir.
- **Sonido** (`tb_fm.v`, `tb_fds.v`, `tb_nsf.v`, `tb_nsf7.v`, `tb_nsf9.v` / `js_sonido.js`): VRC7, FDS, los niveles del
  reproductor NSF, el reproductor del 108.RBF (VRC7: cada cambio de la salida y los niveles F1-F6) y el del 109.RBF
  (FDS: cada cambio de la salida, la barra FD en `$583E` y los bancos de `$6000-$FFFF`, también `$5FF6/$5FF7`),
  muestra a muestra.
- **Multijuego** (`multijuego.js`, aparte): el OS de verdad (sin la BIOS) con Action 52 (112.RBF; antes 110) o Pocket Games
  convertida (111.RBF) en una imagen de la SD: las vueltas al OS para cargar cada trozo tienen que ser las del
  simulador del OpenFirmware (`tools/multijuego/simular_mj.py` y `simular_cb.py`).
  `node verificar/multijuego.js --img SD.img --os OS.BIN --rom "Pocket" --juegos 0,1,7`
- **Caché del 117.RBF** (`cache117.js`, aparte; 1.18.5): el OS de verdad con un MMC5 de más de 512 KiB (Mega Man 7)
  en una imagen de la SD: va por el 117, cada hueco de la caché con los bytes de su página, ninguna ventana sin su
  página, el juego corriendo, y cuántas paradas y cuánto duran con los tiempos de la microSD (`--sd real|lenta|instantanea`).
  `node verificar/cache117.js --img SD.img --os OS.BIN --rom "Mega Man 7" --orig mm7.nes --sd real`
  (la imagen, con clústeres de 32 KiB como una tarjeta de verdad: con clústeres pequeños el OS tarda más en seguir la
  cadena de la ROM y las paradas salen el doble de largas).
- **Cobertura**: los mappers que el OpenFirmware manda a algún RBF (`hdl/tools/gen_maprout.py`) y EmuDrive no tiene.

No comprueba los tiempos finos entre la CPU y la PPU, solo la lógica.

```
python3 verificar/comparar.py --of RUTA_DEL_OPENFIRMWARE --informe informe.md
```

Necesita python3, node e iverilog. Sale con 1 si algo no coincide. En GitHub lo corre
`.github/workflows/verificar.yml` cada lunes (y con **Actions → Verificar contra el OpenFirmware → Run workflow**):
si hay diferencias abre un issue, y lo cierra cuando todo vuelve a coincidir.
