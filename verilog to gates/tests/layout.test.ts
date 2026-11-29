import { describe, expect, it } from 'vitest';
import baseline from './layout-baseline.json';
import { compileOrThrow } from '../src/compile';
import { buildViewGraph, defaultCollapsed, defaultViewOptions } from '../src/layout/graph';
import { layoutNetlist } from '../src/layout/layout';
import { layoutWithElk } from '../src/layout/elk';
import { countInversions, isotonic } from '../src/layout/layout';
import { renderSvg } from '../src/ui/svg';
import { layoutCases } from './helpers/layoutcases';
import { example } from './helpers/util';

const cases = layoutCases();

describe('layout geometry', () => {
  for (const c of cases) {
    it(`${c.name}: orthogonal wires that start and end on pins, no overlapping nodes`, () => {
      const l = layoutNetlist(c.nl, c.view);
      const real = l.nodes.filter((n) => n.kind !== 'dummy');
      for (const w of l.wires) {
        for (let i = 0; i + 1 < w.points.length; i++) {
          const [a, b] = [w.points[i], w.points[i + 1]];
          expect(a[0] === b[0] || a[1] === b[1], `diagonal in edge ${w.edge}`).toBe(true);
        }
        const e = l.edges[w.edge];
        const s = l.nodes[e.src.node];
        const d = l.nodes[e.dst.node];
        expect(w.points[0]).toEqual([s.x + s.width, s.y + s.outPins[e.src.pin].offset]);
        expect(w.points[w.points.length - 1]).toEqual([d.x, d.y + d.inPins[e.dst.pin].offset]);
      }
      for (let i = 0; i < real.length; i++) {
        for (let j = i + 1; j < real.length; j++) {
          const a = real[i];
          const b = real[j];
          const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
          expect(overlap, `${a.label} overlaps ${b.label}`).toBe(false);
        }
      }
      // Inputs in the first column, outputs in the last.
      const ins = real.filter((n) => n.kind === 'in');
      const outs = real.filter((n) => n.kind === 'out');
      const maxX = Math.max(...real.map((n) => n.x));
      expect(ins.every((n) => n.x === Math.min(...real.map((m) => m.x)))).toBe(true);
      expect(outs.every((n) => n.x === maxX)).toBe(true);
    });
  }

  it('draws a full adder cleanly', () => {
    const l = layoutNetlist(compileOrThrow(example('full_adder.v')));
    expect(l.metrics.crossings).toBeLessThanOrEqual(3);
    expect(l.metrics.layers).toBeLessThanOrEqual(5);
  });

  it('draws the collapsed 4-bit ripple adder as a chain of four boxes', () => {
    const nl = compileOrThrow(example('ripple4.v'));
    const v = defaultViewOptions();
    v.collapsed = defaultCollapsed(nl);
    const l = layoutNetlist(nl, v);
    const boxes = l.nodes.filter((n) => n.kind === 'box').sort((a, b) => a.x - b.x);
    expect(boxes.map((b) => b.label)).toEqual(['fa0: full_adder', 'fa1: full_adder', 'fa2: full_adder', 'fa3: full_adder']);
    expect(l.metrics.crossings).toBeLessThanOrEqual(20);
  });

  it('bundles buses into one wire with a width', () => {
    const nl = compileOrThrow('module m(input [7:0] a, output [7:0] y); assign y = a; endmodule');
    const l = layoutNetlist(nl);
    expect(l.wires.length).toBe(1);
    expect(l.wires[0].nets.length).toBe(8);
    const v = defaultViewOptions();
    v.bundleBuses = false;
    expect(layoutNetlist(nl, v).wires.length).toBe(8);
  });

  it('labels high fan-out nets and clocks instead of wiring them', () => {
    const nl = compileOrThrow(example('counter.v'));
    const l = layoutNetlist(nl);
    expect(l.stubs.some((s) => s.text === 'clk')).toBe(true);
    const src = 'module m(input a, input [9:0] b, output [9:0] y); assign y = b & {10{a}}; endmodule';
    const l2 = layoutNetlist(compileOrThrow(src));
    expect(l2.stubs.filter((s) => s.text === 'a').length).toBe(11); // 10 sinks + 1 source label
  });

  it('keeps the previous order when re-laid out with a seed (stable layout)', () => {
    const a = compileOrThrow(example('alu8.v'));
    const la = layoutNetlist(a);
    // A small edit: add one output.
    const b = compileOrThrow(example('alu8.v').replace('output           zero,', 'output           zero, output nz,').replace('assign zero = (y == 8\'d0);', "assign zero = (y == 8'd0);\n    assign nz = ~zero;"));
    const lb = layoutNetlist(b, defaultViewOptions(), { seed: la.orderSeed });
    let same = 0;
    let total = 0;
    const byLayerA = new Map<string, { layer: number; order: number }>();
    for (const n of la.nodes) if (n.kind !== 'dummy') byLayerA.set(n.key, { layer: n.layer, order: n.order });
    const common = lb.nodes.filter((n) => n.kind !== 'dummy' && byLayerA.get(n.key)?.layer === n.layer);
    for (let i = 0; i < common.length; i++) {
      for (let j = i + 1; j < common.length; j++) {
        if (common[i].layer !== common[j].layer) continue;
        total++;
        const ai = byLayerA.get(common[i].key)!.order < byLayerA.get(common[j].key)!.order;
        const bi = common[i].order < common[j].order;
        if (ai === bi) same++;
      }
    }
    expect(total).toBeGreaterThan(100);
    expect(same / total).toBeGreaterThan(0.8);
  });

  it('renders SVG with hops, junction dots and node data attributes', () => {
    const nl = compileOrThrow(example('traffic.v'));
    const l = layoutNetlist(nl);
    const svg = renderSvg(l, nl, { symbols: 'ansi', standalone: true });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('data-cell=');
    expect(svg).toContain('class="dot"');
    expect(svg).toContain('hop-gap');
    expect(renderSvg(l, nl, { symbols: 'iec' })).toContain('≥1');
  });
});

describe('layout quality', () => {
  it('stays within 10% of the recorded baseline (crossings and wire length)', () => {
    const base = baseline as Record<string, { crossings: number; wireLength: number }>;
    for (const c of cases) {
      const l = layoutNetlist(c.nl, c.view);
      const b = base[c.name];
      expect(b, `missing baseline for ${c.name}; run scripts/layout-baseline.ts`).toBeTruthy();
      expect(l.metrics.crossings, `${c.name} crossings`).toBeLessThanOrEqual(Math.ceil(b.crossings * 1.1));
      expect(l.metrics.wireLength, `${c.name} wire length`).toBeLessThanOrEqual(Math.ceil(b.wireLength * 1.1));
    }
  });

  it('has crossings within 20% of ELK.js layered on the test set', async () => {
    let ours = 0;
    let elk = 0;
    const rows: string[] = [];
    for (const c of cases) {
      const a = layoutNetlist(c.nl, c.view).metrics.crossings;
      const b = (await layoutWithElk(buildViewGraph(c.nl, c.view))).metrics.crossings;
      ours += a;
      elk += b;
      rows.push(`${c.name}: ours ${a}, elk ${b}`);
    }
    expect(ours, rows.join('\n')).toBeLessThanOrEqual(elk * 1.2);
  }, 120000);

  it('lays out ~1,000 gates quickly', () => {
    const nl = compileOrThrow('module big(input [15:0] a, b, c, output [15:0] y, z); assign y = a * b; assign z = a + c; endmodule');
    layoutNetlist(nl);
    const t = performance.now();
    layoutNetlist(nl);
    // Spec target is 200 ms in a desktop browser; allow headroom for slow CI machines.
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe('layout helpers', () => {
  it('isotonic regression respects order and weights', () => {
    const z = isotonic(new Float64Array([3, 1, 2]), new Float64Array([1, 1, 1]));
    expect(Array.from(z)).toEqual([2, 2, 2]);
    expect(Array.from(isotonic(new Float64Array([1, 2, 3]), new Float64Array([1, 1, 1])))).toEqual([1, 2, 3]);
  });
  it('counts inversions', () => {
    expect(countInversions([[0, 2], [1, 1], [2, 0]])).toBe(3);
    expect(countInversions([[0, 0], [1, 1]])).toBe(0);
  });
});
