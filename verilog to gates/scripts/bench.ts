// Performance check against the spec targets:
//   layout < 200 ms for ~1,000 gates and < 2 s for ~10,000 gates (desktop browser)
//   simulator >= 1 million gate evaluations per second
import { readFileSync } from 'fs';
import { join } from 'path';
import { compileOrThrow } from '../src/compile';
import { defaultViewOptions } from '../src/layout/graph';
import { layoutNetlist } from '../src/layout/layout';
import { EventSim } from '../src/sim/event';
import { ZeroDelaySim } from '../src/sim/zerodelay';
import { analyzeTiming } from '../src/timing/sta';

const time = <T>(f: () => T): [T, number] => {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
};

const designs: [string, string][] = [
  ['alu32 (case of 8 ops)', `module big(input [31:0] a, b, input [2:0] op, input [4:0] s, output reg [31:0] y); always @(*) case (op) 0: y = a + b; 1: y = a - b; 2: y = a & b; 3: y = a | b; 4: y = a ^ b; 5: y = a << s; 6: y = a >> s; default: y = {31'd0, a < b}; endcase endmodule`],
  ['mul16', `module big(input [15:0] a, b, c, output [15:0] y, z); assign y = a * b; assign z = a + c; endmodule`],
  ['mul32', `module big(input [31:0] a, b, c, output [31:0] y, z); assign y = a * b; assign z = a + c; endmodule`],
  ['3 x mul32', `module big(input [31:0] a, b, c, output [31:0] y, z); assign y = a * b; assign z = (a * c) ^ (b * c); endmodule`],
];
console.log('Layout (flat view, warm):');
for (const [name, src] of designs) {
  const nl = compileOrThrow(src);
  layoutNetlist(nl, defaultViewOptions());
  const [l, ms] = time(() => layoutNetlist(nl, defaultViewOptions()));
  const gates = nl.cells.length;
  const target = gates <= 1500 ? 200 * (gates / 1000) : 2000 * (gates / 10000);
  console.log(`  ${name.padEnd(24)} ${String(gates).padStart(6)} gates  ${ms.toFixed(0).padStart(6)} ms  (target ~${target.toFixed(0)} ms, ${l.metrics.dummies} dummy nodes)`);
}

console.log('Simulation (RV32I example):');
const cpu = compileOrThrow(readFileSync(join(__dirname, '../src/examples/rv32i.v'), 'utf8'));
const zd = new ZeroDelaySim(cpu);
const [, zms] = time(() => {
  zd.apply({ rst: 1 });
  zd.tick();
  zd.apply({ rst: 0 });
  for (let i = 0; i < 2000; i++) zd.tick();
});
console.log(`  zero-delay:   ${((zd.evaluations / zms) * 1000 / 1e6).toFixed(2)} M gate evaluations/s, ${((4000 / zms) * 1000 / 1e3).toFixed(1)} k clock edges/s`);
const ev = new EventSim(cpu, { historyLimit: 50000 });
const period = Math.ceil(analyzeTiming(cpu).period * 1.1);
const [, ems] = time(() => {
  ev.setInput('rst', 1);
  ev.clockCycle('clk', period);
  ev.setInput('rst', 0);
  for (let i = 0; i < 500; i++) ev.clockCycle('clk', period);
});
console.log(`  event-driven: ${((ev.evaluations / ems) * 1000 / 1e6).toFixed(2)} M gate evaluations/s, ${((500 / ems) * 1000).toFixed(0)} simulated clock cycles/s (target 1 M evals/s)`);
