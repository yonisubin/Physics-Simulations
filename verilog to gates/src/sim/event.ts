import { L0, L1, LX, bigIntToBits, bitsToBigInt } from '../common/logic';
import { DelayLibrary, defaultDelays } from '../synth/gates';
import { Cell, Netlist, NetId, cellOutputs, isSequential } from '../synth/netlist';
import { RamState, evalGate } from './common';

export type DelayModel = 'inertial' | 'transport';

export interface EventSimOptions {
  delays?: DelayLibrary;
  model?: DelayModel;
  /** Per-cell delay overrides (ps), e.g. from "edit one gate's delay". */
  overrides?: Map<number, number>;
  /** Maximum transitions kept for waveforms/hazards (oldest dropped). */
  historyLimit?: number;
}

/** One value change on a net. `cause` is the index of the transition that triggered it. */
export interface Transition {
  net: NetId;
  time: number;
  value: number;
  cause: number;
  /** Cell whose evaluation produced this change (-1 for inputs). */
  cell: number;
}

export interface TimingViolation {
  kind: 'setup' | 'hold';
  cell: number;
  time: number;
  /** How far inside the window the data changed (ps). */
  margin: number;
}

interface Ev {
  time: number;
  seq: number;
  net: NetId;
  value: number;
  gen: number;
  cause: number;
  cell: number;
}

/** Binary min-heap on (time, seq). */
class EventQueue {
  private h: Ev[] = [];
  get size() {
    return this.h.length;
  }
  peek(): Ev | undefined {
    return this.h[0];
  }
  push(e: Ev) {
    const h = this.h;
    h.push(e);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(h[i], h[p])) {
        [h[i], h[p]] = [h[p], h[i]];
        i = p;
      } else break;
    }
  }
  pop(): Ev | undefined {
    const h = this.h;
    if (!h.length) return undefined;
    const top = h[0];
    const last = h.pop()!;
    if (h.length) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && less(h[l], h[m])) m = l;
        if (r < h.length && less(h[r], h[m])) m = r;
        if (m === i) break;
        [h[i], h[m]] = [h[m], h[i]];
        i = m;
      }
    }
    return top;
  }
  clear() {
    this.h = [];
  }
}
const less = (a: Ev, b: Ev) => a.time < b.time || (a.time === b.time && a.seq < b.seq);

/**
 * Event-driven gate-level simulator with per-gate delays. Inertial delays (default) swallow
 * pulses shorter than a gate's delay; transport delays pass every pulse. Flip-flops sample D on
 * a rising clock edge and update Q after clock-to-Q; setup and hold windows are checked.
 */
export class EventSim {
  readonly v: Uint8Array;
  now = 0;
  readonly delays: DelayLibrary;
  model: DelayModel;
  overrides: Map<number, number>;
  readonly history: Transition[] = [];
  /** Index into `history` of each net's most recent transition (-1 if none). */
  private lastTx: Int32Array;
  readonly violations: TimingViolation[] = [];
  evaluations = 0;
  private q = new EventQueue();
  private seq = 0;
  private gen: Int32Array;
  /** Projected value per net (value after pending events), for inertial filtering. */
  private projected: Uint8Array;
  private pendingCause: Int32Array;
  private sinks: number[][];
  private rams = new Map<number, RamState>();
  private lastChange: Float64Array;
  private lastClockEdge = new Map<number, number>();
  private outDelay: Float64Array;
  private historyLimit: number;
  private inputs = new Map<string, NetId[]>();

  constructor(readonly nl: Netlist, opts: EventSimOptions = {}) {
    const n = nl.nets.length;
    this.delays = opts.delays ?? defaultDelays();
    this.model = opts.model ?? 'inertial';
    this.overrides = opts.overrides ?? new Map();
    this.historyLimit = opts.historyLimit ?? 200000;
    this.v = new Uint8Array(n).fill(LX);
    this.projected = new Uint8Array(n).fill(LX);
    this.gen = new Int32Array(n);
    this.pendingCause = new Int32Array(n).fill(-1);
    this.lastTx = new Int32Array(n).fill(-1);
    this.lastChange = new Float64Array(n).fill(-Infinity);
    this.sinks = nl.nets.map((x) => x.sinks);
    this.outDelay = new Float64Array(nl.cells.length);
    this.recomputeDelays();
    for (const c of nl.cells) if (c.type === 'RAM') this.rams.set(c.id, new RamState(c));
    for (const p of nl.inputs) this.inputs.set(p.name, p.nets);
    // Constants and initial input values (0) propagate at time 0.
    for (const c of nl.cells) {
      if (c.type === 'CONST0' || c.type === 'CONST1') this.schedule(c.output, c.type === 'CONST0' ? L0 : L1, 0, -1, c.id);
    }
    for (const p of nl.inputs) for (const net of p.nets) this.schedule(net, L0, 0, -1, -1);
  }

  /** Recompute per-cell output delays (after editing the library or overrides). */
  recomputeDelays(): void {
    const d = this.delays;
    for (const c of this.nl.cells) {
      let t: number;
      if (this.overrides.has(c.id)) t = this.overrides.get(c.id)!;
      else if (isSequential(c.type)) t = d.dff.clkToQ;
      else if (c.type === 'RAM') t = d.ram.read;
      else t = d.gate[c.type] ?? 0;
      const fan = cellOutputs(c).reduce((m, o) => Math.max(m, this.nl.nets[o].sinks.length), 0);
      this.outDelay[c.id] = t + d.wirePerFanout * Math.max(0, fan - 1);
    }
  }

  cellDelay(id: number): number {
    return this.outDelay[id];
  }

  private schedule(net: NetId, value: number, time: number, cause: number, cell: number): void {
    this.gen[net]++;
    this.projected[net] = value;
    this.pendingCause[net] = cause;
    this.q.push({ time, seq: this.seq++, net, value, gen: this.gen[net], cause, cell });
  }

  /** Schedule a gate output change according to the delay model. */
  private drive(net: NetId, value: number, at: number, cause: number, cell: number): void {
    if (this.model === 'inertial') {
      if (value === this.projected[net]) return;
      if (value === this.v[net]) {
        // The pending pulse is shorter than the gate delay: cancel it (swallowed).
        this.gen[net]++;
        this.projected[net] = value;
        return;
      }
      this.schedule(net, value, at, cause, cell);
    } else {
      if (value === this.projected[net]) return;
      this.projected[net] = value;
      this.q.push({ time: at, seq: this.seq++, net, value, gen: -1, cause, cell });
    }
  }

  /** Drive a primary input now (bits LSB first or a number). */
  setInput(name: string, value: bigint | number | number[], at = this.now): void {
    const nets = this.inputs.get(name);
    if (!nets) throw new Error(`no input '${name}'`);
    const bits = Array.isArray(value) ? value : bigIntToBits(BigInt(value), nets.length);
    // Stimuli are never cancelled by later stimuli (unlike gate outputs under inertial delay).
    nets.forEach((net, i) => {
      if (this.projected[net] === bits[i] && at <= this.now) return;
      this.projected[net] = bits[i];
      this.q.push({ time: at, seq: this.seq++, net, value: bits[i], gen: -1, cause: -1, cell: -1 });
    });
  }

  /** Copy the full logic state (net values, memories, clock history) from another simulator. */
  copyStateFrom(o: EventSim): void {
    this.v.set(o.v);
    this.projected.set(o.v);
    this.now = o.now;
    this.q.clear();
    this.lastChange.fill(-Infinity);
    // History restarts at the copied state.
    this.history.length = 0;
    this.lastTx.fill(-1);
    this.violations.length = 0;
    for (const [id, st] of this.rams) {
      const src = o.rams.get(id);
      if (src) st.words = src.words.map((w) => w.slice());
    }
    for (const [k, v] of o.lastClockEdge) this.lastClockEdge.set(k, v);
  }

  get pending(): number {
    return this.q.size;
  }

  nextEventTime(): number | undefined {
    return this.q.peek()?.time;
  }

  /** Process all events with time <= t; returns the number of transitions applied. */
  runUntil(t: number): number {
    let applied = 0;
    for (;;) {
      const e = this.q.peek();
      if (!e || e.time > t) break;
      this.q.pop();
      if (e.gen !== -1 && e.gen !== this.gen[e.net]) continue; // cancelled
      this.now = e.time;
      if (this.v[e.net] === e.value) continue;
      this.apply(e);
      applied++;
    }
    if (t !== Infinity && t > this.now) this.now = t;
    return applied;
  }

  /** Run until no events remain (or the time limit). Returns the settle time. */
  settle(limit = this.now + 1e7): number {
    let last = this.now;
    while (this.q.size) {
      const e = this.q.peek()!;
      if (e.time > limit) break;
      this.runUntil(e.time);
      last = this.now;
    }
    return last;
  }

  private apply(e: Ev): void {
    const net = e.net;
    const old = this.v[net];
    this.v[net] = e.value;
    if (this.history.length >= this.historyLimit) this.trimHistory();
    const idx = this.history.length;
    this.history.push({ net, time: e.time, value: e.value, cause: e.cause, cell: e.cell });
    this.lastTx[net] = idx;
    // Hold check: data changing just after a clock edge.
    this.lastChange[net] = e.time;
    for (const s of this.sinks[net]) {
      const c = this.nl.cells[s];
      if (isSequential(c.type)) this.onFlopInput(c, net, old, idx);
      else if (c.type === 'RAM') this.onRamInput(c, net, old, idx);
      else this.evalComb(c, idx);
    }
  }

  private evalComb(c: Cell, cause: number): void {
    this.evaluations++;
    const v = evalGate(c.type, this.v, c.inputs);
    this.drive(c.output, v, this.now + this.outDelay[c.id], cause, c.id);
  }

  private onFlopInput(c: Cell, net: NetId, old: number, cause: number): void {
    const [clk, d, r] = c.inputs;
    const d0 = this.delays.dff;
    const resetVal = c.type === 'DFFR' ? L0 : L1;
    const rst = r !== undefined ? this.v[r] : L0;
    if (net === r) {
      if (rst === L1) this.drive(c.output, resetVal, this.now + this.outDelay[c.id], cause, c.id);
      else if (rst > 1 && this.v[c.output] !== resetVal) this.drive(c.output, LX, this.now + this.outDelay[c.id], cause, c.id);
      return;
    }
    if (net === clk) {
      const rising = old === L0 && this.v[clk] === L1;
      const maybe = (old === L0 && this.v[clk] > 1) || (old > 1 && this.v[clk] === L1);
      if (!rising && !maybe) return;
      this.lastClockEdge.set(c.id, this.now);
      // Setup check: D changed within the setup window before the edge.
      const dt = this.now - this.lastChange[d];
      if (dt < d0.setup && this.lastChange[d] > 0) this.violations.push({ kind: 'setup', cell: c.id, time: this.now, margin: d0.setup - dt });
      if (rst === L1) return;
      let q = this.v[d] > 1 ? LX : this.v[d];
      if (maybe && q !== this.v[c.output]) q = LX;
      this.drive(c.output, q, this.now + this.outDelay[c.id], cause, c.id);
      return;
    }
    if (net === d) {
      const edge = this.lastClockEdge.get(c.id);
      if (edge !== undefined && this.now - edge < d0.hold && this.now >= edge) this.violations.push({ kind: 'hold', cell: c.id, time: this.now, margin: d0.hold - (this.now - edge) });
    }
  }

  private onRamInput(c: Cell, net: NetId, old: number, cause: number): void {
    const st = this.rams.get(c.id)!;
    const r = st.info;
    // Write ports: rising clock edge commits a write.
    for (let p = 0; p < r.writePorts; p++) {
      const pins = st.writePortPins(p);
      if (net === pins.clk && old === L0 && this.v[net] === L1) {
        st.write(this.v, p);
        this.updateRamReads(c, st, cause);
        return;
      }
    }
    this.updateRamReads(c, st, cause);
  }

  private updateRamReads(c: Cell, st: RamState, cause: number): void {
    const outs = cellOutputs(c);
    const w = st.info.width;
    for (let p = 0; p < st.info.readPorts; p++) {
      const word = st.read(this.v, p);
      for (let i = 0; i < w; i++) this.drive(outs[p * w + i], word[i], this.now + this.outDelay[c.id], cause, c.id);
    }
  }

  private trimHistory(): void {
    // Drop the oldest half; cause indices into the dropped part become -1.
    const drop = Math.floor(this.history.length / 2);
    this.history.splice(0, drop);
    for (const t of this.history) t.cause = t.cause >= drop ? t.cause - drop : -1;
    for (let i = 0; i < this.lastTx.length; i++) this.lastTx[i] = this.lastTx[i] >= drop ? this.lastTx[i] - drop : -1;
    this.historyOffset += drop;
  }
  /** Number of transitions dropped from the front of `history`. */
  historyOffset = 0;

  getBits(name: string): number[] {
    const p = this.nl.outputs.find((x) => x.name === name) ?? this.nl.inputs.find((x) => x.name === name);
    const nets = p?.nets ?? this.nl.signals.find((s) => s.name === name)?.nets;
    if (!nets) throw new Error(`no signal '${name}'`);
    return nets.map((n) => this.v[n]);
  }

  get(name: string): bigint | null {
    return bitsToBigInt(this.getBits(name));
  }

  /** One full clock cycle with the given period: falling edge now, rising edge at period/2. */
  clockCycle(clk: string, period: number): void {
    this.setInput(clk, 0);
    this.runUntil(this.now + period / 2 - 1e-9);
    this.setInput(clk, 1, this.now);
    this.runUntil(this.now + period / 2);
  }

  /** Transitions of one net within [t0, t1]. */
  transitionsOf(net: NetId, t0 = -Infinity, t1 = Infinity): Transition[] {
    return this.history.filter((t) => t.net === net && t.time >= t0 && t.time <= t1);
  }
}
