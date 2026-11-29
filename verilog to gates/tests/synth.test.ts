import { describe, expect, it } from 'vitest';
import { compile, compileOrThrow } from '../src/compile';
import { ZeroDelaySim } from '../src/sim/zerodelay';
import { netlistStats } from '../src/synth/netlist';
import { toYosysJson } from '../src/synth/export';
import { errorsOf, example } from './helpers/util';

const stats = (src: string, opts = {}) => netlistStats(compileOrThrow(src, opts));

describe('lowering rules', () => {
  it('bitwise operators: one gate per bit', () => {
    expect(stats('module m(input [3:0] a, b, output [3:0] y); assign y = a & b; endmodule')).toEqual({ AND2: 4 });
    expect(stats('module m(input [3:0] a, b, output [3:0] y); assign y = a ^ b; endmodule')).toEqual({ XOR2: 4 });
    expect(stats('module m(input [3:0] a, output [3:0] y); assign y = ~a; endmodule')).toEqual({ NOT: 4 });
  });

  it('reductions are balanced trees (depth log2 of width)', () => {
    const nl = compileOrThrow('module m(input [7:0] a, output y); assign y = &a; endmodule');
    expect(netlistStats(nl)).toEqual({ AND2: 7 });
    // Depth: count AND levels from output back to inputs.
    const depth = (net: number): number => {
      const d = nl.nets[net].driver;
      if (d < 0) return 0;
      return 1 + Math.max(...nl.cells[d].inputs.map(depth));
    };
    expect(depth(nl.outputs[0].nets[0])).toBe(3);
  });

  it('ripple-carry adder is a chain of full adders', () => {
    expect(netlistStats(compileOrThrow(example('full_adder.v')))).toEqual({ XOR2: 2, AND2: 2, OR2: 1 });
    // 4-bit a+b with carry-out: half adder on bit 0, full adders above.
    const s = stats('module m(input [3:0] a, b, output [4:0] y); assign y = a + b; endmodule');
    expect(s).toEqual({ XOR2: 7, AND2: 7, OR2: 3 });
  });

  it('carry-lookahead uses more gates but fewer levels', () => {
    const src = 'module m(input [15:0] a, b, output [16:0] y); assign y = a + b; endmodule';
    const depthOf = (style: 'ripple' | 'cla') => {
      const nl = compileOrThrow(src, { adderStyle: style });
      const memo = new Map<number, number>();
      const depth = (net: number): number => {
        if (memo.has(net)) return memo.get(net)!;
        const d = nl.nets[net].driver;
        const r = d < 0 ? 0 : 1 + Math.max(0, ...nl.cells[d].inputs.map(depth));
        memo.set(net, r);
        return r;
      };
      return Math.max(...nl.outputs[0].nets.map(depth));
    };
    expect(depthOf('cla')).toBeLessThan(depthOf('ripple') / 2);
  });

  it('equality is XNOR per bit plus an AND tree', () => {
    expect(stats('module m(input [3:0] a, b, output y); assign y = a == b; endmodule')).toEqual({ XNOR2: 4, AND2: 3 });
  });

  it('?: becomes one MUX2 per bit', () => {
    expect(stats('module m(input [3:0] a, b, input s, output [3:0] y); assign y = s ? a : b; endmodule')).toEqual({ MUX2: 4 });
  });

  it('shifts by a constant are pure wiring', () => {
    expect(stats('module m(input [3:0] a, output [3:0] y); assign y = a << 2; endmodule')).toEqual({ CONST0: 1 });
  });

  it('always @(posedge clk) makes one DFF per assigned bit', () => {
    expect(stats('module m(input clk, input [3:0] d, output reg [3:0] q); always @(posedge clk) q <= d; endmodule')).toEqual({ DFF: 4 });
  });

  it('async reset maps to DFFR / DFFS by reset value', () => {
    const s = stats("module m(input clk, rst, input [1:0] d, output reg [1:0] q); always @(posedge clk or posedge rst) if (rst) q <= 2'b10; else q <= d; endmodule");
    expect(s).toEqual({ DFFR: 1, DFFS: 1 });
  });

  it('constant propagation and double-inversion removal', () => {
    expect(stats("module m(input a, output y, z); assign y = ~~a; assign z = a & 1'b1; endmodule")).toEqual({});
    expect(stats("module m(input a, output y); wire t; assign y = a | t; assign t = 1'b0; endmodule")).toEqual({});
  });

  it('removes gates that drive nothing', () => {
    expect(stats('module m(input a, b, output y); wire unused = a & b; assign y = a; endmodule')).toEqual({});
  });

  it('decoder case style produces AND-OR logic without MUX2', () => {
    const s = stats(example('seg7.v'), { caseStyle: 'decoder' });
    expect(s.MUX2 ?? 0).toBe(0);
  });

  it('keeps source spans and hierarchy paths on cells', () => {
    const nl = compileOrThrow(example('ripple4.v'));
    const fa1 = nl.cells.filter((c) => c.hierPath === 'fa1');
    expect(fa1.length).toBe(5);
    expect(fa1.every((c) => c.srcSpan && c.srcSpan.start.line >= 3 && c.srcSpan.start.line <= 4)).toBe(true);
    expect(nl.hierarchy.children.map((g) => g.instName)).toEqual(['fa0', 'fa1', 'fa2', 'fa3']);
    expect(nl.nets.find((n) => n.names.some((x) => x.sig === 'c1'))).toBeTruthy();
  });

  it('exports Yosys-style JSON', () => {
    const j = toYosysJson(compileOrThrow(example('full_adder.v'))) as any;
    const m = j.modules.full_adder;
    expect(Object.keys(m.ports)).toEqual(['a', 'b', 'cin', 'sum', 'cout']);
    expect(Object.values(m.cells).map((c: any) => c.type).sort()).toEqual(['$_AND_', '$_AND_', '$_OR_', '$_XOR_', '$_XOR_']);
  });
});

describe('synthesis errors', () => {
  it('rejects inferred latches with a helpful message', () => {
    const errs = errorsOf('module m(input a, b, output reg y);\n  always @(*)\n    if (a) y = b;\nendmodule');
    expect(errs[0]).toMatch(/^3:.*latch inferred: 'y' is not assigned on every path/);
  });

  it('rejects incomplete case without default', () => {
    const errs = errorsOf("module m(input [1:0] s, output reg y); always @(*) case (s) 2'd0: y = 1; 2'd1: y = 0; endcase endmodule");
    expect(errs[0]).toMatch(/latch/);
  });

  it('accepts a default assignment before the case', () => {
    expect(errorsOf("module m(input [1:0] s, output reg y); always @(*) begin y = 0; case (s) 2'd0: y = 1; endcase end endmodule")).toEqual([]);
  });

  it('rejects combinational loops', () => {
    expect(errorsOf('module m(input a, output y); wire t; assign t = y & a; assign y = ~t; endmodule')[0]).toMatch(/combinational loop/);
  });

  it('rejects mixing blocking and nonblocking on one reg', () => {
    expect(errorsOf('module m(input clk, a, output reg y); always @(posedge clk) begin y = a; y <= ~a; end endmodule')[0]).toMatch(/both blocking/);
  });
});

describe('zero-delay simulation', () => {
  it('starts flip-flops at X until reset', () => {
    const sim = new ZeroDelaySim(compileOrThrow(example('counter.v')));
    expect(sim.get('count')).toBeNull();
    sim.apply({ rst: 1, en: 0 });
    sim.tick();
    expect(sim.get('count')).toBe(0n);
  });

  it('runs the traffic light FSM through its states', () => {
    const sim = new ZeroDelaySim(compileOrThrow(example('traffic.v')));
    sim.apply({ rst_n: 0, car_waiting: 0 });
    expect(sim.get('main_light')).toBe(0b001n);
    sim.apply({ rst_n: 1, car_waiting: 1 });
    const seen: string[] = [];
    for (let i = 0; i < 16; i++) {
      sim.tick();
      seen.push(`${sim.get('main_light')}${sim.get('side_light')}`);
    }
    expect(new Set(seen)).toEqual(new Set(['14', '24', '41', '42']));
  });

  it('variable shift, multiply and indexed part-select (v2 lowering)', () => {
    const nl = compileOrThrow('module m(input [7:0] a, input [2:0] s, input [3:0] b, output [7:0] y, z, output [3:0] p); assign y = a << s; assign z = a * b; assign p = a[s +: 4]; endmodule');
    const sim = new ZeroDelaySim(nl);
    for (const [a, s, b] of [[0x5a, 3, 7], [0xff, 7, 15], [0x13, 0, 9], [0x80, 4, 2]]) {
      sim.apply({ a, s, b });
      expect(sim.get('y')).toBe(BigInt((a << s) & 0xff));
      expect(sim.get('z')).toBe(BigInt((a * b) & 0xff));
      expect(sim.get('p')).toBe(BigInt(((a | 0) >> s) & 0xf));
    }
  });

  it('compiles every example without errors', () => {
    for (const f of ['full_adder.v', 'ripple4.v', 'mux4.v', 'seg7.v', 'counter.v', 'traffic.v', 'hazard.v', 'alu8.v', 'adder8.v', 'pipeline.v']) {
      const r = compile(example(f));
      expect(r.ok, f + ' ' + r.diagnostics.map((d) => d.message).join(';')).toBe(true);
    }
  });
});
