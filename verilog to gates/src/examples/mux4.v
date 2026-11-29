// 4-to-1 multiplexer written three ways: case, nested ?:, and if/else.
module mux4 (
    input      [3:0] d,
    input      [1:0] sel,
    output reg       y_case,
    output           y_ternary,
    output reg       y_if
);
    always @(*) begin
        case (sel)
            2'd0: y_case = d[0];
            2'd1: y_case = d[1];
            2'd2: y_case = d[2];
            default: y_case = d[3];
        endcase
    end

    assign y_ternary = sel[1] ? (sel[0] ? d[3] : d[2]) : (sel[0] ? d[1] : d[0]);

    always @(*) begin
        if (sel == 2'd0)      y_if = d[0];
        else if (sel == 2'd1) y_if = d[1];
        else if (sel == 2'd2) y_if = d[2];
        else                  y_if = d[3];
    end
endmodule
