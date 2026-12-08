// EmuDrive N8 — complemento del modelo Verilator para el modo «mapper real». GPL-3.0-or-later.
// Se compila junto con tools/n8sim/n8model.cpp del OpenFirmware (la interfaz C n8_create/n8_eval/n8_tick) y le
// añade lo que necesita JavaScript para leer y escribir los pines directamente en la memoria del WebAssembly:
// dónde está cada campo de N8Pins y un N8Pins reservado.
#include <cstddef>
#include <cstdlib>
#include "n8model.h"

extern "C" {

// Desplazamiento de cada campo de N8Pins, en el orden de CAMPOS de src/mapper_real.js.
int n8r_offset(int i)
{
	static const int o[] = {
		offsetof(N8Pins, bios_off), offsetof(N8Pins, cpu_romsel_n), offsetof(N8Pins, cpu_rw), offsetof(N8Pins, cpu_m2),
		offsetof(N8Pins, ppu_rd_n), offsetof(N8Pins, ppu_wr_n), offsetof(N8Pins, cpu_a), offsetof(N8Pins, cpu_din),
		offsetof(N8Pins, ppu_a), offsetof(N8Pins, ppu_din), offsetof(N8Pins, ppu_dout), offsetof(N8Pins, ppu_doe),
		offsetof(N8Pins, cpu_irq), offsetof(N8Pins, ciram_ce_n), offsetof(N8Pins, ciram_a10), offsetof(N8Pins, prg_ce_n),
		offsetof(N8Pins, prg_we_n), offsetof(N8Pins, chr_ce_n), offsetof(N8Pins, chr_we_n), offsetof(N8Pins, ram_ce),
		offsetof(N8Pins, ram_we_n), offsetof(N8Pins, os_mode), offsetof(N8Pins, prg_map), offsetof(N8Pins, chr_map),
		offsetof(N8Pins, snd_level), offsetof(N8Pins, snd_on), offsetof(N8Pins, cpu_dout), offsetof(N8Pins, cpu_doe),
	};
	return (i >= 0 && i < (int)(sizeof(o) / sizeof(o[0]))) ? o[i] : -1;
}

int n8r_pins_size(void) { return (int)sizeof(N8Pins); }
void* n8r_pins_new(void) { return calloc(1, sizeof(N8Pins)); }

}
