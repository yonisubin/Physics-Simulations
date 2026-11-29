import { Diagnostic, Diagnostics } from './common/diagnostics';
import { elaborate } from './elab/elaborate';
import { ElabDesign } from './elab/types';
import { SourceUnit } from './frontend/ast';
import { parse } from './frontend/parser';
import { Netlist } from './synth/netlist';
import { SynthOptions, defaultSynthOptions, synthesize } from './synth/synth';

export interface CompileOptions extends Partial<SynthOptions> {
  file?: string;
  top?: string;
  /** Extra files for `include. */
  files?: Record<string, string>;
  defines?: Record<string, string>;
}

export interface CompileResult {
  diagnostics: Diagnostic[];
  unit: SourceUnit | null;
  design: ElabDesign | null;
  netlist: Netlist | null;
  ok: boolean;
}

/** Run the whole front end: preprocess, parse, elaborate, synthesise. */
export function compile(src: string, opts: CompileOptions = {}): CompileResult {
  const diags = new Diagnostics();
  const { unit } = parse(src, diags, { file: opts.file ?? 'input.v', files: opts.files, defines: opts.defines });
  if (diags.hasErrors) return { diagnostics: diags.list, unit, design: null, netlist: null, ok: false };
  const design = elaborate(unit, diags, { top: opts.top });
  if (!design || diags.hasErrors) return { diagnostics: diags.list, unit, design, netlist: null, ok: false };
  const netlist = synthesize(design, diags, { ...defaultSynthOptions(), ...opts });
  return { diagnostics: diags.list, unit, design, netlist, ok: !!netlist && !diags.hasErrors };
}

/** Compile and throw with formatted diagnostics on error (for tests and scripts). */
export function compileOrThrow(src: string, opts: CompileOptions = {}): Netlist {
  const r = compile(src, opts);
  if (!r.ok || !r.netlist) {
    const msg = r.diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.span.start.line}:${d.span.start.col}: ${d.message}`).join('\n');
    throw new Error(msg || 'compilation failed');
  }
  return r.netlist;
}
