// Tensor-grid helpers for 2D results: bilinear sampling, cutlines, streamlines
// and iso-contours.
import type { DeviceInfo, Fields } from '../physics/types';
import type { BandData } from './BandDiagram';

export function findCell(axis: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = axis.length - 1;
  if (v <= axis[0]) return 0;
  if (v >= axis[hi]) return hi - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (axis[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}

export class Grid {
  nx: number;
  ny: number;
  xs: number[];
  ys: number[];
  /** Cell region (0 semi, 1 oxide, 2 void). */
  regions: number[];
  constructor(public info: DeviceInfo) {
    this.nx = info.nx;
    this.ny = info.ny;
    this.xs = info.x_um;
    this.ys = info.y_um;
    this.regions = info.regions;
  }

  cellRegion(x: number, y: number): number {
    const i = findCell(this.xs, x);
    const j = findCell(this.ys, y);
    return this.regions[j * (this.nx - 1) + i];
  }

  /** Node is in (touches) the semiconductor. */
  nodeSemi(i: number, j: number): boolean {
    const nx = this.nx;
    for (const [ci, cj] of [
      [i - 1, j - 1],
      [i, j - 1],
      [i - 1, j],
      [i, j],
    ]) {
      if (ci >= 0 && cj >= 0 && ci < nx - 1 && cj < this.ny - 1 && this.regions[cj * (nx - 1) + ci] === 0) return true;
    }
    return false;
  }

  sample(v: ArrayLike<number>, x: number, y: number): number {
    const i = findCell(this.xs, x);
    const j = findCell(this.ys, y);
    const tx = Math.min(1, Math.max(0, (x - this.xs[i]) / (this.xs[i + 1] - this.xs[i])));
    const ty = Math.min(1, Math.max(0, (y - this.ys[j]) / (this.ys[j + 1] - this.ys[j])));
    const k = j * this.nx + i;
    const a = v[k];
    const b = v[k + 1];
    const c = v[k + this.nx];
    const d = v[k + this.nx + 1];
    return (1 - ty) * ((1 - tx) * a + tx * b) + ty * ((1 - tx) * c + tx * d);
  }

  /** Log-domain bilinear sampling for strictly positive quantities (densities). */
  sampleLog(v: ArrayLike<number>, x: number, y: number): number {
    const i = findCell(this.xs, x);
    const j = findCell(this.ys, y);
    const tx = Math.min(1, Math.max(0, (x - this.xs[i]) / (this.xs[i + 1] - this.xs[i])));
    const ty = Math.min(1, Math.max(0, (y - this.ys[j]) / (this.ys[j + 1] - this.ys[j])));
    const k = j * this.nx + i;
    const L = (q: number) => Math.log(Math.max(q, 1e-30));
    const val = (1 - ty) * ((1 - tx) * L(v[k]) + tx * L(v[k + 1])) + ty * ((1 - tx) * L(v[k + this.nx]) + tx * L(v[k + this.nx + 1]));
    return Math.exp(val);
  }

  /** 1D band-diagram data along a cutline (FR-23). `s` is the distance in µm. */
  cut(f: Fields, c: { x0: number; y0: number; x1: number; y1: number }, samples = 240): BandData & { s: number[]; xy: [number, number][] } {
    const len = Math.hypot(c.x1 - c.x0, c.y1 - c.y0) || 1e-9;
    const out = {
      x: [] as number[],
      s: [] as number[],
      xy: [] as [number, number][],
      semi: [] as boolean[],
      ec: [] as number[],
      ev: [] as number[],
      ei: [] as number[],
      efn: [] as number[],
      efp: [] as number[],
      n: [] as number[],
      p: [] as number[],
      netDoping: [] as number[],
      jn: [] as number[],
      jp: [] as number[],
    };
    // Cluster samples near the surface (y ≈ 0) where vertical cuts need resolution.
    for (let k = 0; k < samples; k++) {
      let t = k / (samples - 1);
      if (Math.abs(c.x1 - c.x0) < 1e-9) t = t * t;
      const x = c.x0 + t * (c.x1 - c.x0);
      const y = c.y0 + t * (c.y1 - c.y0);
      const semi = this.cellRegion(x, y) === 0;
      out.x.push(t * len);
      out.s.push(t * len);
      out.xy.push([x, y]);
      out.semi.push(semi);
      out.ec.push(this.sample(f.ec, x, y));
      out.ev.push(this.sample(f.ev, x, y));
      out.ei.push(this.sample(f.ei, x, y));
      out.efn.push(this.sample(f.efn, x, y));
      out.efp.push(this.sample(f.efp, x, y));
      out.n.push(semi ? this.sampleLog(f.n, x, y) : 0);
      out.p.push(semi ? this.sampleLog(f.p, x, y) : 0);
      out.netDoping.push(this.sample(this.info.net_doping, x, y));
      const dir = [(c.x1 - c.x0) / len, (c.y1 - c.y0) / len];
      out.jn.push(this.sample(f.jn_x, x, y) * dir[0] + this.sample(f.jn_y, x, y) * dir[1]);
      out.jp.push(this.sample(f.jp_x, x, y) * dir[0] + this.sample(f.jp_y, x, y) * dir[1]);
    }
    return out;
  }

  /**
   * Streamlines of a vector field, seeded on a vertical line at `xSeed` so that
   * equal flux passes between neighbouring lines (line density ∝ |J|).
   */
  streamlines(jx: ArrayLike<number>, jy: ArrayLike<number>, xSeed: number, count = 14): [number, number][][] {
    const ys = this.ys.filter((y) => y >= 0);
    const flux: number[] = [0];
    for (let k = 1; k < ys.length; k++) {
      const a = Math.abs(this.sample(jx, xSeed, ys[k - 1]));
      const b = Math.abs(this.sample(jx, xSeed, ys[k]));
      flux.push(flux[k - 1] + 0.5 * (a + b) * (ys[k] - ys[k - 1]));
    }
    const total = flux[flux.length - 1];
    if (!(total > 0)) return [];
    const lines: [number, number][][] = [];
    for (let s = 0; s < count; s++) {
      const target = ((s + 0.5) / count) * total;
      const k = Math.max(1, flux.findIndex((v) => v >= target));
      const t = (target - flux[k - 1]) / (flux[k] - flux[k - 1] || 1);
      const y0 = ys[k - 1] + t * (ys[k] - ys[k - 1]);
      const fwd = this.trace(jx, jy, xSeed, y0, 1);
      const back = this.trace(jx, jy, xSeed, y0, -1);
      lines.push([...back.reverse(), ...fwd.slice(1)]);
    }
    return lines;
  }

  private trace(jx: ArrayLike<number>, jy: ArrayLike<number>, x: number, y: number, sgn: number): [number, number][] {
    const pts: [number, number][] = [[x, y]];
    const xmin = this.xs[0];
    const xmax = this.xs[this.nx - 1];
    const ymax = this.ys[this.ny - 1];
    for (let step = 0; step < 3000; step++) {
      const i = findCell(this.xs, x);
      const j = findCell(this.ys, y);
      const h = 0.4 * Math.min(this.xs[i + 1] - this.xs[i], this.ys[j + 1] - this.ys[j]);
      const vx = this.sample(jx, x, y);
      const vy = this.sample(jy, x, y);
      const m = Math.hypot(vx, vy);
      if (!(m > 0)) break;
      const mx = x + 0.5 * sgn * h * (vx / m);
      const my = y + 0.5 * sgn * h * (vy / m);
      const wx = this.sample(jx, mx, my);
      const wy = this.sample(jy, mx, my);
      const mm = Math.hypot(wx, wy);
      if (!(mm > 0)) break;
      x += sgn * h * (wx / mm);
      y += sgn * h * (wy / mm);
      if (x <= xmin || x >= xmax || y >= ymax || y < 0 || this.cellRegion(x, y) !== 0) break;
      pts.push([x, y]);
      // Stop on reaching a contact (top surface outside the oxide).
      if (y < 1e-4 && this.cellRegion(x, -1e-6) === 2) break;
    }
    return pts;
  }

  /** Marching-squares iso-line of a node field at level 0 (e.g. metallurgical junction). */
  contour(v: ArrayLike<number>, level = 0): [number, number][][] {
    const segs: [number, number][][] = [];
    const nx = this.nx;
    for (let j = 0; j < this.ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        if (this.regions[j * (nx - 1) + i] !== 0) continue;
        const k = j * nx + i;
        const c = [v[k] - level, v[k + 1] - level, v[k + nx + 1] - level, v[k + nx] - level];
        const P: [number, number][] = [
          [this.xs[i], this.ys[j]],
          [this.xs[i + 1], this.ys[j]],
          [this.xs[i + 1], this.ys[j + 1]],
          [this.xs[i], this.ys[j + 1]],
        ];
        const cross: [number, number][] = [];
        for (let e = 0; e < 4; e++) {
          const a = c[e];
          const b = c[(e + 1) % 4];
          if ((a < 0) !== (b < 0)) {
            const t = a / (a - b);
            const pa = P[e];
            const pb = P[(e + 1) % 4];
            cross.push([pa[0] + t * (pb[0] - pa[0]), pa[1] + t * (pb[1] - pa[1])]);
          }
        }
        if (cross.length >= 2) segs.push([cross[0], cross[1]]);
        if (cross.length === 4) segs.push([cross[2], cross[3]]);
      }
    }
    return segs;
  }
}
