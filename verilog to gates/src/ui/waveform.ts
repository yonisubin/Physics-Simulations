import { LX, formatBits } from '../common/logic';

export interface WaveRow {
  name: string;
  nets: number[];
  /** Added by the user (removable) vs. a port. */
  user?: boolean;
}

interface NetHistory {
  t: number[];
  v: number[];
}

/** Timing diagram on a canvas: zoomable to picoseconds, glitches shaded, violations marked. */
export class WaveformView {
  rows: WaveRow[] = [];
  private hist = new Map<number, NetHistory>();
  private initial = new Map<number, number>();
  private t0 = 0;
  private t1 = 1000;
  now = 0;
  private glitches: { nets: Set<number>; from: number; to: number }[] = [];
  private violations: { time: number; kind: string }[] = [];
  private follow = true;
  private readonly LABEL = 120;
  private readonly ROW = 22;
  private readonly AXIS = 20;

  constructor(private canvas: HTMLCanvasElement) {
    new ResizeObserver(() => this.draw()).observe(canvas);
    let drag: { x: number; t0: number; t1: number } | null = null;
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left - this.LABEL;
      const w = r.width - this.LABEL;
      if (w <= 0) return;
      const tc = this.t0 + ((this.t1 - this.t0) * Math.max(0, x)) / w;
      const f = Math.exp(e.deltaY * 0.0015);
      const span = Math.max(2, Math.min(1e12, (this.t1 - this.t0) * f));
      this.t0 = tc - ((tc - this.t0) / (this.t1 - this.t0)) * span;
      this.t1 = this.t0 + span;
      this.follow = false;
      this.draw();
    }, { passive: false });
    canvas.addEventListener('pointerdown', (e) => (drag = { x: e.clientX, t0: this.t0, t1: this.t1 }));
    window.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const w = canvas.getBoundingClientRect().width - this.LABEL;
      const dt = ((e.clientX - drag.x) / Math.max(1, w)) * (drag.t1 - drag.t0);
      this.t0 = drag.t0 - dt;
      this.t1 = drag.t1 - dt;
      this.follow = false;
      this.draw();
    });
    window.addEventListener('pointerup', () => (drag = null));
    canvas.addEventListener('dblclick', () => this.fit());
  }

  /** Forget all history and start from the given net values. */
  reset(values: Uint8Array, now: number): void {
    this.hist.clear();
    this.initial.clear();
    values.forEach((v, i) => this.initial.set(i, v));
    this.glitches = [];
    this.violations = [];
    this.now = now;
    this.t0 = Math.max(0, now - 500);
    this.t1 = now + 500;
    this.follow = true;
    this.draw();
  }

  addTransitions(net: Int32Array, time: Float64Array, value: Uint8Array, now: number): void {
    for (let i = 0; i < net.length; i++) {
      let h = this.hist.get(net[i]);
      if (!h) this.hist.set(net[i], (h = { t: [], v: [] }));
      h.t.push(time[i]);
      h.v.push(value[i]);
    }
    this.now = now;
    if (this.follow) {
      const span = Math.max(this.t1 - this.t0, 200);
      if (now > this.t1 - span * 0.05) {
        this.t1 = now + span * 0.1;
        this.t0 = this.t1 - span;
      }
    }
    this.draw();
  }

  addGlitch(nets: number[], from: number, to: number): void {
    this.glitches.push({ nets: new Set(nets), from, to });
    this.draw();
  }

  addViolation(time: number, kind: string): void {
    this.violations.push({ time, kind });
  }

  fit(): void {
    let lo = Infinity;
    let hi = -Infinity;
    for (const r of this.rows) for (const n of r.nets) {
      const h = this.hist.get(n);
      if (h && h.t.length) {
        lo = Math.min(lo, h.t[0]);
        hi = Math.max(hi, h.t[h.t.length - 1]);
      }
    }
    if (lo === Infinity) {
      lo = 0;
      hi = Math.max(this.now, 1000);
    }
    const pad = Math.max(20, (hi - lo) * 0.05);
    this.t0 = lo - pad;
    this.t1 = hi + pad;
    this.follow = true;
    this.draw();
  }

  /** Value of a net at time t. */
  private valueAt(net: number, t: number): number {
    const h = this.hist.get(net);
    let v = this.initial.get(net) ?? LX;
    if (!h) return v;
    // binary search last transition <= t
    let lo = 0;
    let hi = h.t.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (h.t[m] <= t) lo = m + 1;
      else hi = m;
    }
    if (lo > 0) v = h.v[lo - 1];
    return v;
  }

  draw(): void {
    const c = this.canvas;
    const r = c.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.floor(r.width * dpr);
    c.height = Math.floor(r.height * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(document.documentElement);
    const col = (v: string) => css.getPropertyValue(v).trim() || '#888';
    ctx.fillStyle = col('--panel');
    ctx.fillRect(0, 0, r.width, r.height);
    const W = r.width - this.LABEL;
    const xOf = (t: number) => this.LABEL + ((t - this.t0) / (this.t1 - this.t0)) * W;
    // Axis
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = col('--muted');
    ctx.strokeStyle = col('--border');
    const span = this.t1 - this.t0;
    const step = niceStep(span / 8);
    ctx.beginPath();
    for (let t = Math.ceil(this.t0 / step) * step; t <= this.t1; t += step) {
      const x = xOf(t);
      ctx.moveTo(x + 0.5, this.AXIS - 4);
      ctx.lineTo(x + 0.5, r.height);
      ctx.fillText(fmtTime(t), x + 3, 11);
    }
    ctx.stroke();
    // Glitch shading
    for (const g of this.glitches) {
      this.rows.forEach((row, i) => {
        if (!row.nets.some((n) => g.nets.has(n))) return;
        const y = this.AXIS + i * this.ROW;
        ctx.fillStyle = 'rgba(220, 38, 38, 0.16)';
        ctx.fillRect(xOf(g.from), y + 1, Math.max(2, xOf(g.to) - xOf(g.from)), this.ROW - 2);
      });
    }
    // Rows
    this.rows.forEach((row, i) => {
      const y = this.AXIS + i * this.ROW;
      const yTop = y + 4;
      const yBot = y + this.ROW - 4;
      ctx.fillStyle = col('--text');
      ctx.fillText(row.name.length > 18 ? row.name.slice(0, 17) + '…' : row.name, 6, y + this.ROW / 2 + 3);
      ctx.strokeStyle = col('--border');
      ctx.beginPath();
      ctx.moveTo(0, y + this.ROW + 0.5);
      ctx.lineTo(r.width, y + this.ROW + 0.5);
      ctx.stroke();
      // Collect change times across bits within the window.
      const times = new Set<number>();
      for (const n of row.nets) {
        const h = this.hist.get(n);
        if (!h) continue;
        for (const t of h.t) if (t > this.t0 && t < this.t1) times.add(t);
      }
      const ts = [this.t0, ...[...times].sort((a, b) => a - b), Math.min(this.t1, Math.max(this.now, this.t0))];
      ctx.save();
      ctx.beginPath();
      ctx.rect(this.LABEL, y, W, this.ROW);
      ctx.clip();
      if (row.nets.length === 1) {
        ctx.lineWidth = 1.5;
        for (let k = 0; k + 1 < ts.length; k++) {
          const v = this.valueAt(row.nets[0], ts[k]);
          const xa = xOf(ts[k]);
          const xb = xOf(ts[k + 1]);
          if (v > 1) {
            ctx.fillStyle = 'rgba(220, 38, 38, 0.25)';
            ctx.fillRect(xa, yTop, xb - xa, yBot - yTop);
            continue;
          }
          ctx.strokeStyle = v === 1 ? col('--wire1') : col('--wire0');
          ctx.beginPath();
          const yy = v === 1 ? yTop : yBot;
          ctx.moveTo(xa, yy);
          ctx.lineTo(xb, yy);
          const vn = k + 2 < ts.length ? this.valueAt(row.nets[0], ts[k + 1]) : v;
          if (vn !== v && vn <= 1) ctx.lineTo(xb, vn === 1 ? yTop : yBot);
          ctx.stroke();
        }
      } else {
        ctx.lineWidth = 1.2;
        for (let k = 0; k + 1 < ts.length; k++) {
          const bits = row.nets.map((n) => this.valueAt(n, ts[k]));
          const xa = xOf(ts[k]);
          const xb = xOf(ts[k + 1]);
          const anyX = bits.some((b) => b > 1);
          ctx.strokeStyle = anyX ? col('--wirex') : col('--wirebus');
          ctx.fillStyle = anyX ? 'rgba(220, 38, 38, 0.15)' : 'transparent';
          const m = Math.min(3, (xb - xa) / 2);
          ctx.beginPath();
          ctx.moveTo(xa, (yTop + yBot) / 2);
          ctx.lineTo(xa + m, yTop);
          ctx.lineTo(xb - m, yTop);
          ctx.lineTo(xb, (yTop + yBot) / 2);
          ctx.lineTo(xb - m, yBot);
          ctx.lineTo(xa + m, yBot);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          const label = formatBits(bits, 'hex');
          if (xb - xa > ctx.measureText(label).width + 8) {
            ctx.fillStyle = col('--text');
            ctx.fillText(label, xa + 5, y + this.ROW / 2 + 3);
          }
        }
      }
      ctx.restore();
    });
    // Violations and "now" marker
    for (const v of this.violations) {
      if (v.time < this.t0 || v.time > this.t1) continue;
      const x = xOf(v.time);
      ctx.strokeStyle = col('--bad');
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x, this.AXIS);
      ctx.lineTo(x, r.height);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col('--bad');
      ctx.fillText(v.kind, x + 3, this.AXIS + 10);
    }
    const xn = xOf(this.now);
    if (xn >= this.LABEL && xn <= r.width) {
      ctx.strokeStyle = col('--accent');
      ctx.beginPath();
      ctx.moveTo(xn + 0.5, this.AXIS - 6);
      ctx.lineTo(xn + 0.5, r.height);
      ctx.stroke();
    }
  }
}

function niceStep(x: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.max(x, 1e-9)));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

export function fmtTime(ps: number): string {
  const a = Math.abs(ps);
  if (a >= 1e6) return `${+(ps / 1e6).toFixed(3)} µs`;
  if (a >= 1e3) return `${+(ps / 1e3).toFixed(3)} ns`;
  return `${+ps.toFixed(1)} ps`;
}
