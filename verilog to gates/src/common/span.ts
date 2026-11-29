/** A position in a source file. `line` and `col` are 1-based, `offset` is 0-based. */
export interface Pos {
  line: number;
  col: number;
  offset: number;
}

/** A half-open source range [start, end) inside one file. */
export interface Span {
  file: string;
  start: Pos;
  end: Pos;
}

export const NO_POS: Pos = { line: 0, col: 0, offset: 0 };
export const NO_SPAN: Span = { file: '', start: NO_POS, end: NO_POS };

/** Smallest span covering both `a` and `b` (assumes same file). */
export function joinSpans(a: Span, b: Span): Span {
  if (a === NO_SPAN) return b;
  if (b === NO_SPAN) return a;
  const start = a.start.offset <= b.start.offset ? a.start : b.start;
  const end = a.end.offset >= b.end.offset ? a.end : b.end;
  return { file: a.file, start, end };
}

export function formatSpan(s: Span): string {
  return `${s.file || '<input>'}:${s.start.line}:${s.start.col}`;
}

/** True when `inner` lies within `outer` (same file). */
export function spanContains(outer: Span, inner: Span): boolean {
  return outer.file === inner.file && inner.start.offset >= outer.start.offset && inner.end.offset <= outer.end.offset;
}

/** True when the two spans overlap at all. */
export function spansOverlap(a: Span, b: Span): boolean {
  return a.file === b.file && a.start.offset < b.end.offset && b.start.offset < a.end.offset;
}
