import { readdirSync } from 'fs';
import { describe, expect, it } from 'vitest';
import { Diagnostics } from '../src/common/diagnostics';
import { parse } from '../src/frontend/parser';
import { EXAMPLES_DIR, errorsOf, example } from './helpers/util';

/** Serialise an AST compactly: spans become "line:col", bigint becomes a string. */
function golden(src: string): string {
  const d = new Diagnostics();
  const { unit } = parse(src, d);
  expect(d.errors).toEqual([]);
  return JSON.stringify(
    unit,
    (k, v) => {
      if (typeof v === 'bigint') return v.toString();
      if (k === 'span' || k === 'nameSpan' || k === 'headSpan') return `${v.start.line}:${v.start.col}`;
      if (k === 'num') return `${v.size ?? ''}'${v.base}${v.value}${v.xmask ? ' x' + v.xmask : ''}`;
      return v;
    },
    1,
  );
}

describe('parser golden ASTs', () => {
  for (const f of readdirSync(EXAMPLES_DIR).filter((x) => x.endsWith('.v'))) {
    it(`parses ${f}`, () => {
      expect(golden(example(f))).toMatchSnapshot();
    });
  }

  it('uses Verilog operator precedence', () => {
    const d = new Diagnostics();
    const { unit } = parse('module m(input [3:0] a,b,c, output y); assign y = a + b << 1 == c & a | b && c || a; endmodule', d);
    const rhs = (unit.modules[0].items.find((i) => i.kind === 'assign') as { rhs: unknown }).rhs;
    const show = (e: any): string => (e.kind === 'binary' ? `(${show(e.left)} ${e.op} ${show(e.right)})` : e.kind === 'ident' ? e.name : '1');
    expect(show(rhs)).toBe('(((((((a + b) << 1) == c) & a) | b) && c) || a)');
  });

  it('parses ANSI and non-ANSI port styles to the same ports', () => {
    const d = new Diagnostics();
    const a = parse('module m(input wire [3:0] a, b, output reg y); endmodule', d).unit.modules[0];
    const b = parse('module m(a, b, y); input [3:0] a, b; output y; reg y; endmodule', d).unit.modules[0];
    expect(d.errors).toEqual([]);
    expect(a.ports.map((p) => p.name)).toEqual(['a', 'b', 'y']);
    expect(b.ports.map((p) => p.name)).toEqual(['a', 'b', 'y']);
    expect(a.ansi).toBe(true);
    expect(b.ansi).toBe(false);
  });

  it('parses concatenation, replication, part selects and indexed parts', () => {
    const d = new Diagnostics();
    parse("module m(input [7:0] a, output [15:0] y); assign y = {{4{a[7]}}, a[7:4], a[0 +: 4]}; endmodule", d);
    expect(d.errors).toEqual([]);
  });
});

describe('syntax errors', () => {
  it('reports the right line for a missing semicolon', () => {
    const errs = errorsOf('module m(input a, output y);\n  wire w\n  assign y = a;\nendmodule');
    expect(errs[0]).toMatch(/^3:3 expected ';'/);
  });

  it('reports one error per typo and keeps going', () => {
    const src = ['module m(input a, b, output y, z);', '  assign y = a +;', '  assign z = b;', '  assign q = ;', 'endmodule'].join('\n');
    const errs = errorsOf(src);
    expect(errs.length).toBe(2);
    expect(errs[0]).toMatch(/^2:/);
    expect(errs[1]).toMatch(/^4:/);
  });

  it('recovers inside always blocks', () => {
    const src = ['module m(input a, output reg y);', '  always @(*) begin', '    y = a +;', '  end', 'endmodule'].join('\n');
    const errs = errorsOf(src);
    expect(errs.length).toBe(1);
    expect(errs[0]).toMatch(/^3:/);
  });

  it('reports a missing endmodule', () => {
    expect(errorsOf('module m(input a, output y);\n assign y = a;')[0]).toMatch(/endmodule/);
  });

  const rejected: [string, RegExp][] = [
    ['module m; initial begin end endmodule', /testbench/],
    ['module m(output reg y); always #5 y = 1; endmodule', /sensitivity|delays/],
    ['module m(output y); assign #5 y = 1; endmodule', /delays/],
    ['module m(input a, output reg y); always @(*) $display("x"); endmodule', /system task/],
    ['module m(inout a); endmodule', /inout/],
    ['module m(input signed [3:0] a); endmodule', /signed/],
    ['module m; function f; endfunction endmodule', /function/],
    ['module m; task t; endtask endmodule', /task/],
    ['module m(input [3:0] a, output [3:0] y); assign y = a >>> 1; endmodule', /signed/],
    ['module m(input [3:0] a, output y); assign y = a === 1; endmodule', /case equality/],
    ['module m(input a, output reg y); always @(*) while (a) y = 1; endmodule', /while/],
  ];
  for (const [src, re] of rejected) {
    it(`rejects: ${src.slice(10, 60)}`, () => {
      const errs = errorsOf(src);
      expect(errs.length).toBeGreaterThan(0);
      expect(errs.join('\n')).toMatch(re);
    });
  }
});
