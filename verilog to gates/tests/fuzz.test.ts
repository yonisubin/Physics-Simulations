import { describe, expect, it } from 'vitest';
import { compileOrThrow } from '../src/compile';
import { HAVE_IVERILOG, equivWithIcarus, rng } from './helpers/oracle';

/** Random expression generator over the supported operator subset. */
function genExpr(r: () => number, depth: number, inConcat = false): string {
  const leaves = ['a', 'b', 'c', 'd', 'a[3:0]', 'b[7:4]', 'c[1]', "4'd9", "8'hA5", '3', 'a[c[1:0]]', 'b[c[1:0] +: 3]'];
  if (depth <= 0 || r() < 0.2) {
    const leaf = leaves[Math.floor(r() * leaves.length)];
    // Icarus rejects anything of indefinite width inside a concatenation.
    return inConcat && leaf === '3' ? "2'd3" : leaf;
  }
  const bin = ['&', '|', '^', '~^', '+', '-', '==', '!=', '<', '>', '<=', '>=', '&&', '||', '<<', '>>', '*'];
  const un = ['~', '!', '&', '|', '^', '~&', '~|', '-'];
  const k = r();
  const sub = () => genExpr(r, depth - 1, inConcat);
  if (k < 0.5) {
    const op = bin[Math.floor(r() * bin.length)];
    if (op === '<<' || op === '>>') return `(${sub()} ${op} ${r() < 0.5 ? Math.floor(r() * 5) : 'c[2:0]'})`;
    return `(${sub()} ${op} ${sub()})`;
  }
  if (k < 0.7) return `(${un[Math.floor(r() * un.length)]}${sub()})`;
  if (k < 0.85) return `(${sub()} ? ${sub()} : ${sub()})`;
  // Bare unsized literals are illegal inside a concatenation.
  const sized = () => genExpr(r, depth - 1, true);
  if (k < 0.95) return `{${sized()}, ${sized()}}`;
  return `{2{${sized()}}}`;
}

describe.skipIf(!HAVE_IVERILOG)('fuzzing: random expressions vs Icarus', () => {
  for (let seed = 1; seed <= 12; seed++) {
    it(`seed ${seed}`, () => {
      const r = rng(seed * 7919);
      const outs: string[] = [];
      const assigns: string[] = [];
      for (let k = 0; k < 8; k++) {
        const w = [1, 4, 8, 12][Math.floor(r() * 4)];
        outs.push(`output [${w - 1}:0] y${k}`);
        assigns.push(`  assign y${k} = ${genExpr(r, 4)};`);
      }
      const src = `module fuzz(input [7:0] a, input [7:0] b, input [3:0] c, input d, ${outs.join(', ')});\n${assigns.join('\n')}\nendmodule\n`;
      for (const style of ['ripple', 'cla'] as const) {
        const nl = compileOrThrow(src, { adderStyle: style });
        const res = equivWithIcarus(src, nl, { vectors: 200, seed });
        expect(res.mismatches, src).toEqual([]);
      }
    });
  }
});
