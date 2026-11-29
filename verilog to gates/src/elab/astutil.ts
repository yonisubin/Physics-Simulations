import { Expr, ModuleItem, Stmt } from '../frontend/ast';

/** Rebuild an expression bottom-up, letting `f` replace identifiers. */
export function mapIdents(e: Expr, f: (name: string, e: Expr) => Expr | undefined): Expr {
  const m = (x: Expr) => mapIdents(x, f);
  switch (e.kind) {
    case 'ident':
      return f(e.name, e) ?? e;
    case 'number':
      return e;
    case 'unary':
      return { ...e, arg: m(e.arg) };
    case 'binary':
      return { ...e, left: m(e.left), right: m(e.right) };
    case 'ternary':
      return { ...e, cond: m(e.cond), then: m(e.then), else: m(e.else) };
    case 'index':
      return { ...e, base: m(e.base), index: m(e.index) };
    case 'range':
      return { ...e, base: m(e.base), msb: m(e.msb), lsb: m(e.lsb) };
    case 'indexedPart':
      return { ...e, base: m(e.base), start: m(e.start), width: m(e.width) };
    case 'concat':
      return { ...e, parts: e.parts.map(m) };
    case 'repl':
      return { ...e, count: m(e.count), parts: e.parts.map(m) };
    case 'call':
      return { ...e, args: e.args.map(m) };
  }
}

export function mapStmtIdents(s: Stmt, f: (name: string, e: Expr) => Expr | undefined, renameVar: (n: string) => string = (n) => n): Stmt {
  const me = (x: Expr) => mapIdents(x, f);
  const ms = (x: Stmt) => mapStmtIdents(x, f, renameVar);
  switch (s.kind) {
    case 'block':
      return { ...s, stmts: s.stmts.map(ms) };
    case 'if':
      return { ...s, cond: me(s.cond), then: ms(s.then), else: s.else ? ms(s.else) : null };
    case 'case':
      return { ...s, expr: me(s.expr), items: s.items.map((it) => ({ ...it, labels: it.labels ? it.labels.map(me) : null, body: ms(it.body) })) };
    case 'assign':
      return { ...s, lhs: me(s.lhs), rhs: me(s.rhs) };
    case 'for':
      return { ...s, varName: renameVar(s.varName), stepVar: renameVar(s.stepVar), init: me(s.init), cond: me(s.cond), step: me(s.step), body: ms(s.body) };
    case 'null':
      return s;
  }
}

export function mapItemIdents(it: ModuleItem, f: (name: string, e: Expr) => Expr | undefined): ModuleItem {
  const me = (x: Expr) => mapIdents(x, f);
  switch (it.kind) {
    case 'decl':
      return { ...it, names: it.names.map((n) => ({ ...n, init: n.init ? me(n.init) : undefined })) };
    case 'param':
      return { ...it, value: me(it.value) };
    case 'assign':
      return { ...it, lhs: me(it.lhs), rhs: me(it.rhs) };
    case 'always': {
      const sens = it.sens.kind === 'list' ? { kind: 'list' as const, signals: it.sens.signals.map(me) } : it.sens;
      return { ...it, sens, body: mapStmtIdents(it.body, f) };
    }
    case 'instance':
      return { ...it, params: it.params.map((c) => ({ ...c, expr: c.expr ? me(c.expr) : null })), conns: it.conns.map((c) => ({ ...c, expr: c.expr ? me(c.expr) : null })) };
    case 'genfor':
      return { ...it, init: me(it.init), cond: me(it.cond), step: me(it.step), items: it.items.map((x) => mapItemIdents(x, f)) };
    case 'genif':
      return { ...it, cond: me(it.cond), then: it.then.map((x) => mapItemIdents(x, f)), else: it.else.map((x) => mapItemIdents(x, f)) };
  }
}

/** Visit every expression in a statement tree. */
export function forEachStmtExpr(s: Stmt, f: (e: Expr, role: 'lhs' | 'rhs') => void): void {
  switch (s.kind) {
    case 'block':
      s.stmts.forEach((x) => forEachStmtExpr(x, f));
      break;
    case 'if':
      f(s.cond, 'rhs');
      forEachStmtExpr(s.then, f);
      if (s.else) forEachStmtExpr(s.else, f);
      break;
    case 'case':
      f(s.expr, 'rhs');
      for (const it of s.items) {
        it.labels?.forEach((l) => f(l, 'rhs'));
        forEachStmtExpr(it.body, f);
      }
      break;
    case 'assign':
      f(s.lhs, 'lhs');
      f(s.rhs, 'rhs');
      break;
    case 'for':
      f(s.init, 'rhs');
      f(s.cond, 'rhs');
      f(s.step, 'rhs');
      forEachStmtExpr(s.body, f);
      break;
    case 'null':
      break;
  }
}

/** Visit every identifier occurrence in an expression. */
export function forEachIdent(e: Expr, f: (name: string, e: Expr) => void): void {
  mapIdents(e, (n, x) => {
    f(n, x);
    return undefined;
  });
}

/** Collect the base identifier names targeted by an lvalue expression. */
export function lvalueBases(e: Expr): Expr[] {
  switch (e.kind) {
    case 'ident':
      return [e];
    case 'index':
    case 'range':
    case 'indexedPart':
      return lvalueBases(e.base);
    case 'concat':
      return e.parts.flatMap(lvalueBases);
    default:
      return [];
  }
}
