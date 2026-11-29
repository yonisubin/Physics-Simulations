import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { bigIntToBits } from '../../src/common/logic';
import { Netlist } from '../../src/synth/netlist';
import { ZeroDelaySim } from '../../src/sim/zerodelay';

function has(bin: string): boolean {
  try {
    execFileSync('which', [bin], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
export const HAVE_IVERILOG = has('iverilog') && has('vvp');
export const HAVE_YOSYS = has('yosys');

/** Deterministic PRNG (mulberry32) so failures are reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randBits(r: () => number, w: number): bigint {
  let v = 0n;
  for (let i = 0; i < w; i++) if (r() < 0.5) v |= 1n << BigInt(i);
  return v;
}

export interface EquivOptions {
  clock?: string;
  reset?: { name: string; activeHigh: boolean };
  vectors?: number;
  seed?: number;
  /** Force exhaustive testing for combinational designs with <= 16 input bits (default true). */
  exhaustive?: boolean;
}

export interface EquivResult {
  vectors: number;
  compared: number;
  mismatches: string[];
}

/**
 * Run the same input vectors through our zero-delay simulator and through Icarus Verilog
 * (on the original source) and compare outputs cycle by cycle. Bits that Icarus reports as
 * x/z are skipped (our gate-level X model is more pessimistic than RTL simulation).
 */
export function equivWithIcarus(src: string, nl: Netlist, opts: EquivOptions = {}): EquivResult {
  const r = rng(opts.seed ?? 1);
  const clock = opts.clock;
  const ins = nl.inputs.filter((p) => p.name !== clock);
  const totalBits = ins.reduce((s, p) => s + p.nets.length, 0);
  const vecs: Record<string, bigint>[] = [];
  if (!clock && (opts.exhaustive ?? true) && totalBits <= 16) {
    for (let k = 0; k < 2 ** totalBits; k++) {
      const v: Record<string, bigint> = {};
      let off = 0;
      for (const p of ins) {
        v[p.name] = (BigInt(k) >> BigInt(off)) & ((1n << BigInt(p.nets.length)) - 1n);
        off += p.nets.length;
      }
      vecs.push(v);
    }
  } else {
    const n = opts.vectors ?? 300;
    for (let k = 0; k < n; k++) {
      const v: Record<string, bigint> = {};
      for (const p of ins) v[p.name] = randBits(r, p.nets.length);
      if (opts.reset) {
        const assert = k < 2 || r() < 0.05;
        const on = opts.reset.activeHigh ? 1n : 0n;
        v[opts.reset.name] = assert ? on : 1n - on;
      }
      vecs.push(v);
    }
  }

  // --- our simulator ---
  const sim = new ZeroDelaySim(nl);
  const ours: string[] = [];
  for (const v of vecs) {
    for (const [k, x] of Object.entries(v)) sim.setInput(k, x);
    if (clock) {
      sim.setInput(clock, 0);
      sim.settle();
      sim.setInput(clock, 1);
    }
    sim.settle();
    ours.push(nl.outputs.map((p) => sim.getBits(p.name).slice().reverse().map((b) => '01xz'[b]).join('')).join(' '));
  }

  // --- Icarus ---
  const dir = mkdtempSync(join(tmpdir(), 'v2g-'));
  try {
    const tb: string[] = ['`timescale 1ns/1ps', 'module tb;'];
    for (const p of nl.inputs) tb.push(`  reg [${p.nets.length - 1}:0] ${p.name};`);
    for (const p of nl.outputs) tb.push(`  wire [${p.nets.length - 1}:0] ${p.name};`);
    tb.push(`  ${nl.top} dut (${[...nl.inputs, ...nl.outputs].map((p) => `.${p.name}(${p.name})`).join(', ')});`);
    tb.push('  initial begin');
    if (clock) tb.push(`    ${clock} = 0;`);
    const fmt = nl.outputs.map(() => '%b').join(' ');
    const args = nl.outputs.map((p) => p.name).join(', ');
    for (const v of vecs) {
      tb.push('    ' + Object.entries(v).map(([k, x]) => `${k} = ${bigIntToBits(x, 1).length ? `'d${x}` : '0'};`).join(' '));
      if (clock) tb.push(`    ${clock} = 0; #5; ${clock} = 1; #5;`);
      else tb.push('    #5;');
      tb.push(`    $display("${fmt}", ${args});`);
    }
    tb.push('    $finish;', '  end', 'endmodule');
    writeFileSync(join(dir, 'design.v'), src);
    writeFileSync(join(dir, 'tb.v'), tb.join('\n'));
    execFileSync('iverilog', ['-g2005', '-o', join(dir, 'sim.vvp'), join(dir, 'design.v'), join(dir, 'tb.v')], { stdio: 'pipe' });
    const out = execFileSync('vvp', ['-n', join(dir, 'sim.vvp')], { encoding: 'utf8', maxBuffer: 64 << 20 });
    const theirs = out.split('\n').filter((l) => /^[01xzXZ ]+$/.test(l.trim()) && l.trim().length);
    const mismatches: string[] = [];
    let compared = 0;
    for (let k = 0; k < vecs.length; k++) {
      const a = ours[k];
      const b = (theirs[k] ?? '').trim().toLowerCase();
      let bad = false;
      for (let i = 0; i < b.length; i++) {
        if (b[i] === 'x' || b[i] === 'z' || b[i] === ' ') continue;
        compared++;
        if (a[i] !== b[i]) bad = true;
      }
      if (b.length !== a.length) bad = true;
      if (bad && mismatches.length < 10) mismatches.push(`vector ${k} ${JSON.stringify(Object.fromEntries(Object.entries(vecs[k]).map(([x, y]) => [x, y.toString()])))}: ours=${a} icarus=${b}`);
    }
    return { vectors: vecs.length, compared, mismatches };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Formal equivalence: export our netlist to structural Verilog and prove it equivalent to the
 * source with Yosys's equiv_* passes (equiv_make / equiv_simple / equiv_induct / equiv_status -assert).
 */
export function formalEquivYosys(src: string, top: string, structural: string, gatesTop: string): { ok: boolean; log: string } {
  const dir = mkdtempSync(join(tmpdir(), 'v2g-f-'));
  try {
    writeFileSync(join(dir, 'gold.v'), src);
    writeFileSync(join(dir, 'gate.v'), structural);
    const script = [
      `read_verilog ${join(dir, 'gold.v')}`,
      `prep -flatten -top ${top}`,
      'memory_map; opt_clean',
      `rename ${top} gold`,
      'design -stash gold',
      `read_verilog ${join(dir, 'gate.v')}`,
      `prep -flatten -top ${gatesTop}`,
      'memory_map; opt_clean',
      `rename ${gatesTop} gate`,
      'design -stash gate',
      'design -copy-from gold -as gold gold',
      'design -copy-from gate -as gate gate',
      'equiv_make gold gate equiv',
      'hierarchy -top equiv',
      'async2sync',
      'equiv_simple -seq 5',
      'equiv_induct -seq 5',
      'equiv_status -assert',
    ].join('; ');
    try {
      const log = execFileSync('yosys', ['-q', '-p', script], { encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 << 20 });
      return { ok: true, log };
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      return { ok: false, log: (err.stdout ?? '') + (err.stderr ?? '') };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
