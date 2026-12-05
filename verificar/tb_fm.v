`timescale 1ns/1ps
// Banco del VRC7 FM: aplica "W reg dato" y "T n" (n muestras) de fm.txt y saca cada muestra.
module tb_fm;
  reg clk = 0, rst = 1, wr = 0, tick = 0; reg [7:0] wreg = 0, wdata = 0;
  wire signed [15:0] sample; wire valid;
  always #10 clk = ~clk;
  vrc7_fm dut (.clk(clk), .rst(rst), .wr(wr), .wreg(wreg), .wdata(wdata), .tick(tick), .sample(sample), .valid(valid));
  integer f, r, n, k; reg [8*2:1] op; reg [7:0] a, d;
  initial begin
    f = $fopen("fm.txt", "r"); repeat (4) @(posedge clk); rst = 0; repeat (4) @(posedge clk);
    while (!$feof(f)) begin
      r = $fscanf(f, "%s", op);
      if (r == 1) begin
        if (op == "W") begin r = $fscanf(f, "%h %h", a, d); @(negedge clk); wreg = a; wdata = d; wr = 1; @(negedge clk); wr = 0; repeat (40) @(posedge clk); end
        else if (op == "T") begin r = $fscanf(f, "%d", n);
          for (k = 0; k < n; k = k + 1) begin @(negedge clk); tick = 1; @(negedge clk); tick = 0; @(posedge valid); $display("S %0d", sample); end
        end
      end
    end
    $finish;
  end
endmodule
