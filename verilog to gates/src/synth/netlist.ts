import { Span } from '../common/span';
import { GateType } from './gates';

export type NetId = number;
export type CellId = number;

export interface RamInfo {
  name: string;
  width: number;
  depth: number;
  /** Lowest address (from reg [w] mem [lo:hi]). */
  lo: number;
  abits: number;
  /** Write ports: input layout per port is [clk, we, addr(abits), data(width)]. */
  writePorts: number;
  /** Read ports: input layout per port is [addr(abits)]; outputs are width bits per port. */
  readPorts: number;
  /** Clock polarity per write port. */
  posedge: boolean[];
}

export interface Cell {
  id: CellId;
  type: GateType;
  inputs: NetId[];
  /** The output net (for RAM, the first output bit). */
  output: NetId;
  /** All outputs; only RAM blocks have more than one. */
  outputs?: NetId[];
  /** Source text that produced this cell (most precise expression/statement). */
  srcSpan: Span | null;
  /** Enclosing top-level statement (assign / always / instance), used by teaching mode. */
  stmtSpan: Span | null;
  /** Hierarchical instance path, '' for top ("fa0", "alu.add"). */
  hierPath: string;
  /** Order of creation, for step-through synthesis. */
  seq: number;
  ram?: RamInfo;
  /** Index into Netlist.macros when this gate is part of a higher-level operator (adder, ...). */
  macro?: number;
  /** Index into Netlist.stdCells when this gate is part of a standard cell (full adder, ...). */
  std?: number;
}

export type StdCellKind = 'adder-bit' | 'carry' | 'pg' | 'lookahead' | 'mux-tree' | 'decoder';

/** A small standard cell synthesis emitted (one full adder, one mux tree, ...): a drawing aid. */
export interface StdCell {
  id: number;
  kind: StdCellKind;
  /** Bit position inside its operator, when meaningful. */
  bit: number;
  hierPath: string;
  srcSpan: Span | null;
  pins: { name: string; dir: 'input' | 'output'; nets: NetId[] }[];
}

export type MacroKind = 'add' | 'sub' | 'neg' | 'mul' | 'cmp' | 'shift' | 'select' | 'bitwise' | 'mux';

/**
 * A group of gates that synthesis emitted for one operator (e.g. an 8-bit adder). Purely a
 * drawing aid: the schematic can show it as one block; simulation always uses the gates.
 */
export interface Macro {
  id: number;
  kind: MacroKind;
  /** Short operator text: '+', '<', '&', '?:' ... */
  label: string;
  /** Gate type a bus-wide 'bitwise' macro repeats (AND2, NOT, ...). */
  gate?: GateType;
  width: number;
  hierPath: string;
  srcSpan: Span | null;
  /** Declared operand/result pins, LSB first (bits that were optimised away are dropped). */
  pins: { name: string; dir: 'input' | 'output'; nets: NetId[] }[];
}

export interface NetName {
  /** Hierarchical signal name, e.g. "sum" or "fa0.cout". */
  sig: string;
  /** Declared bit index, or null for scalars. */
  bit: number | null;
}

export interface Net {
  id: NetId;
  /** Display name: "sum[2]", "fa0.c", or a generated "n42". */
  name: string;
  names: NetName[];
  /** Cell driving this net, or -1 for primary inputs / undriven nets. */
  driver: CellId;
  sinks: CellId[];
  hierPath: string;
}

export interface Port {
  name: string;
  dir: 'input' | 'output';
  msb: number;
  lsb: number;
  /** Nets LSB-first. */
  nets: NetId[];
}

export interface HierGroup {
  /** Instance path ('' for top). */
  path: string;
  instName: string;
  module: string;
  span: Span | null;
  children: HierGroup[];
  /** Port names of this instance's module (for drawing collapsed boxes). */
  ports: { name: string; dir: 'input' | 'output'; width: number }[];
}

/** Signal (vector) known to the netlist, for buses and the waveform view. */
export interface SignalInfo {
  name: string;
  hierPath: string;
  msb: number;
  lsb: number;
  /** Nets LSB-first. */
  nets: NetId[];
  kind: 'input' | 'output' | 'wire' | 'reg';
  span: Span | null;
}

export interface Netlist {
  top: string;
  cells: Cell[];
  nets: Net[];
  inputs: Port[];
  outputs: Port[];
  hierarchy: HierGroup;
  signals: SignalInfo[];
  /** Nets that are clock inputs to flip-flops (used for clock controls). */
  clocks: NetId[];
  /** Operator groups for the simplified schematic view. */
  macros: Macro[];
  /** Standard-cell groups (level 1 of the consolidated view). */
  stdCells: StdCell[];
}

export function cellOutputs(c: Cell): NetId[] {
  return c.outputs ?? [c.output];
}

export function isSequential(t: GateType): boolean {
  return t === 'DFF' || t === 'DFFR' || t === 'DFFS';
}

/** Net display name from its name list. */
export function netDisplayName(n: NetName): string {
  return n.bit === null ? n.sig : `${n.sig}[${n.bit}]`;
}

export function netlistStats(nl: Netlist): Record<string, number> {
  const s: Record<string, number> = {};
  for (const c of nl.cells) s[c.type] = (s[c.type] ?? 0) + 1;
  return s;
}
