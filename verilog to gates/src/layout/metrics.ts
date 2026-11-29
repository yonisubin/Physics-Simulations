/** Geometry-based layout metrics shared by our layout and the ELK baseline. */

export interface Polyline {
  /** Wires with the same key belong to one net (overlaps/touches are not crossings). */
  key: string;
  points: [number, number][];
}

interface HSeg { y: number; x0: number; x1: number; key: string }
interface VSeg { x: number; y0: number; y1: number; key: string }

function segments(lines: Polyline[]): { h: HSeg[]; v: VSeg[] } {
  // Wires sharing a trunk repeat (parts of) the same segments: merge collinear overlapping
  // pieces of one net so every drawn line is counted once.
  const hm = new Map<string, [number, number][]>();
  const vm = new Map<string, [number, number][]>();
  for (const l of lines) {
    for (let i = 0; i + 1 < l.points.length; i++) {
      const [ax, ay] = l.points[i];
      const [bx, by] = l.points[i + 1];
      if (Math.abs(ay - by) < 0.5 && Math.abs(ax - bx) >= 0.5) {
        const k = `${l.key}\u0000${ay}`;
        (hm.get(k) ?? hm.set(k, []).get(k)!).push([Math.min(ax, bx), Math.max(ax, bx)]);
      } else if (Math.abs(ax - bx) < 0.5 && Math.abs(ay - by) >= 0.5) {
        const k = `${l.key}\u0000${ax}`;
        (vm.get(k) ?? vm.set(k, []).get(k)!).push([Math.min(ay, by), Math.max(ay, by)]);
      }
    }
  }
  const merge = (ivs: [number, number][]) => {
    ivs.sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    for (const iv of ivs) {
      const last = out[out.length - 1];
      if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
      else out.push([iv[0], iv[1]]);
    }
    return out;
  };
  const h: HSeg[] = [];
  const v: VSeg[] = [];
  for (const [k, ivs] of hm) {
    const sep = k.lastIndexOf('\u0000');
    const key = k.slice(0, sep);
    const y = Number(k.slice(sep + 1));
    for (const [x0, x1] of merge(ivs)) h.push({ y, x0, x1, key });
  }
  for (const [k, ivs] of vm) {
    const sep = k.lastIndexOf('\u0000');
    const key = k.slice(0, sep);
    const x = Number(k.slice(sep + 1));
    for (const [y0, y1] of merge(ivs)) v.push({ x, y0, y1, key });
  }
  return { h, v };
}

/**
 * Crossing points between horizontal and vertical segments of different nets, by a sweep over x
 * with the active horizontals kept sorted by y (output-sensitive).
 */
export function crossingPoints(lines: Polyline[]): { x: number; y: number; hKey: string }[] {
  return crossingPointsOf(segments(lines));
}

function crossingPointsOf({ h, v }: { h: HSeg[]; v: VSeg[] }): { x: number; y: number; hKey: string }[] {
  const eps = 0.5;
  type Ev = { x: number; kind: 0 | 1 | 2; i: number }; // 0 = H start, 1 = V query, 2 = H end
  const ev: Ev[] = [];
  h.forEach((s, i) => {
    ev.push({ x: s.x0 + eps, kind: 0, i });
    ev.push({ x: s.x1 - eps, kind: 2, i });
  });
  v.forEach((s, i) => ev.push({ x: s.x, kind: 1, i }));
  ev.sort((a, b) => a.x - b.x || a.kind - b.kind);
  // Active horizontals sorted by y.
  const ys: number[] = [];
  const ids: number[] = [];
  const find = (y: number) => {
    let lo = 0;
    let hi = ys.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (ys[m] < y) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const out: { x: number; y: number; hKey: string }[] = [];
  for (const e of ev) {
    if (e.kind === 0) {
      const at = find(h[e.i].y);
      ys.splice(at, 0, h[e.i].y);
      ids.splice(at, 0, e.i);
    } else if (e.kind === 2) {
      let at = find(h[e.i].y);
      while (at < ids.length && ids[at] !== e.i) at++;
      if (at < ids.length) {
        ys.splice(at, 1);
        ids.splice(at, 1);
      }
    } else {
      const t = v[e.i];
      for (let j = find(t.y0 + eps); j < ys.length && ys[j] < t.y1 - eps; j++) {
        const s = h[ids[j]];
        if (s.key === t.key) continue;
        // Strictly inside the horizontal (not at its ends).
        if (t.x <= s.x0 + eps || t.x >= s.x1 - eps) continue;
        out.push({ x: t.x, y: s.y, hKey: s.key });
      }
    }
  }
  return out;
}

/** Crossings and total length in one pass over the merged geometry. */
export function geometryMetrics(lines: Polyline[]): { points: { x: number; y: number; hKey: string }[]; length: number } {
  const segs = segments(lines);
  let length = 0;
  for (const s of segs.h) length += s.x1 - s.x0;
  for (const s of segs.v) length += s.y1 - s.y0;
  return { points: crossingPointsOf(segs), length: Math.round(length) };
}

export function countCrossings(lines: Polyline[]): number {
  return crossingPoints(lines).length;
}

/** Total drawn length, counting overlapping segments of the same net once. */
export function totalWireLength(lines: Polyline[]): number {
  const seen = new Set<string>();
  let len = 0;
  for (const l of lines) {
    for (let i = 0; i + 1 < l.points.length; i++) {
      const [ax, ay] = l.points[i];
      const [bx, by] = l.points[i + 1];
      const k = `${l.key}:${Math.min(ax, bx)},${Math.min(ay, by)},${Math.max(ax, bx)},${Math.max(ay, by)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      len += Math.abs(ax - bx) + Math.abs(ay - by);
    }
  }
  return Math.round(len);
}

/** Average number of bends per connection. */
export function bendsPerConnection(lines: Polyline[]): number {
  if (!lines.length) return 0;
  const b = lines.reduce((s, l) => s + Math.max(0, l.points.length - 2), 0);
  return +(b / lines.length).toFixed(2);
}

/** Junction points: where a wire endpoint lands inside another segment of the same net. */
export function junctionDots(lines: Polyline[]): [number, number][] {
  const { h, v } = segments(lines);
  const ends = new Map<string, [number, number, string]>();
  for (const l of lines) {
    for (const p of l.points) ends.set(`${l.key}:${p[0]},${p[1]}`, [p[0], p[1], l.key]);
  }
  const out = new Map<string, [number, number]>();
  for (const [, [x, y, key]] of ends) {
    let deg = 0;
    for (const s of h) if (s.key === key && Math.abs(s.y - y) < 0.5 && x >= s.x0 - 0.5 && x <= s.x1 + 0.5) deg += x > s.x0 + 0.5 && x < s.x1 - 0.5 ? 2 : 1;
    for (const s of v) if (s.key === key && Math.abs(s.x - x) < 0.5 && y >= s.y0 - 0.5 && y <= s.y1 + 0.5) deg += y > s.y0 + 0.5 && y < s.y1 - 0.5 ? 2 : 1;
    if (deg >= 3) out.set(`${x},${y}`, [x, y]);
  }
  return [...out.values()];
}
