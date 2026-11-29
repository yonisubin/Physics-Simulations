/**
 * The fixed gate library. Delays are illustrative values (picoseconds), not silicon data;
 * they can be edited in settings or loaded from a JSON file.
 */
export type GateType =
  | 'NOT' | 'BUF' | 'AND2' | 'OR2' | 'NAND2' | 'NOR2' | 'XOR2' | 'XNOR2' | 'MUX2'
  | 'DFF' | 'DFFR' | 'DFFS' | 'CONST0' | 'CONST1' | 'RAM';

export const COMB_GATES: GateType[] = ['NOT', 'BUF', 'AND2', 'OR2', 'NAND2', 'NOR2', 'XOR2', 'XNOR2', 'MUX2'];
export const SEQ_GATES: GateType[] = ['DFF', 'DFFR', 'DFFS'];

export interface GateInfo {
  type: GateType;
  /** Input pin names in order. RAM pins are generated per instance. */
  pins: string[];
  description: string;
}

export const GATE_INFO: Record<GateType, GateInfo> = {
  NOT: { type: 'NOT', pins: ['A'], description: 'Inverter' },
  BUF: { type: 'BUF', pins: ['A'], description: 'Buffer' },
  AND2: { type: 'AND2', pins: ['A', 'B'], description: '2-input AND' },
  OR2: { type: 'OR2', pins: ['A', 'B'], description: '2-input OR' },
  NAND2: { type: 'NAND2', pins: ['A', 'B'], description: '2-input NAND' },
  NOR2: { type: 'NOR2', pins: ['A', 'B'], description: '2-input NOR' },
  XOR2: { type: 'XOR2', pins: ['A', 'B'], description: '2-input XOR' },
  XNOR2: { type: 'XNOR2', pins: ['A', 'B'], description: '2-input XNOR' },
  MUX2: { type: 'MUX2', pins: ['A', 'B', 'S'], description: '2:1 multiplexer: Y = S ? B : A' },
  DFF: { type: 'DFF', pins: ['C', 'D'], description: 'D flip-flop (rising edge)' },
  DFFR: { type: 'DFFR', pins: ['C', 'D', 'R'], description: 'D flip-flop with asynchronous clear (active high)' },
  DFFS: { type: 'DFFS', pins: ['C', 'D', 'S'], description: 'D flip-flop with asynchronous preset (active high)' },
  CONST0: { type: 'CONST0', pins: [], description: 'Constant 0' },
  CONST1: { type: 'CONST1', pins: [], description: 'Constant 1' },
  RAM: { type: 'RAM', pins: [], description: 'Memory block (black box)' },
};

export interface DelayLibrary {
  /** Propagation delay per combinational gate type, ps. */
  gate: Record<string, number>;
  dff: { clkToQ: number; setup: number; hold: number };
  ram: { read: number; clkToQ: number; setup: number; hold: number };
  /** Optional wire-delay estimate: ps per fan-out sink beyond the first (0 = off). */
  wirePerFanout: number;
}

export function defaultDelays(): DelayLibrary {
  return {
    gate: { NOT: 15, BUF: 20, AND2: 30, OR2: 30, NAND2: 20, NOR2: 20, XOR2: 45, XNOR2: 45, MUX2: 40, CONST0: 0, CONST1: 0 },
    dff: { clkToQ: 50, setup: 30, hold: 10 },
    ram: { read: 120, clkToQ: 80, setup: 40, hold: 10 },
    wirePerFanout: 0,
  };
}

/** Parse a delay library JSON file, filling gaps from defaults. Throws on malformed input. */
export function parseDelayLibrary(json: string): DelayLibrary {
  const raw = JSON.parse(json) as Partial<DelayLibrary> & Record<string, unknown>;
  const lib = defaultDelays();
  const num = (v: unknown, what: string): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`${what} must be a non-negative number`);
    return v;
  };
  if (raw.gate) for (const [k, v] of Object.entries(raw.gate)) lib.gate[k.toUpperCase()] = num(v, `gate.${k}`);
  if (raw.dff) for (const k of ['clkToQ', 'setup', 'hold'] as const) if (raw.dff[k] !== undefined) lib.dff[k] = num(raw.dff[k], `dff.${k}`);
  if (raw.ram) for (const k of ['read', 'clkToQ', 'setup', 'hold'] as const) if (raw.ram[k] !== undefined) lib.ram[k] = num(raw.ram[k], `ram.${k}`);
  if (raw.wirePerFanout !== undefined) lib.wirePerFanout = num(raw.wirePerFanout, 'wirePerFanout');
  return lib;
}
