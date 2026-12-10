`timescale 1ns/1ps
// Banco común: aplica escrituras/lecturas de un archivo y saca los bancos (prg_a, chr_a, ciram_a10).
module tb;
  reg [14:0] cpu_a = 0; reg [7:0] cpu_d = 0; reg romsel_n = 1, cpu_rw = 1, m2 = 0;
  reg [13:0] ppu_a = 0; reg ppu_rd_n = 1, ppu_wr_n = 1; reg [7:0] cfg = 0; reg rst = 1, clk = 0;
  reg [7:0] map_id = 0; reg [3:0] submapper = 0;
  wire [18:10] prg_a, chr_a; wire ciram_a10;
  always #10 clk = ~clk;
  `MODULO dut (.cpu_a(cpu_a), .cpu_d(cpu_d), .romsel_n(romsel_n), .cpu_rw(cpu_rw), .m2(m2), .ppu_a(ppu_a),
    .ppu_rd_n(ppu_rd_n), .ppu_wr_n(ppu_wr_n), .cfg(cfg), .rst(rst), .clk(clk), .map_id(map_id)
    `ifdef CHRSIZE , .chr_size(6'h3F) `endif
    `ifdef SUBMAP , .submapper(submapper) `endif
    , .prg_a(prg_a), .chr_a(chr_a), .ciram_a10(ciram_a10));
  `ifdef GRUPO defparam dut.GRUPO = `GRUPO; `endif
  integer f, r, i; reg [8*2:1] op; reg [15:0] ad; reg [7:0] dv; reg [31:0] mid, cf, sm;
  task ciclo(input [15:0] a, input [7:0] d, input rw);
    begin
      cpu_a = a[14:0]; romsel_n = !a[15]; cpu_d = d; cpu_rw = rw; #200; m2 = 1; #300; m2 = 0; #200; cpu_rw = 1;
    end
  endtask
  initial begin
    if (!$value$plusargs("id=%d", mid)) mid = 0; map_id = mid;
    if (!$value$plusargs("cfg=%d", cf)) cf = 0; cfg = cf;
    if (!$value$plusargs("sub=%d", sm)) sm = 0; submapper = sm;
    f = $fopen("estimulo.txt", "r");
    rst = 1; ciclo(16'h0000, 0, 1); ciclo(16'h0000, 0, 1); rst = 0; ciclo(16'h0000, 0, 1);
    while (!$feof(f)) begin
      r = $fscanf(f, "%s", op);
      if (r == 1) begin
        if (op == "W") begin r = $fscanf(f, "%h %h", ad, dv); ciclo(ad, dv, 0); end
        else if (op == "R") begin r = $fscanf(f, "%h", ad); ciclo(ad, 8'hFF, 1); end
        else if (op == "P") begin
          romsel_n = 0; cpu_rw = 1; m2 = 1;
          $write("P");
          for (i = 0; i < 4; i = i + 1) begin cpu_a = i * 15'h2000; #5; $write(" %0h", prg_a); end
          for (i = 0; i < 8; i = i + 1) begin ppu_a = i * 14'h400; #5; $write(" %0h", chr_a); end
          for (i = 0; i < 4; i = i + 1) begin ppu_a = 14'h2000 + i * 14'h400; #5; $write(" %0h", ciram_a10); end
          $write("\n"); m2 = 0; romsel_n = 1; ppu_a = 0; #5;
        end
      end
    end
    $finish;
  end
endmodule
