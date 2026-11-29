import { DelayLibrary, defaultDelays } from '../synth/gates';
import { Netlist, NetId, cellOutputs, isSequential } from '../synth/netlist';

export interface TimingPath {
  /** Start: primary input or flip-flop output (by net name). */
  start: string;
  end: string;
  startKind: 'input' | 'register';
  endKind: 'output' | 'register';
  /** Arrival time at the end point (ps). */
  arrival: number;
  /** Total requirement used for the slack (ps). */
  required: number;
  slack: number;
  /** Nets along the path, start to end. */
  nets: NetId[];
  /** Cells along the path, in order. */
  cells: number[];
}

export interface HoldCheck {
  start: string;
  end: string;
  /** Shortest arrival at the flip-flop D pin after the clock edge (ps). */
  minArrival: number;
  slack: number;
}

export interface StaResult {
  /** Clock period used for required times (ps): the minimum period, or the comb max delay. */
  period: number;
  /** Maximum clock frequency in MHz (null for purely combinational designs). */
  fmaxMHz: number | null;
  /** Longest combinational delay (ps) through any path. */
  maxDelay: number;
  critical: TimingPath | null;
  paths: TimingPath[];
  hold: HoldCheck[];
  holdViolations: number;
  arrival: Float64Array;
  minArrival: Float64Array;
  required: Float64Array;
  slack: Float64Array;
  /** Breakdown of the minimum period: clk->q + logic + setup. */
  breakdown: { clkToQ: number; logic: number; setup: number } | null;
}

/**
 * Static timing analysis on the gate netlist. Nets are timing nodes (each gate has one delay for
 * all inputs). Paths start at primary inputs (t=0) and flip-flop outputs (t=clk->q) and end at
 * primary outputs and flip-flop D inputs (required = period - setup).
 */
export function analyzeTiming(nl: Netlist, lib: DelayLibrary = defaultDelays(), overrides: Map<number, number> = new Map(), opts: { period?: number } = {}): StaResult {
  const n = nl.nets.length;
  const cellDelay = new Float64Array(nl.cells.length);
  for (const c of nl.cells) {
    let t = overrides.get(c.id);
    if (t === undefined) t = isSequential(c.type) ? lib.dff.clkToQ : c.type === 'RAM' ? lib.ram.read : lib.gate[c.type] ?? 0;
    const fan = cellOutputs(c).reduce((m, o) => Math.max(m, nl.nets[o].sinks.length), 0);
    cellDelay[c.id] = t + lib.wirePerFanout * Math.max(0, fan - 1);
  }
  const arrival = new Float64Array(n).fill(-Infinity);
  const minArrival = new Float64Array(n).fill(Infinity);
  const pred = new Int32Array(n).fill(-1); // predecessor net on the longest path
  const startKind = new Int8Array(n); // 1 input, 2 register
  // Start points.
  for (const p of nl.inputs) for (const net of p.nets) {
    arrival[net] = 0;
    minArrival[net] = Infinity; // inputs are not hold-check launch points
    startKind[net] = 1;
  }
  for (const c of nl.cells) {
    if (isSequential(c.type)) {
      arrival[c.output] = cellDelay[c.id];
      minArrival[c.output] = cellDelay[c.id];
      startKind[c.output] = 2;
    } else if (c.type === 'CONST0' || c.type === 'CONST1') {
      arrival[c.output] = 0;
    }
  }
  // Topological order of combinational cells (RAM read path is combinational from read address).
  const isCombCell = (id: number) => !isSequential(nl.cells[id].type);
  const combIns = (id: number): NetId[] => {
    const c = nl.cells[id];
    if (c.type !== 'RAM') return c.inputs;
    const r = c.ram!;
    return c.inputs.slice(r.writePorts * (2 + r.abits + r.width));
  };
  const indeg = new Int32Array(nl.cells.length);
  for (const c of nl.cells) {
    if (!isCombCell(c.id)) continue;
    for (const i of combIns(c.id)) {
      const d = nl.nets[i].driver;
      if (d >= 0 && isCombCell(d)) indeg[c.id]++;
    }
  }
  const queue: number[] = [];
  for (const c of nl.cells) if (isCombCell(c.id) && indeg[c.id] === 0) queue.push(c.id);
  for (let h = 0; h < queue.length; h++) {
    const id = queue[h];
    const c = nl.cells[id];
    if (c.type !== 'CONST0' && c.type !== 'CONST1') {
      let best = -Infinity;
      let bestNet = -1;
      let mn = Infinity;
      for (const i of combIns(id)) {
        if (arrival[i] > best) {
          best = arrival[i];
          bestNet = i;
        }
        mn = Math.min(mn, minArrival[i]);
      }
      for (const o of cellOutputs(c)) {
        arrival[o] = best === -Infinity ? -Infinity : best + cellDelay[id];
        minArrival[o] = mn === Infinity ? Infinity : mn + cellDelay[id];
        pred[o] = bestNet;
      }
    }
    for (const o of cellOutputs(c)) for (const s of nl.nets[o].sinks) if (isCombCell(s) && --indeg[s] === 0) queue.push(s);
  }

  // End points.
  type End = { net: NetId; kind: 'output' | 'register'; setup: number; name: string };
  const ends: End[] = [];
  for (const p of nl.outputs) p.nets.forEach((net, i) => ends.push({ net, kind: 'output', setup: 0, name: p.nets.length > 1 ? `${p.name}[${p.msb >= p.lsb ? p.lsb + i : p.lsb - i}]` : p.name }));
  for (const c of nl.cells) {
    if (isSequential(c.type)) ends.push({ net: c.inputs[1], kind: 'register', setup: lib.dff.setup, name: `${nl.nets[c.output].name}.D` });
    if (c.type === 'RAM') {
      const r = c.ram!;
      let k = 0;
      for (let p = 0; p < r.writePorts; p++) {
        k++; // clk
        for (let j = 0; j < 1 + r.abits + r.width; j++) ends.push({ net: c.inputs[k + j], kind: 'register', setup: lib.ram.setup, name: `${r.name}.wr${p}` });
        k += 1 + r.abits + r.width;
      }
    }
  }
  const hasRegs = ends.some((e) => e.kind === 'register');
  let worstReg = 0;
  let worstRegEnd: End | null = null;
  let maxDelay = 0;
  for (const e of ends) {
    const a = arrival[e.net];
    if (a === -Infinity) continue;
    maxDelay = Math.max(maxDelay, a);
    if (e.kind === 'register' && a + e.setup > worstReg) {
      worstReg = a + e.setup;
      worstRegEnd = e;
    }
  }
  const period = opts.period ?? (hasRegs ? worstReg : maxDelay);
  const pathFor = (e: End): TimingPath => {
    const nets: NetId[] = [];
    let cur = e.net;
    let guard = 0;
    while (cur >= 0 && guard++ < 100000) {
      nets.unshift(cur);
      if (startKind[cur]) break;
      cur = pred[cur];
    }
    const cells = nets.map((x) => nl.nets[x].driver).filter((d) => d >= 0);
    const s = nets[0];
    const required = e.kind === 'register' ? period - e.setup : period;
    return {
      start: nl.nets[s].name,
      end: e.name,
      startKind: startKind[s] === 2 ? 'register' : 'input',
      endKind: e.kind,
      arrival: arrival[e.net],
      required,
      slack: required - arrival[e.net],
      nets,
      cells,
    };
  };
  const paths = ends.filter((e) => arrival[e.net] !== -Infinity && (startKind[e.net] === 0 || e.kind === 'register' || e.kind === 'output')).map(pathFor);
  // Deduplicate by end point, sort by slack (worst first).
  paths.sort((a, b) => a.slack - b.slack || b.arrival - a.arrival);
  let critical: TimingPath | null = null;
  if (hasRegs && worstRegEnd) critical = pathFor(worstRegEnd);
  else if (paths.length) critical = paths[0];

  // Required / slack per net (backward pass).
  const required = new Float64Array(n).fill(Infinity);
  for (const e of ends) required[e.net] = Math.min(required[e.net], e.kind === 'register' ? period - e.setup : period);
  for (let h = queue.length - 1; h >= 0; h--) {
    const id = queue[h];
    const c = nl.cells[id];
    let req = Infinity;
    for (const o of cellOutputs(c)) req = Math.min(req, required[o]);
    if (req === Infinity) continue;
    for (const i of combIns(id)) required[i] = Math.min(required[i], req - cellDelay[id]);
  }
  const slack = new Float64Array(n);
  for (let i = 0; i < n; i++) slack[i] = required[i] - arrival[i];

  // Hold checks: shortest register-to-register paths.
  const hold: HoldCheck[] = [];
  for (const c of nl.cells) {
    if (!isSequential(c.type)) continue;
    const d = c.inputs[1];
    const mn = minArrival[d];
    if (mn === Infinity) continue;
    hold.push({ start: '(registers)', end: `${nl.nets[c.output].name}.D`, minArrival: mn, slack: mn - lib.dff.hold });
  }
  hold.sort((a, b) => a.slack - b.slack);

  const breakdown = critical && critical.endKind === 'register'
    ? { clkToQ: critical.startKind === 'register' ? lib.dff.clkToQ : 0, logic: critical.arrival - (critical.startKind === 'register' ? lib.dff.clkToQ : 0), setup: worstRegEnd?.setup ?? lib.dff.setup }
    : null;
  return {
    period,
    fmaxMHz: hasRegs && period > 0 ? 1e6 / period : null,
    maxDelay,
    critical,
    paths,
    hold,
    holdViolations: hold.filter((h) => h.slack < 0).length,
    arrival,
    minArrival,
    required,
    slack,
    breakdown,
  };
}
