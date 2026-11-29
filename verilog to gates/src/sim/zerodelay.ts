import { L0, L1, LX, bigIntToBits, bitsToBigInt } from '../common/logic';
import { Netlist, NetId, Port, isSequential } from '../synth/netlist';
import { RamState, combOrder } from './common';

const OP: Record<string, number> = { NOT: 0, BUF: 1, AND2: 2, OR2: 3, NAND2: 4, NOR2: 5, XOR2: 6, XNOR2: 7, MUX2: 8, CONST0: 9, CONST1: 10, RAM: 11 };

/**
 * Levelized zero-delay simulator for functional checks. Combinational cells are compiled into
 * flat typed arrays and evaluated in topological order; flip-flops update on rising edges of
 * their clock nets (sampled from the state before the edge).
 */
export class ZeroDelaySim {
  readonly v: Uint8Array;
  private ops: Uint8Array;
  private a: Int32Array;
  private b: Int32Array;
  private s: Int32Array;
  private y: Int32Array;
  private ramCells: { id: number; state: RamState }[] = [];
  private ramByCell = new Map<number, RamState>();
  private flops: { id: number; clk: NetId; d: NetId; r: NetId; q: NetId; kind: 0 | 1 | 2 }[] = [];
  private prevClk: Uint8Array;
  private inputs = new Map<string, Port>();
  private outputs = new Map<string, Port>();
  evaluations = 0;

  constructor(readonly nl: Netlist) {
    const n = nl.nets.length;
    this.v = new Uint8Array(n).fill(LX);
    const order = combOrder(nl);
    const m = order.length;
    this.ops = new Uint8Array(m);
    this.a = new Int32Array(m);
    this.b = new Int32Array(m);
    this.s = new Int32Array(m);
    this.y = new Int32Array(m);
    order.forEach((id, k) => {
      const c = nl.cells[id];
      this.ops[k] = OP[c.type];
      this.a[k] = c.inputs[0] ?? -1;
      this.b[k] = c.inputs[1] ?? -1;
      this.s[k] = c.inputs[2] ?? -1;
      this.y[k] = id; // for RAM we need the cell id
      if (c.type !== 'RAM') this.y[k] = c.output;
      else {
        const st = new RamState(c);
        this.ramCells.push({ id, state: st });
        this.ramByCell.set(id, st);
        this.y[k] = -1 - id;
      }
    });
    for (const c of nl.cells) {
      if (!isSequential(c.type)) continue;
      this.flops.push({ id: c.id, clk: c.inputs[0], d: c.inputs[1], r: c.inputs[2] ?? -1, q: c.output, kind: c.type === 'DFF' ? 0 : c.type === 'DFFR' ? 1 : 2 });
    }
    this.prevClk = new Uint8Array(n).fill(LX);
    for (const p of nl.inputs) this.inputs.set(p.name, p);
    for (const p of nl.outputs) this.outputs.set(p.name, p);
    for (const p of nl.inputs) for (const net of p.nets) this.v[net] = L0;
    this.settle();
  }

  setInput(name: string, value: bigint | number | number[]): void {
    const p = this.inputs.get(name);
    if (!p) throw new Error(`no input '${name}'`);
    const bits = Array.isArray(value) ? value : bigIntToBits(BigInt(value), p.nets.length);
    p.nets.forEach((net, i) => (this.v[net] = bits[i]));
  }

  getBits(name: string): number[] {
    const p = this.outputs.get(name) ?? this.inputs.get(name);
    if (p) return p.nets.map((n) => this.v[n]);
    const s = this.nl.signals.find((x) => x.name === name);
    if (!s) throw new Error(`no signal '${name}'`);
    return s.nets.map((n) => this.v[n]);
  }

  get(name: string): bigint | null {
    return bitsToBigInt(this.getBits(name));
  }

  private evalComb(): void {
    const { v, ops, a, b, s, y } = this;
    const m = ops.length;
    for (let k = 0; k < m; k++) {
      const op = ops[k];
      let r: number;
      switch (op) {
        case 0: { const x = v[a[k]]; r = x === 0 ? 1 : x === 1 ? 0 : LX; break; }
        case 1: { const x = v[a[k]]; r = x > 1 ? LX : x; break; }
        case 2: case 4: {
          const p = v[a[k]], q = v[b[k]];
          r = p === 0 || q === 0 ? 0 : p === 1 && q === 1 ? 1 : LX;
          if (op === 4) r = r === 0 ? 1 : r === 1 ? 0 : LX;
          break;
        }
        case 3: case 5: {
          const p = v[a[k]], q = v[b[k]];
          r = p === 1 || q === 1 ? 1 : p === 0 && q === 0 ? 0 : LX;
          if (op === 5) r = r === 0 ? 1 : r === 1 ? 0 : LX;
          break;
        }
        case 6: case 7: {
          const p = v[a[k]], q = v[b[k]];
          r = p > 1 || q > 1 ? LX : p ^ q;
          if (op === 7 && r < 2) r ^= 1;
          break;
        }
        case 8: {
          const sel = v[s[k]], p = v[a[k]], q = v[b[k]];
          if (sel === 0) r = p > 1 ? LX : p;
          else if (sel === 1) r = q > 1 ? LX : q;
          else r = p === q && p < 2 ? p : LX;
          break;
        }
        case 9: r = L0; break;
        case 10: r = L1; break;
        default: {
          // RAM read ports
          const id = -1 - y[k];
          const st = this.ramByCell.get(id)!;
          const c = this.nl.cells[id];
          const w = st.info.width;
          for (let p = 0; p < st.info.readPorts; p++) {
            const word = st.read(v, p);
            for (let i = 0; i < w; i++) v[c.outputs![p * w + i]] = word[i];
          }
          continue;
        }
      }
      v[y[k]] = r;
    }
    this.evaluations += m;
  }

  /** Propagate combinational logic and handle clock edges / async resets until stable. */
  settle(): void {
    for (let iter = 0; iter < 64; iter++) {
      const before = this.v.slice();
      this.evalComb();
      let changed = false;
      // Rising-edge detection on flop clocks; D sampled from the pre-edge state.
      const updates: [NetId, number][] = [];
      for (const f of this.flops) {
        const c = this.v[f.clk];
        const pc = this.prevClk[f.clk];
        let q = this.v[f.q];
        if (pc === L0 && c === L1) q = before[f.d] > 1 ? LX : before[f.d];
        else if ((pc === L0 && c > 1) || (pc > 1 && c === L1)) {
          // Edge involving X: result unknown unless D equals Q.
          if (before[f.d] !== q) q = LX;
        }
        if (f.kind !== 0) {
          const r = this.v[f.r];
          const rv = f.kind === 1 ? L0 : L1;
          if (r === L1) q = rv;
          else if (r > 1 && q !== rv) q = LX;
        }
        if (q !== this.v[f.q]) updates.push([f.q, q]);
      }
      for (const { state } of this.ramCells) {
        for (let p = 0; p < state.info.writePorts; p++) {
          const pins = state.writePortPins(p);
          if (this.prevClk[pins.clk] === L0 && this.v[pins.clk] === L1) {
            state.write(before, p);
            changed = true;
          }
        }
      }
      for (const f of this.flops) this.prevClk[f.clk] = this.v[f.clk];
      for (const { state } of this.ramCells) for (let p = 0; p < state.info.writePorts; p++) {
        const clk = state.writePortPins(p).clk;
        this.prevClk[clk] = this.v[clk];
      }
      for (const [net, q] of updates) {
        this.v[net] = q;
        changed = true;
      }
      if (!changed) return;
      if (updates.length === 0) {
        this.evalComb();
        // RAM written: re-evaluate reads, but no further edges unless clocks changed.
        for (const f of this.flops) this.prevClk[f.clk] = this.v[f.clk];
        return;
      }
    }
  }

  /** Drive `clk` low then high (one rising edge), settling after each. */
  tick(clk = 'clk'): void {
    this.setInput(clk, 0);
    this.settle();
    this.setInput(clk, 1);
    this.settle();
  }

  /** Apply input values and settle. */
  apply(values: Record<string, bigint | number>): void {
    for (const [k, v] of Object.entries(values)) this.setInput(k, v);
    this.settle();
  }

  ramState(name: string): RamState | undefined {
    return this.ramCells.find((r) => r.state.info.name === name)?.state;
  }
}

export function findPort(nl: Netlist, name: string): Port | undefined {
  return nl.inputs.find((p) => p.name === name) ?? nl.outputs.find((p) => p.name === name);
}
