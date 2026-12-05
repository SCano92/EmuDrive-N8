`timescale 1ns/1ps
module tb_fds;
  reg m2 = 0, rst = 1, wr = 0; reg [7:0] a = 0, d = 0; wire [5:0] out, lee;
  snd_fds dut (.m2(m2), .rst(rst), .wr(wr), .a(a), .d(d), .out(out), .lee(lee));
  task ciclo; begin #10 m2 = 1; #10 m2 = 0; end endtask
  integer f, r, n, k; reg [8*2:1] op; reg [7:0] aa, dd;
  initial begin
    ciclo; rst = 0; f = $fopen("fds.txt", "r");
    while (!$feof(f)) begin
      r = $fscanf(f, "%s", op);
      if (r == 1) begin
        if (op == "W") begin r = $fscanf(f, "%h %h", aa, dd); a = aa; d = dd; wr = 1; ciclo; wr = 0; $display("O %0d %0d", out, lee); end
        else if (op == "C") begin r = $fscanf(f, "%d", n); for (k = 0; k < n; k = k + 1) begin a = 8'h90; ciclo; if (k % 64 == 0) $display("O %0d %0d", out, lee); end end
      end
    end
    $finish;
  end
endmodule
