// 8-bit ALU: add, subtract, and, or, xor, compare, shift by constant.
module alu8 (
    input      [7:0] a,
    input      [7:0] b,
    input      [2:0] op,
    output reg [7:0] y,
    output           zero,
    output reg       carry
);
    always @(*) begin
        carry = 1'b0;
        case (op)
            3'd0: {carry, y} = a + b;
            3'd1: {carry, y} = a - b;
            3'd2: y = a & b;
            3'd3: y = a | b;
            3'd4: y = a ^ b;
            3'd5: y = {7'd0, a < b};
            3'd6: y = a << 1;
            default: y = a >> 1;
        endcase
    end
    assign zero = (y == 8'd0);
endmodule
