import { LNode } from '../layout/graph';
import { Layout } from '../layout/layout';
import { Netlist } from '../synth/netlist';
import { SymbolStyle, esc, symbolMarkup } from './symbols';

export interface SvgOptions {
  symbols: SymbolStyle;
  /** Net values (4-state) to colour wires; omitted = neutral. */
  values?: ArrayLike<number>;
  /** Include a <style> block so the SVG stands alone (export). */
  standalone?: boolean;
  dark?: boolean;
}

/** Colour class for a wire carrying the given nets. */
export function wireClass(nets: number[], values?: ArrayLike<number>): string {
  if (!values) return '';
  if (nets.length === 1) {
    const v = values[nets[0]];
    return v === 0 ? 'v0' : v === 1 ? 'v1' : 'vx';
  }
  let anyX = false;
  for (const n of nets) if (values[n] > 1) anyX = true;
  return anyX ? 'vx' : 'vbus';
}

export function wirePath(points: [number, number][]): string {
  return points.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join('');
}

export const SVG_STYLE = (dark = false) => `
  .wire { fill: none; stroke: ${dark ? '#8a93a6' : '#4b5563'}; stroke-width: 1.4; stroke-linejoin: round; }
  .wire.bus { stroke-width: 3.2; }
  .wire.fb { stroke-dasharray: 5 3; }
  .wire.v0 { stroke: ${dark ? '#64748b' : '#475569'}; }
  .wire.v1 { stroke: ${dark ? '#4ade80' : '#16a34a'}; }
  .wire.vx { stroke: ${dark ? '#f87171' : '#dc2626'}; }
  .wire.vbus { stroke: ${dark ? '#60a5fa' : '#2563eb'}; }
  .wire.crit, .node.crit .body { stroke: #f97316 !important; stroke-width: 2.6; }
  .wire.hl { stroke-width: 3; }
  .hop-gap { stroke: ${dark ? '#0f1115' : '#ffffff'}; stroke-width: 5; }
  .dot { fill: ${dark ? '#cbd5e1' : '#1f2937'}; }
  .body { fill: ${dark ? '#1c2130' : '#ffffff'}; stroke: ${dark ? '#cbd5e1' : '#1f2937'}; stroke-width: 1.4; }
  .body.port { fill: ${dark ? '#1e293b' : '#f1f5f9'}; }
  .body.box { fill: ${dark ? '#1e2638' : '#eef2ff'}; stroke-dasharray: 4 2; }
  .body.ram { fill: ${dark ? '#2a2238' : '#faf5ff'}; }
  .body-line { fill: none; stroke: ${dark ? '#cbd5e1' : '#1f2937'}; stroke-width: 1.4; }
  .bus-bar { fill: ${dark ? '#cbd5e1' : '#1f2937'}; }
  .clk-tri { fill: none; stroke: ${dark ? '#cbd5e1' : '#1f2937'}; stroke-width: 1.2; }
  .pin-stub { stroke: ${dark ? '#cbd5e1' : '#1f2937'}; stroke-width: 1.4; }
  text { font: 10px ui-monospace, SFMono-Regular, Menlo, monospace; fill: ${dark ? '#e2e8f0' : '#111827'}; }
  .port-label { font-size: 11px; font-weight: 600; }
  .box-label { font-size: 11px; font-weight: 600; }
  .gate-name { font-size: 9px; fill: ${dark ? '#94a3b8' : '#6b7280'}; }
  .pin-label { font-size: 8px; fill: ${dark ? '#94a3b8' : '#6b7280'}; }
  .stub-label { font-size: 9px; fill: ${dark ? '#fbbf24' : '#b45309'}; }
  .body.block { fill: ${dark ? '#1f2a3d' : '#f0f9ff'}; }
  .block-op { font-size: 20px; font-weight: 700; }
  .block-name { font-size: 11px; font-weight: 700; }
  .macro-tag { font-size: 9px; font-weight: 600; fill: ${dark ? '#93c5fd' : '#1d4ed8'}; }
  .bus-label { font-size: 9px; fill: ${dark ? '#93c5fd' : '#1d4ed8'}; }
  .node.hl .body { stroke: #a855f7; stroke-width: 2.6; }
  .node.glitch .body { stroke: #e11d48; stroke-width: 2.6; }
  .node.clickable { cursor: pointer; }
`;

/** Render a layout to an SVG string (used for the live view and for export). */
export function renderSvg(layout: Layout, nl: Netlist | null, opts: SvgOptions): string {
  const parts: string[] = [];
  const { width, height } = layout;
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" class="schematic" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  if (opts.standalone) parts.push(`<style>${SVG_STYLE(opts.dark)}</style><rect width="100%" height="100%" fill="${opts.dark ? '#0f1115' : '#ffffff'}"/>`);
  // Wires
  parts.push('<g class="wires">');
  for (const w of layout.wires) {
    const cls = ['wire', w.nets.length > 1 ? 'bus' : '', w.feedback ? 'fb' : '', wireClass(w.nets, opts.values)].filter(Boolean).join(' ');
    const title = nl ? esc(netTitle(nl, w.nets)) : '';
    parts.push(`<path class="${cls}" data-edge="${w.edge}" d="${wirePath(w.points)}">${title ? `<title>${title}</title>` : ''}</path>`);
    if (w.nets.length > 1 && w.points.length >= 2) {
      const [x, y] = w.points[0];
      parts.push(`<text class="bus-label" x="${x + 6}" y="${y - 4}">/${w.nets.length}</text>`);
    }
  }
  parts.push('</g><g class="hops">');
  const byEdge = new Map(layout.wires.map((w) => [w.edge, w]));
  for (const h of layout.hops) {
    const w = byEdge.get(h.edge);
    const cls = ['wire', w && w.nets.length > 1 ? 'bus' : '', w ? wireClass(w.nets, opts.values) : ''].filter(Boolean).join(' ');
    parts.push(`<line class="hop-gap" x1="${h.x}" y1="${h.y - 4}" x2="${h.x}" y2="${h.y + 4}"/><path class="${cls}" data-edge="${h.edge}" d="M${h.x - 5},${h.y} A5,5 0 0 1 ${h.x + 5},${h.y}"/>`);
  }
  parts.push('</g><g class="dots">');
  for (const [x, y] of layout.dots) parts.push(`<circle class="dot" cx="${x}" cy="${y}" r="2.6"/>`);
  parts.push('</g><g class="nodes">');
  for (const n of layout.nodes) {
    if (n.kind === 'dummy') continue;
    parts.push(nodeMarkup(n, opts.symbols, nl));
  }
  parts.push('</g><g class="stubs">');
  for (const s of layout.stubs) {
    const n = layout.nodes[s.node];
    const pin = s.side === 'in' ? n.inPins[s.pin] : n.outPins[s.pin];
    if (!pin) continue;
    const y = n.y + pin.offset;
    if (s.side === 'in') {
      parts.push(`<line class="pin-stub" x1="${n.x - 12}" y1="${y}" x2="${n.x}" y2="${y}"/><text class="stub-label" x="${n.x - 14}" y="${y + 3}" text-anchor="end" data-net="${s.net}">${esc(s.text)}</text>`);
    } else {
      parts.push(`<line class="pin-stub" x1="${n.x + n.width}" y1="${y}" x2="${n.x + n.width + 12}" y2="${y}"/><text class="stub-label" x="${n.x + n.width + 14}" y="${y + 3}" data-net="${s.net}">${esc(s.text)}</text>`);
    }
  }
  parts.push('</g></svg>');
  return parts.join('');
}

function nodeMarkup(n: LNode, style: SymbolStyle, nl: Netlist | null): string {
  const attrs = [`class="node ${n.kind}${n.kind === 'in' || n.kind === 'box' ? ' clickable' : ''}"`, `data-node="${n.id}"`, `transform="translate(${n.x},${n.y})"`];
  if (n.cell !== undefined) attrs.push(`data-cell="${n.cell}"`);
  let title = '';
  if (nl && n.cell !== undefined) {
    const c = nl.cells[n.cell];
    const src = c.srcSpan ? ` (line ${c.srcSpan.start.line})` : '';
    title = `${c.type} → ${nl.nets[c.output].name}${src}${c.hierPath ? ' in ' + c.hierPath : ''}`;
  } else if (n.kind === 'box') title = `${n.label} (click to expand)`;
  else if (n.kind === 'macro' && n.macro) title = `${n.macro.title}${n.macro.span ? ` (line ${n.macro.span.start.line})` : ''}`;
  else if (n.kind === 'in') title = `${n.label} (click to toggle)`;
  let extra = '';
  if (n.kind === 'in' || n.kind === 'out') {
    const nets = (n.kind === 'in' ? n.outPins[0] : n.inPins[0]).nets;
    const x = n.kind === 'in' ? 0 : n.width;
    extra = `<text class="port-value" data-nets="${nets.join(',')}" x="${x}" y="-4" text-anchor="${n.kind === 'in' ? 'start' : 'end'}"></text>`;
  }
  return `<g ${attrs.join(' ')}>${title ? `<title>${esc(title)}</title>` : ''}${symbolMarkup(n, style)}${extra}</g>`;
}

export function netTitle(nl: Netlist, nets: number[]): string {
  if (nets.length === 1) return nl.nets[nets[0]].name;
  const first = nl.nets[nets[0]].names[0];
  return first ? `${first.sig} (${nets.length} bits)` : `${nets.length}-bit bus`;
}
