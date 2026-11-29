// Multiply-free "a + b + c + d" datapath, with an optional pipeline register.
// Set PIPELINE to 1 and compare: fmax rises, latency grows by one cycle.
module pipeline #(parameter PIPELINE = 0) (
    input            clk,
    input      [7:0] a, b, c, d,
    output reg [9:0] y
);
    reg [7:0] a_q, b_q, c_q, d_q;
    reg [8:0] ab_q, cd_q;
    wire [8:0] ab = a_q + b_q;
    wire [8:0] cd = c_q + d_q;

    always @(posedge clk) begin
        a_q <= a; b_q <= b; c_q <= c; d_q <= d;
        ab_q <= ab;
        cd_q <= cd;
    end

    generate
        if (PIPELINE) begin : piped
            always @(posedge clk) y <= ab_q + cd_q;
        end else begin : flat
            always @(posedge clk) y <= ab + cd;
        end
    endgenerate
endmodule
