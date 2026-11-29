import { Span } from '../common/span';
import { Consolidation, Overrides, buildConsolidation, chooseGroups } from './consolidate';
import { CellId, Netlist, NetId, cellOutputs } from '../synth/netlist';
import { GateType } from '../synth/gates';

export type NodeKind = 'in' | 'out' | 'cell' | 'box' | 'split' | 'join' | 'dummy' | 'ram' | 'macro';

export interface LPin {
  name: string;
  /** Nets carried by this pin, LSB first (length 1 for scalar pins). */
  nets: NetId[];
  /** y offset from node top. */
  offset: number;
  side: 'in' | 'out';
}

export interface LNode {
  id: number;
  kind: NodeKind;
  label: string;
  /** Stable identity across recompiles, used to seed ordering. */
  key: string;
  type?: GateType;
  cell?: CellId;
  /** Hierarchy path for collapsed boxes / owning instance of cells. */
  group?: string;
  inPins: LPin[];
  outPins: LPin[];
  width: number;
  height: number;
  layer: number;
  order: number;
  x: number;
  y: number;
  /** For dummies: the edge they belong to. */
  edge?: number;
  /** For consolidated nodes (blocks, bus-wide gates, wide gates): what they stand for. */
  macro?: { title: string; caption: string; cells: CellId[]; span: Span | null; group: number; level: number };
}

export interface LEdge {
  id: number;
  src: { node: number; pin: number };
  dst: { node: number; pin: number };
  nets: NetId[];
  /** Drawn as a feedback wire looping back (cut during cycle breaking). */
  feedback: boolean;
}

/** A net drawn as a name label at a pin instead of a wire (constants and high fan-out). */
export interface LStub {
  node: number;
  pin: number;
  side: 'in' | 'out';
  text: string;
  net: NetId;
}

export interface ViewOptions {
  /** Hierarchy paths drawn as collapsed boxes. */
  collapsed: Set<string>;
  /** Draw multi-bit ports as one thick wire. */
  bundleBuses: boolean;
  /** Signal names whose bus is expanded into bits even when bundling. */
  expandedBuses: Set<string>;
  /** Nets with more sinks than this become labels. */
  fanoutLimit: number;
  /** Draw clock and asynchronous reset nets as labels at flip-flop pins. */
  labelClocks: boolean;
  /**
   * Consolidation level (see LEVELS in consolidate.ts): 0 gates, 1 cells, 2 operators,
   * 3 statements, 4 stages, 5 modules (every instance drawn as a box).
   */
  level: number;
  /** Per-group exceptions to the level, keyed by group key. */
  overrides: Overrides;
  /** Largest fan-in of a merged wide gate (level 1). */
  maxFanIn: number;
  /** Precomputed consolidation tree (built on demand when absent). */
  consolidation?: Consolidation;
}

/** Default view: every module instance starts collapsed into a box. */
export function defaultCollapsed(nl: Netlist): Set<string> {
  const out = new Set<string>();
  const walk = (g: Netlist['hierarchy']) => {
    for (const c of g.children) {
      out.add(c.path);
      walk(c);
    }
  };
  walk(nl.hierarchy);
  return out;
}

export const defaultViewOptions = (): ViewOptions => ({ collapsed: new Set(), bundleBuses: true, expandedBuses: new Set(), fanoutLimit: 8, labelClocks: true, maxFanIn: 8, level: 0, overrides: new Map() });

/** All instance paths of the design (level 5 collapses them all). */
export function allInstancePaths(nl: Netlist): Set<string> {
  return defaultCollapsed(nl);
}

export const PIN = 16;

export interface LayoutGraph {
  nodes: LNode[];
  edges: LEdge[];
  stubs: LStub[];
  /** cell id -> node id (cells hidden inside a collapsed box map to the box). */
  cellNode: Map<CellId, number>;
}

/** Symbol sizes. Gate height scales with input count. */
export function cellSize(type: GateType, nIn: number): { w: number; h: number } {
  switch (type) {
    case 'NOT':
    case 'BUF':
      return { w: 36, h: 2 * PIN };
    case 'MUX2':
      return { w: 36, h: 4 * PIN };
    case 'DFF':
    case 'DFFR':
    case 'DFFS':
      return { w: 52, h: 4 * PIN };
    default:
      return { w: 48, h: Math.max(2, nIn) * PIN + PIN / 2 };
  }
}

function pinOffsets(h: number, k: number): number[] {
  const out: number[] = [];
  if (k === 0) return out;
  // Pins on a PIN grid, centred in the node.
  const span = (k - 1) * PIN;
  const top = Math.round((h - span) / 2 / 4) * 4;
  for (let i = 0; i < k; i++) out.push(top + i * PIN);
  return out;
}

function busLabel(sig: string, nets: number): string {
  return nets > 1 ? `${sig}[${nets - 1}:0]` : sig;
}

/** Build the drawable graph for a netlist under the given view options. */
export function buildViewGraph(nl: Netlist, opts: ViewOptions): LayoutGraph {
  const nodes: LNode[] = [];
  const edges: LEdge[] = [];
  const stubs: LStub[] = [];
  const cellNode = new Map<CellId, number>();

  const addNode = (n: Omit<LNode, 'id' | 'layer' | 'order' | 'x' | 'y'>): LNode => {
    const node: LNode = { ...n, id: nodes.length, layer: 0, order: 0, x: 0, y: 0 };
    nodes.push(node);
    return node;
  };
  const finishPins = (n: LNode) => {
    pinOffsets(n.height, n.inPins.length).forEach((o, i) => (n.inPins[i].offset = o));
    pinOffsets(n.height, n.outPins.length).forEach((o, i) => (n.outPins[i].offset = o));
  };

  // Which collapsed box (if any) hides a cell.
  const collapsedPaths = [...(opts.level >= 5 ? new Set([...opts.collapsed, ...defaultCollapsed(nl)]) : opts.collapsed)].filter((p) => p !== '').sort((a, b) => a.length - b.length);
  const boxOf = (hierPath: string): string | null => {
    for (const p of collapsedPaths) if (hierPath === p || hierPath.startsWith(p + '.')) return p;
    return null;
  };

  // Endpoint maps: net -> source endpoint; net -> sink endpoints.
  type End = { node: number; pin: number; bit: number };
  const srcOf = new Map<NetId, End>();
  const sinksOf = new Map<NetId, End[]>();
  const sinkSeen = new Set<string>();
  const addSink = (net: NetId, e: End) => {
    const k = `${net}:${e.node}:${e.pin}:${e.bit}`;
    if (sinkSeen.has(k)) return;
    sinkSeen.add(k);
    let l = sinksOf.get(net);
    if (!l) sinksOf.set(net, (l = []));
    l.push(e);
  };

  const bundled = (name: string, width: number) => opts.bundleBuses && width > 1 && !opts.expandedBuses.has(name);

  // --- primary inputs ---
  for (const p of nl.inputs) {
    if (bundled(p.name, p.nets.length)) {
      const n = addNode({ kind: 'in', label: busLabel(p.name, p.nets.length), key: 'in:' + p.name, inPins: [], outPins: [{ name: p.name, nets: p.nets, offset: 0, side: 'out' }], width: 64, height: PIN * 1.5 });
      finishPins(n);
      p.nets.forEach((net, bit) => srcOf.set(net, { node: n.id, pin: 0, bit }));
    } else {
      p.nets.forEach((net, bit) => {
        const lbl = p.nets.length > 1 ? `${p.name}[${p.msb >= p.lsb ? p.lsb + bit : p.lsb - bit}]` : p.name;
        const n = addNode({ kind: 'in', label: lbl, key: 'in:' + lbl, inPins: [], outPins: [{ name: lbl, nets: [net], offset: 0, side: 'out' }], width: 64, height: PIN * 1.5 });
        finishPins(n);
        if (!srcOf.has(net)) srcOf.set(net, { node: n.id, pin: 0, bit: 0 });
      });
    }
  }

  // --- collapsed boxes ---
  const boxes = new Map<string, LNode>();
  const findGroup = (path: string, g = nl.hierarchy): typeof nl.hierarchy | null => {
    if (g.path === path) return g;
    for (const c of g.children) {
      const r = findGroup(path, c);
      if (r) return r;
    }
    return null;
  };
  for (const path of collapsedPaths) {
    if (boxOf(path) !== path) continue; // nested inside another collapsed box
    const g = findGroup(path);
    if (!g) continue;
    const inPorts = g.ports.filter((p) => p.dir === 'input');
    const outPorts = g.ports.filter((p) => p.dir === 'output');
    const h = Math.max(inPorts.length, outPorts.length, 2) * PIN + PIN;
    const n = addNode({
      kind: 'box', label: `${g.instName}: ${g.module}`, key: 'box:' + path, group: path,
      inPins: inPorts.map((p) => ({ name: p.name, nets: nl.signals.find((s) => s.name === `${path}.${p.name}`)?.nets ?? [], offset: 0, side: 'in' as const })),
      outPins: outPorts.map((p) => ({ name: p.name, nets: nl.signals.find((s) => s.name === `${path}.${p.name}`)?.nets ?? [], offset: 0, side: 'out' as const })),
      width: 110, height: h,
    });
    finishPins(n);
    boxes.set(path, n);
    n.outPins.forEach((pin, pi) => pin.nets.forEach((net, bit) => {
      // The box drives the net only if its driver is inside the box.
      const d = nl.nets[net].driver;
      if (d >= 0 && boxOf(nl.cells[d].hierPath) === path) srcOf.set(net, { node: n.id, pin: pi, bit });
    }));
  }

  // --- consolidated regions: blocks, bus-wide gates, wide gates ---
  // region[cell] = node that hides the cell (collapsed box or consolidated node), else -1.
  const region = new Int32Array(nl.cells.length).fill(-1);
  for (const c of nl.cells) {
    const bx = boxOf(c.hierPath);
    if (bx) region[c.id] = boxes.get(bx)!.id;
  }
  const outputNets = new Set(nl.outputs.flatMap((p) => p.nets));
  const isConst = (id: CellId) => nl.cells[id].type === 'CONST0' || nl.cells[id].type === 'CONST1';
  const makeRegion = (
    cells: CellId[],
    declared: { name: string; dir: 'input' | 'output'; nets: NetId[] }[],
    spec: { label: string; key: string; type?: GateType; title: string; caption: string; span: Span | null; group: string; block: boolean; busMux?: boolean; groupId?: number; level?: number },
  ): LNode | null => {
    const set = new Set(cells);
    const driven = new Set<NetId>();
    for (const id of cells) for (const o of cellOutputs(nl.cells[id])) driven.add(o);
    const ins: NetId[] = [];
    const insSet = new Set<NetId>();
    for (const id of cells) for (const i of nl.cells[id].inputs) if (!driven.has(i) && !insSet.has(i)) {
      insSet.add(i);
      ins.push(i);
    }
    const outs: NetId[] = [];
    const outsSet = new Set<NetId>();
    for (const id of cells) for (const o of cellOutputs(nl.cells[id])) {
      if (outsSet.has(o)) continue;
      if (outputNets.has(o) || nl.nets[o].sinks.some((sk) => !set.has(sk))) {
        outsSet.add(o);
        outs.push(o);
      }
    }
    if (!outs.length) return null;
    const covered = new Set<NetId>();
    const pinsOf = (dir: 'input' | 'output', avail: Set<NetId>, rest: NetId[]): LPin[] => {
      const pins: LPin[] = [];
      for (const d of declared) {
        if (d.dir !== dir) continue;
        const nets = d.nets.filter((n) => avail.has(n));
        nets.forEach((n) => covered.add(n));
        if (nets.length) pins.push({ name: d.name, nets, offset: 0, side: dir === 'input' ? 'in' : 'out' });
      }
      const left = rest.filter((n) => !covered.has(n));
      // Nets that are not one of the operator's declared operands (e.g. logic shared with a
      // neighbouring operator after optimisation).
      if (left.length) pins.push({ name: 'shared', nets: left, offset: 0, side: dir === 'input' ? 'in' : 'out' });
      return pins;
    };
    // Without declared operands, bundle boundary nets per signal (a, b, op -> y, carry).
    const bySignal = (nets: NetId[], side: 'in' | 'out'): LPin[] => {
      const groupsBySig = new Map<string, { bit: number; net: NetId }[]>();
      for (const n of nets) {
        const nm = nl.nets[n].names[0];
        const k = nm ? nm.sig.split('.').pop()! : '';
        (groupsBySig.get(k) ?? groupsBySig.set(k, []).get(k)!).push({ bit: nm?.bit ?? 0, net: n });
      }
      return [...groupsBySig].map(([name, bits]) => ({ name, nets: bits.sort((a, b) => a.bit - b.bit).map((x) => x.net), offset: 0, side }));
    };
    const inPins = declared.length ? pinsOf('input', insSet, ins) : bySignal(ins, 'in');
    const outPins = declared.length ? pinsOf('output', outsSet, outs) : bySignal(outs, 'out');
    // A bus mux whose data inputs were partly folded away is clearer as a "?:" block.
    let block = spec.block;
    let label = spec.label;
    if (spec.busMux && inPins.map((p) => p.name).join(',') !== '0,1,S') {
      block = true;
      label = '?:';
    }
    // Blocks are wide enough for the label plus the pin labels on both sides.
    const pinText = (ps: LPin[]) => Math.max(0, ...ps.map((p) => p.name.length + (p.nets.length > 1 ? String(p.nets.length - 1).length + 4 : 0))) * 5.2;
    const labelW = label.length > 3 ? label.length * 7.2 : label.length * 13;
    const textW = Math.max(labelW + pinText(inPins) + pinText(outPins) + 24, spec.caption.length * 6 + 8);
    const sz = spec.type === 'MUX2' && !block
      ? { w: 40, h: Math.max(4, inPins.length + 1) * PIN }
      : spec.type && !block ? cellSize(spec.type, Math.max(2, inPins.length)) : { w: Math.max(88, Math.min(260, Math.ceil(textW / 4) * 4)), h: Math.max(inPins.length, outPins.length, 2) * PIN + PIN };
    const n = addNode({
      kind: 'macro', label, key: spec.key, type: block ? undefined : spec.type, group: spec.group, inPins, outPins,
      width: spec.type && !block && inPins.some((p) => p.nets.length > 1) ? sz.w + 8 : sz.w, height: sz.h,
      macro: { title: spec.title, caption: spec.caption, cells, span: spec.span, group: spec.groupId ?? -1, level: spec.level ?? 0 },
    });
    finishPins(n);
    for (const id of cells) region[id] = n.id;
    n.outPins.forEach((pin, pi) => pin.nets.forEach((net, bit) => srcOf.set(net, { node: n.id, pin: pi, bit })));
    return n;
  };

  if (opts.level > 0 || opts.overrides.size > 0) {
    const tree = opts.consolidation ?? buildConsolidation(nl, { maxFanIn: opts.maxFanIn });
    const chosen = chooseGroups(tree, opts.level, opts.overrides);
    const cellsOf = new Map<number, CellId[]>();
    for (const c of nl.cells) {
      const g = chosen[c.id];
      if (g < 0 || region[c.id] >= 0 || isConst(c.id)) continue;
      (cellsOf.get(g) ?? cellsOf.set(g, []).get(g)!).push(c.id);
    }
    for (const [gid, cells] of cellsOf) {
      if (cells.length < 2 && !tree.groups[gid].pins.length) continue;
      const g = tree.groups[gid];
      makeRegion(cells, g.pins, {
        label: g.label, key: g.key, type: g.type, title: g.title, caption: g.caption, span: g.span, group: g.hierPath,
        block: !g.type, busMux: g.busMux, groupId: g.id, level: g.level,
      });
    }
  }

  // --- cells ---
  const constNets = new Map<NetId, string>();
  for (const c of nl.cells) {
    if (region[c.id] >= 0) {
      cellNode.set(c.id, region[c.id]);
      continue;
    }
    if (c.type === 'CONST0' || c.type === 'CONST1') {
      constNets.set(c.output, c.type === 'CONST0' ? '0' : '1');
      continue;
    }
    if (c.type === 'RAM') {
      const r = c.ram!;
      const ins: LPin[] = [];
      let k = 0;
      for (let p = 0; p < r.writePorts; p++) {
        ins.push({ name: `clk${p}`, nets: [c.inputs[k++]], offset: 0, side: 'in' });
        ins.push({ name: `we${p}`, nets: [c.inputs[k++]], offset: 0, side: 'in' });
        ins.push({ name: `waddr${p}`, nets: c.inputs.slice(k, k + r.abits), offset: 0, side: 'in' });
        k += r.abits;
        ins.push({ name: `wdata${p}`, nets: c.inputs.slice(k, k + r.width), offset: 0, side: 'in' });
        k += r.width;
      }
      for (let p = 0; p < r.readPorts; p++) {
        ins.push({ name: `raddr${p}`, nets: c.inputs.slice(k, k + r.abits), offset: 0, side: 'in' });
        k += r.abits;
      }
      const outs = cellOutputs(c);
      const outPins: LPin[] = [];
      for (let p = 0; p < r.readPorts; p++) outPins.push({ name: `rdata${p}`, nets: outs.slice(p * r.width, (p + 1) * r.width), offset: 0, side: 'out' });
      const n = addNode({ kind: 'ram', label: `${r.name} [${r.depth}x${r.width}]`, key: 'ram:' + r.name, type: 'RAM', cell: c.id, group: c.hierPath, inPins: ins, outPins, width: 120, height: Math.max(ins.length, outPins.length, 3) * PIN + PIN });
      finishPins(n);
      cellNode.set(c.id, n.id);
      outPins.forEach((pin, pi) => pin.nets.forEach((net, bit) => srcOf.set(net, { node: n.id, pin: pi, bit })));
      continue;
    }
    const pinNames = c.type === 'MUX2' ? ['A', 'B', 'S'] : c.type.startsWith('DFF') ? ['D', 'C', c.type === 'DFFS' ? 'S' : 'R'] : ['A', 'B'];
    // DFF inputs are [clk, d, rst]; draw D on top, then clock, then reset.
    const order = c.type.startsWith('DFF') ? [1, 0, 2].filter((i) => i < c.inputs.length) : c.inputs.map((_, i) => i);
    const sz = cellSize(c.type, c.inputs.length);
    const n = addNode({
      kind: 'cell', label: c.type, key: `${c.hierPath}|${c.type}|${nl.nets[c.output].name}`, type: c.type, cell: c.id, group: c.hierPath,
      inPins: order.map((i, k) => ({ name: c.type.startsWith('DFF') ? pinNames[k] : pinNames[i], nets: [c.inputs[i]], offset: 0, side: 'in' as const })),
      outPins: [{ name: c.type.startsWith('DFF') ? 'Q' : 'Y', nets: [c.output], offset: 0, side: 'out' }],
      width: sz.w, height: sz.h,
    });
    finishPins(n);
    cellNode.set(c.id, n.id);
    srcOf.set(c.output, { node: n.id, pin: 0, bit: 0 });
  }

  // Sinks: visible node input pins.
  for (const n of nodes) {
    if (n.kind === 'in') continue;
    n.inPins.forEach((pin, pi) => pin.nets.forEach((net, bit) => {
      // A box input is only a sink if the net is driven from outside the box.
      if (n.kind === 'box' || n.kind === 'macro') {
        const d = nl.nets[net].driver;
        if (d >= 0 && region[d] === n.id) return;
      }
      addSink(net, { node: n.id, pin: pi, bit });
    }));
  }

  // --- primary outputs ---
  for (const p of nl.outputs) {
    if (bundled(p.name, p.nets.length)) {
      const n = addNode({ kind: 'out', label: busLabel(p.name, p.nets.length), key: 'out:' + p.name, inPins: [{ name: p.name, nets: p.nets, offset: 0, side: 'in' }], outPins: [], width: 64, height: PIN * 1.5 });
      finishPins(n);
      p.nets.forEach((net, bit) => addSink(net, { node: n.id, pin: 0, bit }));
    } else {
      p.nets.forEach((net, bit) => {
        const lbl = p.nets.length > 1 ? `${p.name}[${p.msb >= p.lsb ? p.lsb + bit : p.lsb - bit}]` : p.name;
        const n = addNode({ kind: 'out', label: lbl, key: 'out:' + lbl, inPins: [{ name: lbl, nets: [net], offset: 0, side: 'in' }], outPins: [], width: 64, height: PIN * 1.5 });
        finishPins(n);
        addSink(net, { node: n.id, pin: 0, bit: 0 });
      });
    }
  }

  // --- edges, with split/join nodes for buses that fan out to different pins ---
  type Conn = { src: End; dst: End; net: NetId };
  const conns: Conn[] = [];
  for (const [net, sinks] of sinksOf) {
    const konst = constNets.get(net);
    if (konst !== undefined) {
      for (const s of sinks) stubs.push({ node: s.node, pin: s.pin, side: 'in', text: konst, net });
      continue;
    }
    const src = srcOf.get(net);
    if (!src) {
      for (const s of sinks) stubs.push({ node: s.node, pin: s.pin, side: 'in', text: '?' + nl.nets[net].name, net });
      continue;
    }
    // Clock / reset pins get labels; the net is only wired to its remaining (logic) sinks.
    let wired = sinks;
    if (opts.labelClocks) {
      const isClkPin = (e: End) => {
        const n = nodes[e.node];
        const p = n.inPins[e.pin];
        return (n.kind === 'cell' && !!n.type && n.type.startsWith('DFF') && p.name !== 'D') || (n.kind === 'ram' && /^clk/.test(p.name)) || (n.kind === 'macro' && n.label === 'REG' && p.name !== 'D');
      };
      const clk = sinks.filter(isClkPin);
      if (clk.length) {
        wired = sinks.filter((x) => !isClkPin(x));
        for (const s of clk) stubs.push({ node: s.node, pin: s.pin, side: 'in', text: nl.nets[net].name, net });
        if (wired.length === 0) {
          if (nodes[src.node].outPins[src.pin].nets.length === 1) stubs.push({ node: src.node, pin: src.pin, side: 'out', text: nl.nets[net].name, net });
          continue;
        }
      }
    }
    // High fan-out: draw labels instead of wires (bit-level fan-out counted per net).
    if (wired.length > opts.fanoutLimit && nodes[src.node].outPins[src.pin].nets.length === 1) {
      stubs.push({ node: src.node, pin: src.pin, side: 'out', text: nl.nets[net].name, net });
      for (const s of wired) stubs.push({ node: s.node, pin: s.pin, side: 'in', text: nl.nets[net].name, net });
      continue;
    }
    for (const s of wired) conns.push({ src, dst: s, net });
  }

  // Group connections by (src pin, dst pin).
  const pinKey = (e: { node: number; pin: number }) => `${e.node}:${e.pin}`;
  const bySrcPin = new Map<string, Conn[]>();
  for (const c of conns) {
    const k = pinKey(c.src);
    let l = bySrcPin.get(k);
    if (!l) bySrcPin.set(k, (l = []));
    l.push(c);
  }
  const isBusPin = (e: { node: number; pin: number }, side: 'in' | 'out') => {
    const n = nodes[e.node];
    return (side === 'out' ? n.outPins[e.pin] : n.inPins[e.pin]).nets.length > 1;
  };
  // Destination bus pins needing a join: collect per dst pin which bits come from where.
  const joinNeeded = new Set<string>();
  const byDstPin = new Map<string, Conn[]>();
  for (const c of conns) {
    const k = pinKey(c.dst);
    let l = byDstPin.get(k);
    if (!l) byDstPin.set(k, (l = []));
    l.push(c);
  }
  for (const [k, list] of byDstPin) {
    const [nid, pid] = k.split(':').map(Number);
    if (!isBusPin({ node: nid, pin: pid }, 'in')) continue;
    const pinNets = nodes[nid].inPins[pid].nets;
    const direct = list.length === pinNets.length && list.every((c) => isBusPin(c.src, 'out') && pinKey(c.src) === pinKey(list[0].src) && c.src.bit === c.dst.bit);
    if (!direct) joinNeeded.add(k);
  }
  const joinNodes = new Map<string, LNode>();
  const getJoin = (dst: End): LNode => {
    const k = pinKey(dst);
    let j = joinNodes.get(k);
    if (!j) {
      const dn = nodes[dst.node];
      const pin = dn.inPins[dst.pin];
      j = addNode({ kind: 'join', label: '', key: `join:${dn.key}:${pin.name}`, inPins: pin.nets.map((net, b) => ({ name: String(b), nets: [net], offset: 0, side: 'in' as const })), outPins: [{ name: pin.name, nets: pin.nets, offset: 0, side: 'out' }], width: 8, height: Math.max(1, pin.nets.length) * PIN });
      finishPins(j);
      edges.push({ id: edges.length, src: { node: j.id, pin: 0 }, dst: { node: dst.node, pin: dst.pin }, nets: pin.nets, feedback: false });
      joinNodes.set(k, j);
    }
    return j;
  };
  const edgeMap = new Map<string, LEdge>();
  const addEdge = (s: { node: number; pin: number }, d: { node: number; pin: number }, net: NetId) => {
    const k = pinKey(s) + '>' + pinKey(d);
    let e = edgeMap.get(k);
    if (!e) {
      e = { id: edges.length, src: { ...s }, dst: { ...d }, nets: [], feedback: false };
      edges.push(e);
      edgeMap.set(k, e);
    }
    if (!e.nets.includes(net)) e.nets.push(net);
  };
  for (const [k, list] of bySrcPin) {
    const src = list[0].src;
    const srcBus = isBusPin(src, 'out');
    // Can the whole bus go straight to destination bus pins?
    const directDst = new Set<string>();
    if (srcBus) {
      for (const c of list) if (!joinNeeded.has(pinKey(c.dst)) && isBusPin(c.dst, 'in')) directDst.add(pinKey(c.dst));
    }
    const needSplit = srcBus && list.some((c) => !directDst.has(pinKey(c.dst)));
    let split: LNode | null = null;
    if (needSplit) {
      const sn = nodes[src.node];
      const pin = sn.outPins[src.pin];
      split = addNode({ kind: 'split', label: '', key: `split:${sn.key}:${pin.name}`, inPins: [{ name: pin.name, nets: pin.nets, offset: 0, side: 'in' }], outPins: pin.nets.map((net, b) => ({ name: String(b), nets: [net], offset: 0, side: 'out' as const })), width: 8, height: Math.max(1, pin.nets.length) * PIN });
      finishPins(split);
      edges.push({ id: edges.length, src: { node: src.node, pin: src.pin }, dst: { node: split.id, pin: 0 }, nets: pin.nets, feedback: false });
    }
    void k;
    for (const c of list) {
      const dk = pinKey(c.dst);
      if (directDst.has(dk)) {
        addEdge(src, c.dst, c.net);
        continue;
      }
      const from = split ? { node: split.id, pin: c.src.bit } : { node: src.node, pin: src.pin };
      if (joinNeeded.has(dk)) {
        const j = getJoin(c.dst);
        addEdge(from, { node: j.id, pin: c.dst.bit }, c.net);
      } else addEdge(from, c.dst, c.net);
    }
  }
  // Drop unused split/join pins? Keep all bits so indices stay readable.
  return { nodes, edges, stubs, cellNode };
}
