import { formatBits } from '../common/logic';
import { LNode } from '../layout/graph';
import { Layout } from '../layout/layout';
import { Netlist } from '../synth/netlist';
import { SymbolStyle } from './symbols';
import { renderSvg, wireClass } from './svg';

export interface SchematicHooks {
  onInputClick(node: LNode, clientX: number, clientY: number): void;
  onBoxClick(path: string): void;
  onHoverCell(cell: number | null, clientX: number, clientY: number): void;
  onSelectCell(cell: number | null): void;
  onSelectEdge(edge: number | null, clientX: number, clientY: number): void;
  onSelectMacro(node: LNode): void;
  onHoverMacro(node: LNode | null, clientX: number, clientY: number): void;
  /** Double-click on a consolidated block: open it one level. */
  onExpandNode(node: LNode): void;
}

/** Above this many visible gates the schematic is drawn on a canvas instead of SVG. */
export const CANVAS_THRESHOLD = 2000;

/** Interactive schematic: SVG (or Canvas 2D for large designs), pan/zoom, live wire values. */
export class SchematicView {
  layout: Layout | null = null;
  nl: Netlist | null = null;
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private edgeEls = new Map<number, Element[]>();
  private nodeEls = new Map<number, Element>();
  private portValueEls: { el: Element; nets: number[] }[] = [];
  private lastClass = new Map<number, string>();
  private values: Uint8Array | null = null;
  private mode: 'svg' | 'canvas' = 'svg';
  private hl = new Set<number>();
  private critCells = new Set<number>();
  private critEdges = new Set<number>();
  private glitchEdges = new Set<number>();
  private future: Set<number> | null = null;
  private added = new Set<number>();
  private selectedNode: number | null = null;

  constructor(
    private host: HTMLElement,
    private inner: HTMLElement,
    private canvas: HTMLCanvasElement,
    private empty: HTMLElement,
    private hooks: SchematicHooks,
  ) {
    this.installPanZoom();
    this.installPointer();
    new ResizeObserver(() => this.mode === 'canvas' && this.drawCanvas()).observe(host);
  }

  get isCanvas(): boolean {
    return this.mode === 'canvas';
  }

  setLayout(layout: Layout | null, nl: Netlist | null, symbols: SymbolStyle, forceMode: 'auto' | 'svg' | 'canvas' = 'auto', keepView = false): void {
    this.layout = layout;
    this.nl = nl;
    this.lastClass.clear();
    if (nl && this.values && this.values.length !== nl.nets.length) this.values = null;
    this.empty.hidden = !!layout;
    if (!layout) {
      this.inner.innerHTML = '';
      this.canvas.hidden = true;
      return;
    }
    const gates = layout.nodes.filter((n) => n.kind === 'cell' || n.kind === 'box' || n.kind === 'ram').length;
    this.mode = forceMode === 'auto' ? (gates > CANVAS_THRESHOLD ? 'canvas' : 'svg') : forceMode;
    if (this.mode === 'svg') {
      this.canvas.hidden = true;
      this.inner.hidden = false;
      this.inner.innerHTML = renderSvg(layout, nl, { symbols, values: this.values ?? undefined });
      this.indexSvg();
    } else {
      this.inner.innerHTML = '';
      this.inner.hidden = true;
      this.canvas.hidden = false;
    }
    if (!keepView) this.fit();
    else this.applyTransform();
    if (this.values) this.setValues(this.values, false);
    this.applyClasses();
  }

  private indexSvg(): void {
    this.edgeEls.clear();
    this.nodeEls.clear();
    this.portValueEls = [];
    this.inner.querySelectorAll('[data-edge]').forEach((el) => {
      const id = Number(el.getAttribute('data-edge'));
      (this.edgeEls.get(id) ?? this.edgeEls.set(id, []).get(id)!).push(el);
    });
    this.inner.querySelectorAll('[data-node]').forEach((el) => this.nodeEls.set(Number(el.getAttribute('data-node')), el));
    this.inner.querySelectorAll('.port-value').forEach((el) => this.portValueEls.push({ el, nets: (el.getAttribute('data-nets') ?? '').split(',').filter(Boolean).map(Number) }));
  }

  /** Update wire colours and port values; wires that changed get a brief pulse. */
  setValues(values: Uint8Array, pulse = true): void {
    if (this.nl && values.length !== this.nl.nets.length) return; // stale snapshot from a previous design
    this.values = values;
    if (!this.layout) return;
    if (this.mode === 'canvas') {
      this.drawCanvas();
      return;
    }
    for (const w of this.layout.wires) {
      const cls = wireClass(w.nets, values);
      const prev = this.lastClass.get(w.edge);
      if (prev === cls && !(w.nets.length > 1 && pulse)) continue;
      this.lastClass.set(w.edge, cls);
      for (const el of this.edgeEls.get(w.edge) ?? []) {
        el.classList.remove('v0', 'v1', 'vx', 'vbus');
        if (cls) el.classList.add(cls);
        if (pulse && prev !== undefined && prev !== cls && el.tagName === 'path') {
          el.classList.remove('pulse');
          (el as SVGGraphicsElement).getBoundingClientRect();
          el.classList.add('pulse');
        }
      }
    }
    for (const p of this.portValueEls) {
      const bits = p.nets.map((n) => values[n]);
      p.el.textContent = bits.length ? formatBits(bits, bits.length > 4 ? 'hex' : 'bin') : '';
    }
  }

  setHighlight(cells: Set<number>): void {
    this.hl = cells;
    this.applyClasses();
  }

  setCritical(cells: Set<number>, nets: Set<number>): void {
    this.critCells = cells;
    this.critEdges.clear();
    if (this.layout) {
      const cellNodes = new Set([...cells].map((c) => this.layout!.graph.cellNode.get(c)).filter((x): x is number => x !== undefined));
      for (const e of this.layout.edges) {
        const dstNode = this.layout.nodes[e.dst.node];
        const intoPath = cellNodes.has(e.dst.node) || dstNode.kind === 'out' || dstNode.kind === 'split' || dstNode.kind === 'join';
        if (intoPath && e.nets.some((n) => nets.has(n))) this.critEdges.add(e.id);
      }
    }
    this.applyClasses();
  }

  setGlitch(nets: Set<number>): void {
    this.glitchEdges.clear();
    if (this.layout) for (const e of this.layout.edges) if (e.nets.some((n) => nets.has(n))) this.glitchEdges.add(e.id);
    for (const [id, els] of this.edgeEls) {
      for (const el of els) {
        el.classList.remove('glitch');
        if (this.glitchEdges.has(id)) {
          (el as SVGGraphicsElement).getBoundingClientRect();
          el.classList.add('glitch');
        }
      }
    }
    if (this.mode === 'canvas') this.drawCanvas();
  }

  /** Teaching mode: dim cells not yet created; emphasise the ones just added. */
  setTeach(visible: Set<number> | null, added: Set<number>): void {
    this.future = visible;
    this.added = added;
    this.applyClasses();
  }

  select(cell: number | null): void {
    this.selectedNode = cell === null ? null : this.layout?.graph.cellNode.get(cell) ?? null;
    this.applyClasses();
  }

  private applyClasses(): void {
    if (!this.layout) return;
    if (this.mode === 'canvas') {
      this.drawCanvas();
      return;
    }
    const cellNode = this.layout.graph.cellNode;
    const toNodes = (cells: Set<number>) => new Set([...cells].map((c) => cellNode.get(c)).filter((x): x is number => x !== undefined));
    const hlNodes = toNodes(this.hl);
    const critNodes = toNodes(this.critCells);
    const futureNodes = this.future ? toNodes(this.future) : null;
    const addedNodes = toNodes(this.added);
    for (const [id, el] of this.nodeEls) {
      const n = this.layout.nodes[id];
      el.classList.toggle('hl', hlNodes.has(id));
      el.classList.toggle('crit', critNodes.has(id));
      el.classList.toggle('selected', this.selectedNode === id);
      el.classList.toggle('added', addedNodes.has(id));
      el.classList.toggle('future', !!futureNodes && n.cell !== undefined && n.kind === 'cell' && !futureNodes.has(id));
    }
    for (const [id, els] of this.edgeEls) {
      const e = this.layout.edges[id];
      const hl = hlNodes.has(e.src.node) && hlNodes.has(e.dst.node);
      const fut = !!futureNodes && [e.src.node, e.dst.node].some((nid) => {
        const n = this.layout!.nodes[nid];
        return n.kind === 'cell' && !futureNodes.has(nid);
      });
      for (const el of els) {
        el.classList.toggle('crit', this.critEdges.has(id));
        el.classList.toggle('hl', hl);
        el.classList.toggle('future', fut);
      }
    }
  }

  // ---------------------------------------------------------------- pan / zoom
  fit(): void {
    if (!this.layout) return;
    const r = this.host.getBoundingClientRect();
    const s = Math.min((r.width - 20) / this.layout.width, (r.height - 20) / this.layout.height, 2.5);
    this.scale = Math.max(0.05, s);
    this.tx = (r.width - this.layout.width * this.scale) / 2;
    this.ty = (r.height - this.layout.height * this.scale) / 2;
    this.applyTransform();
  }

  zoomBy(f: number, cx?: number, cy?: number): void {
    const r = this.host.getBoundingClientRect();
    const px = cx ?? r.width / 2;
    const py = cy ?? r.height / 2;
    const ns = Math.min(8, Math.max(0.03, this.scale * f));
    this.tx = px - ((px - this.tx) * ns) / this.scale;
    this.ty = py - ((py - this.ty) * ns) / this.scale;
    this.scale = ns;
    this.applyTransform();
  }

  private applyTransform(): void {
    if (this.mode === 'svg') this.inner.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    else this.drawCanvas();
  }

  /** Convert client coordinates to layout coordinates. */
  toLayout(clientX: number, clientY: number): [number, number] {
    const r = this.host.getBoundingClientRect();
    return [(clientX - r.left - this.tx) / this.scale, (clientY - r.top - this.ty) / this.scale];
  }

  private installPanZoom(): void {
    let drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
    this.host.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.host.getBoundingClientRect();
      this.zoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    this.host.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty, moved: false };
    });
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      this.host.classList.add('dragging');
      this.tx = drag.tx + dx;
      this.ty = drag.ty + dy;
      this.applyTransform();
    });
    window.addEventListener('pointerup', () => {
      if (drag?.moved) this.suppressClick = true;
      drag = null;
      this.host.classList.remove('dragging');
    });
    this.host.addEventListener('keydown', (e) => {
      if (e.key === '+' || e.key === '=') this.zoomBy(1.2);
      else if (e.key === '-') this.zoomBy(1 / 1.2);
      else if (e.key === '0' || e.key === 'f') this.fit();
    });
  }
  private suppressClick = false;

  // ---------------------------------------------------------------- pointer interactions
  private installPointer(): void {
    this.host.addEventListener('click', (e) => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      const hit = this.hitTest(e);
      if (!hit) {
        this.hooks.onSelectCell(null);
        this.hooks.onSelectEdge(null, e.clientX, e.clientY);
        return;
      }
      if (hit.node) {
        if (hit.node.kind === 'in') this.hooks.onInputClick(hit.node, e.clientX, e.clientY);
        else if (hit.node.kind === 'box') this.hooks.onBoxClick(hit.node.group!);
        else if (hit.node.kind === 'macro') this.hooks.onSelectMacro(hit.node);
        else if (hit.node.cell !== undefined) this.hooks.onSelectCell(hit.node.cell);
      } else if (hit.edge !== undefined) this.hooks.onSelectEdge(hit.edge, e.clientX, e.clientY);
    });
    this.host.addEventListener('dblclick', (e) => {
      const hit = this.hitTest(e);
      if (hit?.node?.kind === 'macro') this.hooks.onExpandNode(hit.node);
    });
    this.host.addEventListener('pointermove', (e) => {
      const hit = this.hitTest(e);
      if (hit?.node?.kind === 'macro') {
        this.hooks.onHoverMacro(hit.node, e.clientX, e.clientY);
        return;
      }
      this.hooks.onHoverCell(hit?.node?.cell ?? null, e.clientX, e.clientY);
    });
    this.host.addEventListener('pointerleave', () => this.hooks.onHoverCell(null, 0, 0));
  }

  private hitTest(e: MouseEvent): { node?: LNode; edge?: number } | null {
    if (!this.layout) return null;
    if (this.mode === 'svg') {
      const t = e.target as Element;
      const nodeEl = t.closest('[data-node]');
      if (nodeEl) return { node: this.layout.nodes[Number(nodeEl.getAttribute('data-node'))] };
      const edgeEl = t.closest('[data-edge]');
      if (edgeEl) return { edge: Number(edgeEl.getAttribute('data-edge')) };
      return null;
    }
    const [x, y] = this.toLayout(e.clientX, e.clientY);
    for (const n of this.layout.nodes) {
      if (n.kind === 'dummy') continue;
      if (x >= n.x && x <= n.x + n.width && y >= n.y && y <= n.y + n.height) return { node: n };
    }
    const tol = 4 / this.scale;
    for (const w of this.layout.wires) {
      for (let i = 0; i + 1 < w.points.length; i++) {
        const [ax, ay] = w.points[i];
        const [bx, by] = w.points[i + 1];
        if (x >= Math.min(ax, bx) - tol && x <= Math.max(ax, bx) + tol && y >= Math.min(ay, by) - tol && y <= Math.max(ay, by) + tol) return { edge: w.edge };
      }
    }
    return null;
  }

  // ---------------------------------------------------------------- canvas renderer (large designs)
  private drawCanvas(): void {
    const l = this.layout;
    if (!l || this.mode !== 'canvas') return;
    const r = this.host.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(r.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(r.height * dpr));
    const ctx = this.canvas.getContext('2d')!;
    const css = getComputedStyle(document.documentElement);
    const col = (v: string) => css.getPropertyValue(v).trim() || '#888';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = col('--bg');
    ctx.fillRect(0, 0, r.width, r.height);
    ctx.translate(this.tx, this.ty);
    ctx.scale(this.scale, this.scale);
    const x0 = -this.tx / this.scale;
    const y0 = -this.ty / this.scale;
    const x1 = x0 + r.width / this.scale;
    const y1 = y0 + r.height / this.scale;
    const colors: Record<string, string> = { '': col('--wire'), v0: col('--wire0'), v1: col('--wire1'), vx: col('--wirex'), vbus: col('--wirebus') };
    ctx.lineJoin = 'round';
    for (const w of l.wires) {
      let inView = false;
      for (const [x, y] of w.points) if (x >= x0 - 50 && x <= x1 + 50 && y >= y0 - 50 && y <= y1 + 50) inView = true;
      if (!inView) continue;
      const crit = this.critEdges.has(w.edge);
      ctx.strokeStyle = crit ? col('--crit') : this.glitchEdges.has(w.edge) ? col('--wirex') : colors[wireClass(w.nets, this.values ?? undefined)] ?? colors[''];
      ctx.lineWidth = (w.nets.length > 1 ? 3 : 1.2) * (crit ? 1.8 : 1);
      ctx.setLineDash(w.feedback ? [5, 3] : []);
      ctx.beginPath();
      w.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const cellNode = l.graph.cellNode;
    const hlNodes = new Set([...this.hl].map((c) => cellNode.get(c)));
    const critNodes = new Set([...this.critCells].map((c) => cellNode.get(c)));
    ctx.font = '9px ui-monospace, monospace';
    for (const n of l.nodes) {
      if (n.kind === 'dummy') continue;
      if (n.x > x1 || n.x + n.width < x0 || n.y > y1 || n.y + n.height < y0) continue;
      ctx.fillStyle = n.kind === 'in' || n.kind === 'out' ? col('--panel-2') : n.kind === 'box' ? col('--accent-soft') : col('--body');
      ctx.strokeStyle = critNodes.has(n.id) ? col('--crit') : hlNodes.has(n.id) ? col('--hl') : col('--stroke');
      ctx.lineWidth = critNodes.has(n.id) || hlNodes.has(n.id) ? 2.4 : 1.2;
      if (n.kind === 'split' || n.kind === 'join') {
        ctx.fillStyle = col('--stroke');
        ctx.fillRect(n.x + n.width / 2 - 2, n.y - 2, 4, n.height + 4);
        continue;
      }
      ctx.beginPath();
      ctx.roundRect(n.x, n.y, n.width, n.height, n.kind === 'cell' ? 6 : 3);
      ctx.fill();
      ctx.stroke();
      if (this.scale > 0.4) {
        ctx.fillStyle = col('--text');
        ctx.fillText(n.kind === 'cell' ? (n.type ?? '').replace('2', '') : n.kind === 'macro' ? `${n.label} ${n.macro?.caption ?? ''}` : n.label, n.x + 3, n.y + n.height / 2 + 3, n.width - 6);
      }
    }
  }
}
