import { Span } from '../common/span';
import { Expr, Instance, Stmt } from '../frontend/ast';

export type SignalKind = 'input' | 'output' | 'wire' | 'reg' | 'integer';

export interface Signal {
  name: string;
  /** Declared [msb:lsb]. Width = |msb - lsb| + 1. */
  msb: number;
  lsb: number;
  width: number;
  /** 'reg' or 'wire' storage type (ports carry their dir separately). */
  type: 'wire' | 'reg' | 'integer';
  dir?: 'input' | 'output';
  span: Span;
  /** Present for memories: reg [w-1:0] mem [lo:hi]. */
  memory?: { lo: number; hi: number; depth: number };
}

/** Map a declared bit index (e.g. 7 in [7:0]) to a 0-based LSB-first offset, or -1 if out of range. */
export function bitOffset(sig: Signal, index: number): number {
  if (sig.msb >= sig.lsb) {
    if (index < sig.lsb || index > sig.msb) return -1;
    return index - sig.lsb;
  }
  if (index > sig.lsb || index < sig.msb) return -1;
  return sig.lsb - index;
}

export interface ParamValue {
  value: bigint;
  width: number;
}

export interface ElabAssign {
  lhs: Expr;
  rhs: Expr;
  span: Span;
}

export interface ResetInfo {
  signal: string;
  activeHigh: boolean;
  /** The branch executed while reset is asserted (must assign constants). */
  resetBody: Stmt;
  /** The normal clocked branch. */
  body: Stmt | null;
}

export interface ElabAlways {
  kind: 'comb' | 'seq';
  body: Stmt;
  span: Span;
  headSpan: Span;
  clock?: { signal: string; posedge: boolean };
  /** Asynchronous reset (from `or posedge rst` / `or negedge rst_n`). */
  asyncReset?: ResetInfo;
}

export interface ElabInstance {
  instName: string;
  module: ElabModule;
  /** Port name -> connected expression (null = unconnected). */
  conns: Map<string, Expr | null>;
  span: Span;
  source: Instance;
}

export interface ElabModule {
  name: string;
  /** Unique key: module name + parameter values. */
  key: string;
  params: Map<string, ParamValue>;
  signals: Map<string, Signal>;
  /** Port names in declaration order. */
  ports: string[];
  assigns: ElabAssign[];
  always: ElabAlways[];
  instances: ElabInstance[];
  span: Span;
}

export interface ElabDesign {
  top: ElabModule;
  /** All specialised modules by key. */
  modules: Map<string, ElabModule>;
}
