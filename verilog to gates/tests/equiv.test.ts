import { describe, expect, it } from 'vitest';
import { compileOrThrow } from '../src/compile';
import { toStructuralVerilog } from '../src/synth/export';
import { EquivOptions, HAVE_IVERILOG, HAVE_YOSYS, equivWithIcarus, formalEquivYosys } from './helpers/oracle';
import { example } from './helpers/util';

/** Every example plus its clock/reset, for the oracle harnesses. */
export const ORACLE_DESIGNS: [string, EquivOptions][] = [
  ['full_adder.v', {}],
  ['ripple4.v', {}],
  ['mux4.v', {}],
  ['seg7.v', {}],
  ['hazard.v', {}],
  ['alu8.v', { vectors: 2000 }],
  ['counter.v', { clock: 'clk', reset: { name: 'rst', activeHigh: true } }],
  ['traffic.v', { clock: 'clk', reset: { name: 'rst_n', activeHigh: false } }],
  ['adder8.v', { clock: 'clk' }],
  ['pipeline.v', { clock: 'clk' }],
];

describe.skipIf(!HAVE_IVERILOG)('equivalence with Icarus Verilog (simulation)', () => {
  for (const [f, opts] of ORACLE_DESIGNS) {
    for (const style of ['ripple', 'cla'] as const) {
      it(`${f} (${style})`, () => {
        const src = example(f);
        const nl = compileOrThrow(src, { adderStyle: style });
        const r = equivWithIcarus(src, nl, opts);
        expect(r.mismatches).toEqual([]);
        expect(r.compared).toBeGreaterThan(0);
      });
    }
  }
  it('decoder case style matches too', () => {
    for (const f of ['seg7.v', 'mux4.v', 'traffic.v', 'alu8.v']) {
      const src = example(f);
      const opts = ORACLE_DESIGNS.find((d) => d[0] === f)![1];
      expect(equivWithIcarus(src, compileOrThrow(src, { caseStyle: 'decoder' }), opts).mismatches).toEqual([]);
    }
  });
  it('detects a wrong netlist (harness sanity check)', () => {
    const nl = compileOrThrow('module m(input a, b, output y); assign y = a | b; endmodule');
    const r = equivWithIcarus('module m(input a, b, output y); assign y = a & b; endmodule', nl);
    expect(r.mismatches.length).toBeGreaterThan(0);
  });
});

describe.skipIf(!HAVE_YOSYS)('formal equivalence with Yosys equiv_*', () => {
  for (const [f] of ORACLE_DESIGNS) {
    it(f, () => {
      const src = example(f);
      const nl = compileOrThrow(src);
      const r = formalEquivYosys(src, nl.top, toStructuralVerilog(nl), nl.top + '_gates');
      expect(r.ok, r.log.slice(-2000)).toBe(true);
    });
  }
  it('fails for a non-equivalent netlist (harness sanity check)', () => {
    const nl = compileOrThrow('module m(input a, b, output y); assign y = a | b; endmodule');
    const r = formalEquivYosys('module m(input a, b, output y); assign y = a & b; endmodule', 'm', toStructuralVerilog(nl), 'm_gates');
    expect(r.ok).toBe(false);
  });
});
