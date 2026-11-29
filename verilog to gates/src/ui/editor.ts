import { autocompletion, completeFromList } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, StreamLanguage, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { verilog } from '@codemirror/legacy-modes/mode/verilog';
import { Diagnostic as CmDiagnostic, lintGutter, setDiagnostics } from '@codemirror/lint';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { EditorSelection, EditorState, StateEffect, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { Diagnostic } from '../common/diagnostics';
import { Span } from '../common/span';

const highlight = HighlightStyle.define([
  { tag: t.keyword, color: 'var(--accent)', fontWeight: '600' },
  { tag: [t.number, t.bool], color: '#c2410c' },
  { tag: t.comment, color: 'var(--muted)', fontStyle: 'italic' },
  { tag: t.string, color: '#15803d' },
  { tag: [t.typeName, t.meta], color: '#7c3aed' },
  { tag: t.operator, color: 'var(--text)' },
  { tag: t.variableName, color: 'var(--text)' },
]);

const theme = EditorView.theme({
  '&': { backgroundColor: 'var(--panel)', color: 'var(--text)', fontSize: '13px' },
  '.cm-content': { fontFamily: 'var(--mono)', caretColor: 'var(--accent)' },
  '.cm-gutters': { backgroundColor: 'var(--panel-2)', color: 'var(--muted)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--accent) 12%, transparent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'color-mix(in srgb, var(--accent) 25%, transparent) !important' },
  '.cm-tooltip': { backgroundColor: 'var(--panel)', border: '1px solid var(--border)' },
});

const setMarks = StateEffect.define<{ from: number; to: number; cls: string }[]>();
const markField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMarks)) {
        deco = Decoration.set(
          e.value.filter((m) => m.to > m.from).sort((a, b) => a.from - b.from).map((m) => Decoration.mark({ class: m.cls }).range(m.from, m.to)),
          true,
        );
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const KEYWORDS = ['module', 'endmodule', 'input', 'output', 'wire', 'reg', 'assign', 'always', 'posedge', 'negedge', 'begin', 'end', 'if', 'else', 'case', 'endcase', 'default', 'parameter', 'localparam', 'generate', 'endgenerate', 'genvar', 'for', 'integer'];

export interface EditorHooks {
  onChange(text: string): void;
  /** Selection or cursor moved: [from, to) offsets (empty selection = cursor). */
  onSelect(from: number, to: number): void;
}

export class SourceEditor {
  readonly view: EditorView;
  private quiet = false;

  constructor(parent: HTMLElement, text: string, hooks: EditorHooks) {
    this.view = new EditorView({
      parent,
      state: EditorState.create({
        doc: text,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          indentOnInput(),
          bracketMatching(),
          highlightSelectionMatches(),
          lintGutter(),
          autocompletion({ override: [completeFromList(KEYWORDS.map((k) => ({ label: k, type: 'keyword' })))] }),
          StreamLanguage.define(verilog),
          syntaxHighlighting(highlight),
          theme,
          markField,
          keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged && !this.quiet) hooks.onChange(u.state.doc.toString());
            if (u.selectionSet && !this.quiet) {
              const r = u.state.selection.main;
              hooks.onSelect(r.from, r.to);
            }
          }),
        ],
      }),
    });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  setText(text: string): void {
    this.quiet = true;
    this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: text }, selection: EditorSelection.cursor(0) });
    this.quiet = false;
  }

  setDiagnostics(list: Diagnostic[], file: string): void {
    const len = this.view.state.doc.length;
    const out: CmDiagnostic[] = list
      .filter((d) => d.span.file === file || d.span.file === '')
      .map((d) => {
        const from = Math.min(d.span.start.offset, len);
        const to = Math.min(Math.max(d.span.end.offset, from + 1), len);
        return { from, to: Math.max(to, from), severity: d.severity, message: d.message };
      });
    this.view.dispatch(setDiagnostics(this.view.state, out));
  }

  /** Highlight source ranges (two-way linking / teaching mode). */
  mark(spans: Span[], cls = 'cm-linked', scroll = false): void {
    const len = this.view.state.doc.length;
    const marks = spans.map((s) => ({ from: Math.min(s.start.offset, len), to: Math.min(s.end.offset, len), cls }));
    const effects: StateEffect<unknown>[] = [setMarks.of(marks)];
    if (scroll && marks.length) effects.push(EditorView.scrollIntoView(marks[0].from, { y: 'center' }));
    this.view.dispatch({ effects });
  }

  gotoOffset(offset: number): void {
    const pos = Math.min(offset, this.view.state.doc.length);
    this.view.dispatch({ selection: EditorSelection.cursor(pos), scrollIntoView: true });
    this.view.focus();
  }

  lineRange(offset: number): { from: number; to: number } {
    const line = this.view.state.doc.lineAt(Math.min(offset, this.view.state.doc.length));
    return { from: line.from, to: line.to };
  }
}
