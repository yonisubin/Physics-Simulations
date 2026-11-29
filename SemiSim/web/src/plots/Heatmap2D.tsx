// 2D field view (FR-22): WebGL2 Gouraud-shaded mesh with a colormap texture,
// plus a canvas overlay with the device outline, electrodes, junction contour,
// animated electron-flow streamlines and a draggable cutline (FR-23).
import { useEffect, useMemo, useRef } from 'react';
import type { DeviceInfo, Fields } from '../physics/types';
import type { Cutline, Field2D } from '../state/store';
import { lut, cssGradient, type ColormapName } from './colormaps';
import { Grid } from './grid';
import { cssVar } from './canvas';
import { roundRect } from './BandDiagram';
import { sci, volts } from '../physics/format';

export interface FieldSpec {
  label: string;
  unit: string;
  cmap: ColormapName;
  semiOnly: boolean;
  /** Per-node display value (already transformed, e.g. log10). */
  values: Float32Array;
  range: [number, number];
  fmt: (v: number) => string;
}

const safeLog = (v: number) => Math.log10(Math.max(Math.abs(v), 1e-30));
const slog = (v: number, s: number) => Math.sign(v) * Math.log10(1 + Math.abs(v) / s);

export function fieldSpec(f: Fields, kind: Field2D, ranges?: Partial<Record<Field2D, [number, number]>>): FieldSpec {
  const N = f.psi.length;
  const vals = new Float32Array(N);
  let spec: Omit<FieldSpec, 'values' | 'range'> & { range?: [number, number] };
  switch (kind) {
    case 'logn':
    case 'logp': {
      const a = kind === 'logn' ? f.n : f.p;
      for (let i = 0; i < N; i++) vals[i] = a[i] > 0 ? Math.log10(a[i]) : 0;
      spec = { label: kind === 'logn' ? 'electron density log₁₀ n' : 'hole density log₁₀ p', unit: 'cm⁻³', cmap: 'magma', semiOnly: true, range: [0, 20.5], fmt: (v) => sci(10 ** v) };
      break;
    }
    case 'psi':
      for (let i = 0; i < N; i++) vals[i] = f.psi[i];
      spec = { label: 'electrostatic potential ψ', unit: 'V', cmap: 'diverging', semiOnly: false, fmt: (v) => volts(v) };
      break;
    case 'ec':
      for (let i = 0; i < N; i++) vals[i] = f.ec[i];
      spec = { label: 'conduction-band edge E_C', unit: 'eV', cmap: 'plasma', semiOnly: true, fmt: (v) => `${v.toFixed(2)} eV` };
      break;
    case 'efield':
      for (let i = 0; i < N; i++) vals[i] = safeLog(Math.hypot(f.ex[i], f.ey[i]) + 1);
      spec = { label: 'field magnitude log₁₀|E|', unit: 'V/cm', cmap: 'viridis', semiOnly: false, range: [2, 7], fmt: (v) => `${sci(10 ** v)} V/cm` };
      break;
    case 'rho':
      for (let i = 0; i < N; i++) vals[i] = slog(f.rho[i], 1e10);
      spec = { label: 'net charge ρ/q (signed log)', unit: 'cm⁻³', cmap: 'diverging', semiOnly: true, fmt: (v) => `${v < 0 ? '−' : '+'}${sci(1e10 * (10 ** Math.abs(v) - 1))} cm⁻³` };
      break;
    case 'current':
      for (let i = 0; i < N; i++) vals[i] = safeLog(Math.hypot(f.jn_x[i] + f.jp_x[i], f.jn_y[i] + f.jp_y[i]));
      spec = { label: 'current density log₁₀|J|', unit: 'A/cm²', cmap: 'viridis', semiOnly: true, fmt: (v) => `${sci(10 ** v)} A/cm²` };
      break;
    case 'r':
      for (let i = 0; i < N; i++) vals[i] = slog(f.r[i], 1e8);
      spec = { label: 'recombination − generation (signed log)', unit: 'cm⁻³s⁻¹', cmap: 'diverging', semiOnly: true, fmt: (v) => `${v < 0 ? '−' : '+'}${sci(1e8 * (10 ** Math.abs(v) - 1))}` };
      break;
  }
  let range = ranges?.[kind] ?? spec.range;
  if (!range) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(vals[i])) continue;
      lo = Math.min(lo, vals[i]);
      hi = Math.max(hi, vals[i]);
    }
    range = [lo, hi];
  }
  if (spec.cmap === 'diverging' && kind !== 'psi') {
    const m = Math.max(Math.abs(range[0]), Math.abs(range[1]), 1e-6);
    range = [-m, m];
  }
  if (kind === 'current') range = [Math.max(range[0], range[1] - 9), range[1]];
  if (!(range[1] > range[0])) range = [range[0] - 1, range[0] + 1];
  return { ...spec, values: vals, range };
}

/** Vertical display mapping (depth, stretched near the interface). */
export function makeYMap(ys: number[], stretch: boolean) {
  const ymin = ys[0];
  const ymax = ys[ys.length - 1];
  const tox = Math.max(-ymin, 1e-6);
  const oxFrac = stretch ? 0.09 : tox / (ymax + tox);
  const y0 = 0.012; // 12 nm
  const A = Math.asinh(ymax / y0);
  const fwd = (y: number) => (y <= 0 ? oxFrac * (1 + y / tox) : oxFrac + (1 - oxFrac) * (stretch ? Math.asinh(y / y0) / A : y / ymax));
  const inv = (v: number) => (v <= oxFrac ? -tox * (1 - v / oxFrac) : stretch ? y0 * Math.sinh(((v - oxFrac) / (1 - oxFrac)) * A) : ((v - oxFrac) / (1 - oxFrac)) * ymax);
  const ticks = stretch ? [0, 0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3].filter((t) => t <= ymax) : [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1, 1.5, 2].filter((t) => t <= ymax);
  return { fwd, inv, ticks, oxFrac };
}

const VS = `#version 300 es
in vec2 pos; in float val;
out float v;
void main(){ v = val; gl_Position = vec4(pos, 0.0, 1.0); }`;
const FS = `#version 300 es
precision highp float;
in float v; uniform sampler2D cmap; uniform vec2 range;
out vec4 color;
void main(){ float t = clamp((v - range.x) / (range.y - range.x), 0.0, 1.0); color = texture(cmap, vec2(t, 0.5)); }`;

interface Props {
  info: DeviceInfo;
  fields: Fields;
  field: Field2D;
  biases: Record<string, number>;
  stretch: boolean;
  cutline: Cutline | null;
  onCutline: (c: Cutline) => void;
  ranges?: Partial<Record<Field2D, [number, number]>>;
  showStreamlines?: boolean;
  showMesh?: boolean;
  testId?: string;
}

const PAD = { left: 64, right: 86, top: 34, bottom: 50 };

export function Heatmap2D(props: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const ovRef = useRef<HTMLCanvasElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const dragRef = useRef<null | 0 | 1>(null);
  const hoverRef = useRef<[number, number] | null>(null);

  const grid = useMemo(() => new Grid(props.info), [props.info]);
  const ymap = useMemo(() => makeYMap(props.info.y_um, props.stretch), [props.info, props.stretch]);
  const spec = useMemo(() => fieldSpec(props.fields, props.field, props.ranges), [props.fields, props.field, props.ranges]);
  const junction = useMemo(() => grid.contour(props.info.net_doping), [grid, props.info]);
  const stream = useMemo(() => {
    const a = props.info.analytic;
    const xs = 0.5 * ((a.gate_x0_um ?? 0) + (a.gate_x1_um ?? props.info.x_um[props.info.nx - 1]));
    const ex = props.fields.jn_x.map((v) => -v);
    const ey = props.fields.jn_y.map((v) => -v);
    return grid.streamlines(ex, ey, xs, 16);
  }, [grid, props.fields, props.info]);
  const flowAlpha = useMemo(() => {
    const id = Math.abs(props.fields.jn_x.reduce((m, v) => Math.max(m, Math.abs(v)), 0));
    return Math.min(1, Math.max(0.12, (Math.log10(id + 1e-30) + 1) / 6));
  }, [props.fields]);

  const geom = () => {
    const w = wrapRef.current!;
    const W = w.clientWidth;
    const H = w.clientHeight;
    const box = { l: PAD.left, t: PAD.top, w: W - PAD.left - PAD.right, h: H - PAD.top - PAD.bottom };
    const x0 = props.info.x_um[0];
    const x1 = props.info.x_um[props.info.nx - 1];
    const X = (x: number) => box.l + ((x - x0) / (x1 - x0)) * box.w;
    const Y = (y: number) => box.t + ymap.fwd(y) * box.h;
    const Xi = (px: number) => x0 + ((px - box.l) / box.w) * (x1 - x0);
    const Yi = (py: number) => ymap.inv((py - box.t) / box.h);
    return { W, H, box, X, Y, Xi, Yi };
  };

  // WebGL render of the field.
  useEffect(() => {
    const canvas = glRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const gl = canvas.getContext('webgl2', { antialias: true, preserveDrawingBuffer: true });
    if (!gl) return;
    const prog = gl.createProgram()!;
    for (const [type, src] of [
      [gl.VERTEX_SHADER, VS],
      [gl.FRAGMENT_SHADER, FS],
    ] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(prog, sh);
    }
    gl.linkProgram(prog);
    const tex = gl.createTexture();
    const posBuf = gl.createBuffer();
    const valBuf = gl.createBuffer();
    const idxBuf = gl.createBuffer();
    let raf = 0;
    const draw = () => {
      const p = propsRef.current;
      const g = geom();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(g.W * dpr);
      canvas.height = Math.round(g.H * dpr);
      canvas.style.width = `${g.W}px`;
      canvas.style.height = `${g.H}px`;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const { nx, ny, x_um, y_um, regions } = p.info;
      const pos = new Float32Array(nx * ny * 2);
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const k = j * nx + i;
          pos[2 * k] = (g.X(x_um[i]) / g.W) * 2 - 1;
          pos[2 * k + 1] = 1 - (g.Y(y_um[j]) / g.H) * 2;
        }
      const idx: number[] = [];
      for (let j = 0; j < ny - 1; j++)
        for (let i = 0; i < nx - 1; i++) {
          const r = regions[j * (nx - 1) + i];
          if (r === 2 || (spec.semiOnly && r !== 0)) continue;
          const k = j * nx + i;
          idx.push(k, k + 1, k + nx, k + 1, k + nx + 1, k + nx);
        }
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
      const lp = gl.getAttribLocation(prog, 'pos');
      gl.enableVertexAttribArray(lp);
      gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, valBuf);
      gl.bufferData(gl.ARRAY_BUFFER, spec.values, gl.STATIC_DRAW);
      const lv = gl.getAttribLocation(prog, 'val');
      gl.enableVertexAttribArray(lv);
      gl.vertexAttribPointer(lv, 1, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, lut(spec.cmap));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.uniform1i(gl.getUniformLocation(prog, 'cmap'), 0);
      gl.uniform2f(gl.getUniformLocation(prog, 'range'), spec.range[0], spec.range[1]);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
    };
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(draw);
    });
    ro.observe(wrap);
    raf = requestAnimationFrame(draw);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spec, ymap, props.info]);

  // Overlay (animated).
  useEffect(() => {
    const canvas = ovRef.current;
    if (!canvas) return;
    let raf = 0;
    const draw = (time: number) => {
      const p = propsRef.current;
      const g = geom();
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(g.W * dpr) || canvas.height !== Math.round(g.H * dpr)) {
        canvas.width = Math.round(g.W * dpr);
        canvas.height = Math.round(g.H * dpr);
        canvas.style.width = `${g.W}px`;
        canvas.style.height = `${g.H}px`;
      }
      const ctx = canvas.getContext('2d')!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, g.W, g.H);
      const { box, X, Y } = g;
      const a = p.info.analytic;
      const fg = cssVar('--fg');
      const muted = cssVar('--muted');
      ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
      // Oxide
      const tox = a.tox_um ?? 0;
      const xs0 = a.contact_s_um ?? 0;
      const xd0 = a.contact_d_um ?? 0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(X(xs0), Y(-tox), X(xd0) - X(xs0), Y(0) - Y(-tox));
      ctx.clip();
      if (spec.semiOnly) {
        ctx.fillStyle = cssVar('--panel-2');
        ctx.fillRect(X(xs0), Y(-tox), X(xd0) - X(xs0), Y(0) - Y(-tox));
      }
      ctx.strokeStyle = cssVar('--oxide-line');
      ctx.globalAlpha = 0.5;
      for (let k = X(xs0) - 40; k < X(xd0); k += 8) {
        ctx.beginPath();
        ctx.moveTo(k, Y(0));
        ctx.lineTo(k + 30, Y(-tox));
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = cssVar('--oxide-line');
      ctx.lineWidth = 1;
      ctx.strokeRect(X(xs0), Y(-tox), X(xd0) - X(xs0), Y(0) - Y(-tox));
      // Electrodes
      const bar = (x0: number, x1: number, y: number, label: string, above: boolean, col: string) => {
        const h = 8;
        ctx.fillStyle = col;
        roundRect(ctx, X(x0), above ? y - h : y, X(x1) - X(x0), h, 2);
        ctx.fill();
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.font = '600 11px ui-sans-serif, system-ui, sans-serif';
        ctx.fillText(label, (X(x0) + X(x1)) / 2, above ? y - h - 5 : y + h + 12);
        ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
      };
      const metal = cssVar('--metal');
      const b = p.biases;
      bar(a.gate_x0_um, a.gate_x1_um, Y(-tox), `Gate  ${volts(b.gate ?? 0)}`, true, metal);
      bar(p.info.x_um[0], xs0, Y(0), `Source  ${volts(b.source ?? 0)}`, true, metal);
      bar(xd0, p.info.x_um[p.info.nx - 1], Y(0), `Drain  ${volts(b.drain ?? 0)}`, true, metal);
      // Mesh (FR-11)
      if (p.showMesh) {
        const { nx, ny, x_um, y_um } = p.info;
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        for (let i = 0; i < nx; i++) {
          ctx.moveTo(Math.round(X(x_um[i])) + 0.5, Y(y_um[0]));
          ctx.lineTo(Math.round(X(x_um[i])) + 0.5, Y(y_um[ny - 1]));
        }
        for (let j = 0; j < ny; j++) {
          ctx.moveTo(X(x_um[0]), Math.round(Y(y_um[j])) + 0.5);
          ctx.lineTo(X(x_um[nx - 1]), Math.round(Y(y_um[j])) + 0.5);
        }
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = 'right';
        ctx.fillText(`${nx} × ${ny} = ${nx * ny} nodes`, box.l + box.w - 4, box.t + box.h - 6);
      }
      // Junction contour
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (const [[ax, ay], [bx, by]] of junction) {
        ctx.moveTo(X(ax), Y(ay));
        ctx.lineTo(X(bx), Y(by));
      }
      ctx.stroke();
      ctx.setLineDash([]);
      // Streamlines (electron flow), animated dashes
      if (p.showStreamlines !== false) {
        ctx.strokeStyle = `rgba(255,255,255,${(0.75 * flowAlpha).toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([7, 9]);
        ctx.lineDashOffset = -((time / 40) % 16);
        for (const line of stream) {
          ctx.beginPath();
          line.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      // Cutline
      if (p.cutline) {
        const c = p.cutline;
        ctx.strokeStyle = cssVar('--warn');
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(X(c.x0), Y(c.y0));
        ctx.lineTo(X(c.x1), Y(c.y1));
        ctx.stroke();
        for (const [hx, hy] of [
          [c.x0, c.y0],
          [c.x1, c.y1],
        ]) {
          ctx.fillStyle = cssVar('--warn');
          ctx.beginPath();
          ctx.arc(X(hx), Y(hy), 6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = cssVar('--bg');
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.fillStyle = cssVar('--warn');
        ctx.textAlign = 'left';
        ctx.fillText('cutline', X(c.x1) + 9, Y(c.y1) + 4);
      }
      // Axes
      ctx.fillStyle = muted;
      ctx.strokeStyle = cssVar('--grid');
      ctx.textAlign = 'right';
      let lastY = -Infinity;
      for (const t of ymap.ticks) {
        const yy = Y(t);
        if (yy - lastY < 14) continue;
        lastY = yy;
        ctx.fillText(t === 0 ? '0' : t < 1 ? `${+(t * 1e3).toPrecision(3)} nm` : `${t} µm`, box.l - 6, yy + 3.5);
        ctx.beginPath();
        ctx.moveTo(box.l - 3, yy);
        ctx.lineTo(box.l, yy);
        ctx.stroke();
      }
      ctx.textAlign = 'center';
      const x1 = p.info.x_um[p.info.nx - 1];
      const step = x1 > 3 ? 1 : x1 > 1.2 ? 0.25 : 0.1;
      for (let t = 0; t <= x1 + 1e-9; t += step) {
        ctx.fillText(String(+t.toFixed(2)), X(t), box.t + box.h + 15);
      }
      ctx.fillText('x (µm)', box.l + box.w / 2, box.t + box.h + 29);
      ctx.save();
      ctx.translate(14, box.t + box.h / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(p.stretch ? 'depth (stretched near the surface)' : 'depth', 0, 0);
      ctx.restore();
      ctx.textAlign = 'left';
      ctx.fillText('body (0 V) along the bottom', box.l + 4, box.t + box.h - 6);
      // Hover readout
      const hv = hoverRef.current;
      if (hv) {
        const [hx, hy] = hv;
        const reg = grid.cellRegion(hx, hy);
        if (reg !== 2 && !(spec.semiOnly && reg !== 0)) {
          const v = grid.sample(spec.values, hx, hy);
          const lines = [`x = ${hx.toFixed(3)} µm, depth = ${hy < 0.1 ? (hy * 1e3).toFixed(1) + ' nm' : hy.toFixed(3) + ' µm'}`, `${spec.label.split(' log')[0]}: ${spec.fmt(v)}`];
          const tw = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 14;
          const px = Math.min(X(hx) + 12, box.l + box.w - tw);
          const py = Math.min(Y(hy) + 12, box.t + box.h - 40);
          ctx.fillStyle = cssVar('--legend-bg');
          roundRect(ctx, px, py, tw, 36, 6);
          ctx.fill();
          ctx.fillStyle = fg;
          lines.forEach((s, i) => ctx.fillText(s, px + 7, py + 15 + i * 14));
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grid, ymap, spec, junction, stream, flowAlpha]);

  const toData = (e: React.PointerEvent): [number, number] => {
    const r = ovRef.current!.getBoundingClientRect();
    const g = geom();
    return [g.Xi(e.clientX - r.left), g.Yi(e.clientY - r.top)];
  };

  const onDown = (e: React.PointerEvent) => {
    const c = props.cutline;
    if (!c) return;
    const r = ovRef.current!.getBoundingClientRect();
    const g = geom();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const d0 = Math.hypot(px - g.X(c.x0), py - g.Y(c.y0));
    const d1 = Math.hypot(px - g.X(c.x1), py - g.Y(c.y1));
    if (Math.min(d0, d1) < 16) {
      dragRef.current = d0 < d1 ? 0 : 1;
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const [x, y] = toData(e);
    hoverRef.current = [x, y];
    const c = props.cutline;
    if (dragRef.current === null || !c) return;
    const xs = props.info.x_um;
    const ys = props.info.y_um;
    const cx = Math.min(xs[xs.length - 1], Math.max(xs[0], x));
    const cy = Math.min(ys[ys.length - 1], Math.max(ys[0], y));
    props.onCutline(dragRef.current === 0 ? { ...c, x0: cx, y0: cy } : { ...c, x1: cx, y1: cy });
  };

  return (
    <div ref={wrapRef} className="heatmap" data-testid={props.testId}>
      <canvas ref={glRef} className="heatmap-gl" />
      <canvas
        ref={ovRef}
        className="heatmap-ov"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (dragRef.current = null)}
        onPointerLeave={() => {
          hoverRef.current = null;
        }}
      />
      <div className="colorbar" style={{ right: 18, top: PAD.top, bottom: PAD.bottom }}>
        <div className="colorbar-ramp" style={{ background: cssGradient(spec.cmap) }} />
        <div className="colorbar-labels">
          <span>{spec.fmt(spec.range[1])}</span>
          <span>{spec.fmt((spec.range[0] + spec.range[1]) / 2)}</span>
          <span>{spec.fmt(spec.range[0])}</span>
        </div>
      </div>
    </div>
  );
}
