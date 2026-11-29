import { Diagnostics } from '../common/diagnostics';
import { Pos, Span } from '../common/span';

export type TokKind = 'ident' | 'keyword' | 'number' | 'string' | 'op' | 'sysident' | 'eof';

/** A Verilog number literal. Bits are LSB-first in `value`; x and z bits are flagged by masks. */
export interface NumLit {
  /** Declared width, or null for unsized literals (treated as 32 bits). */
  size: number | null;
  width: number;
  value: bigint;
  xmask: bigint;
  zmask: bigint;
  base: 'b' | 'o' | 'd' | 'h';
}

export interface Token {
  kind: TokKind;
  text: string;
  span: Span;
  num?: NumLit;
}

export const KEYWORDS = new Set([
  'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg', 'integer', 'genvar',
  'parameter', 'localparam', 'assign', 'always', 'posedge', 'negedge', 'or', 'begin', 'end',
  'if', 'else', 'case', 'casez', 'casex', 'endcase', 'default', 'generate', 'endgenerate',
  'for', 'initial', 'function', 'endfunction', 'task', 'endtask', 'signed', 'tri', 'supply0',
  'supply1', 'while', 'repeat', 'forever', 'real', 'time', 'specify', 'endspecify', 'primitive',
  'endprimitive', 'fork', 'join', 'wait', 'disable', 'event', 'defparam', 'automatic',
  'always_comb', 'always_ff', 'logic', 'unsigned',
]);

// Longest operators first so maximal munch works by scanning this list in order.
const OPERATORS = [
  '<<<', '>>>', '===', '!==',
  '==', '!=', '<=', '>=', '&&', '||', '<<', '>>', '~&', '~|', '~^', '^~', '+:', '-:', '**', '->',
  '+', '-', '*', '/', '%', '&', '|', '^', '~', '!', '<', '>', '?', ':', ';', ',', '.', '(', ')',
  '[', ']', '{', '}', '#', '@', '=',
];

/** Context shared by the preprocessor across files and macro expansions. */
export interface LexContext {
  defines: Map<string, { body: string; span: Span }>;
  /** Files available to `include, keyed by name. */
  files: Record<string, string>;
  diags: Diagnostics;
  depth: number;
}

export function newLexContext(diags: Diagnostics, files: Record<string, string> = {}, defines: Record<string, string> = {}): LexContext {
  const ctx: LexContext = { defines: new Map(), files, diags, depth: 0 };
  for (const [k, v] of Object.entries(defines)) ctx.defines.set(k, { body: v, span: { file: '<cmdline>', start: { line: 0, col: 0, offset: 0 }, end: { line: 0, col: 0, offset: 0 } } });
  return ctx;
}

/**
 * Lex a source file, running the small preprocessor inline (`define, `undef, `ifdef family,
 * `include). Macro bodies are lexed with spans pointing at the macro use, so errors and
 * source links still land on the line the user wrote.
 */
export function lex(src: string, file: string, ctx: LexContext, overrideSpan?: Span): Token[] {
  const out: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  // Stack of conditional-compilation states: active = tokens are emitted.
  const cond: { active: boolean; taken: boolean; parentActive: boolean }[] = [];
  const active = () => cond.length === 0 || cond[cond.length - 1].active;

  const pos = (): Pos => ({ line, col, offset: i });
  const advance = (n = 1) => {
    for (let k = 0; k < n; k++) {
      if (src[i] === '\n') {
        line++;
        col = 1;
      } else col++;
      i++;
    }
  };
  const mkSpan = (start: Pos): Span => overrideSpan ?? { file, start, end: pos() };

  const isIdStart = (c: string) => /[A-Za-z_]/.test(c);
  const isIdChar = (c: string) => /[A-Za-z0-9_$]/.test(c);

  const readIdent = (): string => {
    const s = i;
    while (i < src.length && isIdChar(src[i])) advance();
    return src.slice(s, i);
  };
  const skipSpacesInLine = () => {
    while (i < src.length && (src[i] === ' ' || src[i] === '\t')) advance();
  };
  const readRestOfLine = (): string => {
    let s = '';
    while (i < src.length && src[i] !== '\n') {
      if (src[i] === '\\' && src[i + 1] === '\n') {
        s += '\n';
        advance(2);
        continue;
      }
      if (src[i] === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') advance();
        break;
      }
      s += src[i];
      advance();
    }
    return s.trim();
  };

  while (i < src.length) {
    const c = src[i];
    // Whitespace
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      advance();
      continue;
    }
    // Comments
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') advance();
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const start = pos();
      advance(2);
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) advance();
      if (i >= src.length) ctx.diags.error(mkSpan(start), 'unterminated block comment', 'lex');
      else advance(2);
      continue;
    }
    // Preprocessor directives and macro uses
    if (c === '`') {
      const start = pos();
      advance();
      const name = readIdent();
      const span = mkSpan(start);
      switch (name) {
        case 'define': {
          skipSpacesInLine();
          const mname = readIdent();
          if (!mname) {
            readRestOfLine();
            if (active()) ctx.diags.error(span, '`define needs a macro name', 'preprocess');
            break;
          }
          if (src[i] === '(') {
            readRestOfLine();
            if (active()) ctx.diags.error(span, `function-like macro \`${mname}(...) is not supported; use a parameter instead`, 'preprocess');
            break;
          }
          const body = readRestOfLine();
          if (active()) ctx.defines.set(mname, { body, span });
          break;
        }
        case 'undef': {
          skipSpacesInLine();
          const mname = readIdent();
          if (active()) ctx.defines.delete(mname);
          break;
        }
        case 'ifdef':
        case 'ifndef': {
          skipSpacesInLine();
          const mname = readIdent();
          const parentActive = active();
          const defined = ctx.defines.has(mname);
          const take = name === 'ifdef' ? defined : !defined;
          cond.push({ active: parentActive && take, taken: take, parentActive });
          break;
        }
        case 'elsif': {
          skipSpacesInLine();
          const mname = readIdent();
          const top = cond[cond.length - 1];
          if (!top) {
            ctx.diags.error(span, '`elsif without `ifdef', 'preprocess');
            break;
          }
          const take = !top.taken && ctx.defines.has(mname);
          top.active = top.parentActive && take;
          top.taken = top.taken || take;
          break;
        }
        case 'else': {
          const top = cond[cond.length - 1];
          if (!top) {
            ctx.diags.error(span, '`else without `ifdef', 'preprocess');
            break;
          }
          top.active = top.parentActive && !top.taken;
          top.taken = true;
          break;
        }
        case 'endif': {
          if (!cond.pop()) ctx.diags.error(span, '`endif without `ifdef', 'preprocess');
          break;
        }
        case 'include': {
          skipSpacesInLine();
          let fname = '';
          if (src[i] === '"') {
            advance();
            while (i < src.length && src[i] !== '"' && src[i] !== '\n') {
              fname += src[i];
              advance();
            }
            if (src[i] === '"') advance();
          }
          readRestOfLine();
          if (!active()) break;
          const text = ctx.files[fname];
          if (text === undefined) {
            ctx.diags.error(mkSpan(start), `\`include file "${fname}" not found`, 'preprocess');
            break;
          }
          if (ctx.depth > 16) {
            ctx.diags.error(mkSpan(start), '`include nested too deeply (recursive include?)', 'preprocess');
            break;
          }
          ctx.depth++;
          out.push(...lex(text, fname, ctx));
          ctx.depth--;
          break;
        }
        case 'timescale':
        case 'default_nettype':
        case 'resetall':
        case 'celldefine':
        case 'endcelldefine':
          // Harmless simulation directives: accepted and ignored.
          readRestOfLine();
          break;
        default: {
          if (!active()) break;
          const m = ctx.defines.get(name);
          if (!m) {
            const known = ['define', 'undef', 'ifdef', 'ifndef', 'elsif', 'else', 'endif', 'include'];
            ctx.diags.error(span, name ? `unknown macro or unsupported directive \`${name} (supported: ${known.map((k) => '`' + k).join(', ')})` : 'stray backtick', 'preprocess');
            break;
          }
          if (ctx.depth > 32) {
            ctx.diags.error(span, `macro \`${name} expands recursively`, 'preprocess');
            break;
          }
          ctx.depth++;
          out.push(...lex(m.body, file, ctx, overrideSpan ?? span));
          ctx.depth--;
        }
      }
      continue;
    }

    if (!active()) {
      advance();
      continue;
    }

    const start = pos();
    // Identifiers and keywords
    if (isIdStart(c)) {
      const text = readIdent();
      out.push({ kind: KEYWORDS.has(text) ? 'keyword' : 'ident', text, span: mkSpan(start) });
      continue;
    }
    // Escaped identifiers
    if (c === '\\') {
      advance();
      let s = '';
      while (i < src.length && !/\s/.test(src[i])) {
        s += src[i];
        advance();
      }
      out.push({ kind: 'ident', text: s, span: mkSpan(start) });
      continue;
    }
    // System identifiers ($display, $clog2)
    if (c === '$') {
      advance();
      const text = '$' + readIdent();
      out.push({ kind: 'sysident', text, span: mkSpan(start) });
      continue;
    }
    // Strings
    if (c === '"') {
      advance();
      let s = '';
      while (i < src.length && src[i] !== '"' && src[i] !== '\n') {
        if (src[i] === '\\') {
          s += src[i];
          advance();
        }
        s += src[i];
        advance();
      }
      if (src[i] === '"') advance();
      else ctx.diags.error(mkSpan(start), 'unterminated string', 'lex');
      out.push({ kind: 'string', text: s, span: mkSpan(start) });
      continue;
    }
    // Numbers: [size] ['base digits] | decimal | 'base digits
    if (/[0-9]/.test(c) || (c === "'" && /[sSbBoOdDhH]/.test(src[i + 1] ?? ''))) {
      let sizeText = '';
      if (c !== "'") {
        while (i < src.length && /[0-9_]/.test(src[i])) {
          sizeText += src[i];
          advance();
        }
        // Real numbers are not supported
        if (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
          while (i < src.length && /[0-9.eE_+-]/.test(src[i])) advance();
          ctx.diags.error(mkSpan(start), 'real numbers are not supported', 'lex');
          out.push({ kind: 'number', text: '0', span: mkSpan(start), num: mkNum(null, 'd', '0', ctx, mkSpan(start)) });
          continue;
        }
      }
      // Look ahead (allowing whitespace) for a base specifier.
      let j = i;
      while (src[j] === ' ' || src[j] === '\t') j++;
      if (src[j] === "'" && /[sSbBoOdDhH]/.test(src[j + 1] ?? '')) {
        while (i < j) advance();
        advance(); // '
        let signed = false;
        if (src[i] === 's' || src[i] === 'S') {
          signed = true;
          advance();
        }
        const base = src[i].toLowerCase() as NumLit['base'];
        advance();
        skipSpacesInLine();
        let digits = '';
        while (i < src.length && /[0-9a-fA-FxXzZ?_]/.test(src[i])) {
          digits += src[i];
          advance();
        }
        const span = mkSpan(start);
        if (signed) ctx.diags.error(span, "signed literals ('s) are not supported in v1 (signed arithmetic is planned for v2)", 'unsupported');
        const size = sizeText ? parseInt(sizeText.replace(/_/g, ''), 10) : null;
        if (size === 0) ctx.diags.error(span, 'literal size must be at least 1', 'lex');
        out.push({ kind: 'number', text: src.slice(start.offset, i), span, num: mkNum(size || null, base, digits, ctx, span) });
        continue;
      }
      if (c === "'") {
        // unreachable: handled above
      }
      const span = mkSpan(start);
      out.push({ kind: 'number', text: sizeText, span, num: mkNum(null, 'd', sizeText, ctx, span) });
      continue;
    }
    if (c === "'") {
      advance();
      ctx.diags.error(mkSpan(start), "unsupported literal (SystemVerilog '0/'1 fill literals are not part of Verilog-2005)", 'lex');
      continue;
    }
    // Operators
    let matched = '';
    for (const op of OPERATORS) {
      if (src.startsWith(op, i)) {
        matched = op;
        break;
      }
    }
    if (matched) {
      advance(matched.length);
      out.push({ kind: 'op', text: matched, span: mkSpan(start) });
      continue;
    }
    advance();
    ctx.diags.error(mkSpan(start), `unexpected character '${c}'`, 'lex');
  }
  if (cond.length > 0 && ctx.depth === 0) {
    const p = pos();
    ctx.diags.error({ file, start: p, end: p }, 'missing `endif', 'preprocess');
  }
  return out;
}

/** Build a NumLit from base and digit string, applying Verilog sizing and x/z extension rules. */
function mkNum(size: number | null, base: NumLit['base'], digitsRaw: string, ctx: LexContext, span: Span): NumLit {
  const digits = digitsRaw.replace(/_/g, '').toLowerCase();
  let value = 0n;
  let xmask = 0n;
  let zmask = 0n;
  let natWidth = 0;
  if (!digits) {
    ctx.diags.error(span, 'number literal has no digits', 'lex');
  } else if (base === 'd') {
    if (/^[xz?]$/.test(digits)) {
      natWidth = 1;
      if (digits === 'x') xmask = 1n;
      else zmask = 1n;
    } else if (!/^[0-9]+$/.test(digits)) {
      ctx.diags.error(span, `invalid decimal digits '${digitsRaw}'`, 'lex');
    } else {
      value = BigInt(digits);
      natWidth = Math.max(1, value.toString(2).length);
    }
  } else {
    const bitsPer = base === 'b' ? 1 : base === 'o' ? 3 : 4;
    const radix = base === 'b' ? 2 : base === 'o' ? 8 : 16;
    const full = (1n << BigInt(bitsPer)) - 1n;
    for (const ch of digits) {
      value <<= BigInt(bitsPer);
      xmask <<= BigInt(bitsPer);
      zmask <<= BigInt(bitsPer);
      if (ch === 'x') xmask |= full;
      else if (ch === 'z' || ch === '?') zmask |= full;
      else {
        const d = parseInt(ch, radix);
        if (Number.isNaN(d)) {
          ctx.diags.error(span, `invalid digit '${ch}' for base '${base}`, 'lex');
          continue;
        }
        value |= BigInt(d);
      }
    }
    natWidth = digits.length * bitsPer;
  }
  const width = size ?? 32;
  if (size !== null && natWidth > size) {
    const mask = (1n << BigInt(size)) - 1n;
    if ((value & ~mask) !== 0n) ctx.diags.warn(span, `literal value does not fit in ${size} bits and is truncated`, 'width');
  }
  // Extend: if the MSB digit is x or z, extend with x/z, else zero-extend.
  if (natWidth > 0 && natWidth < width) {
    const top = 1n << BigInt(natWidth - 1);
    const ext = ((1n << BigInt(width)) - 1n) ^ ((1n << BigInt(natWidth)) - 1n);
    if (xmask & top) xmask |= ext;
    else if (zmask & top) zmask |= ext;
  }
  const m = (1n << BigInt(width)) - 1n;
  return { size, width, value: value & m & ~(xmask | zmask), xmask: xmask & m, zmask: zmask & m, base };
}
