import { describe, expect, it } from 'vitest';
import { Diagnostics } from '../src/common/diagnostics';
import { lex, newLexContext } from '../src/frontend/lexer';

const toks = (src: string, files: Record<string, string> = {}) => {
  const d = new Diagnostics();
  const t = lex(src, 'f.v', newLexContext(d, files));
  return { t, d };
};

describe('lexer', () => {
  it('lexes sized literals in every base', () => {
    const { t, d } = toks("4'b1010 8'hFF 'd12 12 6'o17 4'b1x0z 16'h_ab_cd");
    expect(d.list).toEqual([]);
    const nums = t.map((x) => x.num!);
    expect(nums[0]).toMatchObject({ size: 4, width: 4, value: 10n });
    expect(nums[1]).toMatchObject({ size: 8, value: 255n });
    expect(nums[2]).toMatchObject({ size: null, width: 32, value: 12n });
    expect(nums[3]).toMatchObject({ size: null, value: 12n });
    expect(nums[4]).toMatchObject({ size: 6, value: 0o17n });
    expect(nums[5]).toMatchObject({ value: 0b1000n, xmask: 0b0100n, zmask: 0b0001n });
    expect(nums[6]).toMatchObject({ value: 0xabcdn });
  });

  it('extends x to the declared width', () => {
    const { t } = toks("8'bx");
    expect(t[0].num!.xmask).toBe(0xffn);
  });

  it('records exact line, column and offset on every token', () => {
    const { t } = toks('module m;\n  wire  a;\nendmodule');
    const a = t.find((x) => x.text === 'a')!;
    expect(a.span.start).toEqual({ line: 2, col: 9, offset: 18 });
    expect(a.span.end.col).toBe(10);
    expect(t[0].kind).toBe('keyword');
    expect(a.kind).toBe('ident');
  });

  it('uses maximal munch for operators', () => {
    const { t } = toks('a <= b == c !== d <<< 2 ~^ e +: 4');
    expect(t.filter((x) => x.kind === 'op').map((x) => x.text)).toEqual(['<=', '==', '!==', '<<<', '~^', '+:']);
  });

  it('skips line and block comments', () => {
    const { t } = toks('a // comment\n/* multi\nline */ b');
    expect(t.map((x) => x.text)).toEqual(['a', 'b']);
  });

  it('expands `define macros with spans at the use site', () => {
    const { t, d } = toks('`define WIDTH 8\nwire [`WIDTH-1:0] w;');
    expect(d.list).toEqual([]);
    const eight = t.find((x) => x.text === '8')!;
    expect(eight.span.start.line).toBe(2);
    expect(t.map((x) => x.text).join(' ')).toBe('wire [ 8 - 1 : 0 ] w ;');
  });

  it('handles `ifdef / `else / `endif', () => {
    const { t } = toks('`define A\n`ifdef A x `else y `endif `ifndef A z `endif');
    expect(t.map((x) => x.text)).toEqual(['x']);
  });

  it('handles `include from the provided file map', () => {
    const { t, d } = toks('`include "defs.vh"\nwire w;', { 'defs.vh': 'wire inc;' });
    expect(d.list).toEqual([]);
    expect(t.map((x) => x.text)).toEqual(['wire', 'inc', ';', 'wire', 'w', ';']);
    expect(t[1].span.file).toBe('defs.vh');
  });

  it('rejects unsupported directives with a clear message', () => {
    const { d } = toks('`celldefine\n`pragma foo\n');
    expect(d.errors.map((e) => e.span.start.line)).toEqual([2]);
    expect(d.errors[0].message).toMatch(/unsupported directive `pragma/);
  });

  it('reports a missing include file', () => {
    const { d } = toks('`include "nope.v"');
    expect(d.errors[0].message).toMatch(/not found/);
  });

  it('rejects signed literals and real numbers', () => {
    expect(toks("4'sd3").d.errors[0].message).toMatch(/signed/);
    expect(toks('1.5').d.errors[0].message).toMatch(/real/);
  });
});
