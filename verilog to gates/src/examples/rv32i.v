// A small single-cycle RV32I core (integer ALU, branches, jumps, LUI/AUIPC, LW/SW).
// The program in the instruction ROM sums 1..10, stores and reloads the result, then
// exercises shifts and compares. Step the clock with rst = 1 once, then rst = 0, and
// read registers through dbg_sel / dbg_val (x4 ends up as 55 = 0x37).
// Not implemented: byte/halfword loads and stores, FENCE, ECALL/EBREAK, CSRs.

module rv32i_alu (
    input      [31:0] a,
    input      [31:0] b,
    input      [3:0]  op,
    output reg [31:0] y
);
    wire [4:0] sh   = b[4:0];
    wire       lt_u = a < b;
    wire       lt_s = (a[31] != b[31]) ? a[31] : lt_u;   // signed compare without 'signed'
    always @(*) begin
        case (op)
            4'd0:  y = a + b;
            4'd1:  y = a - b;
            4'd2:  y = a << sh;
            4'd3:  y = {31'd0, lt_s};
            4'd4:  y = {31'd0, lt_u};
            4'd5:  y = a ^ b;
            4'd6:  y = a >> sh;
            4'd7:  y = (a >> sh) | (a[31] ? ~(32'hFFFFFFFF >> sh) : 32'd0);  // SRA
            4'd8:  y = a | b;
            4'd9:  y = a & b;
            default: y = b;                                                // pass B (LUI)
        endcase
    end
endmodule

module rv32i_regfile (
    input         clk,
    input         we,
    input  [4:0]  rd,
    input  [31:0] wd,
    input  [4:0]  rs1,
    input  [4:0]  rs2,
    input  [4:0]  rs3,
    output [31:0] r1,
    output [31:0] r2,
    output [31:0] r3
);
    reg [31:0] regs [0:31];
    always @(posedge clk)
        if (we && rd != 5'd0) regs[rd] <= wd;
    assign r1 = (rs1 == 5'd0) ? 32'd0 : regs[rs1];
    assign r2 = (rs2 == 5'd0) ? 32'd0 : regs[rs2];
    assign r3 = (rs3 == 5'd0) ? 32'd0 : regs[rs3];
endmodule

module rv32i (
    input         clk,
    input         rst,
    input  [4:0]  dbg_sel,
    output [31:0] pc_out,
    output [31:0] dbg_val
);
    reg  [31:0] pc;
    reg  [31:0] instr;

    // Instruction ROM (16 words).
    always @(*) begin
        case (pc[5:2])
            4'd0:  instr = 32'h00000093; //  0: addi x1, x0, 0
            4'd1:  instr = 32'h00100113; //  4: addi x2, x0, 1
            4'd2:  instr = 32'h00b00193; //  8: addi x3, x0, 11
            4'd3:  instr = 32'h002080b3; //  c: add  x1, x1, x2
            4'd4:  instr = 32'h00110113; // 10: addi x2, x2, 1
            4'd5:  instr = 32'hfe314ce3; // 14: blt  x2, x3, -8
            4'd6:  instr = 32'h00102423; // 18: sw   x1, 8(x0)
            4'd7:  instr = 32'h00802203; // 1c: lw   x4, 8(x0)
            4'd8:  instr = 32'h123452b7; // 20: lui  x5, 0x12345
            4'd9:  instr = 32'h4042d313; // 24: srai x6, x5, 4
            4'd10: instr = 32'h404003b3; // 28: sub  x7, x0, x4
            4'd11: instr = 32'h4023d413; // 2c: srai x8, x7, 2
            4'd12: instr = 32'h007234b3; // 30: sltu x9, x4, x7
            4'd13: instr = 32'h0080056f; // 34: jal  x10, 8
            4'd14: instr = 32'h06300593; // 38: addi x11, x0, 99 (skipped)
            default: instr = 32'h0000006f; // 3c: jal x0, 0 (halt)
        endcase
    end

    wire [6:0] opcode = instr[6:0];
    wire [4:0] rd     = instr[11:7];
    wire [2:0] funct3 = instr[14:12];
    wire [4:0] rs1    = instr[19:15];
    wire [4:0] rs2    = instr[24:20];
    wire       f7b5   = instr[30];

    wire [31:0] imm_i = {{20{instr[31]}}, instr[31:20]};
    wire [31:0] imm_s = {{20{instr[31]}}, instr[31:25], instr[11:7]};
    wire [31:0] imm_b = {{19{instr[31]}}, instr[31], instr[7], instr[30:25], instr[11:8], 1'b0};
    wire [31:0] imm_u = {instr[31:12], 12'd0};
    wire [31:0] imm_j = {{11{instr[31]}}, instr[31], instr[19:12], instr[20], instr[30:21], 1'b0};

    // Decode
    reg  [3:0]  alu_op;
    reg         use_imm;
    reg  [31:0] imm;
    reg         reg_we;
    reg  [1:0]  wb_sel;    // 0 = ALU, 1 = load, 2 = pc + 4
    reg         mem_we;
    reg         is_branch;
    reg         is_jal;
    reg         is_jalr;
    reg         a_is_pc;

    always @(*) begin
        alu_op = 4'd0; use_imm = 1'b0; imm = 32'd0; reg_we = 1'b0; wb_sel = 2'd0;
        mem_we = 1'b0; is_branch = 1'b0; is_jal = 1'b0; is_jalr = 1'b0; a_is_pc = 1'b0;
        case (opcode)
            7'b0110011: begin // R-type
                reg_we = 1'b1;
                case (funct3)
                    3'd0: alu_op = f7b5 ? 4'd1 : 4'd0;
                    3'd1: alu_op = 4'd2;
                    3'd2: alu_op = 4'd3;
                    3'd3: alu_op = 4'd4;
                    3'd4: alu_op = 4'd5;
                    3'd5: alu_op = f7b5 ? 4'd7 : 4'd6;
                    3'd6: alu_op = 4'd8;
                    default: alu_op = 4'd9;
                endcase
            end
            7'b0010011: begin // I-type ALU
                reg_we = 1'b1; use_imm = 1'b1; imm = imm_i;
                case (funct3)
                    3'd0: alu_op = 4'd0;
                    3'd1: alu_op = 4'd2;
                    3'd2: alu_op = 4'd3;
                    3'd3: alu_op = 4'd4;
                    3'd4: alu_op = 4'd5;
                    3'd5: alu_op = f7b5 ? 4'd7 : 4'd6;
                    3'd6: alu_op = 4'd8;
                    default: alu_op = 4'd9;
                endcase
            end
            7'b0000011: begin reg_we = 1'b1; use_imm = 1'b1; imm = imm_i; wb_sel = 2'd1; end   // LW
            7'b0100011: begin mem_we = 1'b1; use_imm = 1'b1; imm = imm_s; end                   // SW
            7'b1100011: begin is_branch = 1'b1; alu_op = 4'd1; end                             // branches
            7'b1101111: begin is_jal = 1'b1; reg_we = 1'b1; wb_sel = 2'd2; end                 // JAL
            7'b1100111: begin is_jalr = 1'b1; reg_we = 1'b1; wb_sel = 2'd2; use_imm = 1'b1; imm = imm_i; end
            7'b0110111: begin reg_we = 1'b1; use_imm = 1'b1; imm = imm_u; alu_op = 4'd10; end  // LUI
            7'b0010111: begin reg_we = 1'b1; use_imm = 1'b1; imm = imm_u; a_is_pc = 1'b1; end  // AUIPC
            default: ;
        endcase
    end

    // Register file and ALU
    wire [31:0] r1, r2, wd;
    rv32i_regfile rf (.clk(clk), .we(reg_we), .rd(rd), .wd(wd), .rs1(rs1), .rs2(rs2), .rs3(dbg_sel),
                      .r1(r1), .r2(r2), .r3(dbg_val));
    wire [31:0] alu_a = a_is_pc ? pc : r1;
    wire [31:0] alu_b = use_imm ? imm : r2;
    wire [31:0] alu_y;
    rv32i_alu alu (.a(alu_a), .b(alu_b), .op(alu_op), .y(alu_y));

    // Data memory (16 words, word addressed by bits [5:2])
    reg [31:0] dmem [0:15];
    always @(posedge clk)
        if (mem_we) dmem[alu_y[5:2]] <= r2;
    wire [31:0] load = dmem[alu_y[5:2]];

    // Branch decision
    wire eq   = (r1 == r2);
    wire lt_u = r1 < r2;
    wire lt_s = (r1[31] != r2[31]) ? r1[31] : lt_u;
    reg  take;
    always @(*) begin
        case (funct3)
            3'd0: take = eq;
            3'd1: take = !eq;
            3'd4: take = lt_s;
            3'd5: take = !lt_s;
            3'd6: take = lt_u;
            3'd7: take = !lt_u;
            default: take = 1'b0;
        endcase
    end

    wire [31:0] pc4    = pc + 32'd4;
    wire [31:0] target = pc + (is_jal ? imm_j : imm_b);
    wire [31:0] jalr_t = (r1 + imm_i) & 32'hFFFFFFFE;
    wire [31:0] next_pc = is_jalr ? jalr_t : (is_jal || (is_branch && take)) ? target : pc4;

    assign wd = (wb_sel == 2'd1) ? load : (wb_sel == 2'd2) ? pc4 : alu_y;

    always @(posedge clk)
        if (rst) pc <= 32'd0;
        else     pc <= next_pc;

    assign pc_out = pc;
endmodule
