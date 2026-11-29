import { Diagnostics } from '../common/diagnostics';
import { Span } from '../common/span';
import { CaseItem, Expr, Stmt } from '../frontend/ast';
import { lvalueBases } from '../elab/astutil';
import { ConstError, Scope, constEval, mapScope, selfWidth } from '../elab/consteval';
import { lvalueTargets } from '../elab/elaborate';
import { ElabAlways, ElabDesign, ElabModule, Signal, bitOffset } from '../elab/types';
import { AdderStyle, add, equal, lessThan, matchConst, multiply, shiftConst, shiftVar, sub } from './arith';
import { NetlistBuilder } from './builder';
import { GateType } from './gates';
import { HierGroup, MacroKind, NetId, Netlist, RamInfo, SignalInfo, isSequential } from './netlist';

export interface SynthOptions {
  adderStyle: AdderStyle;
  /** 'mux': priority MUX2 chain; 'decoder': decoder plus AND-OR when labels are distinct constants. */
  caseStyle: 'mux' | 'decoder';
}

export const defaultSynthOptions = (): SynthOptions => ({ adderStyle: 'ripple', caseStyle: 'mux' });

/** Marker for a bit assigned on some paths only (combinational blocks). */
const PARTIAL = -2;
type Val = NetId | undefined; // undefined = not assigned on this path

interface MemPort {
  addr: NetId[];
}
interface MemState {
  sig: Signal;
  name: string;
  reads: (MemPort & { out: NetId[] })[];
  writes: (MemPort & { data: NetId[]; en: NetId; clk: NetId; posedge: boolean; span: Span })[];
}

class Env {
  cur = new Map<string, Val[]>();
  nba = new Map<string, Val[]>();
  constructor(public pathCond: NetId) {}
  clone(): Env {
    const e = new Env(this.pathCond);
    for (const [k, v] of this.cur) e.cur.set(k, v.slice());
    for (const [k, v] of this.nba) e.nba.set(k, v.slice());
    return e;
  }
}

/** Synthesise an elaborated design into a flat gate netlist with hierarchy annotations. */
export function synthesize(design: ElabDesign, diags: Diagnostics, opts: SynthOptions = defaultSynthOptions()): Netlist | null {
  const b = new NetlistBuilder();
  const signals: SignalInfo[] = [];
  const top = design.top;
  const hier: HierGroup = { path: '', instName: top.name, module: top.name, span: top.span, children: [], ports: portList(top) };
  const ms = new ModuleSynth(b, top, '', diags, opts, signals, hier, null);
  ms.run();
  if (diags.hasErrors) return null;
  const ports = top.ports.map((p) => {
    const s = top.signals.get(p)!;
    return { name: p, dir: s.dir!, msb: s.msb, lsb: s.lsb, nets: ms.sigNets.get(p)! };
  });
  b.cleanup(ports.filter((p) => p.dir === 'output').flatMap((p) => p.nets));
  const nl = b.finalize(top.name, ports, hier, signals);
  checkCombLoops(nl, diags);
  if (diags.hasErrors) return null;
  return nl;
}

function portList(m: ElabModule): HierGroup['ports'] {
  return m.ports.map((p) => {
    const s = m.signals.get(p)!;
    return { name: p, dir: s.dir!, width: s.width };
  });
}

class ModuleSynth {
  sigNets = new Map<string, NetId[]>();
  private mems = new Map<string, MemState>();
  private consts = new Map<string, bigint>();
  private env: Env | null = null;
  /** For the always block being lowered: target bits and kind. */
  private blockKind: 'comb' | 'seq' | null = null;
  private targetBits = new Map<string, Set<number>>();
  private assignSpan = new Map<string, Span>();
  private readBeforeWarned = new Set<string>();
  private xWarned = false;
  private clockNet: NetId | null = null;
  private clockPosedge = true;

  constructor(
    private b: NetlistBuilder,
    private em: ElabModule,
    private path: string,
    private d: Diagnostics,
    private opts: SynthOptions,
    private signals: SignalInfo[],
    private hier: HierGroup,
    private inputBindings: Map<string, NetId[]> | null,
  ) {}

  private get scope(): Scope {
    return mapScope(this.em.params, this.em.signals, this.consts);
  }
  private get hierPath(): string {
    return this.path.replace(/\.$/, '');
  }

  run(): void {
    const b = this.b;
    const prevPath = b.hierPath;
    b.hierPath = this.hierPath;
    // 1. placeholder nets for every signal bit
    for (const s of this.em.signals.values()) {
      if (s.type === 'integer') continue;
      if (s.memory) {
        this.mems.set(s.name, { sig: s, name: this.path + s.name, reads: [], writes: [] });
        continue;
      }
      const nets: NetId[] = [];
      for (let o = 0; o < s.width; o++) {
        const idx = s.msb >= s.lsb ? s.lsb + o : s.lsb - o;
        nets.push(b.newNet({ sig: this.path + s.name, bit: s.width > 1 || s.msb !== s.lsb || s.msb !== 0 ? idx : null }));
      }
      this.sigNets.set(s.name, nets);
      this.signals.push({ name: this.path + s.name, hierPath: this.hierPath, msb: s.msb, lsb: s.lsb, nets, kind: s.dir ?? (s.type === 'reg' ? 'reg' : 'wire'), span: s.span });
      if (s.dir === 'input') {
        const bound = this.inputBindings?.get(s.name);
        if (bound) nets.forEach((n, i) => b.alias(n, bound[i]));
        else if (!this.inputBindings) nets.forEach((n) => b.markPrimaryInput(n));
        else nets.forEach((n) => b.alias(n, b.const(0)));
      }
    }
    // 2. continuous assignments
    for (const a of this.em.assigns) {
      b.stmtSpan = a.span;
      b.srcSpan = a.span;
      const lw = selfWidth(a.lhs, this.scope);
      const bits = this.lowerSized(a.rhs, lw);
      this.assignCont(a.lhs, bits);
    }
    // 3. always blocks
    for (const a of this.em.always) {
      b.stmtSpan = a.span;
      b.srcSpan = a.span;
      this.lowerAlways(a);
    }
    // 4. instances
    for (const inst of this.em.instances) {
      b.stmtSpan = inst.span;
      b.srcSpan = inst.span;
      const child = inst.module;
      const bindings = new Map<string, NetId[]>();
      for (const p of child.ports) {
        const ps = child.signals.get(p)!;
        if (ps.dir !== 'input') continue;
        const e = inst.conns.get(p);
        bindings.set(p, e ? this.lowerSized(e, ps.width) : new Array(ps.width).fill(0).map(() => b.const(0)));
      }
      const group: HierGroup = { path: this.path + inst.instName, instName: inst.instName, module: child.name, span: inst.span, children: [], ports: portList(child) };
      this.hier.children.push(group);
      const cs = new ModuleSynth(b, child, this.path + inst.instName + '.', this.d, this.opts, this.signals, group, bindings);
      cs.run();
      b.hierPath = this.hierPath;
      b.stmtSpan = inst.span;
      b.srcSpan = inst.span;
      for (const p of child.ports) {
        const ps = child.signals.get(p)!;
        if (ps.dir !== 'output') continue;
        const e = inst.conns.get(p);
        if (!e) continue;
        const outNets = cs.sigNets.get(p)!;
        const w = selfWidth(e, this.scope);
        const bits = outNets.slice(0, w);
        while (bits.length < w) bits.push(b.const(0));
        this.assignCont(e, bits);
      }
    }
    // 5. memories as black-box RAM blocks
    for (const m of this.mems.values()) this.buildRam(m);
    b.hierPath = prevPath;
  }

  // ---------------------------------------------------------------- expressions

  /** Lower with Verilog context width: max(self width, target), then truncate to target. */
  lowerSized(e: Expr, target: number): NetId[] {
    const w = Math.max(selfWidth(e, this.scope), target);
    return this.lower(e, w).slice(0, target);
  }

  private ext(bits: NetId[], w: number): NetId[] {
    if (bits.length >= w) return bits.slice(0, w);
    const z = this.b.const(0);
    return [...bits, ...new Array(w - bits.length).fill(z)];
  }

  private constBits(v: bigint, w: number): NetId[] {
    const out: NetId[] = [];
    for (let i = 0; i < w; i++) out.push(this.b.const(((v >> BigInt(i)) & 1n) === 1n ? 1 : 0));
    return out;
  }

  private tryConst(e: Expr): bigint | null {
    try {
      return constEval(e, this.scope).value;
    } catch (err) {
      if (err instanceof ConstError) return null;
      throw err;
    }
  }

  private bool(e: Expr): NetId {
    const bits = this.lower(e, selfWidth(e, this.scope));
    return this.b.reduce(bits, (x, y) => this.b.or(x, y), 0);
  }

  /** Read the current value of a signal's bits (respecting blocking assignments inside always). */
  private readSignal(name: string, span: Span): NetId[] {
    const nets = this.sigNets.get(name)!;
    const env = this.env;
    if (!env) return nets;
    const cur = env.cur.get(name);
    const tb = this.targetBits.get(name);
    return nets.map((n, i) => {
      const v = cur?.[i];
      if (v !== undefined && v !== PARTIAL) return v;
      if (this.blockKind === 'comb' && tb?.has(i)) {
        const key = name + ':' + span.start.offset;
        if (!this.readBeforeWarned.has(key)) {
          this.readBeforeWarned.add(key);
          this.d.error(span, `'${name}' is read before it is assigned on every path in this combinational block (this would infer a latch or a combinational loop)`, 'latch');
        }
      }
      return n;
    });
  }

  /** Emit an operator's gates as one macro group (a drawing aid for the simplified view). */
  private op(kind: MacroKind, label: string, width: number, ins: [string, NetId[]][], run: () => NetId[], gate?: GateType): NetId[] {
    const id = this.b.beginMacro(kind, label, width, gate);
    const out = run();
    this.b.endMacro(id, [...ins.map(([name, nets]) => ({ name, dir: 'input' as const, nets })), { name: 'Y', dir: 'output' as const, nets: out }]);
    return out;
  }

  lower(e: Expr, w: number): NetId[] {
    return this.b.withSpan(e.span, () => this.lowerInner(e, w));
  }

  private lowerInner(e: Expr, w: number): NetId[] {
    const b = this.b;
    const sc = this.scope;
    switch (e.kind) {
      case 'number': {
        if ((e.num.xmask | e.num.zmask) && !this.xWarned) {
          this.xWarned = true;
          this.d.warn(e.span, 'x/z bits in a literal are treated as 0 in synthesis', 'x');
        }
        return this.ext(this.constBits(e.num.value, e.num.width), w);
      }
      case 'ident': {
        const bind = sc.lookup(e.name);
        if (!bind) return this.constBits(0n, w);
        if (bind.type === 'param') return this.ext(this.constBits(bind.value.value, bind.value.width), w);
        if (bind.type === 'const') return this.ext(this.constBits(bind.value & ((1n << 32n) - 1n), 32), w);
        if (bind.sig.memory) {
          this.d.error(e.span, `memory '${e.name}' must be indexed (e.g. ${e.name}[addr])`, 'memory');
          return this.constBits(0n, w);
        }
        if (bind.sig.type === 'integer') {
          this.d.error(e.span, `integer '${e.name}' can only be used as a for-loop index`, 'unsupported');
          return this.constBits(0n, w);
        }
        return this.ext(this.readSignal(e.name, e.span), w);
      }
      case 'unary': {
        switch (e.op) {
          case '+': return this.lower(e.arg, w);
          case '~': {
            const a = this.lower(e.arg, w);
            return w > 1 ? this.op('bitwise', '~', w, [['A', a]], () => a.map((x) => b.not(x)), 'NOT') : a.map((x) => b.not(x));
          }
          case '-': {
            const a = this.lower(e.arg, w);
            return this.op('neg', '−', w, [['A', a]], () => sub(b, this.constBits(0n, w), a, this.opts.adderStyle).diff);
          }
          case '!': return this.ext([b.not(this.bool(e.arg))], w);
        }
        const bits = this.lower(e.arg, selfWidth(e.arg, sc));
        let r: NetId;
        switch (e.op) {
          case '&': r = b.reduce(bits, (x, y) => b.and(x, y), 1); break;
          case '~&': r = b.not(b.reduce(bits, (x, y) => b.and(x, y), 1)); break;
          case '|': r = b.reduce(bits, (x, y) => b.or(x, y), 0); break;
          case '~|': r = b.not(b.reduce(bits, (x, y) => b.or(x, y), 0)); break;
          case '^': r = b.reduce(bits, (x, y) => b.xor(x, y), 0); break;
          default: r = b.not(b.reduce(bits, (x, y) => b.xor(x, y), 0)); break;
        }
        return this.ext([r], w);
      }
      case 'binary':
        return this.lowerBinary(e as Extract<Expr, { kind: 'binary' }>, w);
      case 'ternary': {
        const c = this.tryConst(e.cond);
        if (c !== null) return this.lower(c !== 0n ? e.then : e.else, w);
        const s = this.bool(e.cond);
        const t = this.lower(e.then, w);
        const f = this.lower(e.else, w);
        const mux = () => t.map((ti, i) => b.mux(f[i], ti, s));
        return w > 1 ? this.op('mux', '?:', w, [['0', f], ['1', t], ['S', [s]]], mux) : mux();
      }
      case 'index': {
        // Memory read?
        if (e.base.kind === 'ident') {
          const m = this.mems.get(e.base.name);
          if (m) return this.ext(this.memRead(m, e.index), w);
        }
        const base = this.selectBase(e.base);
        if (!base) return this.constBits(0n, w);
        const ci = this.tryConst(e.index);
        if (ci !== null) {
          const o = offsetIn(base, Number(ci));
          if (o < 0) {
            this.d.warn(e.span, `bit index ${ci} is out of range [${base.msb}:${base.lsb}]; reads as 0 (X in simulation)`, 'range');
            return this.constBits(0n, w);
          }
          return this.ext([base.bits[o]], w);
        }
        const idx = this.lower(e.index, selfWidth(e.index, sc));
        return this.ext(this.op('select', '[i]', base.bits.length, [['D', base.bits], ['I', idx]], () => [this.varSelect(base, idx)]), w);
      }
      case 'range': {
        const base = this.selectBase(e.base);
        if (!base) return this.constBits(0n, w);
        const m = this.tryConst(e.msb);
        const l = this.tryConst(e.lsb);
        if (m === null || l === null) {
          this.d.error(e.span, 'part-select bounds must be constant (use [i +: W] for a variable start)', 'const');
          return this.constBits(0n, w);
        }
        const out: NetId[] = [];
        const lo = Math.min(Number(m), Number(l));
        const hi = Math.max(Number(m), Number(l));
        // Bits LSB-first in the order of increasing significance within the select.
        const ascending = base.msb >= base.lsb;
        for (let k = 0; k <= hi - lo; k++) {
          const idx = ascending ? lo + k : hi - k;
          const o = offsetIn(base, idx);
          if (o < 0) {
            this.d.error(e.span, `part select [${m}:${l}] is outside [${base.msb}:${base.lsb}]`, 'range');
            return this.constBits(0n, w);
          }
          out.push(base.bits[o]);
        }
        return this.ext(out, w);
      }
      case 'indexedPart': {
        const base = this.selectBase(e.base);
        if (!base) return this.constBits(0n, w);
        const pw = this.tryConst(e.width);
        if (pw === null) {
          this.d.error(e.width.span, 'indexed part-select width must be constant', 'const');
          return this.constBits(0n, w);
        }
        const width = Number(pw);
        const cs = this.tryConst(e.start);
        if (cs !== null) {
          const lo = e.dir === '+' ? Number(cs) : Number(cs) - width + 1;
          const out: NetId[] = [];
          for (let k = 0; k < width; k++) {
            const o = offsetIn(base, base.msb >= base.lsb ? lo + k : lo + width - 1 - k);
            out.push(o < 0 ? b.const(0) : base.bits[o]);
          }
          return this.ext(out, w);
        }
        // Variable start: barrel-shift right then take `width` bits (ascending, lsb 0 ranges).
        let amt = this.lower(e.start, selfWidth(e.start, sc));
        if (e.dir === '-') amt = sub(b, amt, this.constBits(BigInt(width - 1), amt.length), this.opts.adderStyle).diff;
        if (base.lsb !== 0 || base.msb < base.lsb) {
          amt = sub(b, amt, this.constBits(BigInt(Math.min(base.lsb, base.msb)), amt.length), this.opts.adderStyle).diff;
        }
        return this.ext(shiftVar(b, base.bits, amt, false).slice(0, width), w);
      }
      case 'concat': {
        const out: NetId[] = [];
        for (let k = e.parts.length - 1; k >= 0; k--) {
          const p = e.parts[k];
          out.push(...this.lower(p, selfWidth(p, sc)));
        }
        return this.ext(out, w);
      }
      case 'repl': {
        const n = this.tryConst(e.count);
        if (n === null) {
          this.d.error(e.count.span, 'replication count must be constant', 'const');
          return this.constBits(0n, w);
        }
        const inner = this.lower({ kind: 'concat', parts: e.parts, span: e.span }, e.parts.reduce((s, p) => s + selfWidth(p, sc), 0));
        const out: NetId[] = [];
        for (let k = 0; k < Number(n); k++) out.push(...inner);
        return this.ext(out, w);
      }
      case 'call': {
        const v = this.tryConst(e);
        if (v === null) {
          this.d.error(e.span, `${e.name} needs constant arguments`, 'const');
          return this.constBits(0n, w);
        }
        return this.ext(this.constBits(v, 32), w);
      }
    }
  }

  private lowerBinary(e: Extract<Expr, { kind: 'binary' }>, w: number): NetId[] {
    const b = this.b;
    const sc = this.scope;
    const style = this.opts.adderStyle;
    const cv = this.tryConst(e);
    if (cv !== null && !['/', '%', '**'].includes(e.op)) {
      // Fully constant subexpression: fold (masking negative results to w bits).
      const v = cv < 0n ? cv & ((1n << BigInt(w)) - 1n) : cv;
      return this.constBits(v, w);
    }
    switch (e.op) {
      case '&':
      case '|':
      case '^':
      case '^~':
      case '~^': {
        const l = this.lower(e.left, w);
        const r = this.lower(e.right, w);
        const f = e.op === '&' ? b.and.bind(b) : e.op === '|' ? b.or.bind(b) : e.op === '^' ? b.xor.bind(b) : b.xnor.bind(b);
        const gate: GateType = e.op === '&' ? 'AND2' : e.op === '|' ? 'OR2' : e.op === '^' ? 'XOR2' : 'XNOR2';
        const run = () => l.map((x, i) => f(x, r[i]));
        return w > 1 ? this.op('bitwise', e.op, w, [['A', l], ['B', r]], run, gate) : run();
      }
      case '+':
      case '-':
      case '*': {
        const l = this.lower(e.left, w);
        const r = this.lower(e.right, w);
        if (e.op === '+') return this.op('add', '+', w, [['A', l], ['B', r]], () => add(b, l, r, b.const(0), style).sum);
        if (e.op === '-') return this.op('sub', '−', w, [['A', l], ['B', r]], () => sub(b, l, r, style).diff);
        return this.op('mul', '×', w, [['A', l], ['B', r]], () => multiply(b, l, r, style));
      }
      case '/':
      case '%': {
        const rv = this.tryConst(e.right);
        if (rv !== null && rv > 0n && (rv & (rv - 1n)) === 0n) {
          const sh = rv.toString(2).length - 1;
          const l = this.lower(e.left, w);
          if (e.op === '/') return shiftConst(b, l, sh, false);
          return l.map((x, i) => (i < sh ? x : b.const(0)));
        }
        if (cv !== null) return this.constBits(cv, w);
        this.d.error(e.span, `'${e.op}' is only supported by a constant power of two`, 'unsupported');
        return this.constBits(0n, w);
      }
      case '**':
        if (cv !== null) return this.constBits(cv, w);
        this.d.error(e.span, "'**' is only supported in constant expressions", 'unsupported');
        return this.constBits(0n, w);
      case '<<':
      case '>>':
      case '<<<':
      case '>>>': {
        const l = this.lower(e.left, w);
        const amt = this.tryConst(e.right);
        const left = e.op === '<<' || e.op === '<<<';
        if (amt !== null) return shiftConst(b, l, Number(amt), left);
        const sh = this.lower(e.right, selfWidth(e.right, sc));
        return this.op('shift', left ? '<<' : '>>', w, [['A', l], ['SH', sh]], () => shiftVar(b, l, sh, left));
      }
      case '==':
      case '!=':
      case '<':
      case '>':
      case '<=':
      case '>=': {
        const ow = Math.max(selfWidth(e.left, sc), selfWidth(e.right, sc));
        const l = this.lower(e.left, ow);
        const r = this.lower(e.right, ow);
        const res = this.op('cmp', e.op, ow, [['A', l], ['B', r]], () => {
          switch (e.op) {
            case '==': return [equal(b, l, r)];
            case '!=': return [b.not(equal(b, l, r))];
            case '<': return [lessThan(b, l, r, style)];
            case '>': return [lessThan(b, r, l, style)];
            case '<=': return [b.not(lessThan(b, r, l, style))];
            default: return [b.not(lessThan(b, l, r, style))];
          }
        });
        return this.ext(res, w);
      }
      case '&&':
        return this.ext([b.and(this.bool(e.left), this.bool(e.right))], w);
      case '||':
        return this.ext([b.or(this.bool(e.left), this.bool(e.right))], w);
      case '===':
      case '!==':
        return this.constBits(0n, w);
    }
    this.d.error(e.span, `operator '${e.op}' is not supported`, 'unsupported');
    return this.constBits(0n, w);
  }

  /** Resolve the base of a select: a signal (with its declared range) or a memory word. */
  private selectBase(e: Expr): { bits: NetId[]; msb: number; lsb: number } | null {
    if (e.kind === 'ident') {
      const bind = this.scope.lookup(e.name);
      if (!bind) return null;
      if (bind.type === 'param') return { bits: this.constBits(bind.value.value, bind.value.width), msb: bind.value.width - 1, lsb: 0 };
      if (bind.type === 'const') return { bits: this.constBits(bind.value, 32), msb: 31, lsb: 0 };
      if (bind.sig.memory) {
        this.d.error(e.span, `memory '${e.name}' must be indexed by a word address first`, 'memory');
        return null;
      }
      return { bits: this.readSignal(e.name, e.span), msb: bind.sig.msb, lsb: bind.sig.lsb };
    }
    if (e.kind === 'index' && e.base.kind === 'ident') {
      const m = this.mems.get(e.base.name);
      if (m) return { bits: this.memRead(m, e.index), msb: m.sig.msb, lsb: m.sig.lsb };
    }
    const sw = selfWidth(e, this.scope);
    return { bits: this.lower(e, sw), msb: sw - 1, lsb: 0 };
  }

  /** Variable bit select: balanced MUX2 tree on index bits (or decoder for unusual ranges). */
  private varSelect(base: { bits: NetId[]; msb: number; lsb: number }, idx: NetId[]): NetId {
    const id = this.b.beginCell('mux-tree');
    const y = this.varSelectInner(base, idx);
    this.b.endCell(id, [
      { name: 'D', dir: 'input', nets: base.bits },
      { name: 'S', dir: 'input', nets: idx },
      { name: 'Y', dir: 'output', nets: [y] },
    ]);
    return y;
  }

  private varSelectInner(base: { bits: NetId[]; msb: number; lsb: number }, idx: NetId[]): NetId {
    const b = this.b;
    if (base.msb >= base.lsb && base.lsb === 0) {
      let level = base.bits.slice();
      let k = 0;
      while (level.length > 1) {
        const s = k < idx.length ? idx[k] : b.const(0);
        const next: NetId[] = [];
        for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? b.mux(level[i], level[i + 1], s) : b.mux(level[i], b.const(0), s));
        level = next;
        k++;
      }
      // Index bits beyond the tree select out-of-range: reads 0.
      const high = idx.slice(k);
      if (high.length) {
        const any = b.reduce(high, (x, y) => b.or(x, y), 0);
        return b.and(level[0], b.not(any));
      }
      return level[0];
    }
    const terms = base.bits.map((bit, o) => {
      const declIdx = base.msb >= base.lsb ? base.lsb + o : base.lsb - o;
      return b.and(matchConst(b, idx, BigInt(declIdx)), bit);
    });
    return b.reduce(terms, (x, y) => b.or(x, y), 0);
  }

  // ---------------------------------------------------------------- memories

  private memRead(m: MemState, index: Expr): NetId[] {
    const abits = memAbits(m.sig);
    const addr = this.lowerSized(index, abits);
    const out: NetId[] = [];
    for (let i = 0; i < m.sig.width; i++) {
      const idx = m.sig.msb >= m.sig.lsb ? m.sig.lsb + i : m.sig.lsb - i;
      out.push(this.b.newNet({ sig: `${m.name}.rd${m.reads.length}`, bit: m.sig.width > 1 ? idx : null }));
    }
    m.reads.push({ addr, out });
    return out;
  }

  private buildRam(m: MemState): void {
    if (m.reads.length === 0 && m.writes.length === 0) return;
    const b = this.b;
    const abits = memAbits(m.sig);
    const ram: RamInfo = { name: m.name, width: m.sig.width, depth: m.sig.memory!.depth, lo: m.sig.memory!.lo, abits, writePorts: m.writes.length, readPorts: m.reads.length, posedge: m.writes.map((w) => w.posedge) };
    const inputs: NetId[] = [];
    for (const w of m.writes) inputs.push(w.clk, w.en, ...w.addr, ...w.data);
    for (const r of m.reads) inputs.push(...r.addr);
    b.srcSpan = m.sig.span;
    b.stmtSpan = m.writes[0]?.span ?? m.sig.span;
    const outs = b.addCell('RAM', inputs, Math.max(1, m.reads.length * m.sig.width), ram);
    m.reads.forEach((r, p) => r.out.forEach((n, i) => b.alias(n, outs[p * m.sig.width + i])));
    if (m.writes.length === 0) this.d.warn(m.sig.span, `memory '${m.sig.name}' is never written; reads return X`, 'memory');
  }

  // ---------------------------------------------------------------- continuous assignment targets

  private assignCont(lhs: Expr, bits: NetId[]): void {
    const b = this.b;
    if (lhs.kind === 'concat') {
      let pos = bits.length;
      for (const p of lhs.parts) {
        const pw = selfWidth(p, this.scope);
        this.assignCont(p, bits.slice(pos - pw, pos));
        pos -= pw;
      }
      return;
    }
    const base = lvalueBases(lhs)[0];
    if (!base || base.kind !== 'ident') return;
    const nets = this.sigNets.get(base.name);
    if (!nets) return;
    const offs = this.constOffsets(lhs);
    if (offs === 'variable') {
      this.d.error(lhs.span, 'continuous assignments need constant bit/part selects on the left-hand side', 'const');
      return;
    }
    const targets = offs ?? nets.map((_, i) => i);
    targets.forEach((o, i) => {
      if (i < bits.length) b.alias(nets[o], bits[i]);
    });
  }

  /** Offsets (LSB-first in select order) written by a constant select; null = whole signal. */
  private constOffsets(lhs: Expr): number[] | null | 'variable' {
    if (lhs.kind === 'ident') return null;
    const base = lvalueBases(lhs)[0];
    if (!base || base.kind !== 'ident') return null;
    const sig = this.em.signals.get(base.name)!;
    if (lhs.kind === 'index') {
      const i = this.tryConst(lhs.index);
      if (i === null) return 'variable';
      const o = bitOffset(sig, Number(i));
      return o < 0 ? [] : [o];
    }
    if (lhs.kind === 'range') {
      const m = this.tryConst(lhs.msb);
      const l = this.tryConst(lhs.lsb);
      if (m === null || l === null) return 'variable';
      const lo = Math.min(Number(m), Number(l));
      const hi = Math.max(Number(m), Number(l));
      const out: number[] = [];
      for (let k = 0; k <= hi - lo; k++) {
        const idx = sig.msb >= sig.lsb ? lo + k : hi - k;
        const o = bitOffset(sig, idx);
        if (o >= 0) out.push(o);
      }
      return out;
    }
    if (lhs.kind === 'indexedPart') {
      const s = this.tryConst(lhs.start);
      const pw = this.tryConst(lhs.width);
      if (s === null || pw === null) return 'variable';
      const width = Number(pw);
      const lo = lhs.dir === '+' ? Number(s) : Number(s) - width + 1;
      const out: number[] = [];
      for (let k = 0; k < width; k++) {
        const o = bitOffset(sig, sig.msb >= sig.lsb ? lo + k : lo + width - 1 - k);
        if (o >= 0) out.push(o);
      }
      return out;
    }
    return null;
  }

  // ---------------------------------------------------------------- always blocks

  private lowerAlways(a: ElabAlways): void {
    const b = this.b;
    this.blockKind = a.kind;
    this.targetBits = new Map();
    this.assignSpan = new Map();
    collectTargets(a.body, this.scope, this.d, this.targetBits, this.em);
    const one = b.const(1);
    if (a.kind === 'comb') {
      const env = new Env(one);
      this.env = env;
      this.exec(a.body, env);
      this.env = null;
      for (const [name, bitsSet] of this.targetBits) {
        if (this.mems.has(name)) {
          this.d.error(a.headSpan, `memory '${name}' can only be written in a clocked always block`, 'memory');
          continue;
        }
        const nets = this.sigNets.get(name);
        if (!nets) continue;
        const cur = env.cur.get(name) ?? [];
        const nba = env.nba.get(name) ?? [];
        const missing: number[] = [];
        for (const o of bitsSet) {
          const v = cur[o] !== undefined ? cur[o] : nba[o];
          if (v === undefined || v === PARTIAL) {
            missing.push(o);
            continue;
          }
          b.alias(nets[o], v);
        }
        if (missing.length) {
          const sig = this.em.signals.get(name)!;
          const which = missing.length === sig.width ? `'${name}'` : `'${name}' bit${missing.length > 1 ? 's' : ''} ${missing.map((o) => (sig.msb >= sig.lsb ? sig.lsb + o : sig.lsb - o)).join(', ')}`;
          this.d.error(this.assignSpan.get(name) ?? a.headSpan, `latch inferred: ${which} is not assigned on every path through this always @(*) block. Assign a default value at the top of the block or add an else/default branch.`, 'latch');
        }
      }
      this.blockKind = null;
      return;
    }

    // Sequential block.
    const clkNets = this.sigNets.get(a.clock!.signal);
    if (!clkNets) return;
    b.srcSpan = a.headSpan;
    let clk = clkNets[0];
    if (!a.clock!.posedge) clk = b.not(clk);
    this.clockNet = clk;
    this.clockPosedge = true;
    let resetEnv: Env | null = null;
    let rstActive: NetId | null = null;
    const env = new Env(one);
    if (a.asyncReset) {
      const rs = this.sigNets.get(a.asyncReset.signal)?.[0];
      if (rs === undefined) return;
      b.srcSpan = a.headSpan;
      rstActive = a.asyncReset.activeHigh ? rs : b.not(rs);
      resetEnv = new Env(one);
      this.env = resetEnv;
      this.exec(a.asyncReset.resetBody, resetEnv);
      env.pathCond = b.not(rstActive);
      this.env = env;
      if (a.asyncReset.body) this.exec(a.asyncReset.body, env);
    } else {
      this.env = env;
      this.exec(a.body, env);
    }
    this.env = null;
    for (const [name, bitsSet] of this.targetBits) {
      if (this.mems.has(name)) continue;
      const nets = this.sigNets.get(name);
      if (!nets) continue;
      const cur = env.cur.get(name) ?? [];
      const nba = env.nba.get(name) ?? [];
      const rcur = resetEnv?.cur.get(name) ?? [];
      const rnba = resetEnv?.nba.get(name) ?? [];
      const span = this.assignSpan.get(name) ?? a.span;
      for (const o of bitsSet) {
        b.srcSpan = span;
        let dIn = nba[o] ?? cur[o];
        if (dIn === undefined || dIn === PARTIAL) dIn = nets[o];
        let q: NetId;
        if (rstActive !== null) {
          const rv = rnba[o] ?? rcur[o];
          const k = rv === undefined || rv === PARTIAL ? undefined : b.konst(rv);
          if (rv === undefined) {
            this.d.warn(span, `'${name}' is not assigned in the reset branch; it holds its value during reset`, 'reset');
            q = b.dff('DFF', clk, b.mux(dIn, nets[o], rstActive));
          } else if (k === undefined) {
            this.d.error(span, `the asynchronous reset value of '${name}' must be a constant`, 'reset');
            continue;
          } else q = b.dff(k === 0 ? 'DFFR' : 'DFFS', clk, dIn, rstActive);
        } else q = b.dff('DFF', clk, dIn);
        b.alias(nets[o], q);
      }
    }
    this.clockNet = null;
    this.blockKind = null;
  }

  private exec(s: Stmt, env: Env): void {
    const b = this.b;
    switch (s.kind) {
      case 'null':
        return;
      case 'block':
        for (const x of s.stmts) this.exec(x, env);
        return;
      case 'assign': {
        b.srcSpan = s.span;
        const lw = selfWidth(s.lhs, this.scope);
        const bits = this.lowerSized(s.rhs, lw);
        b.srcSpan = s.span;
        let blocking = s.blocking;
        if (!blocking && this.blockKind === 'comb') blocking = true;
        this.assignProc(s.lhs, bits, blocking, env, s.span);
        return;
      }
      case 'if': {
        b.srcSpan = s.cond.span;
        const kc = this.tryConst(s.cond);
        if (kc !== null) {
          const branch = kc !== 0n ? s.then : s.else;
          if (branch) this.exec(branch, env);
          return;
        }
        const c = this.bool(s.cond);
        const te = env.clone();
        te.pathCond = b.and(env.pathCond, c);
        this.exec(s.then, te);
        const ee = env.clone();
        ee.pathCond = b.and(env.pathCond, b.not(c));
        if (s.else) this.exec(s.else, ee);
        b.srcSpan = s.span;
        this.mergeInto(env, c, te, ee);
        return;
      }
      case 'case':
        this.execCase(s, env);
        return;
      case 'for': {
        let v: bigint;
        try {
          v = constEval(s.init, this.scope).value;
        } catch (err) {
          if (err instanceof ConstError) this.d.error(err.span, `for-loop start must be constant: ${err.message}`, 'const');
          return;
        }
        if (s.stepVar !== s.varName) {
          this.d.error(s.span, `for-loop must step its own variable '${s.varName}'`, 'syntax');
          return;
        }
        const saved = this.consts.get(s.varName);
        let iter = 0;
        for (;;) {
          this.consts.set(s.varName, v);
          let c: bigint;
          try {
            c = constEval(s.cond, this.scope).value;
          } catch (err) {
            if (err instanceof ConstError) this.d.error(err.span, `for-loop condition must be constant: ${err.message}`, 'const');
            break;
          }
          if (c === 0n) break;
          if (++iter > 4096) {
            this.d.error(s.span, 'for-loop runs more than 4096 iterations', 'const');
            break;
          }
          this.exec(s.body, env);
          try {
            v = constEval(s.step, this.scope).value;
          } catch (err) {
            if (err instanceof ConstError) this.d.error(err.span, `for-loop step must be constant: ${err.message}`, 'const');
            break;
          }
        }
        if (saved === undefined) this.consts.delete(s.varName);
        else this.consts.set(s.varName, saved);
        return;
      }
    }
  }

  private execCase(s: Extract<Stmt, { kind: 'case' }>, env: Env): void {
    const b = this.b;
    const sc = this.scope;
    const ew = Math.max(selfWidth(s.expr, sc), ...s.items.flatMap((it) => (it.labels ?? []).map((l) => selfWidth(l, sc))));
    b.srcSpan = s.expr.span;
    const sel = this.lower(s.expr, ew);
    const dflt = s.items.find((it) => it.labels === null);
    const items = s.items.filter((it) => it.labels !== null);
    // Match line per item.
    const labelConsts: (bigint | null)[] = [];
    // All match lines of one case statement form a decoder (level-1 cell).
    b.srcSpan = s.expr.span;
    const decId = b.beginCell('decoder');
    const matches: NetId[] = items.map((it) => {
      b.srcSpan = it.span;
      const terms = it.labels!.map((l) => {
        if (l.kind === 'number' && s.caseKind !== 'case') {
          const dc = s.caseKind === 'casez' ? l.num.zmask : l.num.zmask | l.num.xmask;
          const care = ~dc & ((1n << BigInt(ew)) - 1n);
          labelConsts.push(dc ? null : l.num.value);
          return matchConst(b, sel, l.num.value, care);
        }
        const lc = this.tryConst(l);
        labelConsts.push(lc);
        if (lc !== null) return matchConst(b, sel, lc & ((1n << BigInt(ew)) - 1n));
        return equal(b, sel, this.lower(l, ew));
      });
      return b.reduce(terms, (x, y) => b.or(x, y), 0);
    });
    b.endCell(decId, [
      { name: 'S', dir: 'input', nets: sel },
      { name: 'Y', dir: 'output', nets: matches },
    ]);
    const constAll = labelConsts.every((v) => v !== null) && new Set(labelConsts.map(String)).size === labelConsts.length;
    // Execute each branch from the same starting state.
    const envs: Env[] = [];
    let notEarlier = env.pathCond;
    items.forEach((it, i) => {
      const e = env.clone();
      e.pathCond = b.and(notEarlier, matches[i]);
      notEarlier = b.and(notEarlier, b.not(matches[i]));
      this.exec(it.body, e);
      envs.push(e);
    });
    const de = env.clone();
    de.pathCond = notEarlier;
    if (dflt) this.exec(dflt.body, de);
    b.srcSpan = s.span;
    if (this.opts.caseStyle === 'decoder' && constAll && items.length > 1) {
      this.mergeDecoder(env, matches, envs, de);
      return;
    }
    // Priority chain from the last item back to the first.
    let acc = de;
    for (let i = items.length - 1; i >= 0; i--) {
      const merged = env.clone();
      this.mergeInto(merged, matches[i], envs[i], acc);
      acc = merged;
    }
    env.cur = acc.cur;
    env.nba = acc.nba;
  }

  /** Value for a bit not assigned on a path: hold (Q) in sequential blocks, PARTIAL in comb. */
  private holdValue(name: string, o: number, base: Val): Val {
    if (base !== undefined) return base;
    if (this.blockKind === 'seq') return this.sigNets.get(name)?.[o];
    return undefined;
  }

  /** env := cond ? t : f, per assigned bit. */
  private mergeInto(env: Env, cond: NetId, t: Env, f: Env): void {
    const b = this.b;
    for (const which of ['cur', 'nba'] as const) {
      const names = new Set([...t[which].keys(), ...f[which].keys()]);
      for (const name of names) {
        const base = env[which].get(name) ?? [];
        const tv = t[which].get(name) ?? [];
        const fv = f[which].get(name) ?? [];
        const n = Math.max(tv.length, fv.length, base.length);
        const out: Val[] = new Array(n);
        // The per-bit muxes for one signal form one bus mux in the simplified view.
        const sig = this.em.signals.get(name);
        const mid = b.beginMacro('mux', '?:', n);
        const pin0: NetId[] = [];
        const pin1: NetId[] = [];
        const pinY: NetId[] = [];
        for (let o = 0; o < n; o++) {
          let a = tv[o];
          let c = fv[o];
          if (a === c) {
            out[o] = a;
            continue;
          }
          // In nba maps, "unassigned" falls back to the block-start value for that map.
          if (a === undefined) a = this.holdValue(name, o, which === 'nba' ? base[o] : base[o]);
          if (c === undefined) c = this.holdValue(name, o, base[o]);
          if (a === undefined || c === undefined || a === PARTIAL || c === PARTIAL) {
            out[o] = PARTIAL;
            continue;
          }
          out[o] = b.mux(c, a, cond);
          pin0.push(c);
          pin1.push(a);
          pinY.push(out[o]!);
        }
        b.endMacro(mid, [
          { name: '0', dir: 'input', nets: pin0 },
          { name: '1', dir: 'input', nets: pin1 },
          { name: 'S', dir: 'input', nets: [cond] },
          { name: sig && sig.width > 1 ? name : 'Y', dir: 'output', nets: pinY },
        ]);
        env[which].set(name, out);
      }
    }
  }

  /** Decoder + AND-OR merge for parallel cases with distinct constant labels. */
  private mergeDecoder(env: Env, matches: NetId[], envs: Env[], dflt: Env): void {
    const b = this.b;
    const none = b.not(b.reduce(matches, (x, y) => b.or(x, y), 0));
    for (const which of ['cur', 'nba'] as const) {
      const names = new Set([...envs.flatMap((e) => [...e[which].keys()]), ...dflt[which].keys()]);
      for (const name of names) {
        const base = env[which].get(name) ?? [];
        const all = [...envs, dflt].map((e) => e[which].get(name) ?? []);
        const n = Math.max(...all.map((x) => x.length), base.length);
        const out: Val[] = new Array(n);
        for (let o = 0; o < n; o++) {
          const vals = all.map((x) => (x[o] === undefined ? this.holdValue(name, o, base[o]) : x[o]));
          if (vals.some((v) => v === undefined || v === PARTIAL)) {
            out[o] = PARTIAL;
            continue;
          }
          if (vals.every((v) => v === vals[0])) {
            out[o] = vals[0];
            continue;
          }
          const terms = matches.map((m, i) => b.and(m, vals[i]!));
          terms.push(b.and(none, vals[vals.length - 1]!));
          out[o] = b.reduce(terms, (x, y) => b.or(x, y), 0);
        }
        env[which].set(name, out);
      }
    }
  }

  private assignProc(lhs: Expr, bits: NetId[], blocking: boolean, env: Env, span: Span): void {
    const b = this.b;
    if (lhs.kind === 'concat') {
      let pos = bits.length;
      for (const p of lhs.parts) {
        const pw = selfWidth(p, this.scope);
        this.assignProc(p, bits.slice(pos - pw, pos), blocking, env, span);
        pos -= pw;
      }
      return;
    }
    const base = lvalueBases(lhs)[0];
    if (!base || base.kind !== 'ident') return;
    const name = base.name;
    this.assignSpan.set(name, span);
    // Memory write
    const m = this.mems.get(name);
    if (m) {
      if (lhs.kind !== 'index' || lhs.base.kind !== 'ident') {
        this.d.error(lhs.span, `write a whole memory word: ${name}[addr] <= data`, 'memory');
        return;
      }
      if (this.blockKind !== 'seq' || this.clockNet === null) {
        this.d.error(lhs.span, `memory '${name}' can only be written in a clocked always block`, 'memory');
        return;
      }
      if (m.writes.length >= 1) {
        this.d.error(lhs.span, `memory '${name}' has more than one write statement; v1 supports one write port per memory`, 'memory');
        return;
      }
      const addr = this.lowerSized(lhs.index, memAbits(m.sig));
      m.writes.push({ addr, data: bits.slice(0, m.sig.width), en: env.pathCond, clk: this.clockNet, posedge: this.clockPosedge, span });
      return;
    }
    const nets = this.sigNets.get(name);
    if (!nets) return;
    const map = blocking ? env.cur : env.nba;
    const other = blocking ? env.nba : env.cur;
    if (this.blockKind === 'seq' && other.has(name) && (other.get(name) ?? []).some((v) => v !== undefined)) {
      this.d.error(span, `'${name}' is assigned with both blocking (=) and nonblocking (<=) assignments`, 'mixed');
    }
    const cur = map.get(name) ?? new Array(nets.length).fill(undefined);
    map.set(name, cur);
    const offs = this.constOffsets(lhs);
    if (offs === 'variable') {
      // Variable bit/part select: decode the index and mux each candidate bit.
      const sig = this.em.signals.get(name)!;
      const oldVal = (o: number): Val => {
        const v = cur[o] ?? (blocking ? undefined : env.cur.get(name)?.[o]);
        if (v !== undefined) return v;
        return this.blockKind === 'seq' ? nets[o] : undefined;
      };
      if (lhs.kind === 'index') {
        const idx = this.lower(lhs.index, selfWidth(lhs.index, this.scope));
        for (let o = 0; o < nets.length; o++) {
          const declIdx = sig.msb >= sig.lsb ? sig.lsb + o : sig.lsb - o;
          const sel = matchConst(b, idx, BigInt(declIdx));
          const old = oldVal(o);
          cur[o] = old === undefined || old === PARTIAL ? PARTIAL : b.mux(old, bits[0], sel);
        }
      } else if (lhs.kind === 'indexedPart') {
        const width = Number(this.tryConst(lhs.width) ?? 1n);
        const start = this.lower(lhs.start, selfWidth(lhs.start, this.scope));
        const lowIdx = Math.min(sig.msb, sig.lsb);
        const highIdx = Math.max(sig.msb, sig.lsb);
        const newVals: Val[] = nets.map((_, o) => oldVal(o));
        for (let st = lowIdx; st <= highIdx; st++) {
          const lo = lhs.dir === '+' ? st : st - width + 1;
          if (lo < lowIdx || lo + width - 1 > highIdx) continue;
          const sel = matchConst(b, start, BigInt(st));
          for (let k = 0; k < width; k++) {
            const o = bitOffset(sig, lo + k);
            const old = newVals[o];
            newVals[o] = old === undefined || old === PARTIAL ? PARTIAL : b.mux(old, bits[k], sel);
          }
        }
        newVals.forEach((v, o) => (cur[o] = v));
      } else {
        this.d.error(lhs.span, 'part-select bounds on the left-hand side must be constant (use [i +: W])', 'const');
      }
      return;
    }
    const targets = offs ?? nets.map((_, i) => i);
    targets.forEach((o, i) => {
      if (i < bits.length) cur[o] = bits[i];
    });
  }
}

function offsetIn(base: { msb: number; lsb: number }, idx: number): number {
  if (base.msb >= base.lsb) return idx < base.lsb || idx > base.msb ? -1 : idx - base.lsb;
  return idx > base.lsb || idx < base.msb ? -1 : base.lsb - idx;
}

export function memAbits(sig: Signal): number {
  const hi = sig.memory!.hi;
  let a = 1;
  while (2 ** a <= hi) a++;
  return a;
}

/** Collect the bits each always block writes (all bits for variable selects). */
function collectTargets(s: Stmt, scope: Scope, d: Diagnostics, out: Map<string, Set<number>>, em: ElabModule): void {
  const visit = (x: Stmt, consts: Map<string, bigint>) => {
    switch (x.kind) {
      case 'block': x.stmts.forEach((y) => visit(y, consts)); break;
      case 'if': visit(x.then, consts); if (x.else) visit(x.else, consts); break;
      case 'case': x.items.forEach((it: CaseItem) => visit(it.body, consts)); break;
      case 'for': visit(x.body, consts); break;
      case 'assign': {
        const quiet = new Diagnostics();
        for (const t of lvalueTargets(x.lhs, scope, quiet)) {
          const set = out.get(t.sig.name) ?? new Set<number>();
          out.set(t.sig.name, set);
          const n = t.sig.memory ? 1 : t.sig.width;
          (t.offsets ?? [...Array(n).keys()]).forEach((o) => set.add(o));
        }
        break;
      }
    }
  };
  visit(s, new Map());
  void d;
  void em;
}

/** Report combinational loops (cycles not broken by a flip-flop). */
function checkCombLoops(nl: Netlist, d: Diagnostics): void {
  const n = nl.cells.length;
  const state = new Uint8Array(n); // 0 new, 1 on stack, 2 done
  const isComb = (c: number) => !isSequential(nl.cells[c].type);
  // Fan-out edges through combinational inputs only.
  const succ = (c: number): number[] => {
    const cell = nl.cells[c];
    const out: number[] = [];
    for (const o of cell.outputs ?? [cell.output]) {
      for (const s of nl.nets[o].sinks) {
        const sc = nl.cells[s];
        if (!isComb(s)) continue;
        if (sc.type === 'RAM') {
          // Only read-address inputs are combinational paths through a RAM.
          const r = sc.ram!;
          const readStart = r.writePorts * (2 + r.abits + r.width);
          if (!sc.inputs.slice(readStart).includes(o)) continue;
        }
        out.push(s);
      }
    }
    return out;
  };
  for (let start = 0; start < n; start++) {
    if (state[start] || !isComb(start)) continue;
    const stack: { c: number; i: number; succ: number[] }[] = [{ c: start, i: 0, succ: succ(start) }];
    state[start] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.i < top.succ.length) {
        const nx = top.succ[top.i++];
        if (state[nx] === 1) {
          const loop = stack.slice(stack.findIndex((f) => f.c === nx)).map((f) => nl.cells[f.c]);
          const names = [...new Set(loop.map((c) => nl.nets[c.output].name))].slice(0, 6).join(' -> ');
          const span = loop.find((c) => c.srcSpan)?.srcSpan;
          d.error(span ?? { file: '', start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } }, `combinational loop through ${names}; feedback must pass through a flip-flop in v1`, 'loop');
          return;
        }
        if (state[nx] === 0) {
          state[nx] = 1;
          stack.push({ c: nx, i: 0, succ: succ(nx) });
        }
      } else {
        state[top.c] = 2;
        stack.pop();
      }
    }
  }
}
