import { Netlist, NetId } from '../synth/netlist';
import { EventSim, Transition } from './event';

export interface HazardPath {
  /** Nets from the toggled input to the reconvergence gate input, with arrival times. */
  nets: { net: NetId; name: string; time: number }[];
  delay: number;
}

export interface Hazard {
  /** The glitching net closest to the cause (output of the reconvergence gate). */
  net: NetId;
  name: string;
  kind: 'static-1' | 'static-0' | 'dynamic';
  /** Times of the transitions inside the window. */
  times: number[];
  width: number;
  /** Cell where the unequal paths reconverge. */
  cell: number;
  paths: HazardPath[];
  /** Other nets that glitch as a consequence. */
  propagated: NetId[];
  /** Observable outputs / register inputs reached by this glitch. */
  observedAt: string[];
  suggestion: string;
}

/**
 * Hazard analysis for one input change, independent of the display delay model: a transport-delay
 * copy of the simulator starts from the same state, applies the change and reports every net that
 * changes more than once before settling. `filtered` tells whether the main (inertial) simulation
 * swallowed the pulse.
 */
export function analyzeInputChange(sim: EventSim, changes: Record<string, bigint | number>): (Hazard & { filtered: boolean })[] {
  const shadow = new EventSim(sim.nl, { delays: sim.delays, model: 'transport', overrides: sim.overrides });
  shadow.settle();
  shadow.copyStateFrom(sim);
  const initial = sim.v.slice();
  const t0 = shadow.now;
  for (const [k, v] of Object.entries(changes)) shadow.setInput(k, v, t0);
  shadow.settle();
  return detectHazards(shadow, t0, Infinity, { initial }).map((h) => {
    const mainTx = sim.history.filter((t) => t.net === h.net && t.time >= t0);
    return { ...h, filtered: sim.model === 'inertial' && mainTx.length < 2 };
  });
}

/**
 * Find nets that change more than once between an input change (t0) and settling (t1):
 * glitches caused by unequal path delays. Root glitches are reported with the two
 * reconverging paths; classic SOP/POS hazards get a consensus-term suggestion.
 */
export function detectHazards(sim: EventSim, t0: number, t1 = Infinity, opts: { includeInternal?: boolean; initial?: Uint8Array } = {}): Hazard[] {
  const nl = sim.nl;
  const byNet = new Map<NetId, Transition[]>();
  for (const t of sim.history) {
    if (t.time < t0 || t.time > t1) continue;
    (byNet.get(t.net) ?? byNet.set(t.net, []).get(t.net)!).push(t);
  }
  const glitching = new Set<NetId>();
  for (const [net, txs] of byNet) if (txs.length >= 2) glitching.add(net);
  const hazards: Hazard[] = [];
  lastGlitching = glitching;
  const isRoot = (net: NetId) => {
    const d = nl.nets[net].driver;
    if (d < 0) return false;
    const c = nl.cells[d];
    if (c.type === 'RAM' || c.type.startsWith('DFF')) return false;
    return c.inputs.every((i) => !glitching.has(i));
  };
  // Observable glitches reach a primary output or a flip-flop / memory input.
  const outputNets = new Set(nl.outputs.flatMap((p) => p.nets));
  const observable = [...glitching].filter((net) => outputNets.has(net) || nl.nets[net].sinks.some((s) => nl.cells[s].type.startsWith('DFF') || nl.cells[s].type === 'RAM'));
  const rootSet = new Set<NetId>();
  for (const o of opts.includeInternal ? [...glitching] : observable) {
    // Walk back through glitching fan-in to where the glitch is born.
    const stack = [o];
    const seen = new Set<NetId>();
    while (stack.length) {
      const n = stack.pop()!;
      if (seen.has(n)) continue;
      seen.add(n);
      if (isRoot(n)) rootSet.add(n);
      const d = nl.nets[n].driver;
      if (d >= 0) for (const i of nl.cells[d].inputs) if (glitching.has(i)) stack.push(i);
    }
  }
  const roots = [...rootSet];
  for (const net of roots) {
    const txs = byNet.get(net)!;
    let before = valueBefore(sim, net, t0);
    if (before > 1 && opts.initial) before = opts.initial[net];
    const after = txs[txs.length - 1].value;
    const kind: Hazard['kind'] = before === after ? (before === 1 ? 'static-1' : 'static-0') : 'dynamic';
    const cell = nl.nets[net].driver;
    const c = nl.cells[cell];
    // The input transitions inside the window that caused the output to move.
    const inputTx = c.inputs
      .map((i) => {
        const l = byNet.get(i);
        return l ? l[l.length - 1] : undefined;
      })
      .filter((x): x is Transition => !!x);
    const paths = inputTx.map((tx) => tracePath(sim, nl, tx)).sort((a, b) => a.delay - b.delay);
    hazards.push({
      net,
      name: nl.nets[net].name,
      kind,
      times: txs.map((t) => t.time),
      width: txs.length >= 2 ? txs[1].time - txs[0].time : 0,
      cell,
      paths,
      propagated: [...glitching].filter((g) => g !== net && downstreamOf(nl, net).has(g)),
      observedAt: observable.filter((o) => o === net || downstreamOf(nl, net).has(o)).map((o) => nl.nets[o].name),
      suggestion: suggestFix(nl, cell, kind),
    });
  }
  return hazards;
}

/** Every net that changed more than once in the last analysed window (for flashing). */
export let lastGlitching: Set<NetId> = new Set();

/** All nets with two or more transitions in [t0, t1]. */
export function glitchingNets(sim: EventSim, t0: number, t1 = Infinity): Set<NetId> {
  const count = new Map<NetId, number>();
  for (const t of sim.history) if (t.time >= t0 && t.time <= t1) count.set(t.net, (count.get(t.net) ?? 0) + 1);
  return new Set([...count].filter(([, c]) => c >= 2).map(([n]) => n));
}

function valueBefore(sim: EventSim, net: NetId, t0: number): number {
  let v = 2;
  for (const t of sim.history) {
    if (t.time >= t0) break;
    if (t.net === net) v = t.value;
  }
  return v;
}

function tracePath(sim: EventSim, nl: Netlist, tx: Transition): HazardPath {
  const nets: HazardPath['nets'] = [];
  let cur: Transition | undefined = tx;
  let guard = 0;
  while (cur && guard++ < 10000) {
    nets.unshift({ net: cur.net, name: nl.nets[cur.net].name, time: cur.time });
    cur = cur.cause >= 0 ? sim.history[cur.cause] : undefined;
  }
  return { nets, delay: nets.length ? nets[nets.length - 1].time - nets[0].time : 0 };
}

function downstreamOf(nl: Netlist, net: NetId): Set<NetId> {
  const seen = new Set<NetId>();
  const stack = [net];
  while (stack.length) {
    const n = stack.pop()!;
    for (const s of nl.nets[n].sinks) {
      const c = nl.cells[s];
      for (const o of c.outputs ?? [c.output]) if (!seen.has(o)) {
        seen.add(o);
        stack.push(o);
      }
    }
  }
  return seen;
}

type Literal = { net: NetId; neg: boolean; name: string };

/** Literals of a product (AND tree) or sum (OR tree) term, if it is one. */
function termLiterals(nl: Netlist, net: NetId, op: 'AND2' | 'OR2', depth = 0): Literal[] | null {
  const lit = literal(nl, net);
  const d = nl.nets[net].driver;
  if (d >= 0 && nl.cells[d].type === op && depth < 6) {
    const parts = nl.cells[d].inputs.map((i) => termLiterals(nl, i, op, depth + 1));
    if (parts.some((p) => p === null)) return lit ? [lit] : null;
    return parts.flat() as Literal[];
  }
  return lit ? [lit] : null;
}

function literal(nl: Netlist, net: NetId): Literal | null {
  const d = nl.nets[net].driver;
  if (d >= 0 && nl.cells[d].type === 'NOT') {
    const src = nl.cells[d].inputs[0];
    return { net: src, neg: true, name: nl.nets[src].name };
  }
  // Primary inputs, flip-flop outputs and named signals count as variables.
  if (d < 0 || nl.cells[d].type.startsWith('DFF') || nl.nets[net].names.length) return { net, neg: false, name: nl.nets[net].name };
  return null;
}

/** Consensus-term suggestion for two-level hazards, else general advice. */
export function suggestFix(nl: Netlist, cell: number, kind: Hazard['kind']): string {
  const c = nl.cells[cell];
  const dual = kind === 'static-0' || c.type === 'AND2';
  const outer = dual ? 'AND2' : 'OR2';
  const inner = dual ? 'OR2' : 'AND2';
  if (c.type === outer && c.inputs.length === 2) {
    const [t1, t2] = c.inputs.map((i) => termLiterals(nl, i, inner));
    if (t1 && t2) {
      for (const x of t1) {
        const y = t2.find((l) => l.net === x.net && l.neg !== x.neg);
        if (!y) continue;
        const rest = [...t1.filter((l) => l !== x), ...t2.filter((l) => l !== y)];
        const uniq = rest.filter((l, i) => rest.findIndex((m) => m.net === l.net && m.neg === l.neg) === i);
        if (uniq.length === 0) break;
        const term = uniq.map((l) => (l.neg ? '~' : '') + l.name).join(dual ? ' | ' : ' & ');
        return `${kind} hazard on ${x.name}: the ${x.name} and ~${x.name} paths have different delays. Add the consensus term (${term}) to the ${dual ? 'product' : 'sum'} to remove it.`;
      }
    }
  }
  return `${kind} hazard: two paths from the same input reconverge here with different delays. Equalise the path delays, or sample the signal with a flip-flop after it settles.`;
}
