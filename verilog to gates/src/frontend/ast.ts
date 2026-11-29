import { Span } from '../common/span';
import { NumLit } from './lexer';

// ---------- Expressions ----------

export type Expr =
  | { kind: 'ident'; name: string; span: Span }
  | { kind: 'number'; num: NumLit; span: Span }
  | { kind: 'unary'; op: string; arg: Expr; span: Span }
  | { kind: 'binary'; op: string; left: Expr; right: Expr; span: Span }
  | { kind: 'ternary'; cond: Expr; then: Expr; else: Expr; span: Span }
  /** a[i]: bit select (or memory word select when base is a memory). */
  | { kind: 'index'; base: Expr; index: Expr; span: Span }
  /** a[msb:lsb] */
  | { kind: 'range'; base: Expr; msb: Expr; lsb: Expr; span: Span }
  /** a[base +: width] / a[base -: width] */
  | { kind: 'indexedPart'; base: Expr; start: Expr; width: Expr; dir: '+' | '-'; span: Span }
  | { kind: 'concat'; parts: Expr[]; span: Span }
  | { kind: 'repl'; count: Expr; parts: Expr[]; span: Span }
  /** System function call such as $clog2 (constant-only). */
  | { kind: 'call'; name: string; args: Expr[]; span: Span };

export type ExprKind = Expr['kind'];

// ---------- Statements (inside always blocks) ----------

export interface CaseItem {
  /** null for `default`. */
  labels: Expr[] | null;
  body: Stmt;
  span: Span;
}

export type Stmt =
  | { kind: 'block'; stmts: Stmt[]; label?: string; span: Span }
  | { kind: 'if'; cond: Expr; then: Stmt; else: Stmt | null; span: Span }
  | { kind: 'case'; caseKind: 'case' | 'casez' | 'casex'; expr: Expr; items: CaseItem[]; span: Span }
  | { kind: 'assign'; blocking: boolean; lhs: Expr; rhs: Expr; span: Span }
  | { kind: 'for'; varName: string; init: Expr; cond: Expr; stepVar: string; step: Expr; body: Stmt; span: Span }
  | { kind: 'null'; span: Span };

// ---------- Module items ----------

export interface Range {
  msb: Expr;
  lsb: Expr;
  span: Span;
}

export type Direction = 'input' | 'output';

export interface DeclName {
  name: string;
  span: Span;
  /** Memory dimension: reg [7:0] mem [0:255]. */
  array?: Range;
  /** wire w = expr; (net declaration assignment) */
  init?: Expr;
}

export interface VarDecl {
  kind: 'decl';
  /** Port direction if this declares a port. */
  dir?: Direction;
  /** 'wire', 'reg', 'integer', 'genvar'. */
  type: 'wire' | 'reg' | 'integer' | 'genvar';
  range?: Range;
  names: DeclName[];
  span: Span;
}

export interface ParamDecl {
  kind: 'param';
  local: boolean;
  range?: Range;
  name: string;
  value: Expr;
  span: Span;
}

export interface ContAssign {
  kind: 'assign';
  lhs: Expr;
  rhs: Expr;
  span: Span;
}

export type Sensitivity =
  | { kind: 'star' }
  | { kind: 'list'; signals: Expr[] }
  | { kind: 'edges'; edges: { edge: 'posedge' | 'negedge'; signal: string; span: Span }[] };

export interface AlwaysBlock {
  kind: 'always';
  sens: Sensitivity;
  body: Stmt;
  span: Span;
  /** Span of the `always @(...)` header only. */
  headSpan: Span;
}

export interface Connection {
  /** Port name for named connections; null for positional. */
  port: string | null;
  /** null for an explicitly unconnected port: .p() */
  expr: Expr | null;
  span: Span;
}

export interface Instance {
  kind: 'instance';
  moduleName: string;
  params: Connection[];
  instName: string;
  conns: Connection[];
  span: Span;
}

export interface GenFor {
  kind: 'genfor';
  varName: string;
  init: Expr;
  cond: Expr;
  step: Expr;
  label?: string;
  items: ModuleItem[];
  span: Span;
}

export interface GenIf {
  kind: 'genif';
  cond: Expr;
  then: ModuleItem[];
  else: ModuleItem[];
  label?: string;
  span: Span;
}

export type ModuleItem = VarDecl | ParamDecl | ContAssign | AlwaysBlock | Instance | GenFor | GenIf;

export interface PortRef {
  name: string;
  span: Span;
}

export interface Module {
  name: string;
  /** Port names in declaration order (both ANSI and non-ANSI styles). */
  ports: PortRef[];
  /** #(parameter ...) header parameters. */
  headerParams: ParamDecl[];
  items: ModuleItem[];
  span: Span;
  nameSpan: Span;
  ansi: boolean;
}

export interface SourceUnit {
  modules: Module[];
}
