// Generic high-DPI canvas line plot: linear/log axes, fills, regions, markers,
// a shared crosshair and hover callbacks. Fast enough to redraw every frame
// while scrubbing (NFR-5).
import { useEffect, useRef } from 'react';
import { scaleLinear, scaleLog, type ScaleContinuousNumeric } from 'd3-scale';
import { useCanvas, cssVar } from './canvas';

export interface Series {
  x: ArrayLike<number>;
  y: ArrayLike<number>;
  color: string;
  width?: number;
  dash?: number[];
  label?: string;
  /** Fill between this series and another y-array (or a constant). */
  fillTo?: ArrayLike<number> | number;
  fillColor?: string;
  /** Skip points where mask[i] is false. */
  mask?: ArrayLike<boolean>;
  points?: boolean;
}

export interface Region {
  x0: number;
  x1: number;
  color: string;
  label?: string;
}

export interface Marker {
  x: number;
  y: number;
  color: string;
  r?: number;
  label?: string;
}

export interface PlotProps {
  series: Series[];
  xLabel?: string;
  yLabel?: string;
  xLog?: boolean;
  yLog?: boolean;
  xDomain?: [number, number];
  yDomain?: [number, number];
  regions?: Region[];
  markers?: Marker[];
  vlines?: { x: number; color: string; dash?: number[]; label?: string }[];
  hlines?: { y: number; color: string; dash?: number[]; label?: string }[];
  crosshairX?: number | null;
  onHoverX?: (x: number | null) => void;
  onClickX?: (x: number) => void;
  legend?: boolean;
  title?: string;
  height?: number | string;
  className?: string;
  /** Extra drawing on top (in data coordinates through the provided scales). */
  overlay?: (ctx: CanvasRenderingContext2D, sx: Scale, sy: Scale, box: Box) => void;
  formatY?: (v: number) => string;
  formatX?: (v: number) => string;
  /** Minimum y-span (linear axes), so near-zero noise is not blown up. */
  minSpan?: number;
  testId?: string;
}

export type Scale = ScaleContinuousNumeric<number, number>;
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const PAD = { left: 58, right: 14, top: 12, bottom: 38 };

function extent(series: Series[], key: 'x' | 'y', log: boolean): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    const a = s[key];
    for (let i = 0; i < a.length; i++) {
      if (s.mask && !s.mask[i]) continue;
      const v = a[i];
      if (!Number.isFinite(v) || (log && v <= 0)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (key === 'y' && typeof s.fillTo === 'number' && (!log || s.fillTo > 0)) {
      lo = Math.min(lo, s.fillTo);
      hi = Math.max(hi, s.fillTo);
    }
  }
  if (!Number.isFinite(lo)) return log ? [1, 10] : [0, 1];
  if (lo === hi) {
    if (log) return [lo / 10, hi * 10];
    const d = Math.abs(lo) * 0.1 || 1;
    return [lo - d, hi + d];
  }
  if (log) return [lo, hi];
  const pad = (hi - lo) * 0.06;
  return [lo - pad, hi + pad];
}

export function fmtNum(v: number): string {
  const a = Math.abs(v);
  if (a === 0) return '0';
  if (a >= 1e4 || a < 1e-2) {
    const e = Math.floor(Math.log10(a));
    const m = v / 10 ** e;
    const ms = Math.abs(m - Math.round(m)) < 1e-9 ? String(Math.round(m)) : m.toFixed(1);
    return ms === '1' ? `1e${e}` : ms === '-1' ? `-1e${e}` : `${ms}e${e}`;
  }
  return Number(v.toPrecision(3)).toString();
}

export function Plot(props: PlotProps) {
  const hoverRef = useRef<number | null>(null);
  const scalesRef = useRef<{ sx: Scale; sy: Scale; box: Box } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const { canvasRef, wrapRef, redraw } = useCanvas((ctx, w, h) => {
    const p = propsRef.current;
    const box: Box = { left: PAD.left, top: PAD.top + (p.title ? 16 : 0), width: w - PAD.left - PAD.right, height: h - PAD.top - PAD.bottom - (p.title ? 16 : 0) };
    if (box.width < 20 || box.height < 20) return;
    const xd = p.xDomain ?? extent(p.series, 'x', !!p.xLog);
    let yd = p.yDomain ?? extent(p.series, 'y', !!p.yLog);
    if (!p.yDomain && !p.yLog && p.minSpan && yd[1] - yd[0] < p.minSpan) {
      const c = 0.5 * (yd[0] + yd[1]);
      yd = [c - p.minSpan / 2, c + p.minSpan / 2];
    }
    const sx: Scale = (p.xLog ? scaleLog() : scaleLinear()).domain(xd).range([box.left, box.left + box.width]);
    const sy: Scale = (p.yLog ? scaleLog() : scaleLinear()).domain(yd).range([box.top + box.height, box.top]);
    const nyt = Math.max(2, Math.min(6, Math.floor(box.height / 26)));
    if (!p.yDomain && !p.yLog) sy.nice(nyt);
    scalesRef.current = { sx, sy, box };
    const fg = cssVar('--fg');
    const muted = cssVar('--muted');
    const grid = cssVar('--grid');
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';

    // Title
    if (p.title) {
      ctx.fillStyle = fg;
      ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
      ctx.fillText(p.title, box.left, PAD.top + 4);
      ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    }
    // Regions
    for (const r of p.regions ?? []) {
      const a = Math.max(box.left, sx(r.x0));
      const b = Math.min(box.left + box.width, sx(r.x1));
      if (b <= a) continue;
      ctx.fillStyle = r.color;
      ctx.fillRect(a, box.top, b - a, box.height);
      if (r.label) {
        ctx.fillStyle = muted;
        ctx.textAlign = 'center';
        ctx.fillText(r.label, (a + b) / 2, box.top + 12);
        ctx.textAlign = 'left';
      }
    }
    // Grid + ticks
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = muted;
    const nxt = Math.max(2, Math.min(7, Math.floor(box.width / 70)));
    const xt = p.xLog ? sx.ticks(6).filter((t) => Math.abs(Math.log10(t) - Math.round(Math.log10(t))) < 1e-9) : sx.ticks(nxt);
    const yAll = sy.ticks(p.yLog ? 8 : nyt);
    let yt = p.yLog ? yAll.filter((t) => Math.abs(Math.log10(t) - Math.round(Math.log10(t))) < 1e-9) : yAll;
    const maxLog = Math.max(2, Math.floor(box.height / 22));
    if (p.yLog && yt.length > maxLog) {
      const step = Math.ceil(yt.length / maxLog);
      yt = yt.filter((_, i) => i % step === 0);
    }
    ctx.textAlign = 'center';
    for (const t of xt) {
      const X = Math.round(sx(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(X, box.top);
      ctx.lineTo(X, box.top + box.height);
      ctx.stroke();
      ctx.fillText((p.formatX ?? fmtNum)(t), X, box.top + box.height + 14);
    }
    ctx.textAlign = 'right';
    for (const t of yt) {
      const Y = Math.round(sy(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(box.left, Y);
      ctx.lineTo(box.left + box.width, Y);
      ctx.stroke();
      ctx.fillText((p.formatY ?? fmtNum)(t), box.left - 6, Y + 3.5);
    }
    ctx.textAlign = 'left';
    // Axis labels
    ctx.fillStyle = muted;
    if (p.xLabel) {
      ctx.textAlign = 'center';
      ctx.fillText(p.xLabel, box.left + box.width / 2, h - 6);
      ctx.textAlign = 'left';
    }
    if (p.yLabel) {
      ctx.save();
      ctx.translate(12, box.top + box.height / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.fillText(p.yLabel, 0, 0);
      ctx.restore();
    }
    // Clip plotting area
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.left, box.top, box.width, box.height);
    ctx.clip();
    const ok = (s: Series, i: number) => {
      const x = s.x[i];
      const y = s.y[i];
      return Number.isFinite(x) && Number.isFinite(y) && (!p.yLog || y > 0) && (!p.xLog || x > 0) && (!s.mask || s.mask[i]);
    };
    // Fills first
    for (const s of p.series) {
      if (s.fillTo === undefined) continue;
      ctx.fillStyle = s.fillColor ?? s.color;
      const n = s.x.length;
      let i = 0;
      while (i < n) {
        while (i < n && !ok(s, i)) i++;
        const start = i;
        while (i < n && ok(s, i)) i++;
        if (i - start < 2) continue;
        ctx.beginPath();
        for (let k = start; k < i; k++) {
          const X = sx(s.x[k]);
          const Y = sy(s.y[k]);
          if (k === start) ctx.moveTo(X, Y);
          else ctx.lineTo(X, Y);
        }
        for (let k = i - 1; k >= start; k--) {
          const base = typeof s.fillTo === 'number' ? s.fillTo : s.fillTo[k];
          ctx.lineTo(sx(s.x[k]), sy(base));
        }
        ctx.closePath();
        ctx.fill();
      }
    }
    // Lines
    for (const s of p.series) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width ?? 2;
      ctx.setLineDash(s.dash ?? []);
      ctx.lineJoin = 'round';
      ctx.beginPath();
      let pen = false;
      for (let i = 0; i < s.x.length; i++) {
        if (!ok(s, i)) {
          pen = false;
          continue;
        }
        const X = sx(s.x[i]);
        const Y = sy(s.y[i]);
        if (!pen) ctx.moveTo(X, Y);
        else ctx.lineTo(X, Y);
        pen = true;
      }
      if (s.width !== 0) ctx.stroke();
      if (s.points) {
        ctx.fillStyle = s.color;
        for (let i = 0; i < s.x.length; i++) {
          if (!ok(s, i)) continue;
          ctx.beginPath();
          ctx.arc(sx(s.x[i]), sy(s.y[i]), 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.setLineDash([]);
    for (const l of p.vlines ?? []) {
      const X = sx(l.x);
      ctx.strokeStyle = l.color;
      ctx.setLineDash(l.dash ?? [4, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(X, box.top);
      ctx.lineTo(X, box.top + box.height);
      ctx.stroke();
      if (l.label) {
        ctx.fillStyle = l.color;
        ctx.fillText(l.label, X + 4, box.top + 24);
      }
    }
    for (const l of p.hlines ?? []) {
      const Y = sy(l.y);
      ctx.strokeStyle = l.color;
      ctx.setLineDash(l.dash ?? [4, 4]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(box.left, Y);
      ctx.lineTo(box.left + box.width, Y);
      ctx.stroke();
      if (l.label) {
        ctx.fillStyle = l.color;
        ctx.textAlign = 'right';
        ctx.fillText(l.label, box.left + box.width - 4, Y - 4);
        ctx.textAlign = 'left';
      }
    }
    ctx.setLineDash([]);
    p.overlay?.(ctx, sx, sy, box);
    // Markers
    for (const m of p.markers ?? []) {
      if (!Number.isFinite(m.y) || (p.yLog && m.y <= 0)) continue;
      const X = sx(m.x);
      const Y = sy(m.y);
      ctx.fillStyle = m.color;
      ctx.strokeStyle = cssVar('--bg');
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(X, Y, m.r ?? 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (m.label) {
        ctx.fillStyle = fg;
        ctx.fillText(m.label, X + 8, Y - 8);
      }
    }
    // Crosshair
    const cx = p.crosshairX ?? hoverRef.current;
    if (cx !== null && cx !== undefined && Number.isFinite(cx)) {
      const X = sx(cx);
      if (X >= box.left && X <= box.left + box.width) {
        ctx.strokeStyle = cssVar('--crosshair');
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(X, box.top);
        ctx.lineTo(X, box.top + box.height);
        ctx.stroke();
      }
    }
    ctx.restore();
    // Frame
    ctx.strokeStyle = grid;
    ctx.strokeRect(box.left + 0.5, box.top + 0.5, box.width - 1, box.height - 1);
    // Legend
    if (p.legend) {
      const items = p.series.filter((s) => s.label);
      let x = box.left + 8;
      const y = box.top + 14;
      ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
      for (const s of items) {
        const tw = ctx.measureText(s.label!).width;
        ctx.fillStyle = cssVar('--legend-bg');
        ctx.fillRect(x - 4, y - 10, tw + 26, 15);
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2.5;
        ctx.setLineDash(s.dash ?? []);
        ctx.beginPath();
        ctx.moveTo(x, y - 3);
        ctx.lineTo(x + 14, y - 3);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = fg;
        ctx.fillText(s.label!, x + 18, y + 1);
        x += tw + 34;
      }
    }
  });

  useEffect(() => {
    redraw();
  });

  const toX = (e: React.PointerEvent | React.MouseEvent) => {
    const s = scalesRef.current;
    const c = canvasRef.current;
    if (!s || !c) return null;
    const r = c.getBoundingClientRect();
    const X = e.clientX - r.left;
    if (X < s.box.left || X > s.box.left + s.box.width) return null;
    return s.sx.invert(X);
  };

  return (
    <div ref={wrapRef} className={`plot ${props.className ?? ''}`} style={{ height: props.height ?? '100%' }} data-testid={props.testId}>
      <canvas
        ref={canvasRef}
        onPointerMove={(e) => {
          const x = toX(e);
          hoverRef.current = x;
          props.onHoverX?.(x);
          if (!props.onHoverX) redraw();
          if (e.buttons === 1 && x !== null) props.onClickX?.(x);
        }}
        onPointerLeave={() => {
          hoverRef.current = null;
          props.onHoverX?.(null);
          redraw();
        }}
        onPointerDown={(e) => {
          const x = toX(e);
          if (x !== null) props.onClickX?.(x);
        }}
      />
    </div>
  );
}
