import { LayoutGraph } from './graph';
import { Layout } from './layout';
import { Polyline, bendsPerConnection, countCrossings, crossingPoints, junctionDots, totalWireLength } from './metrics';

// elkjs ships without types for the bundled entry; describe the small part we use.
interface ElkPort { id: string; layoutOptions?: Record<string, string>; x?: number; y?: number; width?: number; height?: number }
interface ElkNode { id: string; width?: number; height?: number; x?: number; y?: number; ports?: ElkPort[]; layoutOptions?: Record<string, string>; children?: ElkNode[]; edges?: ElkEdge[] }
interface ElkSection { startPoint: { x: number; y: number }; endPoint: { x: number; y: number }; bendPoints?: { x: number; y: number }[] }
interface ElkEdge { id: string; sources: string[]; targets: string[]; sections?: ElkSection[] }
interface ElkApi { layout(g: ElkNode): Promise<ElkNode> }

let elkInstance: ElkApi | null = null;
async function getElk(): Promise<ElkApi> {
  if (!elkInstance) {
    const mod = (await import('elkjs/lib/elk.bundled.js')) as unknown as { default: new () => ElkApi };
    elkInstance = new mod.default();
  }
  return elkInstance;
}

/**
 * Lay out the same view graph with ELK's layered algorithm (orthogonal routing, fixed port
 * order). Used as the quality baseline in tests and as a fallback renderer in the UI.
 */
export async function layoutWithElk(g: LayoutGraph): Promise<Layout> {
  const t0 = performance.now();
  const elk = await getElk();
  const real = g.nodes.filter((n) => n.kind !== 'dummy');
  const graph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.spacing.nodeNodeBetweenLayers': '28',
      'elk.spacing.nodeNode': '14',
      'elk.layered.mergeEdges': 'true',
    },
    children: real.map((n) => ({
      id: `n${n.id}`,
      width: n.width || 1,
      height: n.height || 1,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      ports: [
        ...n.inPins.map((p, i) => ({ id: `n${n.id}i${i}`, x: 0, y: p.offset, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'WEST' } })),
        ...n.outPins.map((p, i) => ({ id: `n${n.id}o${i}`, x: n.width, y: p.offset, width: 0, height: 0, layoutOptions: { 'elk.port.side': 'EAST' } })),
      ],
    })),
    edges: g.edges.map((e) => ({ id: `e${e.id}`, sources: [`n${e.src.node}o${e.src.pin}`], targets: [`n${e.dst.node}i${e.dst.pin}`] })),
  };
  const res = await elk.layout(graph);
  const pos = new Map<string, ElkNode>();
  for (const c of res.children ?? []) pos.set(c.id, c);
  const nodes = g.nodes.map((n) => ({ ...n }));
  for (const n of nodes) {
    const p = pos.get(`n${n.id}`);
    if (p) {
      n.x = Math.round(p.x ?? 0) + 24;
      n.y = Math.round(p.y ?? 0) + 24;
    }
  }
  const lines: Polyline[] = [];
  const wires: Layout['wires'] = [];
  for (const e of res.edges ?? []) {
    const id = Number(e.id.slice(1));
    const ge = g.edges[id];
    for (const s of e.sections ?? []) {
      const pts: [number, number][] = [[s.startPoint.x + 24, s.startPoint.y + 24], ...(s.bendPoints ?? []).map((b) => [b.x + 24, b.y + 24] as [number, number]), [s.endPoint.x + 24, s.endPoint.y + 24]];
      lines.push({ key: `${ge.src.node}:${ge.src.pin}`, points: pts });
      wires.push({ edge: id, nets: ge.nets, points: pts, feedback: false });
    }
  }
  const byKey = new Map<string, number>();
  wires.forEach((w) => byKey.set(`${g.edges[w.edge].src.node}:${g.edges[w.edge].src.pin}`, w.edge));
  const hops = crossingPoints(lines).map((c) => ({ x: c.x, y: c.y, edge: byKey.get(c.hKey) ?? 0 }));
  let width = 0;
  let height = 0;
  for (const n of nodes) {
    width = Math.max(width, n.x + n.width + 48);
    height = Math.max(height, n.y + n.height + 48);
  }
  for (const w of wires) for (const [x, y] of w.points) {
    width = Math.max(width, x + 24);
    height = Math.max(height, y + 24);
  }
  return {
    graph: g,
    nodes,
    edges: g.edges,
    stubs: g.stubs,
    wires,
    dots: junctionDots(lines),
    hops,
    width,
    height,
    orderSeed: new Map(),
    metrics: {
      crossings: countCrossings(lines),
      wireLength: totalWireLength(lines),
      bends: lines.reduce((s, l) => s + Math.max(0, l.points.length - 2), 0),
      bendsPerNet: bendsPerConnection(lines),
      nodes: real.length,
      dummies: 0,
      layers: 0,
      timeMs: +(performance.now() - t0).toFixed(1),
    },
  };
}

/** Polylines of our own layout, keyed by source pin, for metric comparison. */
export function layoutPolylines(l: Layout): Polyline[] {
  return l.wires.map((w) => ({ key: `${l.edges[w.edge].src.node}:${l.edges[w.edge].src.pin}`, points: w.points }));
}
