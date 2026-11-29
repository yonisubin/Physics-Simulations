import { bitsToBigInt } from '../common/logic';
import { Netlist } from '../synth/netlist';
import { ZeroDelaySim } from './zerodelay';

export interface VectorRow {
  line: number;
  values: Record<string, string>;
}

export interface VectorResult {
  line: number;
  /** Per checked output: expected, actual, ok. */
  checks: { name: string; expected: string; actual: string; ok: boolean }[];
  ok: boolean;
}

/**
 * Parse a test-vector CSV. The header names signals (inputs are applied, outputs are checked);
 * values may be decimal, 0x hex, 0b binary, or x / - for "don't care". Lines starting with # are
 * comments.
 */
export function parseVectors(csv: string): { header: string[]; rows: VectorRow[] } {
  const lines = csv.split(/\r?\n/).map((l, i) => ({ text: l.trim(), line: i + 1 })).filter((l) => l.text && !l.text.startsWith('#'));
  if (!lines.length) throw new Error('empty CSV');
  const header = lines[0].text.split(',').map((s) => s.trim());
  const rows = lines.slice(1).map((l) => {
    const cells = l.text.split(',').map((s) => s.trim());
    if (cells.length !== header.length) throw new Error(`line ${l.line}: expected ${header.length} columns, found ${cells.length}`);
    const values: Record<string, string> = {};
    header.forEach((h, i) => (values[h] = cells[i]));
    return { line: l.line, values };
  });
  return { header, rows };
}

export function parseValue(s: string): bigint | null {
  const t = s.trim().toLowerCase().replace(/_/g, '');
  if (t === 'x' || t === '-' || t === '') return null;
  if (/^0x[0-9a-f]+$/.test(t)) return BigInt(t);
  if (/^0b[01]+$/.test(t)) return BigInt(t);
  if (/^\d+$/.test(t)) return BigInt(t);
  const m = /^(\d+)?'([bhd])([0-9a-f]+)$/.exec(t);
  if (m) return BigInt((m[2] === 'h' ? '0x' : m[2] === 'b' ? '0b' : '') + m[3]);
  throw new Error(`cannot parse value '${s}'`);
}

/**
 * Apply each row: drive inputs, then (if the design has `clock`) pulse one clock edge, settle,
 * and compare outputs. Returns one result per row.
 */
export function runVectors(nl: Netlist, csv: string, clock = 'clk'): VectorResult[] {
  const { header, rows } = parseVectors(csv);
  const inputs = new Set(nl.inputs.map((p) => p.name));
  const outputs = new Set(nl.outputs.map((p) => p.name));
  for (const h of header) if (!inputs.has(h) && !outputs.has(h)) throw new Error(`'${h}' is not a port of ${nl.top}`);
  const hasClock = inputs.has(clock) && !header.includes(clock);
  const sim = new ZeroDelaySim(nl);
  const out: VectorResult[] = [];
  for (const r of rows) {
    for (const h of header) {
      if (!inputs.has(h)) continue;
      const v = parseValue(r.values[h]);
      if (v !== null) sim.setInput(h, v);
    }
    if (hasClock) sim.tick(clock);
    else sim.settle();
    const checks: VectorResult['checks'] = [];
    for (const h of header) {
      if (!outputs.has(h)) continue;
      const exp = parseValue(r.values[h]);
      if (exp === null) continue;
      const bits = sim.getBits(h);
      const act = bitsToBigInt(bits);
      checks.push({ name: h, expected: exp.toString(), actual: act === null ? 'x' : act.toString(), ok: act === exp });
    }
    out.push({ line: r.line, checks, ok: checks.every((c) => c.ok) });
  }
  return out;
}
