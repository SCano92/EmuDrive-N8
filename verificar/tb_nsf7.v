`timescale 1ns/1ps
// El reproductor NSF del 108.RBF (mapper_nsf_vrc7.v): aplica nsf7.txt (W escritura, I ciclos, R leer $5838-$583D y $5803)
// y saca cada cambio de la salida de sonido (S) y las lecturas (R). M2 a la velocidad de la consola (~1,79 MHz).
module tb;
  reg [14:0] cpu_a = 0; reg [7:0] cpu_d = 0; reg romsel_n = 1, cpu_rw = 1, m2 = 0, rst = 1, clk = 0;
  wire [18:10] prg_a, chr_a; wire prg_rom_en, prg_ram_en, prg_wr, chr_en, chr_wr, ciram_en, ciram_a10, irq; wire [7:0] dout, doe; wire [9:0] snd;
  always #10 clk = ~clk;
  mapper_nsf_vrc7 dut (.cpu_a(cpu_a), .cpu_d(cpu_d), .romsel_n(romsel_n), .cpu_rw(cpu_rw), .m2(m2), .ppu_a(14'd0), .ppu_rd_n(1'b1), .ppu_wr_n(1'b1),
    .cfg(8'h80), .rst(rst), .clk(clk), .map_id(8'd31), .chr_size(6'd0), .prg_a(prg_a), .prg_rom_en(prg_rom_en), .prg_ram_en(prg_ram_en),
    .prg_wr(prg_wr), .chr_a(chr_a), .chr_en(chr_en), .chr_wr(chr_wr), .ciram_en(ciram_en), .ciram_a10(ciram_a10), .irq(irq), .cpu_dout(dout), .cpu_doe(doe), .snd(snd));
  reg [9:0] ultimo = 10'd512;
  always @(posedge clk) if (!rst && snd != ultimo) begin ultimo = snd; $display("S %0d", snd); end
  task ciclo; begin #270 m2 = 1; #280 m2 = 0; #10; end endtask
  integer f, r, n, k; reg [8*2:1] op; reg [15:0] aa; reg [7:0] dd;
  initial begin
    ciclo; rst = 0; f = $fopen("nsf7.txt", "r");
    while (!$feof(f)) begin
      r = $fscanf(f, "%s", op);
      if (r == 1) begin
        if (op == "W") begin r = $fscanf(f, "%h %h", aa, dd); cpu_a = aa[14:0]; romsel_n = !aa[15]; cpu_d = dd; cpu_rw = 0; ciclo; cpu_rw = 1; romsel_n = 1; cpu_a = 0; end
        else if (op == "I") begin r = $fscanf(f, "%d", n); for (k = 0; k < n; k = k + 1) ciclo; end
        else if (op == "R") begin
          $write("R");
          for (k = 0; k < 6; k = k + 1) begin cpu_a = 15'h5838 + k; romsel_n = 1; cpu_rw = 1; #2; $write(" %0d", dout); end
          cpu_a = 15'h5803; #2; $write(" %0d\n", dout); cpu_a = 0;
        end
      end
    end
    #20000 $finish;
  end
endmodule
