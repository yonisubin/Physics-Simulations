import { Diagnostics } from '../common/diagnostics';
import { Span, formatSpan } from '../common/span';
import { AlwaysBlock, Connection, Expr, Module, ModuleItem, ParamDecl, SourceUnit, Stmt, VarDecl } from '../frontend/ast';
import { forEachIdent, forEachStmtExpr, lvalueBases, mapItemIdents } from './astutil';
import { ConstError, Scope, constEval, constInt, mapScope, selfWidth } from './consteval';
import { ElabAlways, ElabDesign, ElabInstance, ElabModule, ParamValue, ResetInfo, Signal, bitOffset } from './types';

export interface ElabOptions {
  /** Name of the top module; default is the one no other module instantiates. */
  top?: string;
}

const numExpr = (v: bigint, span: Span, width = 32): Expr => ({
  kind: 'number',
  num: { size: width, width, value: v, xmask: 0n, zmask: 0n, base: 'd' },
  span,
});

/** Pick the top module: the requested one, or the one nobody instantiates. */
export function findTopCandidates(unit: SourceUnit): string[] {
  const used = new Set<string>();
  const visit = (items: ModuleItem[]) => {
    for (const it of items) {
      if (it.kind === 'instance') used.add(it.moduleName);
      else if (it.kind === 'genfor') visit(it.items);
      else if (it.kind === 'genif') {
        visit(it.then);
        visit(it.else);
      }
    }
  };
  unit.modules.forEach((m) => visit(m.items));
  return unit.modules.filter((m) => !used.has(m.name)).map((m) => m.name);
}

export function elaborate(unit: SourceUnit, diags: Diagnostics, opts: ElabOptions = {}): ElabDesign | null {
  const table = new Map<string, Module>();
  for (const m of unit.modules) {
    if (table.has(m.name)) diags.error(m.nameSpan, `module '${m.name}' is defined twice (first at ${formatSpan(table.get(m.name)!.nameSpan)})`, 'module');
    else table.set(m.name, m);
  }
  if (table.size === 0) {
    if (!diags.hasErrors) diags.error({ file: 'input.v', start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } }, 'no module found', 'module');
    return null;
  }
  let topName = opts.top;
  if (topName && !table.has(topName)) {
    diags.error(unit.modules[0].nameSpan, `top module '${topName}' not found`, 'module');
    return null;
  }
  if (!topName) {
    const cands = findTopCandidates(unit);
    if (cands.length === 0) {
      diags.error(unit.modules[0].nameSpan, 'every module is instantiated by another; the hierarchy is recursive', 'module');
      return null;
    }
    topName = cands[cands.length - 1];
    if (cands.length > 1) diags.info(table.get(topName)!.nameSpan, `several modules are never instantiated (${cands.join(', ')}); using '${topName}' as top`, 'module');
  }
  const e = new Elaborator(table, diags);
  const top = e.elabModule(table.get(topName)!, new Map(), []);
  if (!top) return null;
  return { top, modules: e.done };
}

class Elaborator {
  readonly done = new Map<string, ElabModule>();
  constructor(private table: Map<string, Module>, private diags: Diagnostics) {}

  elabModule(mod: Module, overrides: Map<string, { value: ParamValue; span: Span }>, stack: string[]): ElabModule | null {
    const d = this.diags;
    if (stack.includes(mod.name)) {
      d.error(mod.nameSpan, `recursive instantiation of module '${mod.name}' (${[...stack, mod.name].join(' -> ')})`, 'module');
      return null;
    }

    // --- 2. parameters ---
    const params = new Map<string, ParamValue>();
    const paramDecls: ParamDecl[] = [...mod.headerParams, ...mod.items.filter((i): i is ParamDecl => i.kind === 'param')];
    const overridable = paramDecls.filter((p) => !p.local).map((p) => p.name);
    for (const [k, v] of overrides) {
      if (!overridable.includes(k)) d.error(v.span, `module '${mod.name}' has no overridable parameter '${k}'`, 'param');
    }
    for (const p of paramDecls) {
      if (params.has(p.name)) {
        d.error(p.span, `parameter '${p.name}' declared twice`, 'param');
        continue;
      }
      const scope = mapScope(params);
      let width: number | null = null;
      if (p.range) {
        const m = constInt(p.range.msb, scope, d, 'range bound');
        const l = constInt(p.range.lsb, scope, d, 'range bound');
        if (m !== null && l !== null) width = Math.abs(m - l) + 1;
      }
      const ov = !p.local ? overrides.get(p.name) : undefined;
      let val: ParamValue;
      if (ov) val = ov.value;
      else {
        try {
          val = constEval(p.value, scope);
        } catch (err) {
          if (!(err instanceof ConstError)) throw err;
          d.error(err.span, `parameter '${p.name}': ${err.message}`, 'param');
          val = { value: 0n, width: 32 };
        }
      }
      if (width !== null) val = { value: val.value & ((1n << BigInt(width)) - 1n), width };
      params.set(p.name, val);
    }
    const key = mod.name + (params.size ? '#(' + [...params].map(([k, v]) => `${k}=${v.value}`).join(',') + ')' : '');
    const cached = this.done.get(key);
    if (cached) return cached;

    // --- generate expansion ---
    const items = this.flatten(mod.items, params, '', new Map());

    // --- declarations ---
    const signals = new Map<string, Signal>();
    const pscope = mapScope(params);
    const extraAssigns: { lhs: Expr; rhs: Expr; span: Span }[] = [];
    for (const it of items) {
      if (it.kind !== 'decl' || it.type === 'genvar') continue;
      let msb = 0;
      let lsb = 0;
      if (it.type === 'integer') {
        msb = 31;
      } else if (it.range) {
        msb = constInt(it.range.msb, pscope, d, 'range bound') ?? 0;
        lsb = constInt(it.range.lsb, pscope, d, 'range bound') ?? 0;
      }
      for (const n of it.names) {
        if (params.has(n.name)) {
          d.error(n.span, `'${n.name}' is already declared as a parameter`, 'decl');
          continue;
        }
        const prev = signals.get(n.name);
        if (prev) {
          // Non-ANSI style: `output y;` followed by `reg y;` (or the reverse) merges.
          const mergeable = (!!prev.dir !== !!it.dir) && !mod.ansi;
          if (!mergeable) {
            d.error(n.span, `'${n.name}' is already declared at ${formatSpan(prev.span)}`, 'decl');
            continue;
          }
          if (it.range || prev.width > 1) {
            const w = Math.abs(msb - lsb) + 1;
            if (it.range && (prev.msb !== msb || prev.lsb !== lsb) && prev.width > 1) d.error(n.span, `'${n.name}' redeclared with a different range ([${prev.msb}:${prev.lsb}] vs [${msb}:${lsb}])`, 'decl');
            else if (it.range) Object.assign(prev, { msb, lsb, width: w });
          }
          if (it.dir) prev.dir = it.dir;
          if (it.type === 'reg') prev.type = 'reg';
          if (it.dir === 'input' && prev.type === 'reg') d.error(n.span, `input '${n.name}' cannot be a reg`, 'decl');
          continue;
        }
        const sig: Signal = { name: n.name, msb, lsb, width: Math.abs(msb - lsb) + 1, type: it.type as Signal['type'], dir: it.dir, span: n.span };
        if (it.dir === 'input' && it.type === 'reg') d.error(n.span, `input '${n.name}' cannot be a reg`, 'decl');
        if (n.array) {
          const lo = constInt(n.array.msb, pscope, d, 'memory bound');
          const hi = constInt(n.array.lsb, pscope, d, 'memory bound');
          if (lo !== null && hi !== null) sig.memory = { lo: Math.min(lo, hi), hi: Math.max(lo, hi), depth: Math.abs(hi - lo) + 1 };
        }
        if (n.init) extraAssigns.push({ lhs: { kind: 'ident', name: n.name, span: n.span }, rhs: n.init, span: n.span });
        signals.set(n.name, sig);
      }
    }
    // Ports
    const ports: string[] = [];
    for (const p of mod.ports) {
      const s = signals.get(p.name);
      if (!s) d.error(p.span, `port '${p.name}' has no input/output declaration`, 'decl');
      else if (!s.dir) d.error(p.span, `port '${p.name}' is declared but has no direction (input/output)`, 'decl');
      else if (ports.includes(p.name)) d.error(p.span, `port '${p.name}' listed twice`, 'decl');
      else ports.push(p.name);
    }
    for (const s of signals.values()) {
      if (s.dir && !mod.ports.some((p) => p.name === s.name)) d.error(s.span, `'${s.name}' is declared ${s.dir} but is not in the module's port list`, 'decl');
    }

    const em: ElabModule = { name: mod.name, key, params, signals, ports, assigns: [], always: [], instances: [], span: mod.span };
    const scope = mapScope(params, signals);

    // --- items ---
    for (const it of items) {
      if (it.kind === 'assign') em.assigns.push({ lhs: it.lhs, rhs: it.rhs, span: it.span });
      else if (it.kind === 'always') {
        const a = this.classifyAlways(it);
        if (a) em.always.push(a);
      }
    }
    em.assigns.push(...extraAssigns);

    // --- 4. name resolution ---
    const checkExpr = (e: Expr, locals: Set<string>) => {
      checkConcatSizes(e, d);
      forEachIdent(e, (name, x) => {
        if (locals.has(name)) return;
        if (!scope.lookup(name)) d.error(x.span, `undeclared identifier '${name}' (implicit wires are not allowed)`, 'resolve');
      });
    };
    for (const a of em.assigns) {
      checkExpr(a.lhs, new Set());
      checkExpr(a.rhs, new Set());
    }
    for (const a of em.always) {
      const walk = (s: Stmt, locals: Set<string>) => {
        if (s.kind === 'for') {
          const sig = signals.get(s.varName);
          if (!sig || sig.type !== 'integer') {
            if (!sig) d.error(s.span, `loop variable '${s.varName}' must be declared as integer or genvar`, 'resolve');
          }
          const inner = new Set(locals).add(s.varName);
          checkExpr(s.init, locals);
          checkExpr(s.cond, inner);
          checkExpr(s.step, inner);
          walk(s.body, inner);
          return;
        }
        if (s.kind === 'block') return s.stmts.forEach((x) => walk(x, locals));
        if (s.kind === 'if') {
          checkExpr(s.cond, locals);
          walk(s.then, locals);
          if (s.else) walk(s.else, locals);
          return;
        }
        if (s.kind === 'case') {
          checkExpr(s.expr, locals);
          for (const ci of s.items) {
            ci.labels?.forEach((l) => checkExpr(l, locals));
            walk(ci.body, locals);
          }
          return;
        }
        if (s.kind === 'assign') {
          checkExpr(s.lhs, locals);
          checkExpr(s.rhs, locals);
        }
      };
      walk(a.body, new Set());
      if (a.clock && !signals.has(a.clock.signal)) d.error(a.headSpan, `undeclared clock '${a.clock.signal}'`, 'resolve');
      if (a.asyncReset && !signals.has(a.asyncReset.signal)) d.error(a.headSpan, `undeclared reset '${a.asyncReset.signal}'`, 'resolve');
    }

    // --- instances ---
    for (const it of items) {
      if (it.kind !== 'instance') continue;
      const sub = this.table.get(it.moduleName);
      if (!sub) {
        const known = [...this.table.keys()].join(', ');
        d.error(it.span, `unknown module '${it.moduleName}'${known ? ` (defined modules: ${known})` : ''}`, 'module');
        continue;
      }
      const ov = new Map<string, { value: ParamValue; span: Span }>();
      const subOverridable = [...sub.headerParams, ...sub.items.filter((i): i is ParamDecl => i.kind === 'param')].filter((p) => !p.local).map((p) => p.name);
      it.params.forEach((c: Connection, idx) => {
        const pname = c.port ?? subOverridable[idx];
        if (!pname) {
          d.error(c.span, `too many parameter overrides for module '${sub.name}'`, 'param');
          return;
        }
        if (!c.expr) return;
        try {
          ov.set(pname, { value: constEval(c.expr, scope), span: c.span });
        } catch (err) {
          if (!(err instanceof ConstError)) throw err;
          d.error(err.span, `parameter override must be constant: ${err.message}`, 'param');
        }
      });
      const child = this.elabModule(sub, ov, [...stack, mod.name]);
      if (!child) continue;
      const conns = new Map<string, Expr | null>();
      const named = it.conns.some((c) => c.port !== null);
      if (named && it.conns.some((c) => c.port === null)) d.error(it.span, 'cannot mix named and positional port connections', 'instance');
      it.conns.forEach((c, idx) => {
        const pname = c.port ?? child.ports[idx];
        if (!pname) {
          d.error(c.span, `too many port connections for module '${child.name}' (it has ${child.ports.length})`, 'instance');
          return;
        }
        if (!child.ports.includes(pname)) {
          d.error(c.span, `module '${child.name}' has no port '${pname}' (ports: ${child.ports.join(', ')})`, 'instance');
          return;
        }
        if (conns.has(pname)) d.error(c.span, `port '${pname}' connected twice`, 'instance');
        conns.set(pname, c.expr);
        if (c.expr) checkExpr(c.expr, new Set());
      });
      for (const p of child.ports) {
        const ps = child.signals.get(p)!;
        if (!conns.has(p) || conns.get(p) === null) {
          if (ps.dir === 'input') d.warn(it.span, `input port '${p}' of instance '${it.instName}' is unconnected; tied to 0`, 'instance');
        } else if (ps.dir === 'output') {
          const e = conns.get(p)!;
          if (!isLvalueExpr(e)) d.error(e.span, `output port '${p}' must connect to a wire, bit/part select or concatenation`, 'instance');
        }
      }
      if (em.instances.some((x) => x.instName === it.instName) || signals.has(it.instName)) d.error(it.span, `instance name '${it.instName}' is already used`, 'instance');
      const inst: ElabInstance = { instName: it.instName, module: child, conns, span: it.span, source: it };
      em.instances.push(inst);
    }

    if (!d.hasErrors) this.checkDrivers(em, scope);
    if (!d.hasErrors) this.checkWidths(em, scope);
    this.done.set(key, em);
    return em;
  }

  /** Expand generate loops/ifs into a flat item list with genvars substituted and inner names prefixed. */
  private flatten(items: ModuleItem[], params: Map<string, ParamValue>, prefix: string, consts: Map<string, bigint>): ModuleItem[] {
    const out: ModuleItem[] = [];
    let genblk = 0;
    for (const it of items) {
      if (it.kind === 'param') continue;
      if (it.kind === 'genfor') {
        genblk++;
        const scope = mapScope(params, undefined, consts);
        let v: bigint;
        try {
          v = constEval(it.init, scope).value;
        } catch (err) {
          if (err instanceof ConstError) this.diags.error(err.span, `generate loop start: ${err.message}`, 'generate');
          continue;
        }
        const label = it.label ?? `genblk${genblk}`;
        let iter = 0;
        for (;;) {
          const c2 = new Map(consts).set(it.varName, v);
          const s2 = mapScope(params, undefined, c2);
          let cond: bigint;
          try {
            cond = constEval(it.cond, s2).value;
          } catch (err) {
            if (err instanceof ConstError) this.diags.error(err.span, `generate loop condition: ${err.message}`, 'generate');
            break;
          }
          if (cond === 0n) break;
          if (++iter > 4096) {
            this.diags.error(it.span, 'generate loop runs more than 4096 iterations', 'generate');
            break;
          }
          const p = `${prefix}${label}[${v}].`;
          out.push(...this.flatten(this.prefixScope(it.items, p, it.varName, v), params, p, c2));
          try {
            v = constEval(it.step, s2).value;
          } catch (err) {
            if (err instanceof ConstError) this.diags.error(err.span, `generate loop step: ${err.message}`, 'generate');
            break;
          }
        }
        continue;
      }
      if (it.kind === 'genif') {
        genblk++;
        let c: bigint;
        try {
          c = constEval(it.cond, mapScope(params, undefined, consts)).value;
        } catch (err) {
          if (err instanceof ConstError) this.diags.error(err.span, `generate if: ${err.message}`, 'generate');
          continue;
        }
        const chosen = c !== 0n ? it.then : it.else;
        if (it.label) {
          const p = `${prefix}${it.label}.`;
          out.push(...this.flatten(this.prefixScope(chosen, p, null, 0n), params, p, consts));
        } else out.push(...this.flatten(chosen, params, prefix, consts));
        continue;
      }
      if (consts.size > 0) {
        out.push(mapItemIdents(it, (n, e) => (consts.has(n) ? numExpr(consts.get(n)!, e.span) : undefined)));
      } else out.push(it);
    }
    return out;
  }

  /** Rename names declared inside a generate scope and substitute the genvar. */
  private prefixScope(items: ModuleItem[], prefix: string, genvar: string | null, value: bigint): ModuleItem[] {
    const local = new Set<string>();
    const collect = (xs: ModuleItem[]) => {
      for (const x of xs) {
        if (x.kind === 'decl') x.names.forEach((n) => local.add(n.name));
      }
    };
    collect(items);
    return items.map((x) => {
      let y = mapItemIdents(x, (n, e) => {
        if (genvar !== null && n === genvar) return numExpr(value, e.span);
        if (local.has(n)) return { kind: 'ident', name: prefix + n, span: e.span };
        return undefined;
      });
      if (y.kind === 'decl') y = { ...y, names: y.names.map((n) => ({ ...n, name: prefix + n.name })) };
      if (y.kind === 'instance') y = { ...y, instName: prefix + y.instName };
      if (y.kind === 'always' && y.sens.kind === 'edges') {
        y = { ...y, sens: { kind: 'edges', edges: y.sens.edges.map((ed) => (local.has(ed.signal) ? { ...ed, signal: prefix + ed.signal } : ed)) } };
      }
      return y;
    });
  }

  private classifyAlways(a: AlwaysBlock): ElabAlways | null {
    const d = this.diags;
    if (a.sens.kind !== 'edges') return { kind: 'comb', body: a.body, span: a.span, headSpan: a.headSpan };
    const edges = a.sens.edges;
    if (edges.length === 1) {
      return { kind: 'seq', body: a.body, span: a.span, headSpan: a.headSpan, clock: { signal: edges[0].signal, posedge: edges[0].edge === 'posedge' } };
    }
    if (edges.length > 2) {
      d.error(a.headSpan, 'only one clock and one asynchronous reset are supported in a sensitivity list', 'always');
      return null;
    }
    // Two edges: find the reset from the top-level if.
    let body = a.body;
    while (body.kind === 'block' && body.stmts.length === 1) body = body.stmts[0];
    if (body.kind !== 'if') {
      d.error(a.headSpan, 'an asynchronous reset block must start with `if (rst) ... else ...`', 'always');
      return null;
    }
    const rc = resetCondition(body.cond);
    const resetEdge = rc ? edges.find((e) => e.signal === rc.signal) : undefined;
    if (!rc || !resetEdge) {
      d.error(body.cond.span, `the first if condition must test the reset signal (one of ${edges.map((e) => e.signal).join(', ')})`, 'always');
      return null;
    }
    const clockEdge = edges.find((e) => e !== resetEdge)!;
    if ((resetEdge.edge === 'posedge') !== rc.activeHigh) {
      d.error(body.cond.span, `reset polarity mismatch: ${resetEdge.edge} ${rc.signal} requires the condition to test ${resetEdge.edge === 'posedge' ? `'${rc.signal}'` : `'!${rc.signal}'`}`, 'always');
      return null;
    }
    const reset: ResetInfo = { signal: rc.signal, activeHigh: rc.activeHigh, resetBody: body.then, body: body.else };
    return { kind: 'seq', body: a.body, span: a.span, headSpan: a.headSpan, clock: { signal: clockEdge.signal, posedge: clockEdge.edge === 'posedge' }, asyncReset: reset };
  }

  /** 5. Every bit has exactly one driver; outputs are fully driven. */
  private checkDrivers(em: ElabModule, scope: Scope): void {
    const d = this.diags;
    const drivers = new Map<string, (string | undefined)[]>();
    const driverSpan = new Map<string, Span>();
    for (const s of em.signals.values()) drivers.set(s.name, new Array(s.memory ? 1 : s.width).fill(s.dir === 'input' ? 'input port' : undefined));

    const drive = (target: Expr, who: string, span: Span, kind: 'assign' | 'always' | 'instance') => {
      for (const t of lvalueTargets(target, scope, d)) {
        const sig = t.sig;
        if (sig.dir === 'input') {
          d.error(span, `cannot drive input port '${sig.name}'`, 'driver');
          continue;
        }
        if (kind === 'always' && sig.type === 'wire') d.error(target.span, `'${sig.name}' is a wire; declare it as reg to assign it in an always block`, 'driver');
        if (kind !== 'always' && sig.type !== 'wire') d.error(target.span, `'${sig.name}' is a ${sig.type}; only wires can be driven by ${kind === 'assign' ? 'a continuous assignment' : 'an instance output'}`, 'driver');
        const arr = drivers.get(sig.name)!;
        const bits = sig.memory ? [0] : t.offsets ?? arr.map((_, i) => i);
        for (const b of bits) {
          const prev = arr[b];
          if (prev !== undefined && prev !== who) {
            const bitName = sig.width > 1 && !sig.memory ? `${sig.name}[${sig.lsb <= sig.msb ? sig.lsb + b : sig.lsb - b}]` : sig.name;
            const ps = driverSpan.get(sig.name + ':' + b);
            d.error(span, `multiple drivers for '${bitName}': already driven by ${prev}${ps ? ` at line ${ps.start.line}` : ''}`, 'driver');
            break;
          }
          arr[b] = who;
          driverSpan.set(sig.name + ':' + b, span);
        }
      }
    };
    em.assigns.forEach((a, i) => drive(a.lhs, `continuous assignment #${i + 1}`, a.span, 'assign'));
    em.always.forEach((a, i) => {
      forEachStmtExpr(a.body, (e, role) => {
        if (role === 'lhs') drive(e, `always block #${i + 1}`, a.span, 'always');
      });
    });
    for (const inst of em.instances) {
      for (const [p, e] of inst.conns) {
        if (!e) continue;
        const ps = inst.module.signals.get(p)!;
        if (ps.dir === 'output') drive(e, `instance '${inst.instName}'`, inst.span, 'instance');
      }
    }
    // Read set (to warn about undriven wires that are used).
    const read = new Set<string>();
    const markRead = (e: Expr) => forEachIdent(e, (n) => read.add(n));
    em.assigns.forEach((a) => {
      markRead(a.rhs);
      lvalueIndexExprs(a.lhs).forEach(markRead);
    });
    em.always.forEach((a) => {
      forEachStmtExpr(a.body, (e, role) => (role === 'rhs' ? markRead(e) : lvalueIndexExprs(e).forEach(markRead)));
      if (a.clock) read.add(a.clock.signal);
      if (a.asyncReset) read.add(a.asyncReset.signal);
    });
    em.instances.forEach((inst) => {
      for (const [p, e] of inst.conns) if (e && inst.module.signals.get(p)!.dir === 'input') markRead(e);
    });
    for (const s of em.signals.values()) {
      if (s.type === 'integer') continue;
      const arr = drivers.get(s.name)!;
      const undriven = arr.map((v, i) => (v === undefined ? i : -1)).filter((i) => i >= 0);
      if (undriven.length === 0) continue;
      const what = undriven.length === arr.length ? `'${s.name}'` : `bit${undriven.length > 1 ? 's' : ''} ${undriven.map((o) => (s.lsb <= s.msb ? s.lsb + o : s.lsb - o)).join(', ')} of '${s.name}'`;
      if (s.dir === 'output') d.error(s.span, `output ${what} is never driven`, 'driver');
      else if (read.has(s.name)) d.warn(s.span, `${what} is read but never driven (it will be X)`, 'driver');
    }
  }

  /** 3. Width checks: warn on truncation, note implicit extension. */
  private checkWidths(em: ElabModule, scope: Scope): void {
    const check = (lhs: Expr, rhs: Expr, span: Span) => {
      const lw = selfWidth(lhs, scope);
      const rw = effectiveWidth(rhs, scope);
      if (rw > lw) this.diags.warn(span, `right-hand side is ${rw} bits but the target is ${lw} bits; the upper ${rw - lw} bit${rw - lw > 1 ? 's are' : ' is'} truncated`, 'width');
      else if (rw < lw && rhs.kind !== 'number') this.diags.info(span, `right-hand side is ${rw} bits, zero-extended to the ${lw}-bit target`, 'width');
    };
    em.assigns.forEach((a) => check(a.lhs, a.rhs, a.span));
    em.always.forEach((a) =>
      walkAssigns(a.body, (s) => {
        if (!containsLoopVar(s.lhs, em) && !containsLoopVar(s.rhs, em)) check(s.lhs, s.rhs, s.span);
      }),
    );
    for (const inst of em.instances) {
      for (const [p, e] of inst.conns) {
        if (!e) continue;
        const pw = inst.module.signals.get(p)!.width;
        const ew = selfWidth(e, scope);
        if (pw !== ew) this.diags.warn(e.span, `port '${p}' of '${inst.instName}' is ${pw} bits but the connection is ${ew} bits`, 'width');
      }
    }
  }
}

/** Verilog forbids unsized constants inside concatenations: {3, a} has no defined width. */
function checkConcatSizes(e: Expr, d: Diagnostics): void {
  const visit = (x: Expr): void => {
    switch (x.kind) {
      case 'concat':
      case 'repl':
        for (const p of x.parts) {
          if (p.kind === 'number' && p.num.size === null) d.error(p.span, `unsized constant '${p.num.value}' is not allowed in a concatenation; give it a width such as 4'd${p.num.value}`, 'width');
          visit(p);
        }
        if (x.kind === 'repl') visit(x.count);
        return;
      case 'unary': return visit(x.arg);
      case 'binary': visit(x.left); return visit(x.right);
      case 'ternary': visit(x.cond); visit(x.then); return visit(x.else);
      case 'index': visit(x.base); return visit(x.index);
      case 'range': return visit(x.base);
      case 'indexedPart': visit(x.base); return visit(x.start);
      default: return;
    }
  };
  visit(e);
}

function walkAssigns(s: Stmt, f: (s: Extract<Stmt, { kind: 'assign' }>) => void): void {
  if (s.kind === 'assign') f(s);
  else if (s.kind === 'block') s.stmts.forEach((x) => walkAssigns(x, f));
  else if (s.kind === 'if') {
    walkAssigns(s.then, f);
    if (s.else) walkAssigns(s.else, f);
  } else if (s.kind === 'case') s.items.forEach((i) => walkAssigns(i.body, f));
  else if (s.kind === 'for') walkAssigns(s.body, f);
}

function containsLoopVar(e: Expr, em: ElabModule): boolean {
  let found = false;
  forEachIdent(e, (n) => {
    if (em.signals.get(n)?.type === 'integer') found = true;
  });
  return found;
}

/** Width for warnings: like selfWidth, but unsized literals count only the bits they need. */
function effectiveWidth(e: Expr, scope: Scope): number {
  const shrink = (x: Expr): Expr =>
    (function rec(y: Expr): Expr {
      if (y.kind === 'number' && y.num.size === null) {
        const w = Math.max(1, y.num.value.toString(2).length);
        return { ...y, num: { ...y.num, width: w } };
      }
      switch (y.kind) {
        case 'unary': return { ...y, arg: rec(y.arg) };
        case 'binary': return { ...y, left: rec(y.left), right: rec(y.right) };
        case 'ternary': return { ...y, then: rec(y.then), else: rec(y.else) };
        default: return y;
      }
    })(x);
  return selfWidth(shrink(e), scope);
}

function isLvalueExpr(e: Expr): boolean {
  if (e.kind === 'ident') return true;
  if (e.kind === 'index' || e.kind === 'range' || e.kind === 'indexedPart') return isLvalueExpr(e.base);
  if (e.kind === 'concat') return e.parts.every(isLvalueExpr);
  return false;
}

/** Index expressions inside an lvalue (these are reads). */
function lvalueIndexExprs(e: Expr): Expr[] {
  switch (e.kind) {
    case 'index': return [e.index, ...lvalueIndexExprs(e.base)];
    case 'range': return lvalueIndexExprs(e.base);
    case 'indexedPart': return [e.start, ...lvalueIndexExprs(e.base)];
    case 'concat': return e.parts.flatMap(lvalueIndexExprs);
    default: return [];
  }
}

/** Resolve the signal bits written by an lvalue. offsets=null means "all bits" (variable index). */
export function lvalueTargets(e: Expr, scope: Scope, d: Diagnostics): { sig: Signal; offsets: number[] | null }[] {
  const out: { sig: Signal; offsets: number[] | null }[] = [];
  for (const b of lvalueBases(e)) {
    if (b.kind !== 'ident') continue;
    const bind = scope.lookup(b.name);
    if (!bind) continue;
    if (bind.type !== 'signal') {
      d.error(b.span, `cannot assign to parameter '${b.name}'`, 'driver');
      continue;
    }
    out.push({ sig: bind.sig, offsets: null });
  }
  // Refine offsets for simple single-target selects.
  if (out.length === 1 && e.kind !== 'concat') {
    const sig = out[0].sig;
    if (sig.memory) return out;
    try {
      if (e.kind === 'ident') out[0].offsets = null;
      else if (e.kind === 'index' && e.base.kind === 'ident') {
        const i = Number(constEval(e.index, scope).value);
        const o = bitOffset(sig, i);
        if (o < 0) d.error(e.span, `bit ${i} is outside '${sig.name}[${sig.msb}:${sig.lsb}]'`, 'range');
        else out[0].offsets = [o];
      } else if (e.kind === 'range' && e.base.kind === 'ident') {
        const m = Number(constEval(e.msb, scope).value);
        const l = Number(constEval(e.lsb, scope).value);
        const offs: number[] = [];
        for (let k = Math.min(m, l); k <= Math.max(m, l); k++) {
          const o = bitOffset(sig, k);
          if (o < 0) {
            d.error(e.span, `part select [${m}:${l}] is outside '${sig.name}[${sig.msb}:${sig.lsb}]'`, 'range');
            break;
          }
          offs.push(o);
        }
        out[0].offsets = offs;
      } else if (e.kind === 'indexedPart' && e.base.kind === 'ident') {
        const s = Number(constEval(e.start, scope).value);
        const w = Number(constEval(e.width, scope).value);
        const lo = e.dir === '+' ? s : s - w + 1;
        const offs: number[] = [];
        for (let k = lo; k < lo + w; k++) {
          const o = bitOffset(sig, k);
          if (o >= 0) offs.push(o);
        }
        out[0].offsets = offs;
      }
    } catch (err) {
      if (!(err instanceof ConstError)) throw err;
      // Variable index: the whole vector counts as driven.
    }
  } else if (e.kind === 'concat') {
    return e.parts.flatMap((p) => lvalueTargets(p, scope, d));
  }
  return out;
}

/** Recognise a reset test: rst, !rst_n, ~rst_n, rst == 1, rst_n == 0, rst != 0 ... */
function resetCondition(e: Expr): { signal: string; activeHigh: boolean } | null {
  if (e.kind === 'ident') return { signal: e.name, activeHigh: true };
  if (e.kind === 'unary' && (e.op === '!' || e.op === '~') && e.arg.kind === 'ident') return { signal: e.arg.name, activeHigh: false };
  if (e.kind === 'binary' && (e.op === '==' || e.op === '!=')) {
    const [id, num] = e.left.kind === 'ident' ? [e.left, e.right] : [e.right, e.left];
    if (id.kind === 'ident' && num.kind === 'number') {
      const one = num.num.value !== 0n;
      return { signal: id.name, activeHigh: e.op === '==' ? one : !one };
    }
  }
  return null;
}

export type { VarDecl };
