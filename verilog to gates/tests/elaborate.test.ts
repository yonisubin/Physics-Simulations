import { describe, expect, it } from 'vitest';
import { Diagnostics } from '../src/common/diagnostics';
import { compile } from '../src/compile';
import { elaborate } from '../src/elab/elaborate';
import { parse } from '../src/frontend/parser';
import { errorsOf, example, warningsOf } from './helpers/util';

const elab = (src: string, top?: string) => {
  const d = new Diagnostics();
  const { unit } = parse(src, d);
  const design = elaborate(unit, d, { top });
  return { design, d };
};

describe('elaboration', () => {
  it('picks the module nobody instantiates as top', () => {
    const { design } = elab(example('ripple4.v'));
    expect(design!.top.name).toBe('ripple4');
    expect(design!.top.instances.map((i) => i.instName)).toEqual(['fa0', 'fa1', 'fa2', 'fa3']);
  });

  it('honours an explicit top', () => {
    expect(elab(example('ripple4.v'), 'full_adder').design!.top.name).toBe('full_adder');
  });

  it('resolves parameters, overrides and $clog2', () => {
    const src = `
      module c #(parameter N = 10, parameter W = $clog2(N)) (input [W-1:0] i, output [W-1:0] o);
        localparam TWICE = 2 * N;
        assign o = i;
      endmodule
      module top(input [3:0] a, output [3:0] b, output [5:0] c, output [5:0] d);
        c #(.N(16)) u0 (.i(a), .o(b));
        c #(40) u1 (.i({2'b0, a}), .o(c));
        assign d = 6'd0;
      endmodule`;
    const { design, d } = elab(src);
    expect(d.errors).toEqual([]);
    const u0 = design!.top.instances[0].module;
    const u1 = design!.top.instances[1].module;
    expect(u0.params.get('W')!.value).toBe(4n);
    expect(u1.params.get('W')!.value).toBe(6n);
    expect(u1.params.get('TWICE')!.value).toBe(80n);
    expect(u0.signals.get('i')!.width).toBe(4);
  });

  it('errors on undeclared identifiers (no implicit wires)', () => {
    expect(errorsOf('module m(input a, output y);\n  assign y = a & b;\nendmodule')[0]).toMatch(/^2:\d+ undeclared identifier 'b'/);
  });

  it('errors on multiple drivers', () => {
    const errs = errorsOf('module m(input a, b, output y);\n  assign y = a;\n  assign y = b;\nendmodule');
    expect(errs[0]).toMatch(/^3:.*multiple drivers for 'y'/);
  });

  it('errors on undriven outputs, bit-accurate', () => {
    expect(errorsOf('module m(input a, output [1:0] y);\n  assign y[0] = a;\nendmodule')[0]).toMatch(/bit 1 of 'y' is never driven/);
  });

  it('allows different bits of a vector to be driven separately', () => {
    expect(errorsOf('module m(input a, b, output [1:0] y); assign y[0] = a; assign y[1] = b; endmodule')).toEqual([]);
  });

  it('requires reg for always targets and wire for assign targets', () => {
    expect(errorsOf('module m(input a, output y); always @(*) y = a; endmodule')[0]).toMatch(/declare it as reg/);
    expect(errorsOf('module m(input a, output reg y); assign y = a; endmodule')[0]).toMatch(/only wires/);
  });

  it('warns on truncation and notes implicit extension', () => {
    const w = warningsOf('module m(input [7:0] a, output [3:0] y); assign y = a; endmodule');
    expect(w[0]).toMatch(/truncated/);
    const r = compile('module m(input [3:0] a, output [7:0] y); assign y = a; endmodule');
    expect(r.diagnostics.some((x) => x.severity === 'info' && /zero-extended/.test(x.message))).toBe(true);
  });

  it('does not warn for count + 1 style increments', () => {
    expect(warningsOf(example('counter.v'))).toEqual([]);
  });

  it('classifies always blocks', () => {
    const { design } = elab(example('traffic.v'));
    const kinds = design!.top.always.map((a) => [a.kind, a.clock?.signal, a.asyncReset?.signal, a.asyncReset?.activeHigh]);
    expect(kinds).toEqual([
      ['seq', 'clk', 'rst_n', false],
      ['comb', undefined, undefined, undefined],
      ['comb', undefined, undefined, undefined],
    ]);
  });

  it('checks async reset polarity', () => {
    const src = 'module m(input clk, rst, d, output reg q); always @(posedge clk or posedge rst) if (!rst) q <= 0; else q <= d; endmodule';
    expect(errorsOf(src)[0]).toMatch(/polarity/);
  });

  it('expands generate loops with labelled scopes', () => {
    const src = `
      module m(input [3:0] a, output [3:0] y);
        genvar i;
        generate for (i = 0; i < 4; i = i + 1) begin : g
          wire t;
          assign t = ~a[i];
          assign y[i] = t;
        end endgenerate
      endmodule`;
    const { design, d } = elab(src);
    expect(d.errors).toEqual([]);
    expect([...design!.top.signals.keys()]).toContain('g[3].t');
  });

  it('rejects unsized constants in concatenations', () => {
    expect(errorsOf('module m(input [3:0] a, output [7:0] y); assign y = {3, a}; endmodule')[0]).toMatch(/unsized constant '3'/);
  });

  it('reports unknown modules and ports', () => {
    expect(errorsOf('module m(input a); foo u(.x(a)); endmodule')[0]).toMatch(/unknown module 'foo'/);
    expect(errorsOf('module s(input a); endmodule module m(input a); s u(.b(a)); endmodule')[0]).toMatch(/no port 'b'/);
  });
});
