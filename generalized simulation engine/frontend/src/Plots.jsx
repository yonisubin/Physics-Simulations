import React, { useEffect, useRef, useState } from "react";
import uPlot from "uplot";

const PALETTE = ["#4f8cff", "#e4572e", "#2ca58d", "#b7791f", "#8e6cd8", "#d6457a"];

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function useWidth(ref) {
  const [w, setW] = useState(400);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function TimePlot({ title, t, series, frameRef, height = 170 }) {
  const box = useRef(null);
  const width = useWidth(box);
  const plotRef = useRef(null);

  useEffect(() => {
    if (!box.current) return undefined;
    const axis = { stroke: cssVar("--muted"), grid: { stroke: cssVar("--grid"), width: 1 }, ticks: { stroke: cssVar("--grid") } };
    const opts = {
      width, height,
      legend: { live: false },
      cursor: { drag: { x: true, y: false } },
      scales: { x: { time: false } },
      axes: [{ ...axis, label: "t (s)" }, { ...axis, size: 60 }],
      series: [{}, ...series.map((s, i) => ({ label: s.label, stroke: s.color || PALETTE[i % PALETTE.length], width: 1.6 }))],
      plugins: [{
        hooks: {
          draw: [(u) => {
            const i = frameRef.current | 0;
            if (i < 0 || i >= t.length) return;
            const x = u.valToPos(t[i], "x", true);
            const ctx = u.ctx;
            ctx.save();
            ctx.strokeStyle = cssVar("--accent");
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(x, u.bbox.top);
            ctx.lineTo(x, u.bbox.top + u.bbox.height);
            ctx.stroke();
            ctx.restore();
          }],
        },
      }],
    };
    const plot = new uPlot(opts, [t, ...series.map((s) => s.data)], box.current);
    plotRef.current = plot;
    let raf = 0;
    let last = -1;
    const tick = () => {
      if ((frameRef.current | 0) !== last) {
        last = frameRef.current | 0;
        plot.redraw(false, false);
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => { cancelAnimationFrame(raf); plot.destroy(); };
  }, [t, series, width, height, frameRef]);

  return (
    <div className="plot">
      <div className="plot-title">{title}</div>
      <div ref={box} />
    </div>
  );
}

function PhasePortrait({ x, v, label, frameRef, height = 170 }) {
  const box = useRef(null);
  const width = useWidth(box);
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext("2d");
    const xmin = Math.min(...x); const xmax = Math.max(...x);
    const vmin = Math.min(...v); const vmax = Math.max(...v);
    const pad = 28;
    const sx = (a) => pad + ((a - xmin) / (xmax - xmin || 1)) * (width - 2 * pad);
    const sy = (b) => height - pad - ((b - vmin) / (vmax - vmin || 1)) * (height - 2 * pad);
    let raf = 0;
    let last = -1;
    const draw = () => {
      const i = frameRef.current | 0;
      if (i !== last) {
        last = i;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.strokeStyle = cssVar("--grid");
        ctx.strokeRect(pad, pad, width - 2 * pad, height - 2 * pad);
        ctx.fillStyle = cssVar("--muted");
        ctx.font = "11px system-ui, sans-serif";
        ctx.fillText(label, pad, height - 8);
        ctx.fillText(`d${label}/dt`, 4, pad - 8);
        ctx.strokeStyle = PALETTE[0];
        ctx.globalAlpha = 0.85;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let k = 0; k <= Math.min(i, x.length - 1); k++) {
          if (k === 0) ctx.moveTo(sx(x[k]), sy(v[k])); else ctx.lineTo(sx(x[k]), sy(v[k]));
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = cssVar("--accent");
        const j = Math.min(i, x.length - 1);
        ctx.beginPath();
        ctx.arc(sx(x[j]), sy(v[j]), 4, 0, 2 * Math.PI);
        ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [x, v, label, width, height, frameRef]);

  return (
    <div className="plot" ref={box}>
      <div className="plot-title">Phase portrait</div>
      <canvas ref={canvasRef} />
    </div>
  );
}

export default function Plots({ info, frames, frameRef }) {
  const names = info.coordinates.map((c) => c.name);
  const [phase, setPhase] = useState(names[0]);
  useEffect(() => { if (!names.includes(phase)) setPhase(names[0]); }, [names, phase]);

  const coordSeries = React.useMemo(
    () => names.map((n) => ({ label: n, data: frames.q[n] })), [frames, info],
  );
  const energySeries = React.useMemo(() => {
    const s = [
      { label: "T", data: frames.T, color: "#e4572e" },
      { label: "V", data: frames.V, color: "#2ca58d" },
      { label: "E = T + V", data: frames.E, color: "#4f8cff" },
    ];
    if (frames.h) s.push({ label: "h (Jacobi)", data: frames.h, color: "#8e6cd8" });
    return s;
  }, [frames]);

  return (
    <div className="plots">
      <TimePlot title="Coordinates" t={frames.t} series={coordSeries} frameRef={frameRef} />
      <TimePlot title="Energy (J)" t={frames.t} series={energySeries} frameRef={frameRef} />
      <div>
        <PhasePortrait x={frames.q[phase] || []} v={frames.qd[phase] || []} label={phase} frameRef={frameRef} />
        <select className="phase-select" value={phase} onChange={(e) => setPhase(e.target.value)} aria-label="Phase portrait coordinate">
          {names.map((n) => <option key={n}>{n}</option>)}
        </select>
      </div>
    </div>
  );
}
