// Traffic-light controller: a Moore FSM with a small timer and asynchronous reset.
module traffic (
    input            clk,
    input            rst_n,
    input            car_waiting,
    output reg [2:0] main_light,   // {red, yellow, green}
    output reg [2:0] side_light
);
    localparam MAIN_GO = 2'd0, MAIN_SLOW = 2'd1, SIDE_GO = 2'd2, SIDE_SLOW = 2'd3;

    reg [1:0] state;
    reg [1:0] next_state;
    reg [2:0] timer;

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            state <= MAIN_GO;
            timer <= 3'd0;
        end else begin
            state <= next_state;
            timer <= (next_state != state) ? 3'd0 : timer + 3'd1;
        end
    end

    always @(*) begin
        next_state = state;
        case (state)
            MAIN_GO:   if (car_waiting && timer >= 3'd3) next_state = MAIN_SLOW;
            MAIN_SLOW: if (timer == 3'd1)                next_state = SIDE_GO;
            SIDE_GO:   if (timer == 3'd3)                next_state = SIDE_SLOW;
            SIDE_SLOW: if (timer == 3'd1)                next_state = MAIN_GO;
        endcase
    end

    always @(*) begin
        case (state)
            MAIN_GO:   begin main_light = 3'b001; side_light = 3'b100; end
            MAIN_SLOW: begin main_light = 3'b010; side_light = 3'b100; end
            SIDE_GO:   begin main_light = 3'b100; side_light = 3'b001; end
            default:   begin main_light = 3'b100; side_light = 3'b010; end
        endcase
    end
endmodule
