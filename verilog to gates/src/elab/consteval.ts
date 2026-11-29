import { Diagnostics } from '../common/diagnostics';
import { Span } from '../common/span';
import { Expr } from '../frontend/ast';
import { ParamValue, Signal } from './types';

export class ConstError extends Error {
  constructor(readonly span: Span, message: string) {
    super(message);
  }
}

/** What a name resolves to inside a module. */
export type Binding =
  | { type: 'signal'; sig: Signal }
  | { type: 'param'; value: ParamValue }
  | { type: 'const'; value: bigint };

export interface Scope {
  lookup(name: string): Binding | undefined;
}

export function mapScope(params: Map<string, ParamValue>, signals?: Map<string, Signal>, consts?: Map<string, bigint>): Scope {
  return {
    lookup(name) {
      const c = consts?.get(name);
      if (c !== undefined) return { type: 'const', value: c };
      const p = params.get(name);
      if (p) return { type: 'param', value: p };
      const s = signals?.get(name);
      if (s) return { type: 'signal', sig: s };
      return undefined;
    },
  };
}

const mask = (w: number) => (1n << BigInt(w)) - 1n;

/** Evaluate a constant expression (parameters, genvars, literals). Throws ConstError when not constant. */
export function constEval(e: Expr, scope: Scope): ParamValue {
  switch (e.kind) {
    case 'number':
      if (e.num.xmask || e.num.zmask) throw new ConstError(e.span, 'x/z bits are not allowed in a constant expression');
      return { value: e.num.value, width: e.num.width };
    case 'ident': {
      const b = scope.lookup(e.name);
      if (!b) throw new ConstError(e.span, `undeclared identifier '${e.name}'`);
      if (b.type === 'param') return b.value;
      if (b.type === 'const') return { value: b.value, width: 32 };
      throw new ConstError(e.span, `'${e.name}' is a signal, but a constant expression is required here`);
    }
    case 'unary': {
      const a = constEval(e.arg, scope);
      switch (e.op) {
        case '+': return a;
        case '-': return { value: (-a.value) & mask(a.width), width: a.width };
        case '~': return { value: ~a.value & mask(a.width), width: a.width };
        case '!': return { value: a.value === 0n ? 1n : 0n, width: 1 };
        case '&': return { value: a.value === mask(a.width) ? 1n : 0n, width: 1 };
        case '~&': return { value: a.value === mask(a.width) ? 0n : 1n, width: 1 };
        case '|': return { value: a.value !== 0n ? 1n : 0n, width: 1 };
        case '~|': return { value: a.value !== 0n ? 0n : 1n, width: 1 };
        case '^':
        case '~^':
        case '^~': {
          let p = 0n;
          for (let v = a.value; v; v >>= 1n) p ^= v & 1n;
          return { value: e.op === '^' ? p : p ^ 1n, width: 1 };
        }
      }
      throw new ConstError(e.span, `unsupported unary operator '${e.op}'`);
    }
    case 'binary': {
      const a = constEval(e.left, scope);
      const b = constEval(e.right, scope);
      const w = Math.max(a.width, b.width);
      const bool = (x: boolean): ParamValue => ({ value: x ? 1n : 0n, width: 1 });
      switch (e.op) {
        case '+': return { value: a.value + b.value, width: w };
        case '-': {
          const v = a.value - b.value;
          return { value: v < 0n ? v & mask(w) : v, width: w };
        }
        case '*': return { value: a.value * b.value, width: w };
        case '/':
          if (b.value === 0n) throw new ConstError(e.span, 'division by zero in constant expression');
          return { value: a.value / b.value, width: w };
        case '%':
          if (b.value === 0n) throw new ConstError(e.span, 'modulo by zero in constant expression');
          return { value: a.value % b.value, width: w };
        case '**': return { value: a.value ** b.value, width: a.width };
        case '&': return { value: a.value & b.value, width: w };
        case '|': return { value: a.value | b.value, width: w };
        case '^': return { value: a.value ^ b.value, width: w };
        case '^~':
        case '~^': return { value: ~(a.value ^ b.value) & mask(w), width: w };
        case '<<': return { value: a.value << b.value, width: a.width };
        case '>>': return { value: a.value >> b.value, width: a.width };
        case '<': return bool(a.value < b.value);
        case '<=': return bool(a.value <= b.value);
        case '>': return bool(a.value > b.value);
        case '>=': return bool(a.value >= b.value);
        case '==': return bool(a.value === b.value);
        case '!=': return bool(a.value !== b.value);
        case '&&': return bool(a.value !== 0n && b.value !== 0n);
        case '||': return bool(a.value !== 0n || b.value !== 0n);
      }
      throw new ConstError(e.span, `operator '${e.op}' is not supported in constant expressions`);
    }
    case 'ternary': {
      const c = constEval(e.cond, scope);
      const a = constEval(e.then, scope);
      const b = constEval(e.else, scope);
      return { value: c.value !== 0n ? a.value : b.value, width: Math.max(a.width, b.width) };
    }
    case 'concat': {
      let v = 0n;
      let w = 0;
      for (const p of e.parts) {
        const x = constEval(p, scope);
        v = (v << BigInt(x.width)) | (x.value & mask(x.width));
        w += x.width;
      }
      return { value: v, width: w };
    }
    case 'repl': {
      const n = Number(constEval(e.count, scope).value);
      const inner = constEval({ kind: 'concat', parts: e.parts, span: e.span }, scope);
      let v = 0n;
      for (let k = 0; k < n; k++) v = (v << BigInt(inner.width)) | inner.value;
      return { value: v, width: inner.width * n };
    }
    case 'index': {
      const base = constEval(e.base, scope);
      const i = constEval(e.index, scope);
      return { value: (base.value >> i.value) & 1n, width: 1 };
    }
    case 'range': {
      const base = constEval(e.base, scope);
      const m = Number(constEval(e.msb, scope).value);
      const l = Number(constEval(e.lsb, scope).value);
      const w = Math.abs(m - l) + 1;
      return { value: (base.value >> BigInt(Math.min(m, l))) & mask(w), width: w };
    }
    case 'indexedPart':
      throw new ConstError(e.span, 'indexed part-select is not supported in constant expressions');
    case 'call': {
      if (e.name === '$clog2') {
        if (e.args.length !== 1) throw new ConstError(e.span, '$clog2 takes one argument');
        const a = constEval(e.args[0], scope).value;
        let r = 0n;
        while (1n << r < a) r++;
        return { value: r, width: 32 };
      }
      throw new ConstError(e.span, `function ${e.name} is not supported`);
    }
  }
}

/** Evaluate to a JS number, reporting errors to diags; returns null on failure. */
export function constInt(e: Expr, scope: Scope, diags: Diagnostics, what = 'value'): number | null {
  try {
    const v = constEval(e, scope).value;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) {
      diags.error(e.span, `${what} is too large`, 'const');
      return null;
    }
    return Number(v);
  } catch (err) {
    if (err instanceof ConstError) {
      diags.error(err.span, `${what} must be a constant expression: ${err.message}`, 'const');
      return null;
    }
    throw err;
  }
}

/** Self-determined width of an expression, following Verilog-2005 rules for unsigned operands. */
export function selfWidth(e: Expr, scope: Scope): number {
  switch (e.kind) {
    case 'number':
      return e.num.width;
    case 'ident': {
      const b = scope.lookup(e.name);
      if (!b) return 1;
      if (b.type === 'signal') return b.sig.width;
      if (b.type === 'param') return b.value.width;
      return 32;
    }
    case 'unary':
      return ['~', '+', '-'].includes(e.op) ? selfWidth(e.arg, scope) : 1;
    case 'binary':
      if (['+', '-', '*', '/', '%', '&', '|', '^', '^~', '~^'].includes(e.op)) return Math.max(selfWidth(e.left, scope), selfWidth(e.right, scope));
      if (['<<', '>>', '<<<', '>>>', '**'].includes(e.op)) return selfWidth(e.left, scope);
      return 1;
    case 'ternary':
      return Math.max(selfWidth(e.then, scope), selfWidth(e.else, scope));
    case 'index': {
      if (e.base.kind === 'ident') {
        const b = scope.lookup(e.base.name);
        if (b?.type === 'signal' && b.sig.memory) return b.sig.width;
      }
      return 1;
    }
    case 'range': {
      try {
        const m = Number(constEval(e.msb, scope).value);
        const l = Number(constEval(e.lsb, scope).value);
        return Math.abs(m - l) + 1;
      } catch {
        return 1;
      }
    }
    case 'indexedPart':
      try {
        return Number(constEval(e.width, scope).value);
      } catch {
        return 1;
      }
    case 'concat':
      return e.parts.reduce((s, p) => s + selfWidth(p, scope), 0);
    case 'repl': {
      let n = 1;
      try {
        n = Number(constEval(e.count, scope).value);
      } catch {
        /* reported elsewhere */
      }
      return n * e.parts.reduce((s, p) => s + selfWidth(p, scope), 0);
    }
    case 'call':
      return 32;
  }
}
