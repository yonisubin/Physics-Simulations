import React from "react";

function Slider({ label, unit, value, min, max, step, onChange, hint }) {
  return (
    <label className="slider">
      <span className="slider-label" title={hint}>
        <span className="mono">{label}</span>
        <span className="slider-value">{Number(value).toPrecision(4)} {unit}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))} aria-label={label} />
    </label>
  );
}

function paramRange(v) {
  const base = Math.abs(v) || 1;
  return { min: base / 10, max: base * 5, step: base / 200 };
}

function coordRange(c, v) {
  if (c.unit === "rad") return { min: -Math.PI, max: Math.PI, step: 0.005 };
  const s = Math.max(1, Math.abs(v) * 2);
  return { min: v - s, max: v + s, step: s / 400 };
}

export default function Controls({ info, params, q0, qd0, setParams, setQ0, setQd0, duration, setDuration }) {
  return (
    <div className="controls">
      <h3>Parameters</h3>
      {info.parameters.map((p) => {
        const r = paramRange(p.value);
        return <Slider key={p.name} label={p.name} unit={p.unit} value={params[p.name]} {...r}
          onChange={(x) => setParams({ ...params, [p.name]: x })} />;
      })}
      <h3>Initial conditions</h3>
      {info.coordinates.map((c) => {
        const r = coordRange(c, c.initial);
        const vr = { min: -10, max: 10, step: 0.01 };
        return (
          <div key={c.name} className="coord-controls">
            <Slider label={c.name} unit={c.unit} value={q0[c.name]} {...r} hint={c.desc}
              onChange={(x) => setQ0({ ...q0, [c.name]: x })} />
            <Slider label={`${c.name}'`} unit={`${c.unit}/s`} value={qd0[c.name]} {...vr}
              onChange={(x) => setQd0({ ...qd0, [c.name]: x })} />
          </div>
        );
      })}
      <h3>Run</h3>
      <Slider label="duration" unit="s" value={duration} min={1} max={60} step={1} onChange={setDuration} />
    </div>
  );
}
