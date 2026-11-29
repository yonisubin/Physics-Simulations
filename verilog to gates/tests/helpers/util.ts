import { readFileSync } from 'fs';
import { join } from 'path';
import { Diagnostics } from '../../src/common/diagnostics';
import { compile, CompileOptions } from '../../src/compile';

export const EXAMPLES_DIR = join(__dirname, '../../src/examples');
export const example = (name: string) => readFileSync(join(EXAMPLES_DIR, name), 'utf8');

/** Compile and return only error diagnostics as "line:col message" strings. */
export function errorsOf(src: string, opts: CompileOptions = {}): string[] {
  return compile(src, opts).diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.span.start.line}:${d.span.start.col} ${d.message}`);
}

export function warningsOf(src: string, opts: CompileOptions = {}): string[] {
  return compile(src, opts).diagnostics.filter((d) => d.severity === 'warning').map((d) => `${d.span.start.line}:${d.span.start.col} ${d.message}`);
}

export function newDiags() {
  return new Diagnostics();
}
