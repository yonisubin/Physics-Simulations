// Classic static-1 hazard. With b = c = 1, toggling a from 1 to 0 makes y dip to 0
// briefly: the ~a path goes through an extra inverter, so for a moment neither
// AND term is 1. Uncomment the consensus term (b & c) to remove the glitch.
module hazard (
    input  a,
    input  b,
    input  c,
    output y
);
    assign y = (a & b) | (~a & c);
    // assign y = (a & b) | (~a & c) | (b & c);
endmodule
