import { Span, formatSpan } from './span';

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  severity: Severity;
  message: string;
  span: Span;
  /** Short machine-readable category, e.g. "syntax", "width", "driver". */
  code: string;
}

/** Collects diagnostics across compiler stages. */
export class Diagnostics {
  readonly list: Diagnostic[] = [];

  error(span: Span, message: string, code = 'error'): void {
    this.list.push({ severity: 'error', message, span, code });
  }

  warn(span: Span, message: string, code = 'warning'): void {
    this.list.push({ severity: 'warning', message, span, code });
  }

  info(span: Span, message: string, code = 'info'): void {
    this.list.push({ severity: 'info', message, span, code });
  }

  get hasErrors(): boolean {
    return this.list.some((d) => d.severity === 'error');
  }

  get errors(): Diagnostic[] {
    return this.list.filter((d) => d.severity === 'error');
  }

  get warnings(): Diagnostic[] {
    return this.list.filter((d) => d.severity === 'warning');
  }

  format(): string {
    return this.list.map(formatDiagnostic).join('\n');
  }
}

export function formatDiagnostic(d: Diagnostic): string {
  return `${formatSpan(d.span)}: ${d.severity}: ${d.message}`;
}

/** Thrown to abort a stage when continuing would only produce noise. */
export class CompileError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(diagnostics.map(formatDiagnostic).join('\n'));
  }
}
