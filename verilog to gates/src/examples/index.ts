import adder8 from './adder8.v?raw';
import alu8 from './alu8.v?raw';
import counter from './counter.v?raw';
import fullAdder from './full_adder.v?raw';
import hazard from './hazard.v?raw';
import mux4 from './mux4.v?raw';
import pipeline from './pipeline.v?raw';
import ripple4 from './ripple4.v?raw';
import rv32i from './rv32i.v?raw';
import seg7 from './seg7.v?raw';
import traffic from './traffic.v?raw';

export interface Example {
  id: string;
  title: string;
  blurb: string;
  source: string;
}

export const EXAMPLES: Example[] = [
  { id: 'full_adder', title: 'Full adder', blurb: 'One-bit adder: two XORs, two ANDs, one OR.', source: fullAdder },
  { id: 'ripple4', title: '4-bit ripple adder', blurb: 'Four full-adder instances; watch the carry ripple.', source: ripple4 },
  { id: 'mux4', title: 'Multiplexer', blurb: 'A 4:1 mux written as case, ?: and if/else.', source: mux4 },
  { id: 'seg7', title: '7-segment decoder', blurb: 'Hex digit to segments with a case statement.', source: seg7 },
  { id: 'counter', title: 'Counter', blurb: 'Synchronous reset and enable; flip-flops start at X.', source: counter },
  { id: 'traffic', title: 'Traffic-light FSM', blurb: 'Moore machine with a timer and async reset.', source: traffic },
  { id: 'hazard', title: 'Hazard demo', blurb: 'y = (a & b) | (~a & c): toggle a with b = c = 1.', source: hazard },
  { id: 'alu8', title: 'Small ALU', blurb: '8-bit add, subtract, logic, compare and shift.', source: alu8 },
  { id: 'adder8', title: 'Ripple vs lookahead', blurb: 'Registered 8-bit adder: switch the adder style in Settings.', source: adder8 },
  { id: 'rv32i', title: 'RV32I CPU', blurb: 'Single-cycle RISC-V core: reset, step the clock, read registers via dbg_sel.', source: rv32i },
  { id: 'pipeline', title: 'Pipeline register', blurb: 'Set PIPELINE = 1: fmax rises, latency +1 cycle.', source: pipeline },
];
