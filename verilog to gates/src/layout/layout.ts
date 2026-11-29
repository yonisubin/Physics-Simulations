import { Netlist, isSequential } from '../synth/netlist';
import { LEdge, LNode, LStub, LayoutGraph, ViewOptions, buildViewGraph, defaultViewOptions } from './graph';
import { geometryMetrics } from './metrics';

/**
 * Sugiyama-style layered layout adapted for circuits:
 *  1. break cycles at flip-flop outputs (feedback wires loop back)
 *  2. longest-path layering, then pull gates right toward their consumers
 *  3. dummy nodes for edges spanning several layers
 *  4. crossing minimisation: barycenter sweeps + adjacent-swap refinement, fixed pin order
 *  5. coordinates: weighted isotonic placement per layer (straightens long wires)
 *  6. orthogonal routing: vertical tracks per channel, junction dots and crossing hops
 */

export interface Wire {
  edge: number;
  nets: number[];
  points: [number, number][];
  feedback: boolean;
}

export interface Hop {
  x: number;
  y: number;
  /** Edge whose horizontal segment hops over the vertical one. */
  edge: number;
}

export interface LayoutMetrics {
  crossings: number;
  wireLength: number;
  bends: number;
  bendsPerNet: number;
  nodes: number;
  dummies: number;
  layers: number;
  timeMs: number;
}

export interface Layout {
  graph: LayoutGraph;
  nodes: LNode[];
  edges: LEdge[];
  stubs: LStub[];
  wires: Wire[];
  dots: [number, number][];
  hops: Hop[];
  width: number;
  height: number;
  metrics: LayoutMetrics;
  /** Final left-to-right/top-to-bottom order per node key, to seed the next layout. */
  orderSeed: Map<string, number>;
}

export interface LayoutOptions {
  /** Ordering from a previous layout (stable layout across small edits). */
  seed?: Map<string, number>;
  sweeps?: number;
  /**
   * Draw state registers in a column with all their outputs as feedback wires (textbook FSM
   * style). When undefined, both styles are tried and the one with fewer crossings is kept.
   */
  registerColumns?: boolean;
}

const GAP = 14;
const DUMMY_GAP = 8;
const TRACK = 8;
const MIN_CHANNEL = 28;
const MARGIN = 24;

export function layoutNetlist(nl: Netlist, view: ViewOptions = defaultViewOptions(), opts: LayoutOptions = {}): Layout {
  const t0 = performance.now();
  if (opts.registerColumns !== undefined) return layoutGraph(buildViewGraph(nl, view), nl, opts, t0);
  const a = layoutGraph(buildViewGraph(nl, view), nl, { ...opts, registerColumns: true }, t0);
  if (!a.edges.some((e) => e.feedback) || a.nodes.length > 6000) return a;
  const b = layoutGraph(buildViewGraph(nl, view), nl, { ...opts, registerColumns: false }, t0);
  // Prefer the register-column style unless the alternative is clearly cleaner.
  const best = b.metrics.crossings < a.metrics.crossings * 0.85 ? b : a;
  best.metrics.timeMs = +(performance.now() - t0).toFixed(1);
  return best;
}

interface Seg {
  /** Node ids at both ends; for U-turns both are in the same layer. */
  a: number;
  ap: number; // pin index on a (out side unless dummy)
  b: number;
  bp: number;
  edge: number;
  /** 'fwd': a in layer k, b in k+1. 'uturnR': both in layer k, routed in channel k. 'uturnL': both in layer k, routed in channel k-1. */
  kind: 'fwd' | 'uturnR' | 'uturnL';
}

export function layoutGraph(g: LayoutGraph, nl: Netlist | null, opts: LayoutOptions = {}, t0 = performance.now()): Layout {
  const nodes = g.nodes;
  const edges = g.edges;

  // ---------------------------------------------------------------- 1. cycle breaking
  const isSeqNode = (n: LNode): boolean => {
    if (n.kind === 'cell') return !!n.type && isSequential(n.type);
    if (n.kind === 'ram') return true;
    if (n.kind === 'macro' && nl && n.macro) return n.macro.cells.some((c) => isSequential(nl.cells[c].type));
    if (n.kind === 'box' && nl) return nl.cells.some((c) => isSequential(c.type) && (c.hierPath === n.group || c.hierPath.startsWith(n.group + '.')));
    return false;
  };
  const N = nodes.length;
  const out: number[][] = Array.from({ length: N }, () => []);
  for (const e of edges) if (!e.feedback) out[e.src.node].push(e.id);
  breakCycles(nodes, edges, out, isSeqNode, opts.registerColumns ?? true);

  // ---------------------------------------------------------------- 2. layering
  const fwdOut: number[][] = Array.from({ length: N }, () => []);
  const fwdIn: number[][] = Array.from({ length: N }, () => []);
  for (const e of edges) {
    if (e.feedback) continue;
    fwdOut[e.src.node].push(e.id);
    fwdIn[e.dst.node].push(e.id);
  }
  const topo = topoOrder(N, edges, fwdOut, fwdIn);
  const layer = new Int32Array(N);
  for (const u of topo) {
    if (nodes[u].kind === 'in') {
      layer[u] = 0;
      continue;
    }
    let l = nodes[u].kind === 'out' ? 1 : 1;
    for (const eid of fwdIn[u]) l = Math.max(l, layer[edges[eid].src.node] + 1);
    layer[u] = l;
  }
  // Bits of one register share a column: raise each to the group's maximum and re-propagate.
  const groupKey = (n: LNode): string | null => {
    if (n.kind !== 'cell' || !n.type || !isSequential(n.type) || !nl || n.cell === undefined) return null;
    const nm = nl.nets[nl.cells[n.cell].output].names[0];
    return nm ? nm.sig : null;
  };
  const groups = new Map<string, number[]>();
  for (let u = 0; u < N; u++) {
    const k = groupKey(nodes[u]);
    if (k) (groups.get(k) ?? groups.set(k, []).get(k)!).push(u);
  }
  const pinned = new Uint8Array(N);
  if (groups.size) {
    const minL = new Int32Array(N);
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const m = Math.max(...members.map((u) => layer[u]));
      for (const u of members) {
        minL[u] = m;
        pinned[u] = 1;
      }
    }
    for (const u of topo) {
      if (nodes[u].kind === 'in') continue;
      let l = Math.max(1, minL[u]);
      for (const eid of fwdIn[u]) l = Math.max(l, layer[edges[eid].src.node] + 1);
      layer[u] = l;
    }
  }
  let maxL = 0;
  for (let u = 0; u < N; u++) if (nodes[u].kind !== 'out') maxL = Math.max(maxL, layer[u]);
  // Pull right: nodes move as close to their consumers as possible (reverse topo order).
  for (let i = topo.length - 1; i >= 0; i--) {
    const u = topo[i];
    const n = nodes[u];
    if (n.kind === 'in' || n.kind === 'out' || pinned[u]) continue;
    if (fwdOut[u].length === 0) continue;
    let minSucc = Infinity;
    for (const eid of fwdOut[u]) {
      const v = edges[eid].dst.node;
      minSucc = Math.min(minSucc, nodes[v].kind === 'out' ? maxL + 1 : layer[v]);
    }
    if (minSucc - 1 > layer[u]) layer[u] = minSucc - 1;
  }
  // Balance: move each free node to the layer in its feasible range that minimises total edge
  // span (an approximation of network-simplex layering). Fan-out from one pin counts once.
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const u of topo) {
      const n = nodes[u];
      if (n.kind === 'in' || n.kind === 'out' || pinned[u]) continue;
      let lo = 1;
      for (const eid of fwdIn[u]) lo = Math.max(lo, layer[edges[eid].src.node] + 1);
      let hi = Infinity;
      for (const eid of fwdOut[u]) {
        const v = edges[eid].dst.node;
        hi = Math.min(hi, nodes[v].kind === 'out' ? maxL + 1 : layer[v]);
      }
      hi = hi === Infinity ? lo : hi - 1;
      if (hi <= lo) continue;
      // cost(l) = sum over input edges (l - src) + max over out pins of (dst - l)
      const cost = (l: number) => {
        let c = 0;
        for (const eid of fwdIn[u]) c += l - layer[edges[eid].src.node];
        let far = 0;
        for (const eid of fwdOut[u]) {
          const v = edges[eid].dst.node;
          far = Math.max(far, (nodes[v].kind === 'out' ? maxL + 1 : layer[v]) - l);
        }
        return c + far;
      };
      let bestL = layer[u];
      let bestC = cost(bestL);
      for (let l = lo; l <= hi; l++) {
        const c = cost(l);
        if (c < bestC) {
          bestC = c;
          bestL = l;
        }
      }
      if (bestL !== layer[u]) {
        layer[u] = bestL;
        moved = true;
      }
    }
    if (!moved) break;
  }
  maxL = 0;
  for (let u = 0; u < N; u++) if (nodes[u].kind !== 'out') maxL = Math.max(maxL, layer[u]);
  const outLayer = maxL + 1;
  for (let u = 0; u < N; u++) if (nodes[u].kind === 'out') layer[u] = outLayer;
  for (let u = 0; u < N; u++) nodes[u].layer = layer[u];
  const L = outLayer + 1;

  // ---------------------------------------------------------------- 3. dummy nodes
  // Edges leaving the same pin share one trunk of dummies (a hyperedge), so a fan-out net is
  // drawn as one wire with taps instead of parallel duplicates.
  const segs: Seg[] = [];
  const segsByEdge: number[][] = Array.from({ length: edges.length }, () => []);
  const segIndex = new Map<string, number>();
  const addSeg = (sg: Seg, owner: number) => {
    const k = `${sg.kind}:${sg.a}:${sg.ap}>${sg.b}:${sg.bp}`;
    let i = segIndex.get(k);
    if (i === undefined) {
      i = segs.length;
      segs.push(sg);
      segIndex.set(k, i);
    }
    segsByEdge[owner].push(i);
  };
  const addDummy = (lay: number, edge: number, tag: string): number => {
    const e = edges[edge];
    const d: LNode = { id: nodes.length, kind: 'dummy', label: '', key: `d:${nodes[e.src.node].key}:${e.src.pin}${tag}@${lay}`, inPins: [{ name: '', nets: e.nets, offset: 0, side: 'in' }], outPins: [{ name: '', nets: e.nets, offset: 0, side: 'out' }], width: 0, height: 0, layer: lay, order: 0, x: 0, y: 0, edge };
    nodes.push(d);
    return d.id;
  };
  const bySrc = new Map<string, LEdge[]>();
  for (const e of edges) {
    const k = `${e.src.node}:${e.src.pin}`;
    (bySrc.get(k) ?? bySrc.set(k, []).get(k)!).push(e);
  }
  for (const group of bySrc.values()) {
    const s = group[0].src.node;
    const sp = group[0].src.pin;
    const ls = nodes[s].layer;
    const fwd = group.filter((e) => nodes[e.dst.node].layer > ls);
    const back = group.filter((e) => nodes[e.dst.node].layer <= ls);
    if (fwd.length) {
      const maxT = Math.max(...fwd.map((e) => nodes[e.dst.node].layer));
      const trunk = new Map<number, number>();
      for (let k = ls + 1; k < maxT; k++) trunk.set(k, addDummy(k, fwd[0].id, ''));
      for (const e of fwd) {
        e.feedback = false;
        const lt = nodes[e.dst.node].layer;
        let prev = s;
        let prevPin = sp;
        for (let k = ls + 1; k < lt; k++) {
          const d = trunk.get(k)!;
          addSeg({ a: prev, ap: prevPin, b: d, bp: 0, edge: e.id, kind: 'fwd' }, e.id);
          prev = d;
          prevPin = 0;
        }
        addSeg({ a: prev, ap: prevPin, b: e.dst.node, bp: e.dst.pin, edge: e.id, kind: 'fwd' }, e.id);
      }
    }
    if (back.length) {
      // Feedback: U-turn right of the source layer, run left through dummies, U-turn into each dst.
      const minT = Math.min(...back.map((e) => nodes[e.dst.node].layer));
      const chain = new Map<number, number>();
      for (let k = ls; k >= minT; k--) chain.set(k, addDummy(k, back[0].id, ':fb'));
      for (const e of back) {
        e.feedback = true;
        const lt = nodes[e.dst.node].layer;
        addSeg({ a: s, ap: sp, b: chain.get(ls)!, bp: 0, edge: e.id, kind: 'uturnR' }, e.id);
        for (let k = ls; k > lt; k--) addSeg({ a: chain.get(k - 1)!, ap: 0, b: chain.get(k)!, bp: 0, edge: e.id, kind: 'fwd' }, e.id);
        addSeg({ a: chain.get(lt)!, ap: 0, b: e.dst.node, bp: e.dst.pin, edge: e.id, kind: 'uturnL' }, e.id);
      }
    }
  }
  const NN = nodes.length;
  const layers: number[][] = Array.from({ length: L }, () => []);
  for (const n of nodes) layers[n.layer].push(n.id);

  // Pin offsets in flat arrays (dummies have one pin at offset 0) and node heights.
  const inBase = new Int32Array(NN + 1);
  const outBase = new Int32Array(NN + 1);
  for (let i = 0; i < NN; i++) {
    inBase[i + 1] = inBase[i] + Math.max(1, nodes[i].inPins.length);
    outBase[i + 1] = outBase[i] + Math.max(1, nodes[i].outPins.length);
  }
  const inOff = new Float64Array(inBase[NN]);
  const outOff = new Float64Array(outBase[NN]);
  const hgt = new Float64Array(NN);
  for (let i = 0; i < NN; i++) {
    const n = nodes[i];
    hgt[i] = n.height;
    n.inPins.forEach((p, k) => (inOff[inBase[i] + k] = n.kind === 'dummy' ? 0 : p.offset));
    n.outPins.forEach((p, k) => (outOff[outBase[i] + k] = n.kind === 'dummy' ? 0 : p.offset));
    if (!n.inPins.length) inOff[inBase[i]] = n.height / 2;
    if (!n.outPins.length) outOff[outBase[i]] = n.height / 2;
  }
  const isDummy = new Uint8Array(NN);
  for (let i = 0; i < NN; i++) isDummy[i] = nodes[i].kind === 'dummy' ? 1 : 0;

  // Adjacency between neighbouring layers in CSR form. For node u, entries lS[u]..lS[u+1]
  // describe segments to its left layer: other node, other (out) pin, own (in) pin, weight.
  const fwdSegs = segs.filter((sg) => sg.kind === 'fwd');
  const lS = new Int32Array(NN + 1);
  const rS = new Int32Array(NN + 1);
  for (const sg of fwdSegs) {
    rS[sg.a + 1]++;
    lS[sg.b + 1]++;
  }
  for (let i = 0; i < NN; i++) {
    lS[i + 1] += lS[i];
    rS[i + 1] += rS[i];
  }
  const M = fwdSegs.length;
  const lO = new Int32Array(M), lOP = new Int32Array(M), lMP = new Int32Array(M), lW = new Float64Array(M);
  const rO = new Int32Array(M), rOP = new Int32Array(M), rMP = new Int32Array(M), rW = new Float64Array(M);
  {
    const lFill = lS.slice(0, NN);
    const rFill = rS.slice(0, NN);
    for (const sg of fwdSegs) {
      const w = isDummy[sg.a] && isDummy[sg.b] ? 8 : isDummy[sg.a] || isDummy[sg.b] ? 2 : 1;
      const ri = rFill[sg.a]++;
      rO[ri] = sg.b;
      rOP[ri] = sg.bp;
      rMP[ri] = sg.ap;
      rW[ri] = w;
      const li = lFill[sg.b]++;
      lO[li] = sg.a;
      lOP[li] = sg.ap;
      lMP[li] = sg.bp;
      lW[li] = w;
    }
  }
  // U-turns keep the dummy next to its partner.
  const sameLayer: [number, number][] = segs.filter((sg) => sg.kind !== 'fwd').map((sg) => [sg.a, sg.b]);
  const fracOut = (u: number, p: number) => (hgt[u] > 0 ? outOff[outBase[u] + p] / hgt[u] - 0.5 : 0);
  const fracIn = (u: number, p: number) => (hgt[u] > 0 ? inOff[inBase[u] + p] / hgt[u] - 0.5 : 0);

  // ---------------------------------------------------------------- 4. ordering
  const pos = new Float64Array(NN); // index within layer
  const initialKey = (id: number): number => opts.seed?.get(nodes[id].key) ?? Infinity;
  // Initial order: inputs in declaration order; others by DFS discovery order from inputs.
  const discover = new Float64Array(NN).fill(Infinity);
  {
    let counter = 0;
    const seen = new Uint8Array(NN);
    const visit = (u: number) => {
      const stack = [u];
      while (stack.length) {
        const x = stack.pop()!;
        if (seen[x]) continue;
        seen[x] = 1;
        discover[x] = counter++;
        for (let i = rS[x + 1] - 1; i >= rS[x]; i--) if (!seen[rO[i]]) stack.push(rO[i]);
      }
    };
    for (const id of layers[0]) visit(id);
    for (let id = 0; id < NN; id++) if (!seen[id]) visit(id);
  }
  const seedKey = new Float64Array(NN);
  for (let i = 0; i < NN; i++) seedKey[i] = initialKey(i);
  for (const lay of layers) {
    lay.sort((a, b) => seedKey[a] - seedKey[b] || discover[a] - discover[b]);
    lay.forEach((id, i) => (pos[id] = i));
  }
  const fixedFirst = !opts.seed; // keep declared input order unless seeded
  const inputOrder = layers[0].slice();

  const countCross = (k: number): number => {
    // Crossings between layer k and k+1.
    const pairs: [number, number][] = [];
    for (const id of layers[k]) {
      for (let i = rS[id]; i < rS[id + 1]; i++) pairs.push([pos[id] + fracOut(id, rMP[i]), pos[rO[i]] + fracIn(rO[i], rOP[i])]);
    }
    return countInversions(pairs);
  };
  const totalCross = (): number => {
    let c = 0;
    for (let k = 0; k + 1 < L; k++) c += countCross(k);
    return c;
  };
  const bary = new Float64Array(NN);
  const sweep = (down: boolean) => {
    for (let step = 1; step < L; step++) {
      const k = down ? step : L - 1 - step;
      if (k === 0 && fixedFirst) continue;
      const lay = layers[k];
      for (const id of lay) {
        let sum = 0;
        let w = 0;
        if (down) {
          for (let i = lS[id]; i < lS[id + 1]; i++) {
            sum += lW[i] * (pos[lO[i]] + fracOut(lO[i], lOP[i]) - fracIn(id, lMP[i]));
            w += lW[i];
          }
        } else {
          for (let i = rS[id]; i < rS[id + 1]; i++) {
            sum += rW[i] * (pos[rO[i]] + fracIn(rO[i], rOP[i]) - fracOut(id, rMP[i]));
            w += rW[i];
          }
        }
        bary[id] = w > 0 ? sum / w : pos[id];
      }
      for (const [a, b] of sameLayer) {
        if (nodes[a].layer !== k) continue;
        // Pull the feedback dummy right next to its real partner (source or destination).
        const [d, partner] = isDummy[a] ? [a, b] : [b, a];
        if (isDummy[d]) bary[d] = bary[partner] + 0.4;
      }
      lay.sort((a, b) => bary[a] - bary[b] || pos[a] - pos[b]);
      for (let i = 0; i < lay.length; i++) pos[lay[i]] = i;
    }
  };
  // Commutative gates may draw their two inputs in either order (invisible: pins are unlabelled).
  const COMM = new Set(['AND2', 'OR2', 'XOR2', 'XNOR2', 'NAND2', 'NOR2']);
  const commNodes: number[] = [];
  for (let id = 0; id < N; id++) {
    const n = nodes[id];
    if (n.kind === 'cell' && n.type && COMM.has(n.type) && n.inPins.length === 2) commNodes.push(id);
  }
  const swapPins = () => {
    for (const id of commNodes) {
      let s0 = NaN;
      let s1 = NaN;
      for (let i = lS[id]; i < lS[id + 1]; i++) {
        const v = pos[lO[i]] + fracOut(lO[i], lOP[i]);
        if (lMP[i] === 0) s0 = v;
        else s1 = v;
      }
      if (Number.isNaN(s0) || Number.isNaN(s1)) continue;
      const b = inBase[id];
      const upperPin = inOff[b] <= inOff[b + 1] ? 0 : 1;
      if ((upperPin === 0 ? s0 : s1) > (upperPin === 0 ? s1 : s0)) {
        const t = inOff[b];
        inOff[b] = inOff[b + 1];
        inOff[b + 1] = t;
        nodes[id].inPins[0].offset = inOff[b];
        nodes[id].inPins[1].offset = inOff[b + 1];
      }
    }
  };
  swapPins();
  let best = layers.map((l) => l.slice());
  let bestCross = totalCross();
  const sweeps = opts.sweeps ?? (NN > 50000 ? 4 : NN > 4000 ? 6 : 16);
  // A few restarts from shuffled orders (deterministic PRNG) for small and medium graphs.
  const restarts = NN > 3000 ? 1 : NN > 800 ? 3 : 8;
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let r = 0; r < restarts && bestCross > 0; r++) {
    if (r > 0) {
      for (let k = fixedFirst ? 1 : 0; k < L; k++) {
        const lay = layers[k];
        for (let i = lay.length - 1; i > 0; i--) {
          const j = Math.floor(rand() * (i + 1));
          [lay[i], lay[j]] = [lay[j], lay[i]];
        }
        lay.forEach((id, i) => (pos[id] = i));
      }
    }
    let noImprove = 0;
    for (let it = 0; it < sweeps; it++) {
      sweep(it % 2 === 0);
      swapPins();
      const c = totalCross();
      if (c < bestCross) {
        bestCross = c;
        best = layers.map((l) => l.slice());
        noImprove = 0;
      } else if (++noImprove >= 4) break;
    }
  }
  for (let k = 0; k < L; k++) {
    layers[k] = best[k];
    layers[k].forEach((id, i) => (pos[id] = i));
  }
  swapPins();
  // Feedback turn-arounds sit directly next to their flip-flop / destination so the U-turn
  // vertical stays short; the side (above/below) follows the rest of the chain.
  const anchored = new Uint8Array(NN);
  {
    const partnerOf = new Map<number, number>();
    for (const [a, b] of sameLayer) {
      const [d, p] = isDummy[a] ? [a, b] : [b, a];
      if (isDummy[d] && !partnerOf.has(d)) partnerOf.set(d, p);
    }
    for (const [d, p] of partnerOf) {
      const k = nodes[d].layer;
      const lay = layers[k];
      lay.splice(pos[d], 1);
      for (let j = pos[d]; j < lay.length; j++) pos[lay[j]] = j;
      const pi = pos[p];
      // Chain neighbour position decides above/below.
      let nbSum = 0;
      let nbCnt = 0;
      for (let i = lS[d]; i < lS[d + 1]; i++) (nbSum += pos[lO[i]]), nbCnt++;
      for (let i = rS[d]; i < rS[d + 1]; i++) (nbSum += pos[rO[i]]), nbCnt++;
      const nbPos = nbCnt ? nbSum / nbCnt : pos[p] + 1;
      const below = nbPos >= pos[p];
      let at = below ? pi + 1 : pi;
      // Skip past other anchored dummies of the same partner.
      while (below && at < lay.length && anchored[lay[at]] && partnerOf.get(lay[at]) === p) at++;
      lay.splice(at, 0, d);
      anchored[d] = 1;
      for (let j = Math.min(at, pos[d]); j < lay.length; j++) pos[lay[j]] = j;
    }
  }
  if (fixedFirst) {
    layers[0] = inputOrder;
    inputOrder.forEach((id, i) => (pos[id] = i));
  }
  // Adjacent-swap refinement using local crossing counts between neighbours.
  const pairCross = (u: number, v: number): number => {
    // crossings among segments of u and v when u is above v
    let c = 0;
    for (let i = lS[u]; i < lS[u + 1]; i++) {
      const yu = pos[lO[i]] + fracOut(lO[i], lOP[i]);
      for (let j = lS[v]; j < lS[v + 1]; j++) if (yu > pos[lO[j]] + fracOut(lO[j], lOP[j])) c++;
    }
    for (let i = rS[u]; i < rS[u + 1]; i++) {
      const yu = pos[rO[i]] + fracIn(rO[i], rOP[i]);
      for (let j = rS[v]; j < rS[v + 1]; j++) if (yu > pos[rO[j]] + fracIn(rO[j], rOP[j])) c++;
    }
    return c;
  };
  if (NN < 40000) {
    for (let pass = 0; pass < (NN > 8000 ? 2 : 6); pass++) {
      let improved = false;
      for (let k = fixedFirst ? 1 : 0; k < L; k++) {
        const lay = layers[k];
        for (let i = 0; i + 1 < lay.length; i++) {
          const u = lay[i];
          const v = lay[i + 1];
          if (anchored[u] || anchored[v]) continue;
          if (pairCross(u, v) > pairCross(v, u)) {
            lay[i] = v;
            lay[i + 1] = u;
            pos[u] = i + 1;
            pos[v] = i;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
  }
  layers.forEach((lay) => lay.forEach((id, i) => (nodes[id].order = i)));

  // ---------------------------------------------------------------- 5. y coordinates
  const y = new Float64Array(NN);
  const gapAfter = (a: number, b: number) => (isDummy[a] && isDummy[b] ? DUMMY_GAP : isDummy[a] || isDummy[b] ? (DUMMY_GAP + GAP) / 2 : GAP);
  for (const lay of layers) {
    let cur = 0;
    for (let i = 0; i < lay.length; i++) {
      if (i > 0) cur += gapAfter(lay[i - 1], lay[i]);
      y[lay[i]] = cur;
      cur += hgt[lay[i]];
    }
  }
  // U-turn partners (feedback wire ends) attract each other within a layer.
  const partner: [number, number, 'in' | 'out'][][] = Array.from({ length: NN }, () => []);
  for (const sg of segs) {
    if (sg.kind === 'uturnR') partner[sg.b].push([sg.a, sg.ap, 'out']);
    else if (sg.kind === 'uturnL') partner[sg.a].push([sg.b, sg.bp, 'in']);
  }
  const maxLay = Math.max(1, ...layers.map((l) => l.length));
  const tBuf = new Float64Array(maxLay);
  const wBuf = new Float64Array(maxLay);
  const cBuf = new Float64Array(maxLay);
  const place = (k: number, useLeft: boolean, useRight: boolean) => {
    const lay = layers[k];
    const m = lay.length;
    if (m === 0) return;
    let acc = 0;
    for (let i = 0; i < m; i++) {
      const id = lay[i];
      if (i > 0) acc += hgt[lay[i - 1]] + gapAfter(lay[i - 1], id);
      cBuf[i] = acc;
      let sum = 0;
      let ws = 0;
      if (useLeft) for (let j = lS[id]; j < lS[id + 1]; j++) {
        sum += lW[j] * (y[lO[j]] + outOff[outBase[lO[j]] + lOP[j]] - inOff[inBase[id] + lMP[j]]);
        ws += lW[j];
      }
      if (useRight) for (let j = rS[id]; j < rS[id + 1]; j++) {
        sum += rW[j] * (y[rO[j]] + inOff[inBase[rO[j]] + rOP[j]] - outOff[outBase[id] + rMP[j]]);
        ws += rW[j];
      }
      for (const [o, op, side] of partner[id]) {
        sum += 3 * (y[o] + (side === 'out' ? outOff[outBase[o] + op] : inOff[inBase[o] + op]) + 6);
        ws += 3;
      }
      if (ws > 0) {
        tBuf[i] = sum / ws - cBuf[i];
        wBuf[i] = ws;
      } else {
        tBuf[i] = y[id] - cBuf[i];
        wBuf[i] = 0.05;
      }
    }
    const z = isotonic(tBuf.subarray(0, m), wBuf.subarray(0, m));
    for (let i = 0; i < m; i++) y[lay[i]] = z[i] + cBuf[i];
  };
  const placeIters = NN > 50000 ? 3 : NN > 20000 ? 4 : NN > 5000 ? 6 : 10;
  for (let it = 0; it < placeIters; it++) {
    const both = it > placeIters / 2;
    for (let k = 1; k < L; k++) place(k, true, both);
    for (let k = L - 2; k >= 0; k--) place(k, both, true);
  }
  // Final pass using both neighbours.
  for (let k = 0; k < L; k++) place(k, true, true);
  let minY = Infinity;
  for (let i = 0; i < NN; i++) minY = Math.min(minY, y[i]);
  for (let i = 0; i < NN; i++) nodes[i].y = Math.round(y[i] - minY + MARGIN);

  // ---------------------------------------------------------------- 6. routing
  const layerW = new Float64Array(L);
  for (const n of nodes) layerW[n.layer] = Math.max(layerW[n.layer], n.width);
  for (let k = 0; k < L; k++) layerW[k] = Math.max(layerW[k], 16);
  // Runs per channel (channel k = between layer k and k+1; channel -1 unused).
  interface Run {
    key: string;
    lefts: number[];
    rights: number[];
    lo: number;
    hi: number;
    track: number;
    nets: number[];
    edge: number;
  }
  const channels: Map<string, Run>[] = Array.from({ length: L }, () => new Map());
  const segRun: Run[] = new Array(segs.length);
  const runLeftSet = new Map<Run, Set<number>>();
  const runRightSet = new Map<Run, Set<number>>();
  const pY = (id: number, pin: number, side: 'in' | 'out') => {
    const n = nodes[id];
    if (n.kind === 'dummy') return n.y;
    const p = side === 'in' ? n.inPins[pin] : n.outPins[pin];
    return n.y + (p ? p.offset : n.height / 2);
  };
  segs.forEach((sg, i) => {
    let ch: number;
    let key: string;
    let ly: number[] = [];
    let ry: number[] = [];
    if (sg.kind === 'fwd') {
      ch = nodes[sg.a].layer;
      key = `${sg.a}:${sg.ap}`;
      ly = [pY(sg.a, sg.ap, 'out')];
      ry = [pY(sg.b, sg.bp, 'in')];
    } else if (sg.kind === 'uturnR') {
      ch = nodes[sg.a].layer;
      key = `${sg.a}:${sg.ap}`;
      ly = [pY(sg.a, sg.ap, 'out'), nodes[sg.b].y];
    } else {
      ch = nodes[sg.b].layer - 1;
      key = `u${sg.a}`;
      ry = [nodes[sg.a].y, pY(sg.b, sg.bp, 'in')];
    }
    const m = channels[ch];
    let r = m.get(key);
    if (!r) {
      r = { key, lefts: [], rights: [], lo: Infinity, hi: -Infinity, track: 0, nets: edges[sg.edge].nets, edge: sg.edge };
      m.set(key, r);
    }
    let ls = runLeftSet.get(r);
    if (!ls) {
      ls = new Set();
      runLeftSet.set(r, ls);
    }
    let rs = runRightSet.get(r);
    if (!rs) {
      rs = new Set();
      runRightSet.set(r, rs);
    }
    for (const v of ly) {
      if (!ls.has(v)) {
        ls.add(v);
        r.lefts.push(v);
      }
      if (v < r.lo) r.lo = v;
      if (v > r.hi) r.hi = v;
    }
    for (const v of ry) {
      if (!rs.has(v)) {
        rs.add(v);
        r.rights.push(v);
      }
      if (v < r.lo) r.lo = v;
      if (v > r.hi) r.hi = v;
    }
    segRun[i] = r;
  });
  const chanTracks = new Int32Array(L);
  for (let k = 0; k < L; k++) {
    const runs = [...channels[k].values()];
    // Straight runs (lo == hi with one left and one right) need no vertical: track 0 is fine.
    orderRuns(runs);
    // Pack while preserving the order (huge channels: plain left-edge packing).
    const trackEnds: { lo: number; hi: number }[][] = [];
    let prev = 0;
    if (runs.length > 400) {
      const ends: number[] = [];
      for (const r of runs) {
        let t = 0;
        while (t < ends.length && ends[t] >= r.lo - 3) t++;
        ends[t] = r.hi;
        r.track = t;
      }
      chanTracks[k] = ends.length;
      continue;
    }
    for (const r of runs) {
      let t = prev;
      for (;;) {
        const occ = trackEnds[t] ?? (trackEnds[t] = []);
        if (!occ.some((iv) => !(r.hi < iv.lo - 3 || r.lo > iv.hi + 3))) break;
        t++;
      }
      trackEnds[t].push({ lo: r.lo, hi: r.hi });
      r.track = t;
      prev = t;
    }
    chanTracks[k] = trackEnds.length;
  }
  const chanW = new Float64Array(L);
  for (let k = 0; k < L; k++) chanW[k] = Math.max(MIN_CHANNEL, (chanTracks[k] + 1) * TRACK + 8);
  const layerX = new Float64Array(L);
  let xAcc = MARGIN;
  for (let k = 0; k < L; k++) {
    layerX[k] = xAcc;
    xAcc += layerW[k] + chanW[k];
  }
  for (const n of nodes) {
    n.x = Math.round(n.kind === 'dummy' ? layerX[n.layer] : layerX[n.layer] + (layerW[n.layer] - n.width) / 2);
  }
  const trackX = (ch: number, t: number, nTracks: number) => {
    const x0 = layerX[ch] + layerW[ch];
    const w = chanW[ch];
    // Centre the used tracks in the channel.
    const used = (nTracks + 1) * TRACK;
    return Math.round(x0 + (w - used) / 2 + (t + 1) * TRACK);
  };
  const runX = new Map<Run, number>();
  for (let k = 0; k < L; k++) for (const r of channels[k].values()) runX.set(r, trackX(k, r.track, chanTracks[k]));

  // Build wires per edge.
  const wires: Wire[] = [];
  let bends = 0;
  for (const e of edges) {
    const pts: [number, number][] = [];
    const push = (x: number, yy: number) => {
      const last = pts[pts.length - 1];
      if (last && last[0] === x && last[1] === yy) return;
      pts.push([x, yy]);
    };
    for (const si of segsByEdge[e.id]) {
      const sg = segs[si];
      const r = segRun[si];
      const tx = runX.get(r)!;
      const na = nodes[sg.a];
      const nb = nodes[sg.b];
      if (sg.kind === 'fwd' && e.feedback) {
        // Feedback trunk runs right-to-left: from b (layer k) to a (layer k-1).
        const ya = na.y;
        const yb = nb.y;
        push(layerX[nb.layer], yb);
        if (ya !== yb) {
          push(tx, yb);
          push(tx, ya);
        }
        push(layerX[na.layer] + layerW[na.layer], ya);
        push(layerX[na.layer], ya);
      } else if (sg.kind === 'fwd') {
        const ya = pY(sg.a, sg.ap, 'out');
        const yb = pY(sg.b, sg.bp, 'in');
        const xa = na.kind === 'dummy' ? layerX[na.layer] + layerW[na.layer] : na.x + na.width;
        const xb = nb.kind === 'dummy' ? layerX[nb.layer] : nb.x;
        if (na.kind === 'dummy' && pts.length === 0) push(layerX[na.layer], ya);
        push(xa, ya);
        if (ya !== yb) {
          push(tx, ya);
          push(tx, yb);
        }
        push(xb, yb);
        if (nb.kind === 'dummy') push(layerX[nb.layer] + layerW[nb.layer], yb);
      } else if (sg.kind === 'uturnR') {
        const ya = pY(sg.a, sg.ap, 'out');
        push(na.x + na.width, ya);
        push(tx, ya);
        push(tx, nb.y);
        push(layerX[nb.layer] + layerW[nb.layer], nb.y);
        push(layerX[nb.layer], nb.y);
      } else {
        const yb = pY(sg.b, sg.bp, 'in');
        push(layerX[na.layer] + layerW[na.layer], na.y);
        push(layerX[na.layer], na.y);
        push(tx, na.y);
        push(tx, yb);
        push(nb.x, yb);
      }
    }
    // Remove collinear points (and dummy-pass-throughs) so bends are real corners.
    const clean = simplify(pts);
    bends += Math.max(0, clean.length - 2);
    wires.push({ edge: e.id, nets: e.nets, points: clean, feedback: e.feedback });
  }

  // Junction dots per channel run; crossings and hops come from the final geometry.
  const dots: [number, number][] = [];
  for (let k = 0; k < L; k++) {
    for (const r of channels[k].values()) {
      const x = runX.get(r)!;
      const ys = new Map<number, number>();
      for (const yy of r.lefts) ys.set(yy, (ys.get(yy) ?? 0) + 1);
      for (const yy of r.rights) ys.set(yy, (ys.get(yy) ?? 0) + 1);
      for (const [yy, cnt] of ys) {
        const deg = cnt + (yy > r.lo ? 1 : 0) + (yy < r.hi ? 1 : 0);
        if (deg >= 3) dots.push([x, yy]);
      }
    }
  }
  let width = xAcc + MARGIN;
  let height = 0;
  for (const n of nodes) height = Math.max(height, n.y + n.height);
  height += MARGIN * 2;
  width = Math.max(width, 200);
  const realNodes = nodes.filter((n) => n.kind !== 'dummy');
  const lines = wires.map((w) => ({ key: `${edges[w.edge].src.node}:${edges[w.edge].src.pin}`, points: w.points }));
  const keyEdge = new Map<string, number>();
  wires.forEach((w, i) => keyEdge.set(lines[i].key, w.edge));
  const gm = geometryMetrics(lines);
  const cps = gm.points;
  // Hops are drawn only while they help; beyond that they are noise (and costly to render).
  const hops: Hop[] = cps.length > 20000 ? [] : cps.map((c) => ({ x: c.x, y: c.y, edge: keyEdge.get(c.hKey) ?? 0 }));
  const crossings = cps.length;
  const wireLength = gm.length;
  const orderSeed = new Map<string, number>();
  for (const n of realNodes) orderSeed.set(n.key, n.order);
  const t1 = performance.now();
  return {
    graph: g,
    nodes,
    edges,
    stubs: g.stubs,
    wires,
    dots,
    hops,
    width,
    height,
    orderSeed,
    metrics: {
      crossings,
      wireLength: Math.round(wireLength),
      bends,
      bendsPerNet: edges.length ? +(bends / edges.length).toFixed(2) : 0,
      nodes: realNodes.length,
      dummies: nodes.length - realNodes.length,
      layers: L,
      timeMs: +(t1 - t0).toFixed(1),
    },
  };
}

function gapBetween(a: LNode, b: LNode): number {
  return a.kind === 'dummy' && b.kind === 'dummy' ? DUMMY_GAP : a.kind === 'dummy' || b.kind === 'dummy' ? (DUMMY_GAP + GAP) / 2 : GAP;
}

/** Remove repeated and collinear points. */
function simplify(pts: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const p of pts) {
    const n = out.length;
    if (n && out[n - 1][0] === p[0] && out[n - 1][1] === p[1]) continue;
    if (n >= 2) {
      const a = out[n - 2];
      const b = out[n - 1];
      if ((a[0] === b[0] && b[0] === p[0]) || (a[1] === b[1] && b[1] === p[1])) {
        out[n - 1] = p;
        continue;
      }
    }
    out.push(p);
  }
  return out;
}

/** Weighted isotonic regression (Pool Adjacent Violators): min sum w(z-t)^2 s.t. z non-decreasing. */
export function isotonic(t: Float64Array, w: Float64Array): Float64Array {
  const m = t.length;
  const val = new Float64Array(m);
  const wt = new Float64Array(m);
  const cnt = new Int32Array(m);
  let top = 0;
  for (let i = 0; i < m; i++) {
    val[top] = t[i];
    wt[top] = w[i];
    cnt[top] = 1;
    top++;
    while (top >= 2 && val[top - 2] > val[top - 1]) {
      const nw = wt[top - 2] + wt[top - 1];
      val[top - 2] = (val[top - 2] * wt[top - 2] + val[top - 1] * wt[top - 1]) / nw;
      wt[top - 2] = nw;
      cnt[top - 2] += cnt[top - 1];
      top--;
    }
  }
  const z = new Float64Array(m);
  let i = 0;
  for (let b = 0; b < top; b++) for (let k = 0; k < cnt[b]; k++) z[i++] = val[b];
  return z;
}

/** Count inversions (crossings) among segment endpoint pairs. */
export function countInversions(pairs: [number, number][]): number {
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const arr = pairs.map((p) => p[1]);
  let count = 0;
  const tmp = new Array(arr.length);
  const sort = (lo: number, hi: number) => {
    if (hi - lo < 2) return;
    const mid = (lo + hi) >> 1;
    sort(lo, mid);
    sort(mid, hi);
    let i = lo;
    let j = mid;
    let k = lo;
    while (i < mid && j < hi) {
      if (arr[j] < arr[i]) {
        count += mid - i;
        tmp[k++] = arr[j++];
      } else tmp[k++] = arr[i++];
    }
    while (i < mid) tmp[k++] = arr[i++];
    while (j < hi) tmp[k++] = arr[j++];
    for (let x = lo; x < hi; x++) arr[x] = tmp[x];
  };
  sort(0, arr.length);
  return count;
}

/** Topological order over non-feedback edges (Kahn), inputs first. */
function topoOrder(N: number, edges: LEdge[], fwdOut: number[][], fwdIn: number[][]): number[] {
  const indeg = new Int32Array(N);
  for (let u = 0; u < N; u++) indeg[u] = fwdIn[u].length;
  const q: number[] = [];
  for (let u = 0; u < N; u++) if (indeg[u] === 0) q.push(u);
  const order: number[] = [];
  for (let h = 0; h < q.length; h++) {
    const u = q[h];
    order.push(u);
    for (const eid of fwdOut[u]) {
      const v = edges[eid].dst.node;
      if (--indeg[v] === 0) q.push(v);
    }
  }
  return order;
}

/**
 * Mark feedback edges so the remaining graph is acyclic. Edges leaving sequential nodes inside a
 * strongly connected component are cut first (feedback through flip-flops); any remaining cycles
 * are broken at DFS back edges.
 */
function breakCycles(nodes: LNode[], edges: LEdge[], out: number[][], isSeq: (n: LNode) => boolean, registerColumns: boolean): void {
  if (registerColumns) {
    // State registers (flip-flops on a cycle): every output is drawn as feedback, so the
    // next-state logic sits to their left and the register bits line up in one column.
    const comp = tarjan(nodes.length, (u) => out[u].map((e) => edges[e].dst.node));
    const size = new Map<number, number>();
    for (const c of comp) size.set(c, (size.get(c) ?? 0) + 1);
    for (const e of edges) {
      const a = e.src.node;
      const dk = nodes[e.dst.node].kind;
      if (dk === 'out' || dk === 'join') continue;
      if (isSeq(nodes[a]) && (size.get(comp[a])! > 1 || out[a].some((x) => edges[x].dst.node === a))) e.feedback = true;
    }
  }
  for (let round = 0; registerColumns && round < 50; round++) {
    const comp = tarjan(nodes.length, (u) => out[u].filter((e) => !edges[e].feedback).map((e) => edges[e].dst.node));
    const size = new Map<number, number>();
    for (const c of comp) size.set(c, (size.get(c) ?? 0) + 1);
    let cut = false;
    for (const e of edges) {
      if (e.feedback) continue;
      const a = e.src.node;
      const b = e.dst.node;
      if (a === b) {
        e.feedback = true;
        cut = true;
        continue;
      }
      if (comp[a] === comp[b] && (size.get(comp[a]) ?? 0) > 1 && isSeq(nodes[a])) {
        e.feedback = true;
        cut = true;
      }
    }
    if (!cut) break;
  }
  // Remaining cycles (e.g. through collapsed boxes): DFS back edges.
  const state = new Uint8Array(nodes.length);
  for (let s = 0; s < nodes.length; s++) {
    if (state[s]) continue;
    const stack: [number, number][] = [[s, 0]];
    state[s] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const list = out[top[0]];
      if (top[1] < list.length) {
        const e = edges[list[top[1]++]];
        if (e.feedback) continue;
        const v = e.dst.node;
        if (state[v] === 1) e.feedback = true;
        else if (state[v] === 0) {
          state[v] = 1;
          stack.push([v, 0]);
        }
      } else {
        state[top[0]] = 2;
        stack.pop();
      }
    }
  }
}

function tarjan(n: number, succ: (u: number) => number[]): Int32Array {
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1);
  const st: number[] = [];
  let idx = 0;
  let c = 0;
  for (let s = 0; s < n; s++) {
    if (index[s] >= 0) continue;
    const call: [number, number[], number][] = [[s, succ(s), 0]];
    index[s] = low[s] = idx++;
    st.push(s);
    onStack[s] = 1;
    while (call.length) {
      const fr = call[call.length - 1];
      const [u, ss] = fr;
      if (fr[2] < ss.length) {
        const v = ss[fr[2]++];
        if (index[v] < 0) {
          index[v] = low[v] = idx++;
          st.push(v);
          onStack[v] = 1;
          call.push([v, succ(v), 0]);
        } else if (onStack[v]) low[u] = Math.min(low[u], index[v]);
      } else {
        call.pop();
        if (call.length) {
          const p = call[call.length - 1][0];
          low[p] = Math.min(low[p], low[u]);
        }
        if (low[u] === index[u]) {
          for (;;) {
            const w = st.pop()!;
            onStack[w] = 0;
            comp[w] = c;
            if (w === u) break;
          }
          c++;
        }
      }
    }
  }
  return comp;
}

/**
 * Order the vertical tracks of a channel. Crossings between two runs depend only on which is
 * further left, so the total is a sum of pairwise costs (a linear-ordering problem); we start
 * from a sort by position and improve by repeatedly re-inserting each run at its best position.
 */
function orderRuns(runs: { lefts: number[]; rights: number[]; lo: number; hi: number }[]): void {
  const n = runs.length;
  runs.sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  if (n < 2 || n > 250) return;
  const inside = (ys: number[], lo: number, hi: number) => {
    let c = 0;
    for (let i = 0; i < ys.length; i++) if (ys[i] > lo && ys[i] < hi) c++;
    return c;
  };
  const same = (a: number[], b: number[]) => {
    let c = 0;
    for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (a[i] === b[j]) c++;
    return c;
  };
  // cost[i*n+j] = crossings when run i is left of run j (only overlapping pairs are non-zero)
  const cost = new Float32Array(n * n);
  let any = false;
  for (let i = 0; i < n; i++) {
    const A = runs[i];
    for (let j = i + 1; j < n && runs[j].lo <= A.hi; j++) {
      const B = runs[j];
      const ab = inside(B.lefts, A.lo, A.hi) + inside(A.rights, B.lo, B.hi) + 10 * same(A.rights, B.lefts);
      const ba = inside(A.lefts, B.lo, B.hi) + inside(B.rights, A.lo, A.hi) + 10 * same(B.rights, A.lefts);
      cost[i * n + j] = ab;
      cost[j * n + i] = ba;
      if (ab !== ba) any = true;
    }
  }
  if (!any) return;
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const passes = n > 150 ? 2 : 4;
  for (let pass = 0; pass < passes; pass++) {
    let improved = false;
    for (let k = 0; k < n; k++) {
      const r = order[k];
      // Cost of r at slot p among the others (others keep their relative order):
      // f(p) = sum_{q<p} cost[o_q, r] + sum_{q>=p} cost[r, o_q]. Track f incrementally.
      let f = 0;
      for (let q = 0; q < n; q++) if (q !== k) f += cost[r * n + order[q]];
      let best = f;
      let bestP = 0;
      let p = 0;
      let stay = k === 0 ? f : NaN;
      for (let q = 0; q < n; q++) {
        if (q === k) continue;
        const o = order[q];
        f += cost[o * n + r] - cost[r * n + o];
        p++;
        if (p === k) stay = f;
        if (f < best - 1e-6) {
          best = f;
          bestP = p;
        }
      }
      if (bestP !== k && best < stay - 1e-6) {
        // move r from k to bestP (index among others)
        if (bestP > k) {
          for (let q = k; q < bestP; q++) order[q] = order[q + 1];
        } else {
          for (let q = k; q > bestP; q--) order[q] = order[q - 1];
        }
        order[bestP] = r;
        improved = true;
      }
    }
    if (!improved) break;
  }
  const copy = runs.slice();
  for (let i = 0; i < n; i++) runs[i] = copy[order[i]];
}
