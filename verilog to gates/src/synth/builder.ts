import { Span } from '../common/span';
import { GateType } from './gates';
import { Cell, CellId, HierGroup, Macro, MacroKind, StdCell, StdCellKind, Net, NetId, NetName, Netlist, Port, RamInfo, SignalInfo, cellOutputs, isSequential, netDisplayName } from './netlist';

interface BNet {
  names: NetName[];
  parent: NetId;
  driver: CellId;
  /** Known constant value (0/1) for folding. */
  konst?: 0 | 1;
  hierPath: string;
  /** Explicit primary input of the top module. */
  primaryInput?: boolean;
}

interface BCell {
  type: GateType;
  inputs: NetId[];
  outputs: NetId[];
  srcSpan: Span | null;
  stmtSpan: Span | null;
  hierPath: string;
  dead: boolean;
  seq: number;
  ram?: RamInfo;
  macro: number;
  std: number;
}

interface BMacro {
  kind: MacroKind;
  label: string;
  gate?: GateType;
  width: number;
  hierPath: string;
  srcSpan: Span | null;
  pins: { name: string; dir: 'input' | 'output'; nets: NetId[] }[];
}

/**
 * Mutable netlist under construction. Nets can be aliased (union-find), which is how
 * forward-referenced wires get connected to their drivers. Gate constructors fold
 * constants and double inversions on the fly; `cleanup` repeats that after aliasing.
 */
export class NetlistBuilder {
  nets: BNet[] = [];
  cells: BCell[] = [];
  hierPath = '';
  srcSpan: Span | null = null;
  stmtSpan: Span | null = null;
  private seq = 0;
  private constCache = new Map<string, NetId>();
  /** Structural hashing within one hierarchy level: identical gates share one cell. */
  private hash = new Map<string, NetId>();
  hashing = true;
  macros: BMacro[] = [];
  private curMacro = -1;

  /**
   * Start tagging new gates as one operator. Nested calls (an adder inside a comparator) are
   * folded into the outermost operator and return -1.
   */
  beginMacro(kind: MacroKind, label: string, width: number, gate?: GateType): number {
    if (this.curMacro >= 0) return -1;
    this.macros.push({ kind, label, gate, width, hierPath: this.hierPath, srcSpan: this.srcSpan, pins: [] });
    this.curMacro = this.macros.length - 1;
    return this.curMacro;
  }

  endMacro(id: number, pins: BMacro['pins']): void {
    if (id < 0) return;
    this.macros[id].pins = pins;
    this.curMacro = -1;
  }

  stdCells: Omit<StdCell, 'id'>[] = [];
  private curStd = -1;

  /** Start tagging new gates as one standard cell (full adder, mux tree...). Nested calls return -1. */
  beginCell(kind: StdCellKind, bit = 0): number {
    if (this.curStd >= 0) return -1;
    this.stdCells.push({ kind, bit, hierPath: this.hierPath, srcSpan: this.srcSpan, pins: [] });
    this.curStd = this.stdCells.length - 1;
    return this.curStd;
  }

  endCell(id: number, pins: StdCell['pins']): void {
    if (id < 0) return;
    this.stdCells[id].pins = pins;
    this.curStd = -1;
  }

  newNet(name?: NetName): NetId {
    const id = this.nets.length;
    this.nets.push({ names: name ? [name] : [], parent: id, driver: -1, hierPath: this.hierPath });
    return id;
  }

  find(n: NetId): NetId {
    let r = n;
    while (this.nets[r].parent !== r) r = this.nets[r].parent;
    // path compression
    while (this.nets[n].parent !== r) {
      const p = this.nets[n].parent;
      this.nets[n].parent = r;
      n = p;
    }
    return r;
  }

  /** Make `placeholder` the same net as `target`. The placeholder must be undriven. */
  alias(placeholder: NetId, target: NetId): void {
    const a = this.find(placeholder);
    const b = this.find(target);
    if (a === b) return;
    const na = this.nets[a];
    const nb = this.nets[b];
    // Keep the driven one as the root.
    if (na.driver >= 0 && nb.driver < 0 && !nb.primaryInput) {
      nb.parent = a;
      na.names.push(...nb.names);
      if (nb.konst !== undefined) na.konst = nb.konst;
      return;
    }
    na.parent = b;
    nb.names.push(...na.names);
    if (na.konst !== undefined && nb.konst === undefined) nb.konst = na.konst;
  }

  konst(n: NetId): 0 | 1 | undefined {
    return this.nets[this.find(n)].konst;
  }

  /** The driving cell type of a net (after aliasing), if any. */
  driverCell(n: NetId): BCell | undefined {
    const d = this.nets[this.find(n)].driver;
    return d >= 0 ? this.cells[d] : undefined;
  }

  addCell(type: GateType, inputs: NetId[], nOut = 1, ram?: RamInfo): NetId[] {
    const id = this.cells.length;
    const outputs: NetId[] = [];
    for (let k = 0; k < nOut; k++) {
      const o = this.newNet();
      this.nets[o].driver = id;
      outputs.push(o);
    }
    this.cells.push({ type, inputs: inputs.map((i) => this.find(i)), outputs, srcSpan: this.srcSpan, stmtSpan: this.stmtSpan, hierPath: this.hierPath, dead: false, seq: this.seq++, ram, macro: type === 'CONST0' || type === 'CONST1' ? -1 : this.curMacro, std: type === 'CONST0' || type === 'CONST1' ? -1 : this.curStd });
    return outputs;
  }

  const(v: 0 | 1): NetId {
    const key = this.hierPath + ':' + v;
    const c = this.constCache.get(key);
    if (c !== undefined && !this.cells[this.nets[this.find(c)].driver]?.dead) return this.find(c);
    const [o] = this.addCell(v ? 'CONST1' : 'CONST0', []);
    this.nets[o].konst = v;
    this.constCache.set(key, o);
    return o;
  }

  private gate(type: GateType, inputs: NetId[]): NetId {
    const ins = inputs.map((i) => this.find(i));
    if (this.hashing) {
      // Commutative gates: canonical input order.
      const key = this.hierPath + '|' + type + '|' + (['AND2', 'OR2', 'XOR2', 'XNOR2', 'NAND2', 'NOR2'].includes(type) ? [...ins].sort((a, b) => a - b) : ins).join(',');
      const hit = this.hash.get(key);
      if (hit !== undefined) {
        const h = this.find(hit);
        const d = this.nets[h].driver;
        if (d >= 0 && !this.cells[d].dead && this.cells[d].type === type) return h;
      }
      const [o] = this.addCell(type, ins);
      this.hash.set(key, o);
      return o;
    }
    return this.addCell(type, ins)[0];
  }

  // ---------- folding gate constructors ----------
  not(a: NetId): NetId {
    const k = this.konst(a);
    if (k !== undefined) return this.const(k ? 0 : 1);
    const d = this.driverCell(a);
    if (d && d.type === 'NOT') return this.find(d.inputs[0]);
    return this.gate('NOT', [a]);
  }

  and(a: NetId, b: NetId): NetId {
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka === 0 || kb === 0) return this.const(0);
    if (ka === 1) return this.find(b);
    if (kb === 1) return this.find(a);
    if (this.find(a) === this.find(b)) return this.find(a);
    return this.gate('AND2', [a, b]);
  }

  or(a: NetId, b: NetId): NetId {
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka === 1 || kb === 1) return this.const(1);
    if (ka === 0) return this.find(b);
    if (kb === 0) return this.find(a);
    if (this.find(a) === this.find(b)) return this.find(a);
    return this.gate('OR2', [a, b]);
  }

  xor(a: NetId, b: NetId): NetId {
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka !== undefined && kb !== undefined) return this.const((ka ^ kb) as 0 | 1);
    if (ka === 0) return this.find(b);
    if (kb === 0) return this.find(a);
    if (ka === 1) return this.not(b);
    if (kb === 1) return this.not(a);
    if (this.find(a) === this.find(b)) return this.const(0);
    return this.gate('XOR2', [a, b]);
  }

  xnor(a: NetId, b: NetId): NetId {
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka !== undefined || kb !== undefined || this.find(a) === this.find(b)) return this.not(this.xor(a, b));
    return this.gate('XNOR2', [a, b]);
  }

  nand(a: NetId, b: NetId): NetId {
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka !== undefined || kb !== undefined) return this.not(this.and(a, b));
    return this.gate('NAND2', [a, b]);
  }

  nor(a: NetId, b: NetId): NetId {
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka !== undefined || kb !== undefined) return this.not(this.or(a, b));
    return this.gate('NOR2', [a, b]);
  }

  /** Y = s ? b : a */
  mux(a: NetId, b: NetId, s: NetId): NetId {
    const ks = this.konst(s);
    if (ks === 0) return this.find(a);
    if (ks === 1) return this.find(b);
    if (this.find(a) === this.find(b)) return this.find(a);
    const ka = this.konst(a);
    const kb = this.konst(b);
    if (ka !== undefined && kb !== undefined) return ka === 0 ? this.find(s) : this.not(s); // (0,1)->s, (1,0)->~s
    if (kb === 0) return this.and(a, this.not(s));
    if (kb === 1) return this.or(a, s);
    if (ka === 0) return this.and(s, b);
    if (ka === 1) return this.or(this.not(s), b);
    return this.gate('MUX2', [a, b, s]);
  }

  buf(a: NetId): NetId {
    return this.addCell('BUF', [a])[0];
  }

  dff(type: 'DFF' | 'DFFR' | 'DFFS', clk: NetId, d: NetId, rst?: NetId): NetId {
    return this.addCell(type, rst === undefined ? [clk, d] : [clk, d, rst])[0];
  }

  /** Balanced reduction tree. */
  reduce(bits: NetId[], op: (a: NetId, b: NetId) => NetId, empty: 0 | 1): NetId {
    if (bits.length === 0) return this.const(empty);
    let level = bits;
    while (level.length > 1) {
      const next: NetId[] = [];
      for (let i = 0; i + 1 < level.length; i += 2) next.push(op(level[i], level[i + 1]));
      if (level.length % 2) next.push(level[level.length - 1]);
      level = next;
    }
    return level[0];
  }

  withSpan<T>(span: Span | null, f: () => T): T {
    const prev = this.srcSpan;
    if (span) this.srcSpan = span;
    try {
      return f();
    } finally {
      this.srcSpan = prev;
    }
  }

  markPrimaryInput(n: NetId): void {
    this.nets[n].primaryInput = true;
  }

  // ---------- cleanup ----------
  /**
   * Light cleanup: constant propagation, double-inversion removal and dead-gate deletion,
   * repeated until nothing changes. `keep` are nets that must survive (primary outputs).
   */
  cleanup(keep: NetId[]): void {
    this.hashing = false;
    let changed = true;
    let guard = 0;
    while (changed && guard++ < 50) {
      changed = false;
      for (let id = 0; id < this.cells.length; id++) {
        const c = this.cells[id];
        if (c.dead || c.type === 'RAM' || c.type === 'CONST0' || c.type === 'CONST1' || c.type === 'BUF') continue;
        c.inputs = c.inputs.map((i) => this.find(i));
        if (isSequential(c.type)) continue;
        const savedSpan = this.srcSpan;
        const savedPath = this.hierPath;
        this.srcSpan = c.srcSpan;
        this.hierPath = c.hierPath;
        const savedStmt = this.stmtSpan;
        this.stmtSpan = c.stmtSpan;
        const savedMacro = this.curMacro;
        this.curMacro = c.macro;
        const savedStd = this.curStd;
        this.curStd = c.std;
        const before = this.cells.length;
        // Mark dead first so constructors don't return this very cell.
        c.dead = true;
        const [a, b, s] = c.inputs;
        let r: NetId;
        switch (c.type) {
          case 'NOT': r = this.not(a); break;
          case 'AND2': r = this.and(a, b); break;
          case 'OR2': r = this.or(a, b); break;
          case 'XOR2': r = this.xor(a, b); break;
          case 'XNOR2': r = this.xnor(a, b); break;
          case 'NAND2': r = this.nand(a, b); break;
          case 'NOR2': r = this.nor(a, b); break;
          case 'MUX2': r = this.mux(a, b, s); break;
          default: r = -1;
        }
        this.srcSpan = savedSpan;
        this.hierPath = savedPath;
        this.stmtSpan = savedStmt;
        this.curMacro = savedMacro;
        this.curStd = savedStd;
        const simplified = r >= 0 && (this.cells.length !== before + 1 || this.cells[this.cells.length - 1].type !== c.type) && this.find(r) !== this.find(c.outputs[0]);
        if (simplified) {
          // Output now equals r. Move consumers onto r.
          const out = this.find(c.outputs[0]);
          const on = this.nets[out];
          on.driver = -1;
          this.alias(out, r);
          changed = true;
        } else {
          // Undo: drop any duplicate cell we just created and revive the original.
          if (this.cells.length > before) {
            for (let k = before; k < this.cells.length; k++) {
              this.cells[k].dead = true;
              for (const o of this.cells[k].outputs) this.nets[o].driver = -1;
            }
            this.cells.length = before;
            this.nets.length = Math.min(this.nets.length, this.nets.length);
          }
          c.dead = false;
        }
      }
      // Dead-gate deletion.
      const keepSet = new Set(keep.map((k) => this.find(k)));
      const used = new Set<NetId>();
      for (const c of this.cells) if (!c.dead) c.inputs.forEach((i) => used.add(this.find(i)));
      for (const c of this.cells) {
        if (c.dead) continue;
        if (c.outputs.some((o) => used.has(this.find(o)) || keepSet.has(this.find(o)))) continue;
        c.dead = true;
        changed = true;
      }
    }
    this.hashing = true;
  }

  // ---------- finalize ----------
  finalize(top: string, ports: { name: string; dir: 'input' | 'output'; msb: number; lsb: number; nets: NetId[] }[], hierarchy: HierGroup, signals: (Omit<SignalInfo, 'nets'> & { nets: NetId[] })[]): Netlist {
    const netMap = new Map<NetId, NetId>();
    const nets: Net[] = [];
    const cells: Cell[] = [];
    const mapNet = (n: NetId): NetId => {
      const r = this.find(n);
      let m = netMap.get(r);
      if (m === undefined) {
        m = nets.length;
        netMap.set(r, m);
        const bn = this.nets[r];
        const names = dedupeNames(bn.names);
        nets.push({ id: m, name: '', names, driver: -1, sinks: [], hierPath: bn.hierPath });
      }
      return m;
    };
    // Ports first so their nets get low ids and preferred names.
    const outPorts: Port[] = ports.map((p) => ({ ...p, nets: p.nets.map(mapNet) }));
    for (const c of this.cells) {
      if (c.dead) continue;
      const id = cells.length;
      const outs = c.outputs.map(mapNet);
      const cell: Cell = { id, type: c.type, inputs: c.inputs.map(mapNet), output: outs[0], srcSpan: c.srcSpan, stmtSpan: c.stmtSpan, hierPath: c.hierPath, seq: c.seq };
      if (c.outputs.length > 1 || c.type === 'RAM') cell.outputs = outs;
      if (c.ram) cell.ram = c.ram;
      if (c.macro >= 0) cell.macro = c.macro;
      if (c.std >= 0) cell.std = c.std;
      for (const o of outs) nets[o].driver = id;
      cells.push(cell);
    }
    for (const c of cells) c.inputs.forEach((i) => nets[i].sinks.push(c.id));
    // Names: prefer top-level port names, then shallow signal names.
    const portNames = new Set(ports.map((p) => p.name));
    for (const n of nets) {
      n.names.sort((a, b) => rankName(a, portNames) - rankName(b, portNames));
      n.name = n.names.length ? netDisplayName(n.names[0]) : `n${n.id}`;
    }
    const sigs: SignalInfo[] = signals.map((s) => ({ ...s, nets: s.nets.map(mapNet) }));
    const clocks = new Set<NetId>();
    for (const c of cells) {
      if (isSequential(c.type)) clocks.add(c.inputs[0]);
      if (c.type === 'RAM' && c.ram) for (let p = 0; p < c.ram.writePorts; p++) clocks.add(c.inputs[p * (2 + c.ram.abits + c.ram.width)]);
    }
    // Operator groups: keep live bits only; drop groups that lost all their gates.
    const used = new Set(cells.filter((c) => c.macro !== undefined).map((c) => c.macro!));
    const macros: Macro[] = [];
    const remap = new Map<number, number>();
    this.macros.forEach((m, i) => {
      if (!used.has(i)) return;
      remap.set(i, macros.length);
      const live = (n: NetId) => netMap.get(this.find(n));
      macros.push({
        id: macros.length, kind: m.kind, label: m.label, gate: m.gate, width: m.width, hierPath: m.hierPath, srcSpan: m.srcSpan,
        pins: m.pins.map((p) => ({ name: p.name, dir: p.dir, nets: p.nets.map(live).filter((x): x is NetId => x !== undefined) })),
      });
    });
    for (const c of cells) if (c.macro !== undefined) c.macro = remap.get(c.macro);
    const usedStd = new Set(cells.filter((c) => c.std !== undefined).map((c) => c.std!));
    const stdCells: StdCell[] = [];
    const stdRemap = new Map<number, number>();
    this.stdCells.forEach((m, i) => {
      if (!usedStd.has(i)) return;
      stdRemap.set(i, stdCells.length);
      const live = (n: NetId) => netMap.get(this.find(n));
      stdCells.push({ ...m, id: stdCells.length, pins: m.pins.map((p) => ({ name: p.name, dir: p.dir, nets: p.nets.map(live).filter((x): x is NetId => x !== undefined) })) });
    });
    for (const c of cells) if (c.std !== undefined) c.std = stdRemap.get(c.std);
    return {
      top,
      cells,
      nets,
      inputs: outPorts.filter((p) => p.dir === 'input'),
      outputs: outPorts.filter((p) => p.dir === 'output'),
      hierarchy,
      signals: sigs,
      clocks: [...clocks],
      macros,
      stdCells,
    };
  }

  liveCells(): BCell[] {
    return this.cells.filter((c) => !c.dead);
  }
}

function dedupeNames(names: NetName[]): NetName[] {
  const seen = new Set<string>();
  const out: NetName[] = [];
  for (const n of names) {
    const k = netDisplayName(n);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(n);
    }
  }
  return out;
}

function rankName(n: NetName, ports: Set<string>): number {
  const depth = n.sig.split('.').length - 1;
  return (ports.has(n.sig) ? 0 : 1000) + depth * 10 + (n.sig.startsWith('_') ? 5 : 0);
}

export { cellOutputs };
