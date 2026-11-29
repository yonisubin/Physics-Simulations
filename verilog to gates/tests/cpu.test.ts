import { describe, expect, it } from 'vitest';
import { compileOrThrow } from '../src/compile';
import { defaultCollapsed, defaultViewOptions } from '../src/layout/graph';
import { layoutNetlist } from '../src/layout/layout';
import { EventSim } from '../src/sim/event';
import { ZeroDelaySim } from '../src/sim/zerodelay';
import { toStructuralVerilog } from '../src/synth/export';
import { analyzeTiming } from '../src/timing/sta';
import { HAVE_IVERILOG, HAVE_YOSYS, equivWithIcarus, formalEquivYosys } from './helpers/oracle';
import { example } from './helpers/util';

const src = example('rv32i.v');
const nl = compileOrThrow(src);

/** Expected architectural state after the ROM program halts. */
const EXPECTED: Record<number, number> = {
  1: 55, 2: 11, 3: 11, 4: 55, 5: 0x12345000, 6: 0x01234500, 7: 0xffffffc9, 8: 0xfffffff2, 9: 1, 10: 0x38,
};

describe('RV32I core (M6)', () => {
  it('synthesises into gates, register-file and data-memory blocks', () => {
    const rams = nl.cells.filter((c) => c.type === 'RAM');
    expect(rams.map((r) => r.ram!.name).sort()).toEqual(['dmem', 'rf.regs']);
    expect(rams.find((r) => r.ram!.name === 'rf.regs')!.ram!.readPorts).toBe(3);
    expect(nl.cells.length).toBeGreaterThan(1500);
  });

  it('runs the program (zero-delay simulation)', () => {
    const sim = new ZeroDelaySim(nl);
    sim.apply({ rst: 1 });
    sim.tick();
    sim.apply({ rst: 0 });
    for (let i = 0; i < 60; i++) sim.tick();
    expect(sim.get('pc_out')).toBe(0x3cn);
    for (const [x, v] of Object.entries(EXPECTED)) {
      sim.apply({ dbg_sel: Number(x) });
      expect(sim.get('dbg_val'), `x${x}`).toBe(BigInt(v));
    }
    sim.apply({ dbg_sel: 11 });
    expect(sim.get('dbg_val')).toBeNull(); // never written: still X
  });

  it('runs the program with gate delays at a clock below fmax', () => {
    const sta = analyzeTiming(nl);
    const sim = new EventSim(nl);
    const period = Math.ceil(sta.period * 1.1);
    sim.setInput('rst', 1);
    sim.clockCycle('clk', period);
    sim.setInput('rst', 0);
    for (let i = 0; i < 60; i++) sim.clockCycle('clk', period);
    sim.setInput('dbg_sel', 4);
    sim.settle();
    expect(sim.get('dbg_val')).toBe(55n);
    expect(sim.violations.filter((v) => v.kind === 'setup')).toEqual([]);
  });

  it('reports its critical path and maximum frequency', () => {
    const r = analyzeTiming(nl);
    expect(r.fmaxMHz).toBeGreaterThan(50);
    expect(r.critical!.startKind).toBe('register');
    expect(r.critical!.endKind).toBe('register');
    expect(r.critical!.start).toMatch(/^pc(_out)?\[/);
    expect(r.period).toBe(r.breakdown!.clkToQ + r.breakdown!.logic + r.breakdown!.setup);
    const cla = analyzeTiming(compileOrThrow(src, { adderStyle: 'cla' }));
    expect(cla.fmaxMHz!).toBeGreaterThan(r.fmaxMHz!);
  });

  it('lays out collapsed by module', () => {
    const v = defaultViewOptions();
    v.collapsed = defaultCollapsed(nl);
    const l = layoutNetlist(nl, v);
    expect(l.nodes.filter((n) => n.kind === 'box').map((n) => n.label).sort()).toEqual(['alu: rv32i_alu', 'rf: rv32i_regfile']);
  });

  it.skipIf(!HAVE_IVERILOG)('matches Icarus Verilog cycle for cycle', () => {
    const r = equivWithIcarus(src, nl, { clock: 'clk', reset: { name: 'rst', activeHigh: true }, vectors: 300 });
    expect(r.mismatches).toEqual([]);
    expect(r.compared).toBeGreaterThan(5000);
  });

  it.skipIf(!HAVE_YOSYS)('is formally equivalent to the source (Yosys)', () => {
    const r = formalEquivYosys(src, nl.top, toStructuralVerilog(nl), nl.top + '_gates');
    expect(r.ok, r.log.slice(-1500)).toBe(true);
  }, 300000);
});
