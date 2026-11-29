import { describe, expect, it } from 'vitest';
import { compileOrThrow } from '../src/compile';
import { EventSim } from '../src/sim/event';
import { analyzeInputChange, detectHazards } from '../src/sim/glitch';
import { analyzeTiming } from '../src/timing/sta';
import { defaultDelays } from '../src/synth/gates';
import { example } from './helpers/util';

/** N-bit ripple-carry adder built from full adders (generate loop). */
const rippleN = (n: number) => `
module full_adder (input a, input b, input cin, output sum, output cout);
  assign sum = a ^ b ^ cin;
  assign cout = (a & b) | (cin & (a ^ b));
endmodule
module rca #(parameter N = ${n}) (input [N-1:0] a, b, input cin, output [N-1:0] sum, output cout);
  wire [N:0] c;
  assign c[0] = cin;
  genvar i;
  generate for (i = 0; i < N; i = i + 1) begin : bit
    full_adder fa (.a(a[i]), .b(b[i]), .cin(c[i]), .sum(sum[i]), .cout(c[i+1]));
  end endgenerate
  assign cout = c[N];
endmodule`;

const addN = (n: number) => `module add(input [${n - 1}:0] a, b, output [${n}:0] y); assign y = a + b; endmodule`;

describe('static timing analysis', () => {
  // Hand-calculated with the default library: XOR 45, AND 30, OR 30.
  // Full adder: cout = (a&b) | (cin & (a^b)) -> 45 (XOR) + 30 (AND) + 30 (OR) = 105 ps.
  // Each further bit adds the carry path AND + OR = 60 ps: 105 + 60 (N - 1).
  for (const [n, expected] of [[1, 105], [4, 285], [8, 525]] as const) {
    it(`${n}-bit ripple-carry adder critical path = ${expected} ps`, () => {
      const nl = compileOrThrow(rippleN(n));
      const r = analyzeTiming(nl);
      expect(r.maxDelay).toBe(expected);
      expect(r.critical!.end).toBe('cout');
      expect(r.fmaxMHz).toBeNull();
    });
  }

  it('matches the hand-calculated value for the full adder example', () => {
    expect(analyzeTiming(compileOrThrow(example('full_adder.v'))).maxDelay).toBe(105);
    expect(analyzeTiming(compileOrThrow(example('ripple4.v'))).maxDelay).toBe(285);
  });

  it('ripple delay grows linearly with width', () => {
    const d = [4, 8, 16, 32].map((n) => analyzeTiming(compileOrThrow(addN(n), { adderStyle: 'ripple' })).maxDelay);
    const steps = [d[1] - d[0], (d[2] - d[1]) / 2, (d[3] - d[2]) / 4];
    expect(steps[0]).toBeCloseTo(steps[1], 5);
    expect(steps[1]).toBeCloseTo(steps[2], 5);
  });

  it('carry-lookahead delay grows roughly logarithmically', () => {
    const d = [4, 8, 16, 32].map((n) => analyzeTiming(compileOrThrow(addN(n), { adderStyle: 'cla' })).maxDelay);
    // Each doubling adds about one prefix level (AND + OR), not a doubling of the delay.
    for (let i = 1; i < d.length; i++) expect(d[i] - d[i - 1]).toBeLessThanOrEqual(70);
    const ripple32 = analyzeTiming(compileOrThrow(addN(32), { adderStyle: 'ripple' })).maxDelay;
    expect(d[3]).toBeLessThan(ripple32 / 4);
  });

  it('computes fmax = 1 / (clk->q + logic + setup) for registered designs', () => {
    const nl = compileOrThrow(example('adder8.v'));
    const r = analyzeTiming(nl);
    const lib = defaultDelays();
    // 8-bit a+b with carry out from registers: 45 + 60*7 = 465 ps of logic.
    expect(r.breakdown).toEqual({ clkToQ: lib.dff.clkToQ, logic: 465, setup: lib.dff.setup });
    expect(r.period).toBe(50 + 465 + 30);
    expect(r.fmaxMHz).toBeCloseTo(1e6 / 545, 6);
    expect(r.critical!.startKind).toBe('register');
    expect(r.critical!.endKind).toBe('register');
    expect(r.critical!.slack).toBe(0);
  });

  it('switching to carry-lookahead raises fmax', () => {
    const src = example('adder8.v');
    const ripple = analyzeTiming(compileOrThrow(src, { adderStyle: 'ripple' })).fmaxMHz!;
    const cla = analyzeTiming(compileOrThrow(src, { adderStyle: 'cla' })).fmaxMHz!;
    expect(cla).toBeGreaterThan(ripple * 1.3);
  });

  it('editing one gate delay moves the critical path', () => {
    const nl = compileOrThrow(example('full_adder.v'));
    const base = analyzeTiming(nl);
    expect(base.critical!.end).toBe('cout');
    // Make the sum XOR very slow: sum becomes critical.
    const sumXor = nl.nets[nl.outputs.find((p) => p.name === 'sum')!.nets[0]].driver;
    const r = analyzeTiming(nl, defaultDelays(), new Map([[sumXor, 500]]));
    expect(r.critical!.end).toBe('sum');
    expect(r.maxDelay).toBe(45 + 500);
  });

  it('a pipeline register raises fmax and adds a cycle of latency', () => {
    const flat = analyzeTiming(compileOrThrow(example('pipeline.v')));
    const piped = analyzeTiming(compileOrThrow(example('pipeline.v').replace('PIPELINE = 0', 'PIPELINE = 1')));
    expect(piped.fmaxMHz!).toBeGreaterThan(flat.fmaxMHz!);
  });

  it('reports hold slack on the shortest register-to-register paths', () => {
    const r = analyzeTiming(compileOrThrow(example('counter.v')));
    expect(r.hold.length).toBe(4);
    expect(r.holdViolations).toBe(0);
    // A direct Q->D connection: clk->q (50) minus hold (10) = 40 ps of slack.
    const shift = analyzeTiming(compileOrThrow('module s(input clk, d, output reg q1, q2); always @(posedge clk) begin q1 <= d; q2 <= q1; end endmodule'));
    expect(shift.hold[0].slack).toBe(40);
    const lib = defaultDelays();
    lib.dff.hold = 80;
    expect(analyzeTiming(compileOrThrow('module s(input clk, d, output reg q1, q2); always @(posedge clk) begin q1 <= d; q2 <= q1; end endmodule'), lib).holdViolations).toBe(1);
  });

  it('adds a fan-out wire-delay estimate when enabled', () => {
    const nl = compileOrThrow('module m(input a, b, c, d, output w, x, y, z); wire t = a & b; assign w = t & c; assign x = t | d; assign y = t ^ c; assign z = ~t; endmodule');
    const lib = defaultDelays();
    const base = analyzeTiming(nl, lib).maxDelay;
    lib.wirePerFanout = 5;
    expect(analyzeTiming(nl, lib).maxDelay).toBe(base + 15);
  });
});

describe('event-driven simulation', () => {
  it('settles to the same values as the zero-delay simulator', () => {
    const nl = compileOrThrow(example('alu8.v'));
    const sim = new EventSim(nl);
    sim.settle();
    for (const [a, b, op] of [[200, 100, 0], [5, 9, 1], [0xf0, 0x3c, 2], [7, 7, 5], [0x81, 0, 6]]) {
      sim.setInput('a', a);
      sim.setInput('b', b);
      sim.setInput('op', op);
      sim.settle();
      const exp = [(a + b) & 255, (a - b) & 255, a & b, a | b, a ^ b, a < b ? 1 : 0, (a << 1) & 255, a >> 1][op];
      expect(Number(sim.get('y'))).toBe(exp);
    }
  });

  it('propagates through a ripple adder gate by gate in time', () => {
    const nl = compileOrThrow(example('ripple4.v'));
    const sim = new EventSim(nl);
    sim.settle();
    const t0 = sim.now;
    sim.setInput('a', 0b1111);
    sim.setInput('b', 0b0001);
    const done = sim.settle();
    expect(sim.get('sum')).toBe(0n);
    expect(sim.get('cout')).toBe(1n);
    // The carry ripples through all four stages: the internal carries rise one after another,
    // cout last, and nothing takes longer than the static critical path.
    const carry = ['c1', 'c2', 'c3'].map((nm) => nl.nets.find((n) => n.names.some((x) => x.sig === nm))!.id);
    const rise = [...carry, nl.outputs.find((p) => p.name === 'cout')!.nets[0]].map((n) => sim.transitionsOf(n, t0).at(-1)!.time);
    for (let i = 1; i < rise.length; i++) expect(rise[i] - rise[i - 1]).toBe(60);
    expect(done).toBe(rise[3]);
    expect(done - t0).toBeLessThanOrEqual(285);
  });

  it('inertial delay swallows pulses shorter than the gate delay; transport passes them', () => {
    const nl = compileOrThrow('module m(input a, output y); assign y = ~a; endmodule');
    for (const model of ['inertial', 'transport'] as const) {
      const sim = new EventSim(nl, { model });
      sim.settle();
      const t0 = sim.now;
      sim.setInput('a', 1, t0 + 100);
      sim.setInput('a', 0, t0 + 105); // 5 ps pulse, NOT delay is 15 ps
      sim.settle();
      const changes = sim.transitionsOf(nl.outputs[0].nets[0], t0 + 1);
      expect(changes.length).toBe(model === 'inertial' ? 0 : 2);
    }
  });

  it('flip-flops start at X until reset, then update clk->q after the edge', () => {
    const nl = compileOrThrow(example('counter.v'));
    const sim = new EventSim(nl);
    sim.settle();
    expect(sim.get('count')).toBeNull();
    sim.setInput('rst', 1);
    sim.setInput('en', 1);
    sim.clockCycle('clk', 1000);
    sim.settle();
    expect(sim.get('count')).toBe(0n);
    sim.setInput('rst', 0);
    for (let i = 1; i <= 5; i++) {
      sim.clockCycle('clk', 1000);
      expect(sim.get('count')).toBe(BigInt(i));
    }
  });

  it('flags setup violations when data changes too close to the clock edge', () => {
    const nl = compileOrThrow('module m(input clk, d, output reg q); always @(posedge clk) q <= d; endmodule');
    const sim = new EventSim(nl);
    sim.settle();
    const t = sim.now + 1000;
    sim.setInput('d', 1, t - 10); // 10 ps before the edge; setup is 30
    sim.setInput('clk', 1, t);
    sim.settle();
    expect(sim.violations.map((v) => v.kind)).toContain('setup');
    sim.setInput('clk', 0, sim.now + 500);
    sim.settle();
    const t2 = sim.now + 1000;
    sim.setInput('clk', 1, t2);
    sim.setInput('d', 0, t2 + 5); // 5 ps after the edge; hold is 10
    sim.settle();
    expect(sim.violations.map((v) => v.kind)).toContain('hold');
  });
});

describe('glitch detection', () => {
  it('flags the classic static-1 hazard and suggests the consensus term', () => {
    const nl = compileOrThrow(example('hazard.v'));
    const sim = new EventSim(nl, { model: 'transport' });
    sim.setInput('a', 1);
    sim.setInput('b', 1);
    sim.setInput('c', 1);
    sim.settle();
    const t0 = sim.now + 100;
    sim.setInput('a', 0, t0);
    sim.settle();
    const hz = detectHazards(sim, t0);
    expect(hz.length).toBe(1);
    const h = hz[0];
    expect(h.name).toBe('y');
    expect(h.kind).toBe('static-1');
    // y dips for the inverter delay: the ~a path is 15 ps slower.
    expect(h.width).toBe(15);
    expect(h.paths.length).toBe(2);
    expect(h.paths[1].delay - h.paths[0].delay).toBe(15);
    expect(h.paths.every((p) => p.nets[0].name === 'a')).toBe(true);
    expect(h.suggestion).toContain('(b & c)');
  });

  it('adding the consensus term clears the hazard', () => {
    const fixed = example('hazard.v').replace('assign y = (a & b) | (~a & c);\n', '').replace('// assign y = (a & b) | (~a & c) | (b & c);', 'assign y = (a & b) | (~a & c) | (b & c);');
    const nl = compileOrThrow(fixed);
    const sim = new EventSim(nl, { model: 'transport' });
    sim.setInput('a', 1);
    sim.setInput('b', 1);
    sim.setInput('c', 1);
    sim.settle();
    const t0 = sim.now + 100;
    sim.setInput('a', 0, t0);
    sim.settle();
    expect(detectHazards(sim, t0)).toEqual([]);
  });

  it('reports the hazard for an input change even when inertial delay filters the pulse', () => {
    const nl = compileOrThrow(example('hazard.v'));
    const sim = new EventSim(nl); // inertial
    sim.setInput('a', 1);
    sim.setInput('b', 1);
    sim.setInput('c', 1);
    sim.settle();
    const hz = analyzeInputChange(sim, { a: 0 });
    expect(hz.length).toBe(1);
    expect(hz[0].kind).toBe('static-1');
    expect(hz[0].filtered).toBe(true);
    expect(hz[0].suggestion).toContain('(b & c)');
    const t0 = sim.now;
    sim.setInput('a', 0);
    sim.settle();
    // The 15 ps dip is shorter than the OR gate's 30 ps inertial delay.
    expect(sim.transitionsOf(nl.outputs[0].nets[0], t0 + 1).length).toBe(0);
  });

  it('transport delay shows the glitch, and the glitch is visible as two transitions on y', () => {
    const nl = compileOrThrow(example('hazard.v'));
    const sim = new EventSim(nl, { model: 'transport' });
    sim.setInput('a', 1);
    sim.setInput('b', 1);
    sim.setInput('c', 1);
    sim.settle();
    const t0 = sim.now + 100;
    sim.setInput('a', 0, t0);
    sim.settle();
    const y = nl.outputs[0].nets[0];
    expect(sim.transitionsOf(y, t0).map((t) => t.value)).toEqual([0, 1]);
  });
});
