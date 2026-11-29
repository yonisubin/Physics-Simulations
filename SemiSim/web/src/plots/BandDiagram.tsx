// The signature view: energy-band diagram of a 1D device (or a 1D cut of the
// MOSFET) with animated carriers, depletion/inversion shading, the oxide and
// gate for MOS structures, and explanatory annotations.
import { useEffect, useMemo, useRef } from 'react';
import { useCanvas, cssVar } from './canvas';
import { CarrierCloud, displaySpeed, velocityFromCurrent, weight } from './particles';
import type { PosAxis } from './axis';
import { niceTicks } from './axis';
import { sci, fixed } from '../physics/format';

export interface BandData {
  /** Positions (µm) of the samples, ascending. */
  x: ArrayLike<number>;
  /** Sample lies in the semiconductor. */
  semi: ArrayLike<boolean>;
  ec: ArrayLike<number>;
  ev: ArrayLike<number>;
  ei: ArrayLike<number>;
  efn: ArrayLike<number>;
  efp: ArrayLike<number>;
  n: ArrayLike<number>;
  p: ArrayLike<number>;
  netDoping: ArrayLike<number>;
  jn?: ArrayLike<number>;
  jp?: ArrayLike<number>;
}

export interface BandDiagramProps {
  data: BandData;
  axis: PosAxis;
  yRange: [number, number];
  kind: 'diode' | 'moscap' | 'cut';
  hoverX?: number | null;
  onHover?: (x: number | null) => void;
  particles?: boolean;
  /** Gate Fermi level (eV) for MOS structures. */
  gateLevel?: number | null;
  highlight?: { x0: number; x1: number; label: string } | null;
  annotations?: boolean;
  /** Log10 of the highest doping (sets the particle density scale). */
  topDecade: number;
  xLabel?: string;
  /** Draw a tick for every mesh node (FR-11). */
  meshNodes?: ArrayLike<number> | null;
  testId?: string;
}

const PAD = { left: 56, right: 58, top: 26, bottom: 32 };

interface Segment {
  i0: number;
  i1: number;
}

/** Runs of consecutive indices where `pred` holds. */
function runs(n: number, pred: (i: number) => boolean): Segment[] {
  const out: Segment[] = [];
  let i = 0;
  while (i < n) {
    while (i < n && !pred(i)) i++;
    const s = i;
    while (i < n && pred(i)) i++;
    if (i > s) out.push({ i0: s, i1: i - 1 });
  }
  return out;
}

export function BandDiagram(props: BandDiagramProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const electrons = useMemo(() => new CarrierCloud(260), []);
  const holes = useMemo(() => new CarrierCloud(260), []);
  const lastT = useRef(0);
  const range = useRef<[number, number] | null>(null);

  // Particle model: density weights and display velocities from the fields.
  useEffect(() => {
    const { data, axis, topDecade } = props;
    const idx: number[] = [];
    for (let i = 0; i < data.x.length; i++) if (data.semi[i]) idx.push(i);
    const u = idx.map((i) => axis.fwd(data.x[i]));
    const mk = (dens: ArrayLike<number>, j: ArrayLike<number> | undefined, electron: boolean) => ({
      u,
      w: idx.map((i) => weight(dens[i], topDecade)),
      v: idx.map((i) => (j ? displaySpeed(velocityFromCurrent(j[i], dens[i], electron)) : 0)),
    });
    electrons.setModel(mk(data.n, data.jn, true));
    holes.setModel(mk(data.p, data.jp, false));
  }, [props.data, props.axis, props.topDecade, electrons, holes]);

  const redrawRef = useRef<() => void>(() => {});
  const { canvasRef, wrapRef, redraw } = useCanvas((ctx, w, h) => {
    const p = propsRef.current;
    const { data, axis } = p;
    const box = { l: PAD.left, t: PAD.top, w: w - PAD.left - PAD.right, h: h - PAD.top - PAD.bottom };
    if (box.w < 40 || box.h < 40) return;
    // Ease the energy window toward the target so scrubbing feels smooth.
    const tgt = p.yRange;
    const cur = range.current ?? tgt;
    const k = 0.18;
    const next: [number, number] = [cur[0] + k * (tgt[0] - cur[0]), cur[1] + k * (tgt[1] - cur[1])];
    const settled = Math.abs(next[0] - tgt[0]) + Math.abs(next[1] - tgt[1]) < 1e-3;
    range.current = settled ? tgt : next;
    if (!settled && !p.particles) requestAnimationFrame(() => redrawRef.current());
    const [ymin, ymax] = range.current;
    const X = (x: number) => box.l + axis.fwd(x) * box.w;
    const Y = (e: number) => box.t + ((ymax - e) / (ymax - ymin)) * box.h;
    const n = data.x.length;
    const fg = cssVar('--fg');
    const muted = cssVar('--muted');
    const eCol = cssVar('--electron');
    const hCol = cssVar('--hole');
    const band = cssVar('--band');
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';

    // Grid
    ctx.strokeStyle = cssVar('--grid');
    ctx.lineWidth = 1;
    ctx.fillStyle = muted;
    ctx.textAlign = 'right';
    for (const t of niceTicks(ymin, ymax, 6)) {
      const yy = Math.round(Y(t)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(box.l, yy);
      ctx.lineTo(box.l + box.w, yy);
      ctx.stroke();
      ctx.fillText(fixed(t, Math.abs(ymax - ymin) < 2 ? 2 : 1), box.l - 6, yy + 3.5);
    }
    ctx.textAlign = 'center';
    for (const t of axis.ticks()) {
      const xx = Math.round(X(t.x)) + 0.5;
      if (xx < box.l - 1 || xx > box.l + box.w + 1) continue;
      ctx.beginPath();
      ctx.moveTo(xx, box.t + box.h);
      ctx.lineTo(xx, box.t + box.h + 4);
      ctx.stroke();
      ctx.fillText(t.label, xx, box.t + box.h + 16);
    }
    ctx.save();
    ctx.translate(14, box.t + box.h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('Energy (eV)', 0, 0);
    ctx.restore();
    ctx.fillText(p.xLabel ?? (axis.unit === 'µm' ? 'x (µm)' : 'depth below the gate oxide (stretched axis)'), box.l + box.w / 2, h - 4);

    ctx.save();
    ctx.beginPath();
    ctx.rect(box.l, box.t, box.w, box.h);
    ctx.clip();

    // Doping-type tint and labels
    const semiRuns = runs(n, (i) => !!data.semi[i]);
    for (const r of semiRuns) {
      for (const sgn of [1, -1]) {
        for (const seg of runs(r.i1 - r.i0 + 1, (k) => Math.sign(data.netDoping[r.i0 + k]) === sgn)) {
          const a = X(data.x[r.i0 + seg.i0]);
          const b = X(data.x[r.i0 + seg.i1]);
          ctx.fillStyle = sgn > 0 ? eCol : hCol;
          ctx.globalAlpha = 0.045;
          ctx.fillRect(a, box.t, b - a, box.h);
          ctx.globalAlpha = 1;
          if (b - a > 60 && p.kind !== 'cut') {
            ctx.fillStyle = sgn > 0 ? eCol : hCol;
            ctx.textAlign = 'center';
            ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
            ctx.fillText(sgn > 0 ? 'n-type' : 'p-type', (a + b) / 2, box.t + 14);
            ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
          }
        }
      }
    }

    // Depletion and inversion regions
    const depleted = (i: number) =>
      !!data.semi[i] && Math.abs(data.netDoping[i]) > 0 && Math.max(data.n[i], data.p[i]) < 0.5 * Math.abs(data.netDoping[i]);
    for (const seg of runs(n, depleted)) {
      const a = X(data.x[seg.i0]);
      const b = X(data.x[seg.i1]);
      if (b - a < 2) continue;
      ctx.fillStyle = cssVar('--depletion');
      ctx.fillRect(a, box.t, b - a, box.h);
      if (p.annotations !== false && b - a > 46) {
        ctx.fillStyle = cssVar('--accent');
        ctx.textAlign = 'center';
        const wum = data.x[seg.i1] - data.x[seg.i0];
        ctx.fillText(`depletion ${wum >= 0.1 ? wum.toFixed(2) + ' µm' : (wum * 1e3).toFixed(0) + ' nm'}`, (a + b) / 2, box.t + box.h - 8);
      }
    }
    const inverted = (i: number) =>
      !!data.semi[i] && ((data.netDoping[i] < 0 && data.n[i] > data.p[i] && data.n[i] > 1e12) || (data.netDoping[i] > 0 && data.p[i] > data.n[i] && data.p[i] > 1e12));
    if (p.kind !== 'diode') {
      for (const seg of runs(n, inverted)) {
        const a = X(data.x[seg.i0]);
        const b = Math.max(X(data.x[seg.i1]), a + 3);
        const minority = data.netDoping[seg.i0] < 0 ? eCol : hCol;
        ctx.fillStyle = minority;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(a, box.t, b - a, box.h);
        ctx.globalAlpha = 1;
        if (p.annotations !== false) {
          ctx.fillStyle = minority;
          ctx.textAlign = 'left';
          ctx.fillText('inversion layer', b + 4, box.t + 44);
        }
      }
    }

    // Highlight band (lessons)
    if (p.highlight) {
      const a = X(p.highlight.x0);
      const b = X(p.highlight.x1);
      ctx.strokeStyle = cssVar('--warn');
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 2;
      ctx.strokeRect(a, box.t + 2, b - a, box.h - 4);
      ctx.setLineDash([]);
      ctx.fillStyle = cssVar('--warn');
      ctx.textAlign = 'center';
      ctx.fillText(p.highlight.label, (a + b) / 2, box.t + box.h - 8);
    }

    // Gate metal and oxide (MOS)
    if (axis.oxide) {
      const [o0, o1] = axis.oxide;
      const xo0 = X(o0);
      const xo1 = X(o1);
      ctx.fillStyle = cssVar('--oxide');
      ctx.fillRect(xo0, box.t, xo1 - xo0, box.h);
      ctx.strokeStyle = cssVar('--oxide-line');
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1;
      for (let k = -box.h; k < xo1 - xo0; k += 9) {
        ctx.beginPath();
        ctx.moveTo(xo0 + k, box.t + box.h);
        ctx.lineTo(xo0 + k + box.h, box.t);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = cssVar('--oxide-line');
      ctx.textAlign = 'center';
      ctx.fillText('SiO₂', (xo0 + xo1) / 2, box.t + 14);
      if (axis.gateFrac > 0) {
        const g1 = box.l + axis.gateFrac * box.w;
        const grad = ctx.createLinearGradient(box.l, 0, g1, 0);
        grad.addColorStop(0, cssVar('--panel-2'));
        grad.addColorStop(1, cssVar('--border'));
        ctx.fillStyle = grad;
        ctx.fillRect(box.l, box.t, g1 - box.l, box.h);
        ctx.fillStyle = fg;
        ctx.fillText('gate', (box.l + g1) / 2, box.t + 14);
        if (p.gateLevel !== undefined && p.gateLevel !== null) {
          const yg = Y(p.gateLevel);
          ctx.strokeStyle = cssVar('--accent');
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(box.l, yg);
          ctx.lineTo(g1, yg);
          ctx.stroke();
          ctx.fillStyle = cssVar('--accent');
          ctx.fillText('E_F,gate', (box.l + g1) / 2, yg - 6);
        }
      }
      // Potential drop across the oxide (intrinsic level continued through it).
      ctx.strokeStyle = cssVar('--ei');
      ctx.setLineDash([2, 3]);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < n; i++) {
        if (data.x[i] > 0) break;
        const xx = X(data.x[i]);
        const yy = Y(data.ei[i]);
        if (!started) ctx.moveTo(xx, yy);
        else ctx.lineTo(xx, yy);
        started = true;
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Band fills
    for (const r of semiRuns) {
      if (r.i1 - r.i0 < 1) continue;
      const fills: [ArrayLike<number>, number, string][] = [
        [data.ec, box.t, eCol],
        [data.ev, box.t + box.h, hCol],
      ];
      for (const [edge, lim, col] of fills) {
        ctx.beginPath();
        ctx.moveTo(X(data.x[r.i0]), lim);
        for (let i = r.i0; i <= r.i1; i++) ctx.lineTo(X(data.x[i]), Y(edge[i]));
        ctx.lineTo(X(data.x[r.i1]), lim);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, box.t, 0, box.t + box.h);
        if (lim === box.t) {
          g.addColorStop(0, 'transparent');
          g.addColorStop(0.5, col);
        } else {
          g.addColorStop(0.5, col);
          g.addColorStop(1, 'transparent');
        }
        ctx.fillStyle = g;
        ctx.globalAlpha = 0.13;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }

    const line = (arr: ArrayLike<number>, color: string, width: number, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.lineJoin = 'round';
      for (const r of semiRuns) {
        ctx.beginPath();
        for (let i = r.i0; i <= r.i1; i++) {
          const xx = X(data.x[i]);
          const yy = Y(arr[i]);
          if (i === r.i0) ctx.moveTo(xx, yy);
          else ctx.lineTo(xx, yy);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
    };

    // Particles (between fills and lines so the band edges stay crisp)
    if (p.particles) {
      const s = { e: electrons, h: holes };
      for (const [cloud, isE] of [[s.e, true], [s.h, false]] as const) {
        const col = isE ? eCol : hCol;
        ctx.fillStyle = col;
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        for (let i = 0; i < cloud.capacity; i++) {
          if (!cloud.alive[i]) continue;
          const uu = cloud.u[i];
          const xx = box.l + uu * box.w;
          const xd = axis.inv(uu);
          // Interpolate the band edge at this x.
          let lo = 0;
          let hi = n - 1;
          while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (data.x[mid] <= xd) lo = mid;
            else hi = mid;
          }
          const t = (xd - data.x[lo]) / (data.x[hi] - data.x[lo] || 1);
          const edge = isE ? data.ec[lo] + t * (data.ec[hi] - data.ec[lo]) : data.ev[lo] + t * (data.ev[hi] - data.ev[lo]);
          const yy = Y(edge) + (isE ? -1 : 1) * (4 + Math.min(cloud.e[i], 4) * 6);
          ctx.beginPath();
          ctx.arc(xx, yy, isE ? 2.3 : 2.5, 0, Math.PI * 2);
          if (isE) ctx.fill();
          else ctx.stroke();
        }
      }
    }

    line(data.ec, band, 2.6);
    line(data.ev, band, 2.6);
    line(data.ei, cssVar('--ei'), 1.2, [5, 5]);
    let split = 0;
    for (let i = 0; i < n; i++) if (data.semi[i]) split = Math.max(split, Math.abs(data.efn[i] - data.efp[i]));
    const equilibrium = split < 1e-3;
    if (equilibrium) {
      line(data.efn, cssVar('--accent'), 2);
    } else {
      line(data.efn, eCol, 2.2);
      line(data.efp, hCol, 2.2);
    }

    // Annotations: barrier height (diode), surface potential (MOS)
    if (p.annotations !== false && semiRuns.length) {
      const r = semiRuns[0];
      if (p.kind === 'diode') {
        const a = r.i0;
        const b = r.i1;
        const e1 = data.ec[a];
        const e2 = data.ec[b];
        const barrier = e1 - e2;
        if (Math.abs(barrier) > 0.05) {
          const xa = X(data.x[b]) - 26;
          ctx.strokeStyle = fg;
          ctx.fillStyle = fg;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(X(data.x[Math.floor((a + b) / 2)]), Y(e1));
          ctx.lineTo(xa + 8, Y(e1));
          ctx.stroke();
          ctx.setLineDash([]);
          arrow(ctx, xa, Y(e2), xa, Y(e1));
          labelBox(ctx, `barrier ${barrier.toFixed(2)} eV`, xa - 6, (Y(e1) + Y(e2)) / 2 + 4, 'right', fg);
        }
      } else if (p.kind === 'moscap') {
        const s0 = r.i0;
        const bulk = r.i1;
        const psis = data.ei[bulk] - data.ei[s0];
        if (Math.abs(psis) > 0.02) {
          const xs = X(data.x[s0]) + 34;
          ctx.strokeStyle = fg;
          ctx.fillStyle = fg;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(xs - 8, Y(data.ei[bulk]));
          ctx.lineTo(X(data.x[bulk]), Y(data.ei[bulk]));
          ctx.stroke();
          ctx.setLineDash([]);
          arrow(ctx, xs, Y(data.ei[bulk]), xs, Y(data.ei[s0]));
          labelBox(ctx, `band bending qψ_s = ${psis.toFixed(2)} eV`, xs + 6, (Y(data.ei[bulk]) + Y(data.ei[s0])) / 2 + 4, 'left', fg);
        }
      }
    }

    // Hover crosshair + readout
    const hx = p.hoverX;
    if (hx !== null && hx !== undefined && Number.isFinite(hx)) {
      const xx = X(hx);
      ctx.strokeStyle = cssVar('--crosshair');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xx, box.t);
      ctx.lineTo(xx, box.t + box.h);
      ctx.stroke();
      let k = 0;
      let bd = Infinity;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(data.x[i] - hx);
        if (d < bd) {
          bd = d;
          k = i;
        }
      }
      if (data.semi[k]) {
        const lines = [
          `x = ${hx >= 0.1 || hx <= -0.1 ? hx.toFixed(3) + ' µm' : (hx * 1e3).toFixed(1) + ' nm'}`,
          `n = ${sci(data.n[k])} cm⁻³`,
          `p = ${sci(data.p[k])} cm⁻³`,
          `E_C − E_Fn = ${(data.ec[k] - data.efn[k]).toFixed(3)} eV`,
        ];
        const tw = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 14;
        const bx = xx + tw + 14 > box.l + box.w ? xx - tw - 10 : xx + 10;
        ctx.fillStyle = cssVar('--legend-bg');
        ctx.strokeStyle = cssVar('--border');
        roundRect(ctx, bx, box.t + 50, tw, lines.length * 15 + 8, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = 'left';
        lines.forEach((s, i) => ctx.fillText(s, bx + 7, box.t + 66 + i * 15));
      }
    }
    ctx.restore();

    // Right-edge labels
    const last = semiRuns.length ? semiRuns[semiRuns.length - 1].i1 : n - 1;
    const labels: [string, number, string][] = [
      ['E_C', data.ec[last], band],
      ['E_V', data.ev[last], band],
      ['E_i', data.ei[last], cssVar('--ei')],
    ];
    if (equilibrium) labels.push(['E_F', data.efn[last], cssVar('--accent')]);
    else {
      labels.push(['E_Fn', data.efn[last], eCol]);
      labels.push(['E_Fp', data.efp[last], hCol]);
    }
    labels.sort((a, b) => b[1] - a[1]);
    let prevY = -Infinity;
    ctx.textAlign = 'left';
    ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
    for (const [txt, e, col] of labels) {
      let yy = Y(e) + 4;
      if (yy - prevY < 13) yy = prevY + 13;
      prevY = yy;
      ctx.fillStyle = col;
      ctx.fillText(txt, box.l + box.w + 6, yy);
    }
    ctx.strokeStyle = cssVar('--grid');
    ctx.strokeRect(box.l + 0.5, box.t + 0.5, box.w - 1, box.h - 1);
    if (p.meshNodes) {
      ctx.strokeStyle = cssVar('--accent');
      ctx.globalAlpha = 0.8;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < p.meshNodes.length; i++) {
        const xx = Math.round(X(p.meshNodes[i])) + 0.5;
        ctx.moveTo(xx, box.t + box.h);
        ctx.lineTo(xx, box.t + box.h - 7);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = cssVar('--accent');
      ctx.textAlign = 'right';
      ctx.fillText(`${p.meshNodes.length} mesh nodes`, box.l + box.w - 4, box.t + box.h - 10);
    }
  });

  redrawRef.current = redraw;
  // Animation loop (particles) or single redraws.
  useEffect(() => {
    if (!props.particles) {
      redraw();
      return;
    }
    let raf = 0;
    const tick = (t: number) => {
      const dt = Math.min(0.05, lastT.current ? (t - lastT.current) / 1000 : 0.016);
      lastT.current = t;
      electrons.step(dt);
      holes.step(dt);
      redraw();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      lastT.current = 0;
    };
  }, [props.particles, redraw, electrons, holes]);

  useEffect(() => {
    if (!props.particles) redraw();
  });

  const toX = (e: React.PointerEvent) => {
    const c = canvasRef.current;
    if (!c) return null;
    const r = c.getBoundingClientRect();
    const u = (e.clientX - r.left - PAD.left) / (r.width - PAD.left - PAD.right);
    if (u < 0 || u > 1) return null;
    return props.axis.inv(u);
  };

  return (
    <div ref={wrapRef} className="plot" style={{ height: '100%' }} data-testid={props.testId}>
      <canvas ref={canvasRef} onPointerMove={(e) => props.onHover?.(toX(e))} onPointerLeave={() => props.onHover?.(null)} />
    </div>
  );
}

function arrow(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  for (const [xa, ya, xb, yb] of [
    [x1, y1, x0, y0],
    [x0, y0, x1, y1],
  ]) {
    const ang = Math.atan2(ya - yb, xa - xb);
    ctx.beginPath();
    ctx.moveTo(xa, ya);
    ctx.lineTo(xa - 7 * Math.cos(ang - 0.4), ya - 7 * Math.sin(ang - 0.4));
    ctx.lineTo(xa - 7 * Math.cos(ang + 0.4), ya - 7 * Math.sin(ang + 0.4));
    ctx.closePath();
    ctx.fill();
  }
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Text with a translucent backing so it stays legible over particles. */
function labelBox(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: 'left' | 'right', color: string) {
  const w = ctx.measureText(text).width;
  const x0 = align === 'left' ? x - 3 : x - w - 3;
  ctx.fillStyle = cssVar('--legend-bg');
  roundRect(ctx, x0, y - 12, w + 6, 16, 4);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}
