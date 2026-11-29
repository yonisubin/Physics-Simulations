// 4-bit counter with synchronous reset and enable.
module counter #(parameter WIDTH = 4) (
    input                  clk,
    input                  rst,
    input                  en,
    output reg [WIDTH-1:0] count
);
    always @(posedge clk) begin
        if (rst)
            count <= 0;
        else if (en)
            count <= count + 1'b1;
    end
endmodule
