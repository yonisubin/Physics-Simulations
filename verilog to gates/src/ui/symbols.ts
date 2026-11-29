import { LNode } from '../layout/graph';

export type SymbolStyle = 'ansi' | 'iec';

const BUBBLE = 6;

/**
 * SVG markup for a node's symbol, drawn in node-local coordinates (0,0 = top-left).
 * Returns body markup; pin stubs are drawn separately so wires meet the body.
 */
export function symbolMarkup(n: LNode, style: SymbolStyle): string {
  const w = n.width;
  const h = n.height;
  const t = n.type ?? '';
  if (n.kind === 'macro') {
    const busPin = (p: LNode['inPins'][number]) => (p.nets.length > 1 ? `[${p.nets.length - 1}:0]` : '');
    if (!n.type) {
      // Operator block (adder, comparator, ...): big operator glyph, bus pin labels, caption.
      const pins = [
        ...n.inPins.map((p) => `<text class="pin-label" x="4" y="${p.offset + 3}">${esc(p.name)}${busPin(p)}</text>`),
        ...n.outPins.map((p) => `<text class="pin-label" x="${w - 4}" y="${p.offset + 3}" text-anchor="end">${esc(p.name)}</text>`),
      ].join('');
      return `<rect class="body block" x="0" y="0" width="${w}" height="${h}" rx="5"/><text class="${n.label.length > 3 ? 'block-name' : 'block-op'}" x="${w / 2}" y="${h / 2 + (n.label.length > 3 ? 4 : 7)}" text-anchor="middle">${esc(n.label)}</text>${pins}<text class="gate-name" x="${w / 2}" y="${h + 10}" text-anchor="middle">${esc(n.macro?.caption ?? '')}</text>`;
    }
    // Bus-wide or wide gate: the ordinary gate symbol plus a fan-in / width tag.
    return symbolMarkup({ ...n, kind: 'cell' }, style) + `<text class="macro-tag" x="${w / 2 - 4}" y="${h + 10}" text-anchor="middle">${esc(n.macro?.caption ?? '')}</text>`;
  }
  if (n.kind === 'in' || n.kind === 'out') {
    // Port: pentagon with the name inside.
    const p = n.kind === 'in' ? `M0,0 H${w - 10} L${w},${h / 2} L${w - 10},${h} H0 Z` : `M10,0 H${w} V${h} H10 L0,${h / 2} Z`;
    return `<path class="body port" d="${p}"/><text class="port-label" x="${n.kind === 'in' ? (w - 10) / 2 : (w + 10) / 2}" y="${h / 2 + 4}" text-anchor="middle">${esc(n.label)}</text>`;
  }
  if (n.kind === 'split' || n.kind === 'join') {
    return `<rect class="bus-bar" x="${w / 2 - 2}" y="${-2}" width="4" height="${h + 4}" rx="1"/>` +
      (n.kind === 'split' ? n.outPins : n.inPins).map((p) => `<text class="pin-label" x="${n.kind === 'split' ? w + 2 : -2}" y="${p.offset - 2}" text-anchor="${n.kind === 'split' ? 'start' : 'end'}">${p.name}</text>`).join('');
  }
  if (n.kind === 'box' || n.kind === 'ram') {
    const pins = [
      ...n.inPins.map((p) => `<text class="pin-label" x="4" y="${p.offset + 3}">${esc(p.name)}${p.nets.length > 1 ? `[${p.nets.length - 1}:0]` : ''}</text>`),
      ...n.outPins.map((p) => `<text class="pin-label" x="${w - 4}" y="${p.offset + 3}" text-anchor="end">${esc(p.name)}${p.nets.length > 1 ? `[${p.nets.length - 1}:0]` : ''}</text>`),
    ].join('');
    return `<rect class="body ${n.kind}" x="0" y="0" width="${w}" height="${h}" rx="${n.kind === 'box' ? 6 : 2}"/><text class="box-label" x="${w / 2}" y="-4" text-anchor="middle">${esc(n.label)}</text>${pins}`;
  }
  if (t.startsWith('DFF')) {
    const pinMark = n.inPins.map((p) => {
      if (p.name === 'C') return `<path class="clk-tri" d="M0,${p.offset - 5} L8,${p.offset} L0,${p.offset + 5}"/>`;
      return `<text class="pin-label" x="4" y="${p.offset + 3}">${p.name}</text>`;
    }).join('');
    return `<rect class="body" x="0" y="0" width="${w}" height="${h}" rx="2"/>${pinMark}<text class="pin-label" x="${w - 4}" y="${n.outPins[0].offset + 3}" text-anchor="end">Q</text><text class="gate-name" x="${w / 2}" y="${h - 5}" text-anchor="middle">${t === 'DFF' ? 'DFF' : t}</text>`;
  }
  if (t === 'MUX2') {
    const lab = n.inPins.map((p) => `<text class="pin-label" x="4" y="${p.offset + 3}">${p.name === 'A' ? '0' : p.name === 'B' ? '1' : p.name || 'S'}</text>`).join('');
    return `<path class="body" d="M0,0 L${w},${h * 0.2} L${w},${h * 0.8} L0,${h} Z"/>${lab}`;
  }
  if (style === 'iec') {
    const glyph: Record<string, string> = { AND2: '&amp;', NAND2: '&amp;', OR2: '≥1', NOR2: '≥1', XOR2: '=1', XNOR2: '=1', NOT: '1', BUF: '1' };
    const inv = ['NAND2', 'NOR2', 'XNOR2', 'NOT'].includes(t);
    const bw = inv ? w - BUBBLE : w;
    return `<rect class="body" x="0" y="0" width="${bw}" height="${h}"/><text class="gate-name" x="${bw / 2}" y="${h / 2 + 4}" text-anchor="middle">${glyph[t] ?? t}</text>` + (inv ? bubble(bw + BUBBLE / 2, h / 2) : '');
  }
  const inv = ['NAND2', 'NOR2', 'XNOR2', 'NOT'].includes(t);
  const bw = inv ? w - BUBBLE : w;
  let body = '';
  switch (t) {
    case 'AND2':
    case 'NAND2':
      body = `<path class="body" d="M0,0 H${bw - h / 2} A${h / 2},${h / 2} 0 0 1 ${bw - h / 2},${h} H0 Z"/>`;
      break;
    case 'OR2':
    case 'NOR2':
      body = `<path class="body" d="M0,0 Q${bw * 0.25},${h / 2} 0,${h} Q${bw * 0.65},${h} ${bw},${h / 2} Q${bw * 0.65},0 0,0 Z"/>`;
      break;
    case 'XOR2':
    case 'XNOR2':
      body = `<path class="body" d="M5,0 Q${5 + bw * 0.25},${h / 2} 5,${h} Q${bw * 0.65},${h} ${bw},${h / 2} Q${bw * 0.65},0 5,0 Z"/><path class="body-line" d="M0,0 Q${bw * 0.25},${h / 2} 0,${h}"/>`;
      break;
    case 'NOT':
    case 'BUF':
      body = `<path class="body" d="M0,0 L${bw},${h / 2} L0,${h} Z"/>`;
      break;
    default:
      body = `<rect class="body" x="0" y="0" width="${w}" height="${h}"/><text class="gate-name" x="${w / 2}" y="${h / 2 + 4}" text-anchor="middle">${esc(t)}</text>`;
  }
  return body + (inv ? bubble(bw + BUBBLE / 2, h / 2) : '');
}

function bubble(cx: number, cy: number): string {
  return `<circle class="body" cx="${cx}" cy="${cy}" r="${BUBBLE / 2}"/>`;
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
