import { L0, L1, LX, and4, mux4, not4, or4, xor4 } from '../common/logic';
import { Cell, Netlist, NetId, isSequential } from '../synth/netlist';

/** Evaluate a combinational gate from its input values. */
export function evalGate(type: string, v: ArrayLike<number>, ins: NetId[]): number {
  switch (type) {
    case 'NOT': return not4(v[ins[0]]);
    case 'BUF': return v[ins[0]] > 1 ? LX : v[ins[0]];
    case 'AND2': return and4(v[ins[0]], v[ins[1]]);
    case 'OR2': return or4(v[ins[0]], v[ins[1]]);
    case 'NAND2': return not4(and4(v[ins[0]], v[ins[1]]));
    case 'NOR2': return not4(or4(v[ins[0]], v[ins[1]]));
    case 'XOR2': return xor4(v[ins[0]], v[ins[1]]);
    case 'XNOR2': return not4(xor4(v[ins[0]], v[ins[1]]));
    case 'MUX2': return mux4(v[ins[0]], v[ins[1]], v[ins[2]]);
    case 'CONST0': return L0;
    case 'CONST1': return L1;
  }
  return LX;
}

/** Storage for one RAM block: words of 4-state bits. */
export class RamState {
  words: Uint8Array[];
  constructor(readonly cell: Cell) {
    const r = cell.ram!;
    this.words = Array.from({ length: r.depth }, () => new Uint8Array(r.width).fill(LX));
  }
  get info() {
    return this.cell.ram!;
  }
  /** Inputs for write port p: [clk, we, addr..., data...]. */
  writePortPins(p: number) {
    const r = this.info;
    const base = p * (2 + r.abits + r.width);
    const ins = this.cell.inputs;
    return { clk: ins[base], we: ins[base + 1], addr: ins.slice(base + 2, base + 2 + r.abits), data: ins.slice(base + 2 + r.abits, base + 2 + r.abits + r.width) };
  }
  readAddrPins(p: number): NetId[] {
    const r = this.info;
    const base = r.writePorts * (2 + r.abits + r.width) + p * r.abits;
    return this.cell.inputs.slice(base, base + r.abits);
  }
  /** Word index for an address, or -1 for unknown/out of range. */
  index(v: ArrayLike<number>, addr: NetId[]): number {
    let a = 0;
    for (let i = addr.length - 1; i >= 0; i--) {
      const b = v[addr[i]];
      if (b > 1) return -1;
      a = a * 2 + b;
    }
    a -= this.info.lo;
    return a >= 0 && a < this.info.depth ? a : -1;
  }
  /** Compute read-port outputs into `out` (length readPorts*width). */
  read(v: ArrayLike<number>, p: number): number[] {
    const idx = this.index(v, this.readAddrPins(p));
    const w = this.info.width;
    const out: number[] = [];
    for (let i = 0; i < w; i++) out.push(idx < 0 ? LX : this.words[idx][i]);
    return out;
  }
  write(v: ArrayLike<number>, p: number): void {
    const pins = this.writePortPins(p);
    const we = v[pins.we];
    if (we === L0) return;
    const idx = this.index(v, pins.addr);
    if (idx < 0) {
      if (we === L1) return; // write to unknown address: ignored (conservative)
      return;
    }
    const word = this.words[idx];
    pins.data.forEach((d, i) => {
      word[i] = we === L1 ? (v[d] > 1 ? LX : v[d]) : word[i] === v[d] ? word[i] : LX;
    });
  }
}

/** Topological order of combinational cells (DFFs excluded; RAM included as a read-side node). */
export function combOrder(nl: Netlist): number[] {
  const n = nl.cells.length;
  const indeg = new Int32Array(n);
  const isComb = (c: Cell) => !isSequential(c.type);
  // For RAMs, only read-address inputs count as combinational dependencies.
  const combInputs = (c: Cell): NetId[] => {
    if (c.type !== 'RAM') return c.inputs;
    const r = c.ram!;
    return c.inputs.slice(r.writePorts * (2 + r.abits + r.width));
  };
  const deps: number[][] = Array.from({ length: n }, () => []);
  for (const c of nl.cells) {
    if (!isComb(c)) continue;
    for (const i of combInputs(c)) {
      const d = nl.nets[i].driver;
      if (d >= 0 && isComb(nl.cells[d])) {
        deps[d].push(c.id);
        indeg[c.id]++;
      }
    }
  }
  const order: number[] = [];
  const q: number[] = [];
  for (const c of nl.cells) if (isComb(c) && indeg[c.id] === 0) q.push(c.id);
  while (q.length) {
    const c = q.shift()!;
    order.push(c);
    for (const s of deps[c]) if (--indeg[s] === 0) q.push(s);
  }
  return order;
}

/** Logic depth (levels) per cell in the combinational order. */
export function cellLevels(nl: Netlist, order: number[]): Int32Array {
  const lvl = new Int32Array(nl.cells.length);
  for (const id of order) {
    const c = nl.cells[id];
    let m = 0;
    for (const i of c.inputs) {
      const d = nl.nets[i].driver;
      if (d >= 0 && !isSequential(nl.cells[d].type) && nl.cells[d].type !== 'RAM') m = Math.max(m, lvl[d] + 1);
    }
    lvl[id] = m;
  }
  return lvl;
}
