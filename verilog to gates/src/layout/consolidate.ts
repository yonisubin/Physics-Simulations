import { Span } from '../common/span';
import { GateType } from '../synth/gates';
import { CellId, Netlist, NetId, cellOutputs, isSequential } from '../synth/netlist';

/**
 * Levels of the consolidated schematic. Each level groups whole groups (or single gates) of the
 * level below, so the levels nest strictly. Level 5 (modules) is the hierarchy-box view and is
 * handled by the view graph's `collapsed` set.
 */
export const LEVELS = ['Gates', 'Cells', 'Operators', 'Statements', 'Stages', 'Modules'] as const;
export const MAX_LEVEL = LEVELS.length - 1;

export interface DeclaredPin {
  name: string;
  dir: 'input' | 'output';
  nets: NetId[];
}

export interface Group {
  id: number;
  /** Stable identity across recompiles (for per-block overrides and layout seeds). */
  key: string;
  level: 1 | 2 | 3 | 4;
  kind: string;
  label: string;
  caption: string;
  title: string;
  span: Span | null;
  hierPath: string;
  cells: CellId[];
  /** Draw with this gate symbol (wide gates, bus gates, muxes) instead of a block. */
  type?: GateType;
  /** Named operand pins; when empty, pins are derived by bundling boundary nets per signal. */
  pins: DeclaredPin[];
  /** Bus mux: fall back to a "?:" block when its data inputs were optimised away. */
  busMux?: boolean;
  parent: number;
  children: number[];
}

export interface Consolidation {
  groups: Group[];
  /** at[L][cell] = innermost group with level <= L containing the cell, or -1 (L = 1..4). */
  at: Int32Array[];
}

const WIDE_BASE: Partial<Record<GateType, GateType>> = { AND2: 'AND2', NAND2: 'AND2', OR2: 'OR2', NOR2: 'OR2', XOR2: 'XOR2', XNOR2: 'XOR2' };
const WIDE_NAME: Partial<Record<GateType, string>> = { AND2: 'AND', NAND2: 'NAND', OR2: 'OR', NOR2: 'NOR', XOR2: 'XOR', XNOR2: 'XNOR' };
const MACRO_NAME: Record<string, string> = { add: 'adder', sub: 'subtractor', neg: 'negate', mul: 'multiplier', cmp: 'comparator', shift: 'shifter', select: 'bit select', bitwise: 'bus gate', mux: 'bus mux' };

/** Build the consolidation tree once per netlist. `source` (optional) labels statement units. */
export function buildConsolidation(nl: Netlist, opts: { maxFanIn?: number; source?: string } = {}): Consolidation {
  const maxFanIn = opts.maxFanIn ?? 8;
  const nCells = nl.cells.length;
  const groups: Group[] = [];
  const at: Int32Array[] = [new Int32Array(0)];
  const cur = new Int32Array(nCells).fill(-1); // innermost group so far
  const isConst = (id: CellId) => nl.cells[id].type === 'CONST0' || nl.cells[id].type === 'CONST1';
  const outputNets = new Set(nl.outputs.flatMap((p) => p.nets));

  const add = (level: Group['level'], cells: CellId[], g: Omit<Group, 'id' | 'level' | 'cells' | 'parent' | 'children'>): Group => {
    const grp: Group = { ...g, id: groups.length, level, cells, parent: -1, children: [] };
    groups.push(grp);
    const kids = new Set<number>();
    for (const c of cells) if (cur[c] >= 0) kids.add(cur[c]);
    for (const k of kids) {
      groups[k].parent = grp.id;
      grp.children.push(k);
    }
    for (const c of cells) cur[c] = grp.id;
    return grp;
  };
  /** Units at the current top: groups (by id) or bare cells (encoded as -1 - cell). */
  const unitOf = (c: CellId) => (cur[c] >= 0 ? cur[c] : -1 - c);
  const unitCells = (u: number): CellId[] => (u >= 0 ? groups[u].cells : [-1 - u]);
  const outNames = (cells: CellId[]): string[] => {
    const set = new Set(cells);
    const names = new Set<string>();
    for (const id of cells) for (const o of cellOutputs(nl.cells[id])) {
      if (!(outputNets.has(o) || nl.nets[o].sinks.some((s) => !set.has(s)))) continue;
      const nm = nl.nets[o].names[0];
      names.add(nm ? nm.sig.split('.').pop()! : nl.nets[o].name);
    }
    return [...names];
  };
  const listNames = (xs: string[], max = 3) => (xs.length > max ? `${xs.slice(0, max).join(', ')}, …` : xs.join(', '));

  // ------------------------------------------------------------------ level 1: cells
  const byStd = new Map<number, CellId[]>();
  for (const c of nl.cells) if (c.std !== undefined && !isConst(c.id)) (byStd.get(c.std) ?? byStd.set(c.std, []).get(c.std)!).push(c.id);
  for (const [sid, cells] of byStd) {
    if (cells.length < 2) continue;
    const sc = nl.stdCells[sid];
    const first = nl.nets[nl.cells[cells[cells.length - 1]].output].name;
    const key = `std:${sc.hierPath}|${sc.kind}|${sc.bit}|${first}`;
    const base = { key, span: sc.srcSpan, hierPath: sc.hierPath, pins: sc.pins };
    switch (sc.kind) {
      case 'adder-bit': {
        const full = cells.some((id) => nl.cells[id].type === 'OR2');
        add(1, cells, { ...base, kind: full ? 'full-adder' : 'half-adder', label: full ? 'FA' : 'HA', caption: `bit ${sc.bit}`, title: `${full ? 'Full' : 'Half'} adder, bit ${sc.bit} · ${cells.length} gates` });
        break;
      }
      case 'carry':
        add(1, cells, { ...base, kind: 'carry-cell', label: 'CC', caption: `bit ${sc.bit}`, title: `Carry (borrow) cell of a comparator, bit ${sc.bit} · ${cells.length} gates` });
        break;
      case 'pg':
        add(1, cells, { ...base, kind: 'pg-cell', label: 'PG', caption: `bit ${sc.bit}`, title: `Propagate/generate cell, bit ${sc.bit} (a half adder)` });
        break;
      case 'lookahead':
        add(1, cells, { ...base, kind: 'lookahead', label: 'CLA', caption: 'carry lookahead', title: `Kogge-Stone carry-lookahead network · ${cells.length} gates` });
        break;
      case 'mux-tree': {
        const d = sc.pins.find((p) => p.name === 'D')?.nets ?? [];
        const s = sc.pins.find((p) => p.name === 'S')?.nets ?? [];
        // Numbered data pins for the mux symbol.
        const pins: DeclaredPin[] = [...d.map((n, i) => ({ name: String(i), dir: 'input' as const, nets: [n] })), { name: 'S', dir: 'input', nets: s }, ...sc.pins.filter((p) => p.dir === 'output')];
        add(1, cells, { ...base, pins, kind: 'mux-tree', label: `MUX ${d.length}:1`, caption: `${d.length}:1`, type: 'MUX2', title: `${d.length}:1 multiplexer tree · ${cells.length} gates` });
        break;
      }
      case 'decoder': {
        const s = sc.pins.find((p) => p.name === 'S')?.nets.length ?? 0;
        const y = sc.pins.find((p) => p.name === 'Y')?.nets.length ?? 0;
        add(1, cells, { ...base, kind: 'decoder', label: 'DEC', caption: `${s}→${y}`, title: `Decoder for a case statement: ${s}-bit select, ${y} match lines · ${cells.length} gates` });
        break;
      }
    }
  }

  // Structural cells for untagged gates: AND-OR (sum of products), then wide gates.
  const free = (id: CellId) => cur[id] < 0 && !isConst(id);
  const taken = new Uint8Array(nCells);
  /** A single-fanout gate of type `base` that can merge into its consumer. */
  const absorbable = (net: NetId, base: GateType, hier: string): CellId | null => {
    const d = nl.nets[net].driver;
    if (d < 0 || taken[d] || !free(d)) return null;
    const c = nl.cells[d];
    if (c.type !== base || c.hierPath !== hier || nl.nets[net].sinks.length !== 1 || outputNets.has(net)) return null;
    return d;
  };
  /** Grow a same-type tree from `root`: returns the tree's cells and leaf nets (fan-in limited). */
  const growTree = (root: CellId, base: GateType): { cells: CellId[]; leaves: NetId[] } => {
    const r = nl.cells[root];
    const leaves = [...r.inputs];
    const cells = [root];
    taken[root] = 1;
    let grew = true;
    while (grew && leaves.length < maxFanIn) {
      grew = false;
      for (let i = 0; i < leaves.length && leaves.length < maxFanIn; i++) {
        const d = absorbable(leaves[i], base, r.hierPath);
        if (d === null) continue;
        taken[d] = 1;
        cells.push(d);
        leaves.splice(i, 1, ...nl.cells[d].inputs);
        grew = true;
        i++;
      }
    }
    return { cells, leaves };
  };
  const isTreeRoot = (c: (typeof nl.cells)[number], base: GateType) => {
    const sinks = nl.nets[c.output].sinks;
    if (sinks.length === 1 && !outputNets.has(c.output) && c.type === base) {
      const p = nl.cells[sinks[0]];
      if (WIDE_BASE[p.type] === base && p.hierPath === c.hierPath && free(p.id)) return false;
    }
    return true;
  };
  // AND-OR: an OR tree whose leaves include at least two single-fanout AND trees.
  for (const root of nl.cells) {
    if (!free(root.id) || taken[root.id] || root.type !== 'OR2' || !isTreeRoot(root, 'OR2')) continue;
    const or = growTree(root.id, 'OR2');
    const products: CellId[][] = [];
    for (const leaf of or.leaves) {
      const d = absorbable(leaf, 'AND2', root.hierPath);
      if (d === null) continue;
      const tree = growTree(d, 'AND2');
      // Inverted literals (~a) that only feed this product belong to the cell too.
      for (const lit of tree.leaves) {
        const inv = absorbable(lit, 'NOT', root.hierPath);
        if (inv !== null) {
          taken[inv] = 1;
          tree.cells.push(inv);
        }
      }
      products.push(tree.cells);
    }
    if (products.length < 2) {
      for (const p of products) for (const c of p) taken[c] = 0;
      for (const c of or.cells) taken[c] = 0;
      continue;
    }
    const cells = [...or.cells, ...products.flat()];
    const name = nl.nets[root.output].name;
    add(1, cells, { key: `ao:${root.hierPath}|${name}`, kind: 'and-or', label: 'AND-OR', caption: `${products.length} terms`, title: `AND-OR (sum of ${products.length} products) · ${cells.length} gates`, span: root.srcSpan, hierPath: root.hierPath, pins: [] });
  }
  // Wide gates.
  for (const root of nl.cells) {
    const base = WIDE_BASE[root.type];
    if (!base || !free(root.id) || taken[root.id] || !isTreeRoot(root, base)) continue;
    const { cells, leaves } = growTree(root.id, base);
    if (cells.length < 2) {
      taken[root.id] = 0;
      continue;
    }
    const name = `${WIDE_NAME[root.type]}${leaves.length}`;
    add(1, cells, {
      key: `wide:${root.hierPath}|${name}|${nl.nets[root.output].name}`, kind: 'wide-gate', label: name, caption: String(leaves.length), type: root.type,
      title: `${leaves.length}-input ${WIDE_NAME[root.type]} · ${cells.length} two-input gates`, span: root.srcSpan, hierPath: root.hierPath,
      pins: [...leaves.map((n) => ({ name: '', dir: 'input' as const, nets: [n] })), { name: 'Y', dir: 'output', nets: [root.output] }],
    });
  }
  at[1] = cur.slice();

  // ------------------------------------------------------------------ level 2: operators, registers
  // Each current unit joins the macro that holds most of its gates.
  const majority = (cells: CellId[], key: (c: CellId) => string | undefined): string | undefined => {
    const count = new Map<string, number>();
    for (const c of cells) {
      const k = key(c);
      if (k !== undefined) count.set(k, (count.get(k) ?? 0) + 1);
    }
    let best: string | undefined;
    let bestN = 0;
    for (const [k, n] of count) if (n > bestN) [best, bestN] = [k, n];
    return best;
  };
  const collectUnits = (key: (u: number) => string | undefined): Map<string, number[]> => {
    const seen = new Set<number>();
    const out = new Map<string, number[]>();
    for (const c of nl.cells) {
      if (isConst(c.id)) continue;
      const u = unitOf(c.id);
      if (seen.has(u)) continue;
      seen.add(u);
      const k = key(u);
      if (k !== undefined) (out.get(k) ?? out.set(k, []).get(k)!).push(u);
    }
    return out;
  };
  const macroUnits = collectUnits((u) => majority(unitCells(u), (c) => (nl.cells[c].macro !== undefined ? String(nl.cells[c].macro) : undefined)));
  for (const [mk, units] of macroUnits) {
    const cells = units.flatMap(unitCells);
    if (cells.length < 2 || (units.length === 1 && units[0] >= 0)) continue; // same as its only child
    const m = nl.macros[Number(mk)];
    const busLike = m.kind === 'bitwise' || m.kind === 'mux';
    const out = nl.nets[nl.cells[cells[cells.length - 1]].output].name;
    add(2, cells, {
      key: `macro:${m.hierPath}|${m.kind}${m.label}|${m.srcSpan?.start.offset ?? ''}|${out}`,
      kind: busLike ? (m.kind === 'mux' ? 'bus-mux' : 'bus-gate') : m.kind,
      label: busLike ? `×${m.width}` : m.label,
      caption: busLike ? `×${m.width}` : `${m.width}-bit ${MACRO_NAME[m.kind]}`,
      title: `${m.width}-bit ${MACRO_NAME[m.kind]} (${m.label}) · ${cells.length} gates`,
      type: m.kind === 'mux' ? 'MUX2' : busLike ? m.gate : undefined,
      busMux: m.kind === 'mux',
      span: m.srcSpan,
      hierPath: m.hierPath,
      pins: m.pins,
    });
  }
  // Registers: flip-flops sharing a register name, type, clock and reset.
  const regs = new Map<string, CellId[]>();
  for (const c of nl.cells) {
    if (!isSequential(c.type) || cur[c.id] >= 0) continue;
    const nm = nl.nets[c.output].names[0];
    if (!nm || nm.bit === null) continue;
    const k = `${c.hierPath}|${nm.sig}|${c.type}|${c.inputs[0]}|${c.inputs[2] ?? ''}`;
    (regs.get(k) ?? regs.set(k, []).get(k)!).push(c.id);
  }
  for (const [k, cells] of regs) {
    if (cells.length < 2) continue;
    const bit = (id: CellId) => nl.nets[nl.cells[id].output].names[0].bit!;
    cells.sort((a, b) => bit(a) - bit(b));
    const c0 = nl.cells[cells[0]];
    const sig = nl.nets[c0.output].names[0].sig;
    const lo = bit(cells[0]);
    const hi = bit(cells[cells.length - 1]);
    const pins: DeclaredPin[] = [
      { name: 'D', dir: 'input', nets: cells.map((id) => nl.cells[id].inputs[1]) },
      { name: 'C', dir: 'input', nets: [c0.inputs[0]] },
    ];
    if (c0.inputs[2] !== undefined) pins.push({ name: c0.type === 'DFFS' ? 'S' : 'R', dir: 'input', nets: [c0.inputs[2]] });
    pins.push({ name: 'Q', dir: 'output', nets: cells.map((id) => nl.cells[id].output) });
    add(2, cells, { key: `reg:${k}`, kind: 'register', label: 'REG', caption: `${sig.split('.').pop()}[${hi}:${lo}]`, title: `register ${sig}[${hi}:${lo}] · ${cells.length} ${c0.type} flip-flops`, span: c0.srcSpan, hierPath: c0.hierPath, pins });
  }
  at[2] = cur.slice();

  // ------------------------------------------------------------------ level 3: statements
  const stmtKey = (c: CellId) => {
    const s = nl.cells[c].stmtSpan;
    return s ? `${nl.cells[c].hierPath}|${s.file}:${s.start.offset}` : undefined;
  };
  const stmtUnits = collectUnits((u) => majority(unitCells(u), stmtKey));
  for (const [sk, units] of stmtUnits) {
    const cells = units.flatMap(unitCells);
    if (cells.length < 2 || (units.length === 1 && units[0] >= 0)) continue;
    const c0 = nl.cells[cells.find((c) => stmtKey(c) === sk) ?? cells[0]];
    const span = c0.stmtSpan;
    const text = span && opts.source && span.file === 'input.v' ? opts.source.slice(span.start.offset, span.end.offset) : '';
    const firstLine = text.split('\n')[0].trim();
    const kw = /^\s*(assign|always)\b/.exec(text)?.[1];
    const seq = cells.some((c) => isSequential(nl.cells[c].type) || nl.cells[c].type === 'RAM');
    const outs = outNames(cells);
    const label = kw === 'always' ? (seq ? 'always @(posedge)' : 'always @(*)') : kw ?? (seq ? 'clocked logic' : 'logic');
    add(3, cells, {
      key: `stmt:${sk}`, kind: seq ? 'stmt-seq' : 'stmt-comb', label, caption: `→ ${listNames(outs)}`,
      title: `${firstLine || label}${span ? ` (line ${span.start.line})` : ''} · ${cells.length} gates`, span, hierPath: c0.hierPath, pins: [],
    });
  }
  at[3] = cur.slice();

  // ------------------------------------------------------------------ level 4: datapath stages
  // Combinational units that feed each other merge into one stage; units holding flip-flops or
  // memories are the stage boundaries and stay as they are.
  const units: number[] = [];
  const seenU = new Set<number>();
  for (const c of nl.cells) {
    if (isConst(c.id)) continue;
    const u = unitOf(c.id);
    if (!seenU.has(u)) {
      seenU.add(u);
      units.push(u);
    }
  }
  const isComb = (u: number) => !unitCells(u).some((c) => isSequential(nl.cells[c].type) || nl.cells[c].type === 'RAM');
  const parentU = new Map<number, number>(units.map((u) => [u, u]));
  const find = (u: number): number => {
    let r = u;
    while (parentU.get(r) !== r) r = parentU.get(r)!;
    parentU.set(u, r);
    return r;
  };
  const hierOf = (u: number) => nl.cells[unitCells(u)[0]].hierPath;
  for (const c of nl.cells) {
    if (isConst(c.id) || isSequential(c.type) || c.type === 'RAM') continue;
    const u = unitOf(c.id);
    if (!isComb(u)) continue;
    for (const o of cellOutputs(c)) for (const s of nl.nets[o].sinks) {
      const v = unitOf(s);
      if (v !== u && isComb(v) && hierOf(v) === hierOf(u) && !isConst(s)) parentU.set(find(u), find(v));
    }
  }
  const comps = new Map<number, number[]>();
  for (const u of units) if (isComb(u)) (comps.get(find(u)) ?? comps.set(find(u), []).get(find(u))!).push(u);
  let stageNo = 0;
  for (const us of comps.values()) {
    if (us.length < 2) continue;
    const cells = us.flatMap(unitCells);
    stageNo++;
    const c0 = nl.cells[cells[0]];
    const outs = outNames(cells);
    add(4, cells, {
      key: `stage:${c0.hierPath}|${outs.join(',')}`, kind: 'stage', label: `logic stage ${stageNo}`, caption: `→ ${listNames(outs)}`,
      title: `Combinational stage ${stageNo}: ${us.length} statements · ${cells.length} gates`, span: c0.stmtSpan, hierPath: c0.hierPath, pins: [],
    });
  }
  at[4] = cur.slice();
  return { groups, at };
}

export type Overrides = Map<string, 'expand' | 'collapse'>;

/** Ancestor groups of a cell, innermost first. */
export function ancestors(t: Consolidation, cell: CellId): number[] {
  const out: number[] = [];
  let g = -1;
  for (let L = 1; L <= 4 && g < 0; L++) g = t.at[L][cell];
  while (g >= 0) {
    out.push(g);
    g = t.groups[g].parent;
  }
  return out;
}

/**
 * The group drawn for each cell (or -1 for the bare gate): walking from the outermost ancestor
 * inwards, skip groups the user expanded; take the first one the user collapsed or whose level
 * is within the global level.
 */
export function chooseGroups(t: Consolidation, level: number, overrides: Overrides): Int32Array {
  const n = t.at[1]?.length ?? 0;
  const out = new Int32Array(n).fill(-1);
  if (level <= 0 && overrides.size === 0) return out;
  for (let c = 0; c < n; c++) {
    const chain = ancestors(t, c);
    for (let i = chain.length - 1; i >= 0; i--) {
      const g = t.groups[chain[i]];
      const ov = overrides.get(g.key);
      if (ov === 'expand') continue;
      if (ov === 'collapse' || g.level <= level) {
        out[c] = g.id;
        break;
      }
    }
  }
  return out;
}
