import { describe, expect, it } from 'vitest';
import { compileOrThrow } from '../src/compile';
import { LNode, ViewOptions, buildViewGraph, defaultViewOptions, setSimplified } from '../src/layout/graph';
import { layoutNetlist } from '../src/layout/layout';
import { netlistStats } from '../src/synth/netlist';
import { layoutCases } from './helpers/layoutcases';
import { example } from './helpers/util';

const simple = (patch: Partial<ViewOptions> = {}): ViewOptions => {
  const v = defaultViewOptions();
  setSimplified(v, true);
  return { ...v, ...patch };
};
const macros = (nodes: LNode[]) => nodes.filter((n) => n.kind === 'macro');

describe('simplified schematic view', () => {
  it('draws an adder as one block with bus operands', () => {
    const nl = compileOrThrow('module m(input [7:0] a, b, output [8:0] y); assign y = a + b; endmodule');
    const g = buildViewGraph(nl, simple());
    const m = macros(g.nodes);
    expect(m.length).toBe(1);
    expect(m[0].label).toBe('+');
    expect(m[0].type).toBeUndefined();
    expect(m[0].inPins.map((p) => [p.name, p.nets.length])).toEqual([['A', 8], ['B', 8]]);
    expect(m[0].outPins[0].nets.length).toBe(9);
    expect(g.nodes.filter((n) => n.kind === 'cell').length).toBe(0);
    // Every gate of the adder maps to the block (so linking and critical-path highlights work).
    for (const c of nl.cells) if (c.type !== 'CONST0' && c.type !== 'CONST1') expect(g.cellNode.get(c.id)).toBe(m[0].id);
  });

  it('draws multi-bit registers as one block per register', () => {
    const nl = compileOrThrow(example('adder8.v'));
    const g = buildViewGraph(nl, simple());
    const regs = macros(g.nodes).filter((n) => n.label === 'REG');
    expect(regs.map((r) => r.macro!.caption).sort()).toEqual(['a_q[7:0]', 'b_q[7:0]', 'sum_q[8:0]']);
    expect(regs.every((r) => r.inPins.map((p) => p.name).join() === 'D,C')).toBe(true);
    expect(g.nodes.filter((n) => n.kind !== 'dummy').length).toBeLessThan(15);
  });

  it('merges a reduction tree into one wide gate, up to the fan-in limit', () => {
    const nl = compileOrThrow('module m(input [7:0] a, output y); assign y = &a; endmodule');
    const g = buildViewGraph(nl, simple());
    expect(macros(g.nodes).map((n) => n.label)).toEqual(['AND8']);
    const wide = compileOrThrow('module m(input [11:0] a, output y); assign y = |a; endmodule');
    const g2 = buildViewGraph(wide, simple({ maxFanIn: 8 }));
    const m = macros(g2.nodes);
    expect(m.every((n) => n.inPins.length <= 8)).toBe(true);
    expect(m.some((n) => n.label === 'OR8')).toBe(true);
    // Raising the limit gives a single 12-input gate.
    expect(macros(buildViewGraph(wide, simple({ maxFanIn: 16 })).nodes).map((n) => n.label)).toEqual(['OR12']);
  });

  it('merges chained expressions such as a & b & c & d', () => {
    const nl = compileOrThrow('module m(input a, b, c, d, e, output y, z); assign y = a & b & c & d; assign z = (a ^ b) ^ (c ^ e); endmodule');
    const labels = macros(buildViewGraph(nl, simple()).nodes).map((n) => n.label).sort();
    expect(labels).toEqual(['AND4', 'XOR4']);
  });

  it('does not merge a gate whose output is also used elsewhere', () => {
    const nl = compileOrThrow('module m(input a, b, c, output y, t); assign t = a & b; assign y = t & c; endmodule');
    expect(macros(buildViewGraph(nl, simple()).nodes)).toEqual([]);
  });

  it('draws bus-wide logic and if/case muxes as one gate per bus', () => {
    const nl = compileOrThrow('module m(input [7:0] a, b, input s, output [7:0] y, z); assign y = a & b; assign z = s ? a : b; endmodule');
    const m = macros(buildViewGraph(nl, simple()).nodes);
    expect(m.map((n) => [n.type, n.macro!.caption]).sort()).toEqual([['AND2', '×8'], ['MUX2', '×8']]);
    const alu = compileOrThrow(example('alu8.v'));
    const full = layoutNetlist(alu);
    const simp = layoutNetlist(alu, simple());
    expect(simp.metrics.nodes).toBeLessThan(full.metrics.nodes / 3);
    expect(simp.metrics.crossings).toBeLessThan(full.metrics.crossings / 3);
  });

  it('each option can be used on its own', () => {
    const nl = compileOrThrow(example('traffic.v'));
    const only = (k: keyof ViewOptions) => macros(buildViewGraph(nl, { ...defaultViewOptions(), [k]: true }).nodes);
    expect(only('registers').every((n) => n.label === 'REG')).toBe(true);
    expect(only('blocks').every((n) => !n.type && n.label !== 'REG')).toBe(true);
    expect(only('busGates').every((n) => !!n.macro!.caption.startsWith('×') || n.label === '?:')).toBe(true);
    expect(only('wideGates').every((n) => /^(N?AND|N?OR|XN?OR)\d+$/.test(n.label))).toBe(true);
    expect(macros(buildViewGraph(nl, defaultViewOptions()).nodes)).toEqual([]);
  });

  it('is drawing-only: the gate netlist is unchanged', () => {
    const src = example('alu8.v');
    expect(netlistStats(compileOrThrow(src))).toEqual({ NOT: 23, AND2: 58, XOR2: 30, OR2: 23, MUX2: 48 });
  });

  it('shrinks the RV32I core to a readable size', () => {
    const nl = compileOrThrow(example('rv32i.v'));
    const g = buildViewGraph(nl, simple());
    expect(g.nodes.length).toBeLessThan(500);
  });

  for (const c of layoutCases()) {
    it(`${c.name}: simplified layout is well formed`, () => {
      const l = layoutNetlist(c.nl, { ...c.view, ...simple(), collapsed: c.view.collapsed });
      for (const w of l.wires) {
        for (let i = 0; i + 1 < w.points.length; i++) {
          const [a, b] = [w.points[i], w.points[i + 1]];
          expect(a[0] === b[0] || a[1] === b[1]).toBe(true);
        }
        const e = l.edges[w.edge];
        const s = l.nodes[e.src.node];
        const d = l.nodes[e.dst.node];
        expect(w.points[0]).toEqual([s.x + s.width, s.y + s.outPins[e.src.pin].offset]);
        expect(w.points.at(-1)).toEqual([d.x, d.y + d.inPins[e.dst.pin].offset]);
      }
      const real = l.nodes.filter((n) => n.kind !== 'dummy');
      for (let i = 0; i < real.length; i++) for (let j = i + 1; j < real.length; j++) {
        const [a, b] = [real[i], real[j]];
        expect(a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height, `${a.label} overlaps ${b.label}`).toBe(false);
      }
      // Every gate is represented by some node.
      for (const cell of c.nl.cells) if (cell.type !== 'CONST0' && cell.type !== 'CONST1') expect(l.graph.cellNode.has(cell.id)).toBe(true);
      // Every output port is still connected (by a wire or a label).
      for (const n of real.filter((x) => x.kind === 'out')) {
        expect(l.edges.some((e) => e.dst.node === n.id) || l.stubs.some((s) => s.node === n.id)).toBe(true);
      }
    });
  }
});
