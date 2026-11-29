import { describe, expect, it } from 'vitest';
import { compileOrThrow } from '../src/compile';
import { Consolidation, LEVELS, ancestors, buildConsolidation, chooseGroups } from '../src/layout/consolidate';
import { LNode, ViewOptions, buildViewGraph, defaultViewOptions } from '../src/layout/graph';
import { layoutNetlist } from '../src/layout/layout';
import { netlistStats } from '../src/synth/netlist';
import { layoutCases } from './helpers/layoutcases';
import { example } from './helpers/util';

const at = (level: number, patch: Partial<ViewOptions> = {}): ViewOptions => ({ ...defaultViewOptions(), level, ...patch });
const macros = (nodes: LNode[]) => nodes.filter((n) => n.kind === 'macro');
const labelsAt = (t: Consolidation, level: number) => t.groups.filter((g) => g.level === level).map((g) => g.label);

describe('consolidation tree', () => {
  it('has the six named levels', () => {
    expect(LEVELS).toEqual(['Gates', 'Cells', 'Operators', 'Statements', 'Stages', 'Modules']);
  });

  for (const f of ['full_adder.v', 'ripple4.v', 'mux4.v', 'seg7.v', 'counter.v', 'traffic.v', 'hazard.v', 'alu8.v', 'adder8.v', 'pipeline.v', 'rv32i.v']) {
    it(`${f}: levels nest strictly`, () => {
      const src = example(f);
      const nl = compileOrThrow(src);
      const t = buildConsolidation(nl, { source: src });
      for (const g of t.groups) {
        const mine = new Set(g.cells);
        const kidCells: number[] = [];
        for (const k of g.children) {
          const kid = t.groups[k];
          expect(kid.level).toBeLessThan(g.level);
          expect(kid.parent).toBe(g.id);
          for (const c of kid.cells) expect(mine.has(c)).toBe(true);
          kidCells.push(...kid.cells);
        }
        expect(new Set(kidCells).size).toBe(kidCells.length); // children do not overlap
        // Groups never cross a module-instance boundary.
        expect(new Set(g.cells.map((c) => nl.cells[c].hierPath)).size).toBe(1);
      }
      // A cell's group at a higher level always contains its group at a lower level.
      for (const c of nl.cells) {
        const chain = ancestors(t, c.id);
        for (let i = 1; i < chain.length; i++) expect(t.groups[chain[i]].level).toBeGreaterThan(t.groups[chain[i - 1]].level);
        for (let L = 1; L <= 4; L++) {
          const g = t.at[L][c.id];
          if (g >= 0) expect(chain).toContain(g);
        }
      }
    });
  }
});

describe('level 1: standard cells', () => {
  it('a ripple-carry adder is one half adder and full adders', () => {
    const nl = compileOrThrow('module m(input [3:0] a, b, output [4:0] y); assign y = a + b; endmodule');
    expect(labelsAt(buildConsolidation(nl), 1).sort()).toEqual(['FA', 'FA', 'FA', 'HA']);
  });

  it('a carry-lookahead adder is PG cells and a lookahead network', () => {
    const nl = compileOrThrow('module m(input [7:0] a, b, output [8:0] y); assign y = a + b; endmodule', { adderStyle: 'cla' });
    const l1 = labelsAt(buildConsolidation(nl), 1);
    expect(l1.filter((x) => x === 'PG').length).toBe(8);
    expect(l1).toContain('CLA');
  });

  it('a variable bit select is one N:1 mux tree drawn as a mux', () => {
    const nl = compileOrThrow('module m(input [7:0] a, input [2:0] i, output y); assign y = a[i]; endmodule');
    const n = macros(buildViewGraph(nl, at(1)).nodes);
    expect(n.map((x) => [x.label, x.type])).toEqual([['MUX 8:1', 'MUX2']]);
    expect(n[0].inPins.map((p) => p.name)).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', 'S']);
  });

  it('the match lines of a case statement are one decoder', () => {
    const t = buildConsolidation(compileOrThrow(example('seg7.v')));
    expect(labelsAt(t, 1).filter((x) => x === 'DEC').length).toBe(1);
  });

  it('two-level logic is an AND-OR cell (the hazard example)', () => {
    const nl = compileOrThrow(example('hazard.v'));
    const n = macros(buildViewGraph(nl, at(1)).nodes);
    expect(n.map((x) => x.label)).toEqual(['AND-OR']);
    expect(n[0].inPins.map((p) => p.name).sort()).toEqual(['a', 'b', 'c']);
  });

  it('reduction trees become wide gates up to the fan-in limit', () => {
    const nl = compileOrThrow('module m(input [11:0] a, output y); assign y = |a; endmodule');
    expect(labelsAt(buildConsolidation(nl, { maxFanIn: 16 }), 1)).toEqual(['OR12']);
    const t8 = buildConsolidation(nl, { maxFanIn: 8 });
    expect(labelsAt(t8, 1)).toContain('OR8');
    expect(t8.groups.every((g) => g.level !== 1 || g.pins.filter((p) => p.dir === 'input').length <= 8)).toBe(true);
  });
});

describe('levels 2-5', () => {
  it('level 2 draws word operators and registers', () => {
    const g = buildViewGraph(compileOrThrow(example('adder8.v')), at(2));
    const m = macros(g.nodes);
    expect(m.filter((n) => n.label === 'REG').map((n) => n.macro!.caption).sort()).toEqual(['a_q[7:0]', 'b_q[7:0]', 'sum_q[8:0]']);
    expect(m.filter((n) => n.label === '+').length).toBe(1);
    const bus = buildViewGraph(compileOrThrow('module m(input [7:0] a, b, input s, output [7:0] y, z); assign y = a & b; assign z = s ? a : b; endmodule'), at(2));
    expect(macros(bus.nodes).map((n) => [n.type, n.macro!.caption]).sort()).toEqual([['AND2', '×8'], ['MUX2', '×8']]);
  });

  it('level 3 draws one block per statement, with pins named by signal', () => {
    const src = example('alu8.v');
    const nl = compileOrThrow(src);
    const t = buildConsolidation(nl, { source: src });
    const m = macros(buildViewGraph(nl, at(3, { consolidation: t })).nodes);
    const stmt = m.find((n) => n.label === 'always @(*)')!;
    expect(stmt.inPins.map((p) => p.name).sort()).toEqual(['a', 'b', 'op']);
    expect(stmt.outPins.map((p) => p.name).sort()).toEqual(['carry', 'y']);
  });

  it('level 4 merges connected combinational statements into stages; registers stay', () => {
    const alu = compileOrThrow(example('alu8.v'));
    expect(labelsAt(buildConsolidation(alu), 4)).toEqual(['logic stage 1']);
    const trSrc = example('traffic.v');
    const tr = compileOrThrow(trSrc);
    const g = buildViewGraph(tr, at(4, { consolidation: buildConsolidation(tr, { source: trSrc }) }));
    const m = macros(g.nodes);
    expect(m.some((n) => n.label.startsWith('logic stage'))).toBe(true);
    expect(m.some((n) => n.label === 'always @(posedge)')).toBe(true);
  });

  it('level 5 draws every module instance as a box', () => {
    const g = buildViewGraph(compileOrThrow(example('ripple4.v')), at(5));
    expect(g.nodes.filter((n) => n.kind === 'box').length).toBe(4);
  });

  it('each level draws fewer symbols on the ALU', () => {
    const nl = compileOrThrow(example('alu8.v'));
    const counts = [0, 1, 2, 3, 4].map((L) => layoutNetlist(nl, at(L)).metrics.nodes);
    for (let i = 1; i < counts.length; i++) expect(counts[i]).toBeLessThanOrEqual(counts[i - 1]);
    expect(counts[4]).toBeLessThan(counts[0] / 10);
  });
});

describe('per-block levels', () => {
  const src = example('alu8.v');
  const nl = compileOrThrow(src);
  const t = buildConsolidation(nl, { source: src });

  it('expanding a statement block at level 3 shows its operators', () => {
    const stmt = t.groups.find((g) => g.label === 'always @(*)')!;
    const g = buildViewGraph(nl, at(3, { consolidation: t, overrides: new Map([[stmt.key, 'expand']]) }));
    const labels = macros(g.nodes).map((n) => n.label);
    expect(labels).not.toContain('always @(*)');
    expect(labels).toEqual(expect.arrayContaining(['+', '−']));
  });

  it('collapsing one gate to its operator at level 0 consolidates only that operator', () => {
    const adder = t.groups.find((g) => g.level === 2 && g.label === '+')!;
    const g = buildViewGraph(nl, at(0, { consolidation: t, overrides: new Map([[adder.key, 'collapse']]) }));
    expect(macros(g.nodes).map((n) => n.label)).toEqual(['+']);
    expect(g.nodes.filter((n) => n.kind === 'cell').length).toBeGreaterThan(100);
  });

  it('chooseGroups picks the outermost allowed group and honours overrides', () => {
    const c = adderCell();
    const chain = ancestors(t, c);
    expect(chooseGroups(t, 0, new Map())[c]).toBe(-1);
    expect(chooseGroups(t, 1, new Map())[c]).toBe(chain[0]);
    expect(chooseGroups(t, 4, new Map())[c]).toBe(chain[chain.length - 1]);
    const ov = new Map(chain.slice(1).map((g) => [t.groups[g].key, 'expand' as const]));
    expect(chooseGroups(t, 4, ov)[c]).toBe(chain[0]);
  });

  function adderCell(): number {
    const adder = t.groups.find((g) => g.level === 2 && g.label === '+')!;
    return adder.cells.find((c) => t.at[1][c] >= 0)!;
  }

  it('is drawing-only: the gate netlist is unchanged', () => {
    expect(netlistStats(compileOrThrow(src))).toEqual({ NOT: 23, AND2: 58, XOR2: 30, OR2: 23, MUX2: 48 });
  });
});

describe('layout at every level', () => {
  for (const c of layoutCases()) {
    for (let L = 0; L <= 5; L++) {
      it(`${c.name} at level ${L} (${LEVELS[L]}) is well formed`, () => {
        const l = layoutNetlist(c.nl, { ...c.view, level: L });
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
        for (const cell of c.nl.cells) if (cell.type !== 'CONST0' && cell.type !== 'CONST1') expect(l.graph.cellNode.has(cell.id)).toBe(true);
        for (const n of real.filter((x) => x.kind === 'out')) expect(l.edges.some((e) => e.dst.node === n.id) || l.stubs.some((s) => s.node === n.id)).toBe(true);
      });
    }
  }
});
