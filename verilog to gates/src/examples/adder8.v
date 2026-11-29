// 8-bit adder written with '+'. Switch Settings -> Adder style between ripple-carry
// and carry-lookahead and compare the critical path and maximum clock frequency.
module adder8 (
    input        clk,
    input  [7:0] a,
    input  [7:0] b,
    output reg [8:0] sum_q
);
    reg [7:0] a_q, b_q;
    always @(posedge clk) begin
        a_q   <= a;
        b_q   <= b;
        sum_q <= a_q + b_q;
    end
endmodule
