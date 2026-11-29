import { Diagnostics } from '../common/diagnostics';
import { Span, joinSpans } from '../common/span';
import {
  AlwaysBlock, CaseItem, Connection, DeclName, Expr, GenFor, GenIf, Instance, Module, ModuleItem,
  ParamDecl, PortRef, Range, Sensitivity, SourceUnit, Stmt, VarDecl,
} from './ast';
import { LexContext, Token, lex, newLexContext } from './lexer';

class SyntaxError_ extends Error {}

/** Binary operator precedence (higher binds tighter), Verilog-2005 table. */
const BINARY_PREC: Record<string, number> = {
  '**': 12,
  '*': 11, '/': 11, '%': 11,
  '+': 10, '-': 10,
  '<<': 9, '>>': 9, '<<<': 9, '>>>': 9,
  '<': 8, '<=': 8, '>': 8, '>=': 8,
  '==': 7, '!=': 7, '===': 7, '!==': 7,
  '&': 6,
  '^': 5, '^~': 5, '~^': 5,
  '|': 4,
  '&&': 3,
  '||': 2,
};
const UNARY_OPS = new Set(['+', '-', '!', '~', '&', '~&', '|', '~|', '^', '~^', '^~']);

/** Constructs recognised so they can be rejected with a precise message instead of a syntax error. */
const OUT_OF_SCOPE_ITEMS: Record<string, string> = {
  initial: '`initial` blocks are testbench constructs and are out of scope',
  function: '`function` is not supported in v1; use a module or continuous assignments',
  task: '`task` is a testbench construct and is out of scope',
  inout: '`inout` and tri-state logic are not supported',
  tri: 'tri-state nets are not supported',
  supply0: 'supply nets are not supported; use 1\'b0',
  supply1: 'supply nets are not supported; use 1\'b1',
  real: '`real` is not synthesizable',
  time: '`time` is not synthesizable',
  specify: '`specify` blocks are not supported',
  defparam: '`defparam` is not supported; use #(...) parameter overrides',
  always_comb: 'SystemVerilog `always_comb` is not supported; use `always @(*)`',
  always_ff: 'SystemVerilog `always_ff` is not supported; use `always @(posedge clk)`',
  logic: 'SystemVerilog `logic` is not supported; use `wire` or `reg`',
  event: 'events are not supported',
  primitive: 'user-defined primitives are not supported',
};

export interface ParseResult {
  unit: SourceUnit;
  tokens: Token[];
}

/** Parse Verilog source into an AST. Errors are reported to `diags`; parsing recovers and continues. */
export function parse(src: string, diags: Diagnostics, opts: { file?: string; files?: Record<string, string>; defines?: Record<string, string>; ctx?: LexContext } = {}): ParseResult {
  const ctx = opts.ctx ?? newLexContext(diags, opts.files ?? {}, opts.defines ?? {});
  const tokens = lex(src, opts.file ?? 'input.v', ctx);
  const p = new Parser(tokens, diags);
  return { unit: p.parseUnit(), tokens };
}

class Parser {
  private i = 0;
  constructor(private toks: Token[], private diags: Diagnostics) {
    const last = toks[toks.length - 1];
    const end = last ? last.span : { file: '', start: { line: 1, col: 1, offset: 0 }, end: { line: 1, col: 1, offset: 0 } };
    this.toks.push({ kind: 'eof', text: '<end of file>', span: { file: end.file, start: end.end, end: end.end } });
  }

  // ---------- token helpers ----------
  private get t(): Token {
    return this.toks[this.i];
  }
  private atEof(): boolean {
    return this.toks[this.i].kind === 'eof';
  }
  private peek(k = 1): Token {
    return this.toks[Math.min(this.i + k, this.toks.length - 1)];
  }
  private next(): Token {
    const t = this.toks[this.i];
    if (this.i < this.toks.length - 1) this.i++;
    return t;
  }
  private is(text: string): boolean {
    const t = this.t;
    return (t.kind === 'op' || t.kind === 'keyword') && t.text === text;
  }
  private accept(text: string): Token | null {
    if (this.is(text)) return this.next();
    return null;
  }
  private expect(text: string, what?: string): Token {
    if (this.is(text)) return this.next();
    this.fail(this.t.span, `expected '${text}'${what ? ' ' + what : ''} but found '${this.t.text}'`);
  }
  private expectIdent(what = 'identifier'): Token {
    if (this.t.kind === 'ident') return this.next();
    if (this.t.kind === 'keyword') this.fail(this.t.span, `expected ${what} but found keyword '${this.t.text}'`);
    this.fail(this.t.span, `expected ${what} but found '${this.t.text}'`);
  }
  private fail(span: Span, msg: string, code = 'syntax'): never {
    this.diags.error(span, msg, code);
    throw new SyntaxError_(msg);
  }
  private prevSpan(): Span {
    return this.toks[Math.max(0, this.i - 1)].span;
  }
  private spanFrom(start: Span): Span {
    return joinSpans(start, this.prevSpan());
  }

  /** Skip to just past the next ';' or to a statement/item boundary keyword. */
  private recover(stopAt: string[] = []): void {
    let depth = 0;
    while (!this.atEof()) {
      const t = this.t;
      if (t.kind === 'keyword' && (t.text === 'endmodule' || stopAt.includes(t.text))) return;
      if (t.kind === 'keyword' && t.text === 'begin') depth++;
      if (t.kind === 'keyword' && t.text === 'end') {
        if (depth === 0) {
          if (stopAt.includes('end')) return;
          this.next();
          return;
        }
        depth--;
      }
      if (t.kind === 'op' && t.text === ';' && depth === 0) {
        this.next();
        return;
      }
      this.next();
    }
  }

  // ---------- top level ----------
  parseUnit(): SourceUnit {
    const modules: Module[] = [];
    while (!this.atEof()) {
      if (this.is('module')) {
        try {
          modules.push(this.parseModule());
        } catch (e) {
          if (!(e instanceof SyntaxError_)) throw e;
          while (!this.atEof() && !this.is('endmodule')) this.next();
          this.accept('endmodule');
        }
      } else {
        const t = this.next();
        const reason = t.kind === 'keyword' && OUT_OF_SCOPE_ITEMS[t.text];
        this.diags.error(t.span, reason || `expected 'module' but found '${t.text}'`, reason ? 'unsupported' : 'syntax');
        while (!this.atEof() && !this.is('module')) this.next();
      }
    }
    return { modules };
  }

  private parseModule(): Module {
    const start = this.expect('module').span;
    const nameTok = this.expectIdent('module name');
    const headerParams: ParamDecl[] = [];
    const ports: PortRef[] = [];
    const items: ModuleItem[] = [];
    let ansi = false;
    if (this.accept('#')) {
      this.expect('(');
      if (!this.is(')')) {
        do {
          this.accept('parameter');
          this.accept('localparam');
          if (this.is('signed')) this.fail(this.t.span, 'signed parameters are not supported in v1', 'unsupported');
          if (this.is('integer')) this.next();
          const range = this.is('[') ? this.parseRange() : undefined;
          const n = this.expectIdent('parameter name');
          this.expect('=');
          const value = this.parseExpr();
          headerParams.push({ kind: 'param', local: false, range, name: n.text, value, span: this.spanFrom(n.span) });
        } while (this.accept(','));
      }
      this.expect(')');
    }
    if (this.accept('(')) {
      if (this.is('input') || this.is('output') || this.is('inout')) {
        ansi = true;
        let cur: VarDecl | null = null;
        do {
          if (this.is('input') || this.is('output') || this.is('inout')) {
            const d = this.parseDeclHead(true);
            cur = { ...d, names: [] };
            items.push(cur);
          }
          const n = this.expectIdent('port name');
          if (!cur) this.fail(n.span, 'port direction expected');
          cur.names.push({ name: n.text, span: n.span });
          cur.span = this.spanFrom(cur.span);
          ports.push({ name: n.text, span: n.span });
        } while (this.accept(','));
      } else if (!this.is(')')) {
        do {
          const n = this.expectIdent('port name');
          if (this.is('[')) this.fail(this.t.span, 'port expressions in the port list are not supported');
          ports.push({ name: n.text, span: n.span });
        } while (this.accept(','));
      }
      this.expect(')');
    }
    this.expect(';', 'after module header');
    while (!this.is('endmodule') && !this.atEof()) {
      try {
        this.parseModuleItem(items);
      } catch (e) {
        if (!(e instanceof SyntaxError_)) throw e;
        this.recover(['always', 'assign', 'input', 'output', 'wire', 'reg', 'parameter', 'localparam', 'end']);
        if (this.is('end')) this.next();
      }
    }
    if (this.atEof()) this.diags.error(this.t.span, `missing 'endmodule' for module '${nameTok.text}'`, 'syntax');
    else this.next();
    return { name: nameTok.text, ports, headerParams, items, span: this.spanFrom(start), nameSpan: nameTok.span, ansi };
  }

  /** Parses `input|output [wire|reg] [range]` or `wire|reg [range]`. */
  private parseDeclHead(port: boolean): VarDecl {
    const start = this.t.span;
    let dir: VarDecl['dir'];
    let type: VarDecl['type'] = 'wire';
    if (this.is('inout')) this.fail(this.t.span, OUT_OF_SCOPE_ITEMS.inout, 'unsupported');
    if (this.is('input') || this.is('output')) dir = this.next().text as VarDecl['dir'];
    if (this.is('wire')) this.next();
    else if (this.is('reg')) {
      this.next();
      type = 'reg';
    } else if (this.is('integer')) {
      this.next();
      type = 'integer';
    } else if (this.is('genvar')) {
      this.next();
      type = 'genvar';
    } else if (this.is('logic')) this.fail(this.t.span, OUT_OF_SCOPE_ITEMS.logic, 'unsupported');
    if (this.is('signed')) this.fail(this.t.span, '`signed` is not supported in v1 (planned for v2); all values are unsigned', 'unsupported');
    if (this.is('unsigned')) this.next();
    const range = this.is('[') ? this.parseRange() : undefined;
    void port;
    return { kind: 'decl', dir, type, range, names: [], span: start };
  }

  private parseRange(): Range {
    const s = this.expect('[').span;
    const msb = this.parseExpr();
    this.expect(':', 'in range');
    const lsb = this.parseExpr();
    this.expect(']');
    return { msb, lsb, span: this.spanFrom(s) };
  }

  private parseModuleItem(items: ModuleItem[]): void {
    const t = this.t;
    if (t.kind === 'keyword') {
      if (OUT_OF_SCOPE_ITEMS[t.text]) this.fail(t.span, OUT_OF_SCOPE_ITEMS[t.text], 'unsupported');
      switch (t.text) {
        case 'input':
        case 'output':
        case 'wire':
        case 'reg':
        case 'integer':
        case 'genvar': {
          const d = this.parseDeclHead(false);
          do {
            const n = this.expectIdent('name');
            const dn: DeclName = { name: n.text, span: n.span };
            if (this.is('[')) {
              if (d.type !== 'reg') this.fail(this.t.span, 'only `reg` arrays (memories) are supported');
              dn.array = this.parseRange();
            }
            if (this.accept('=')) {
              if (d.type === 'reg' || d.type === 'integer') this.fail(this.prevSpan(), 'register initial values are not synthesizable in v1; use a reset instead', 'unsupported');
              dn.init = this.parseExpr();
            }
            d.names.push(dn);
          } while (this.accept(','));
          this.expect(';');
          d.span = this.spanFrom(d.span);
          items.push(d);
          return;
        }
        case 'parameter':
        case 'localparam': {
          const local = this.next().text === 'localparam';
          if (this.is('signed')) this.fail(this.t.span, 'signed parameters are not supported in v1', 'unsupported');
          if (this.is('integer')) this.next();
          const range = this.is('[') ? this.parseRange() : undefined;
          do {
            const n = this.expectIdent('parameter name');
            this.expect('=');
            const value = this.parseExpr();
            items.push({ kind: 'param', local, range, name: n.text, value, span: this.spanFrom(n.span) });
          } while (this.accept(','));
          this.expect(';');
          return;
        }
        case 'assign': {
          const s = this.next().span;
          if (this.is('#')) this.fail(this.t.span, 'delays (#) are testbench constructs and are out of scope', 'unsupported');
          do {
            const lhs = this.parseLValue();
            this.expect('=');
            const rhs = this.parseExpr();
            items.push({ kind: 'assign', lhs, rhs, span: joinSpans(s, rhs.span) });
          } while (this.accept(','));
          this.expect(';');
          return;
        }
        case 'always':
          items.push(this.parseAlways());
          return;
        case 'generate': {
          this.next();
          while (!this.is('endgenerate') && !this.atEof()) this.parseGenItem(items);
          this.expect('endgenerate');
          return;
        }
        case 'for':
        case 'if':
        case 'begin':
          this.parseGenItem(items);
          return;
      }
      this.fail(t.span, `unexpected keyword '${t.text}' in module body`);
    }
    if (t.kind === 'ident' && (this.peek().kind === 'ident' || (this.peek().kind === 'op' && this.peek().text === '#'))) {
      items.push(this.parseInstance());
      return;
    }
    if (t.kind === 'sysident') this.fail(t.span, `system task ${t.text} is a testbench construct and is out of scope`, 'unsupported');
    this.fail(t.span, `unexpected '${t.text}' in module body`);
  }

  private parseGenItem(items: ModuleItem[]): void {
    if (this.is('for')) {
      const s = this.next().span;
      this.expect('(');
      const v = this.expectIdent('genvar');
      this.expect('=');
      const init = this.parseExpr();
      this.expect(';');
      const cond = this.parseExpr();
      this.expect(';');
      const v2 = this.expectIdent('genvar');
      if (v2.text !== v.text) this.fail(v2.span, `generate loop must step its own variable '${v.text}'`);
      this.expect('=');
      const step = this.parseExpr();
      this.expect(')');
      const body: ModuleItem[] = [];
      let label: string | undefined;
      if (this.accept('begin')) {
        if (this.accept(':')) label = this.expectIdent('block label').text;
        while (!this.is('end') && !this.atEof()) this.parseModuleItem(body);
        this.expect('end');
      } else this.parseModuleItem(body);
      const g: GenFor = { kind: 'genfor', varName: v.text, init, cond, step, label, items: body, span: this.spanFrom(s) };
      items.push(g);
      return;
    }
    if (this.is('if')) {
      const s = this.next().span;
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const thenItems: ModuleItem[] = [];
      const elseItems: ModuleItem[] = [];
      let label: string | undefined;
      const block = (into: ModuleItem[]) => {
        if (this.accept('begin')) {
          if (this.accept(':')) label = this.expectIdent('block label').text;
          while (!this.is('end') && !this.atEof()) this.parseModuleItem(into);
          this.expect('end');
        } else this.parseModuleItem(into);
      };
      block(thenItems);
      if (this.accept('else')) block(elseItems);
      const g: GenIf = { kind: 'genif', cond, then: thenItems, else: elseItems, label, span: this.spanFrom(s) };
      items.push(g);
      return;
    }
    if (this.accept('begin')) {
      if (this.accept(':')) this.expectIdent('block label');
      while (!this.is('end') && !this.atEof()) this.parseModuleItem(items);
      this.expect('end');
      return;
    }
    this.parseModuleItem(items);
  }

  private parseInstance(): Instance {
    const modTok = this.next();
    const params: Connection[] = [];
    if (this.accept('#')) {
      this.expect('(');
      if (!this.is(')')) params.push(...this.parseConnections());
      this.expect(')');
    }
    const inst = this.expectIdent('instance name');
    if (this.is('[')) this.fail(this.t.span, 'instance arrays are not supported; use a generate loop', 'unsupported');
    this.expect('(');
    const conns = this.is(')') ? [] : this.parseConnections();
    this.expect(')');
    if (this.is(',')) this.fail(this.t.span, 'declare one instance per statement');
    this.expect(';');
    return { kind: 'instance', moduleName: modTok.text, params, instName: inst.text, conns, span: this.spanFrom(modTok.span) };
  }

  private parseConnections(): Connection[] {
    const out: Connection[] = [];
    do {
      const s = this.t.span;
      if (this.accept('.')) {
        const p = this.expectIdent('port name');
        this.expect('(');
        const expr = this.is(')') ? null : this.parseExpr();
        this.expect(')');
        out.push({ port: p.text, expr, span: this.spanFrom(s) });
      } else {
        out.push({ port: null, expr: this.parseExpr(), span: this.spanFrom(s) });
      }
    } while (this.accept(','));
    return out;
  }

  private parseAlways(): AlwaysBlock {
    const s = this.expect('always').span;
    let sens: Sensitivity;
    if (!this.is('@')) this.fail(this.t.span, '`always` without a sensitivity list is not synthesizable; use `always @(*)` or `always @(posedge clk)`', 'unsupported');
    this.next();
    if (this.accept('*')) sens = { kind: 'star' };
    else {
      this.expect('(');
      if (this.accept('*')) sens = { kind: 'star' };
      else if (this.is('posedge') || this.is('negedge')) {
        const edges: { edge: 'posedge' | 'negedge'; signal: string; span: Span }[] = [];
        do {
          if (!(this.is('posedge') || this.is('negedge'))) this.fail(this.t.span, 'cannot mix edge and level events in one sensitivity list');
          const e = this.next();
          const sig = this.expectIdent('clock or reset signal');
          edges.push({ edge: e.text as 'posedge' | 'negedge', signal: sig.text, span: joinSpans(e.span, sig.span) });
        } while (this.accept('or') || this.accept(','));
        sens = { kind: 'edges', edges };
      } else {
        const signals: Expr[] = [];
        do signals.push(this.parseExpr());
        while (this.accept('or') || this.accept(','));
        sens = { kind: 'list', signals };
      }
      this.expect(')');
    }
    const headSpan = this.spanFrom(s);
    const body = this.parseStmt();
    return { kind: 'always', sens, body, span: this.spanFrom(s), headSpan };
  }

  // ---------- statements ----------
  private parseStmt(): Stmt {
    const t = this.t;
    const s = t.span;
    if (t.kind === 'op' && t.text === '#') this.fail(t.span, 'delays (#) are testbench constructs and are out of scope', 'unsupported');
    if (t.kind === 'op' && t.text === '@') this.fail(t.span, 'event controls inside a block are not synthesizable', 'unsupported');
    if (t.kind === 'sysident') this.fail(t.span, `system task ${t.text} is a testbench construct and is out of scope`, 'unsupported');
    if (t.kind === 'op' && t.text === ';') {
      this.next();
      return { kind: 'null', span: s };
    }
    if (t.kind === 'keyword') {
      switch (t.text) {
        case 'begin': {
          this.next();
          let label: string | undefined;
          if (this.accept(':')) label = this.expectIdent('block label').text;
          const stmts: Stmt[] = [];
          while (!this.is('end') && !this.atEof() && !this.is('endmodule')) {
            try {
              stmts.push(this.parseStmt());
            } catch (e) {
              if (!(e instanceof SyntaxError_)) throw e;
              this.recover(['end']);
            }
          }
          this.expect('end');
          return { kind: 'block', stmts, label, span: this.spanFrom(s) };
        }
        case 'if': {
          this.next();
          this.expect('(');
          const cond = this.parseExpr();
          this.expect(')');
          const then = this.parseStmt();
          const els = this.accept('else') ? this.parseStmt() : null;
          return { kind: 'if', cond, then, else: els, span: this.spanFrom(s) };
        }
        case 'case':
        case 'casez':
        case 'casex': {
          const caseKind = this.next().text as 'case' | 'casez' | 'casex';
          this.expect('(');
          const expr = this.parseExpr();
          this.expect(')');
          const items: CaseItem[] = [];
          while (!this.is('endcase') && !this.atEof()) {
            const is = this.t.span;
            if (this.accept('default')) {
              this.accept(':');
              items.push({ labels: null, body: this.parseStmt(), span: this.spanFrom(is) });
              continue;
            }
            const labels: Expr[] = [];
            do labels.push(this.parseExpr());
            while (this.accept(','));
            this.expect(':', 'after case label');
            items.push({ labels, body: this.parseStmt(), span: this.spanFrom(is) });
          }
          this.expect('endcase');
          return { kind: 'case', caseKind, expr, items, span: this.spanFrom(s) };
        }
        case 'for': {
          this.next();
          this.expect('(');
          const v = this.expectIdent('loop variable');
          this.expect('=');
          const init = this.parseExpr();
          this.expect(';');
          const cond = this.parseExpr();
          this.expect(';');
          const v2 = this.expectIdent('loop variable');
          this.expect('=');
          const step = this.parseExpr();
          this.expect(')');
          const body = this.parseStmt();
          return { kind: 'for', varName: v.text, init, cond, stepVar: v2.text, step, body, span: this.spanFrom(s) };
        }
        case 'while':
        case 'repeat':
        case 'forever':
          this.fail(t.span, `\`${t.text}\` loops are not synthesizable in v1; use a for loop with constant bounds`, 'unsupported');
          break;
        case 'fork':
        case 'wait':
        case 'disable':
          this.fail(t.span, `\`${t.text}\` is a testbench construct and is out of scope`, 'unsupported');
      }
    }
    const lhs = this.parseLValue();
    let blocking: boolean;
    if (this.accept('=')) blocking = true;
    else if (this.accept('<=')) blocking = false;
    else this.fail(this.t.span, `expected '=' or '<=' but found '${this.t.text}'`);
    if (this.is('#')) this.fail(this.t.span, 'delays (#) are testbench constructs and are out of scope', 'unsupported');
    const rhs = this.parseExpr();
    this.expect(';');
    return { kind: 'assign', blocking, lhs, rhs, span: this.spanFrom(s) };
  }

  private parseLValue(): Expr {
    const s = this.t.span;
    if (this.accept('{')) {
      const parts: Expr[] = [];
      do parts.push(this.parseLValue());
      while (this.accept(','));
      this.expect('}');
      return { kind: 'concat', parts, span: this.spanFrom(s) };
    }
    const id = this.expectIdent('assignment target');
    return this.parseSelects({ kind: 'ident', name: id.text, span: id.span });
  }

  // ---------- expressions ----------
  parseExpr(): Expr {
    const cond = this.parseBinary(1);
    if (this.accept('?')) {
      const a = this.parseExpr();
      this.expect(':', 'in conditional expression');
      const b = this.parseExpr();
      return { kind: 'ternary', cond, then: a, else: b, span: joinSpans(cond.span, b.span) };
    }
    return cond;
  }

  /** Precedence climbing for binary operators. */
  private parseBinary(minPrec: number): Expr {
    let left = this.parseUnary();
    for (;;) {
      const t = this.t;
      if (t.kind !== 'op') break;
      const prec = BINARY_PREC[t.text];
      if (prec === undefined || prec < minPrec) break;
      this.next();
      if (t.text === '>>>' || t.text === '<<<') this.diags.error(t.span, `arithmetic shift '${t.text}' is only meaningful for signed values, which are planned for v2`, 'unsupported');
      if (t.text === '===' || t.text === '!==') this.diags.error(t.span, `case equality '${t.text}' is not synthesizable; use '${t.text.slice(0, 2)}'`, 'unsupported');
      // ** is right-associative; everything else left-associative.
      const right = this.parseBinary(t.text === '**' ? prec : prec + 1);
      left = { kind: 'binary', op: t.text, left, right, span: joinSpans(left.span, right.span) };
    }
    return left;
  }

  private parseUnary(): Expr {
    const t = this.t;
    if (t.kind === 'op' && UNARY_OPS.has(t.text)) {
      this.next();
      const arg = this.parseUnary();
      return { kind: 'unary', op: t.text, arg, span: joinSpans(t.span, arg.span) };
    }
    return this.parsePrimary();
  }

  private parsePrimary(): Expr {
    const t = this.t;
    if (t.kind === 'number') {
      this.next();
      return { kind: 'number', num: t.num!, span: t.span };
    }
    if (t.kind === 'ident') {
      this.next();
      return this.parseSelects({ kind: 'ident', name: t.text, span: t.span });
    }
    if (t.kind === 'sysident') {
      this.next();
      if (t.text === '$signed' || t.text === '$unsigned') {
        if (t.text === '$signed') this.diags.error(t.span, '$signed is not supported in v1 (signed arithmetic is planned for v2)', 'unsupported');
      } else if (t.text !== '$clog2') {
        this.fail(t.span, `system function ${t.text} is not supported (only $clog2 in constant expressions)`, 'unsupported');
      }
      const args: Expr[] = [];
      this.expect('(');
      if (!this.is(')')) {
        do args.push(this.parseExpr());
        while (this.accept(','));
      }
      this.expect(')');
      if (t.text === '$unsigned' || t.text === '$signed') return args[0];
      return { kind: 'call', name: t.text, args, span: this.spanFrom(t.span) };
    }
    if (this.accept('(')) {
      const e = this.parseExpr();
      this.expect(')');
      return e;
    }
    if (this.is('{')) {
      const s = this.next().span;
      const first = this.parseExpr();
      if (this.is('{')) {
        // replication {n{a, b}}
        this.next();
        const parts: Expr[] = [];
        do parts.push(this.parseExpr());
        while (this.accept(','));
        this.expect('}');
        this.expect('}');
        return { kind: 'repl', count: first, parts, span: this.spanFrom(s) };
      }
      const parts = [first];
      while (this.accept(',')) parts.push(this.parseExpr());
      this.expect('}');
      return { kind: 'concat', parts, span: this.spanFrom(s) };
    }
    if (t.kind === 'string') this.fail(t.span, 'string literals are not supported', 'unsupported');
    this.fail(t.span, `expected an expression but found '${t.text}'`);
  }

  private parseSelects(base: Expr): Expr {
    let e = base;
    while (this.is('[')) {
      this.next();
      const a = this.parseExpr();
      if (this.accept(':')) {
        const b = this.parseExpr();
        this.expect(']');
        e = { kind: 'range', base: e, msb: a, lsb: b, span: this.spanFrom(base.span) };
      } else if (this.is('+:') || this.is('-:')) {
        const dir = this.next().text[0] as '+' | '-';
        const w = this.parseExpr();
        this.expect(']');
        e = { kind: 'indexedPart', base: e, start: a, width: w, dir, span: this.spanFrom(base.span) };
      } else {
        this.expect(']');
        e = { kind: 'index', base: e, index: a, span: this.spanFrom(base.span) };
      }
    }
    return e;
  }
}
