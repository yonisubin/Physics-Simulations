import { useEffect, useMemo, useState } from 'react';
import Plot, { baseLayout } from '../Plot.jsx';
import { useCompute } from '../compute.js';
import { Slider, Select, Toggle, Segmented, Group, Metric, Timing, fmt } from '../controls.jsx';
import Term from '../Term.jsx';

const DEG = Math.PI / 180;

const TAPERS = [['uniform', 'Uniform'], ['hamming', 'Hamming'], ['hann', 'Hann'],
  ['taylor', 'Taylor (n̄, SLL)'], ['chebyshev', 'Chebyshev (SLL)']];
const ELEMENTS = [['isotropic', 'Isotropic'], ['short_dipole', 'Short dipole'],
  ['halfwave_dipole', 'Half-wave dipole'], ['cosn', 'cosⁿθ (patch-like)']];
const bitsHelp = (v) => {
  const b = Number(v);
  if (!b) return <>Exact phases: no <Term k="quantization-lobe">quantization lobes</Term>.</>;
  const states = 2 ** b;
  return (
    <>{states} phase states in {(360 / states).toFixed(states > 16 ? 2 : 1)}° steps; peak{' '}
      <Term k="quantization-lobe">quantization lobe</Term> roughly −{6 * b} dB.</>
  );
};

const BITS = [['0', 'Off (ideal)'], ['1', '1 bit'], ['2', '2 bits'], ['3', '3 bits'],
  ['4', '4 bits'], ['5', '5 bits'], ['6', '6 bits']];

export const PATTERN_DEFAULTS = {
  geometry: 'ula', n: 16, nx: 8, ny: 8, d: 0.5, theta0: 20, phi0: 0,
  taper: 'uniform', nbar: 5, sll: 30, element: 'isotropic', cos_n: 1.5,
  bits: 0, dither: false, gain_std_db: 0, phase_std_deg: 0, fail_frac: 0, seed: 1,
};

export default function PatternView({ theme }) {
  const [p, setP] = useState(PATTERN_DEFAULTS);
  const set = (k) => (v) => setP((s) => ({ ...s, [k]: v }));

  // Numeric directivity (non-isotropic elements) is skipped while the user is
  // dragging and filled in once the controls have been still for a moment.
  const key = JSON.stringify(p);
  const [settled, setSettled] = useState(key);
  useEffect(() => {
    const t = setTimeout(() => setSettled(key), 350);
    return () => clearTimeout(t);
  }, [key]);
  const params = useMemo(() => {
    const q = { ...p };
    if (p.element !== 'isotropic') q.fast = settled !== key;
    return q;
  }, [p, settled, key]);

  const state = useCompute('pattern', params);
  const r = state.data;
  const is2d = p.geometry !== 'ula';

  return (
    <div className="view">
      <aside className="panel">
        <Group title="Geometry">
          <Segmented label="Array geometry" value={p.geometry} onChange={set('geometry')}
            options={[['ula', 'ULA'], ['ura', 'URA'], ['uca', 'UCA']]} />
          {p.geometry === 'ura' ? (
            <>
              <Slider label="Nx" value={p.nx} onChange={set('nx')} min={1} max={16} />
              <Slider label="Ny" value={p.ny} onChange={set('ny')} min={1} max={16} />
            </>
          ) : (
            <Slider label="N elements" value={p.n} onChange={set('n')} min={p.geometry === 'uca' ? 3 : 2} max={128} />
          )}
          <Slider label={p.geometry === 'uca' ? 'Spacing d/λ (arc)' : 'Spacing d/λ'} value={p.d}
            onChange={set('d')} min={0.1} max={1.5} step={0.01} format={(v) => v.toFixed(2)} />
        </Group>
        <Group title="Steering">
          <Slider label="θ₀" value={p.theta0} onChange={set('theta0')} min={is2d ? 0 : -90} max={90} step={0.5} unit="°" />
          {is2d ? <Slider label="φ₀" value={p.phi0} onChange={set('phi0')} min={-180} max={180} step={1} unit="°" /> : null}
        </Group>
        <Group title="Taper">
          <Select label={p.geometry === 'ura' ? 'Amplitude taper (separable)' : 'Amplitude taper'} value={p.taper}
            onChange={set('taper')} options={TAPERS} />
          {p.geometry === 'uca' ? <p className="note">Index tapers do not apply around a ring; the <Term k="uca">UCA</Term> uses <Term k="uniform">uniform</Term> weights.</p> : null}
          {p.taper === 'taylor' ? <Slider label="n̄" value={p.nbar} onChange={set('nbar')} min={2} max={10} /> : null}
          {p.taper === 'taylor' || p.taper === 'chebyshev'
            ? <Slider label="Sidelobe level" value={p.sll} onChange={set('sll')} min={15} max={60} format={(v) => `−${v} dB`} /> : null}
        </Group>
        <Group title="Element pattern">
          <Select label="Element" value={p.element} onChange={set('element')} options={ELEMENTS} />
          {p.element === 'cosn' ? <Slider label="n (cosⁿθ exponent)" term="cosn" value={p.cos_n} onChange={set('cos_n')} min={0} max={5} step={0.1} format={(v) => v.toFixed(1)} /> : null}
          {p.element.includes('dipole') ? <p className="note">Dipoles lie along x (collinear with a <Term k="ula">ULA</Term>), so they are blind toward <Term k="endfire">endfire</Term>.</p> : null}
        </Group>
        <Group title="Impairments">
          <Select label="Phase-shifter bits" value={String(p.bits)} onChange={(v) => set('bits')(Number(v))} options={BITS} help={bitsHelp} />
          {p.bits > 0 ? <Toggle label="Dither the quantization" checked={p.dither} onChange={set('dither')} /> : null}
          <Slider label="Gain error σ" value={p.gain_std_db} onChange={set('gain_std_db')} min={0} max={3} step={0.05} format={(v) => `${v.toFixed(2)} dB`} />
          <Slider label="Phase error σ" value={p.phase_std_deg} onChange={set('phase_std_deg')} min={0} max={30} step={0.5} unit="°" />
          <Slider label="Failed elements" value={p.fail_frac} onChange={set('fail_frac')} min={0} max={0.5} step={0.01} format={(v) => `${Math.round(v * 100)}%`} />
          <button type="button" className="btn" onClick={() => set('seed')(p.seed + 1)}>New random draw</button>
        </Group>
      </aside>

      <section className="results">
        <p className="view-intro">
          <Term k="tab-pattern">Pattern</Term>: the far-field <Term k="array-factor">array factor</Term> of the{' '}
          <Term k="array">phased array</Term> times the <Term k="element-pattern">element pattern</Term>, normalized
          to its peak and shown in <Term k="db">dB</Term>: one main beam plus <Term k="sidelobe">sidelobes</Term>.
          Directivity is in <Term k="dbi">dBi</Term>.
        </p>
        <Timing state={state} />
        {r ? <Metrics m={r.metrics} n={r.n} /> : <div className="placeholder">Computing…</div>}
        {r && r.geometry === p.geometry ? (
          is2d ? <TwoD r={r} p={p} theme={theme} /> : <OneD r={r} p={p} theme={theme} />
        ) : null}
      </section>
    </div>
  );
}

function Metrics({ m, n }) {
  return (
    <div className="metrics">
      <Metric label="Directivity" value={fmt(m.directivity_dbi, 2)} unit="dBi" hint={`Directivity (${m.directivity_method})`} />
      <Metric label="HPBW" value={fmt(m.hpbw_deg, 2)} unit="°" hint="Half-power beamwidth in the steering cut" />
      <Metric label="FNBW" value={fmt(m.fnbw_deg, 2)} unit="°" hint="First-null beamwidth" />
      <Metric label="Peak sidelobe" value={fmt(m.psll_db, 1)} unit="dB" warn={m.psll_db > -10} />
      <Metric label="Taper efficiency" value={fmt(m.taper_efficiency * 100, 1)} unit="%" />
      <Metric label="Elements" value={m.failed_elements ? `${n - m.failed_elements}/${n}` : `${n}`} hint="Working / total" />
      {m.grating_lobe_warning ? (
        <div className="alert" role="status">
          <strong><Term k="grating-lobe">Grating lobe</Term> in <Term k="visible-space">visible space</Term></strong>
          {m.grating_lobes.length ? ` at ${m.grating_lobes.map(([t, ph]) => `θ ${t}°, φ ${ph}°`).join('; ')}` : ''}.
          {m.max_scan_no_grating_deg != null ? ` Max grating-free scan at this spacing: ${m.max_scan_no_grating_deg}°.` : ''}
        </div>
      ) : null}
    </div>
  );
}

function cutTrace(r, theme, name) {
  return {
    x: r.cut.theta, y: r.cut.db, type: 'scatter', mode: 'lines', name,
    line: { color: theme.s1, width: 2 }, hovertemplate: '%{y:.1f} dB<extra></extra>',
  };
}

function markerShapes(theme, lines) {
  return lines.map(({ x, color, dash = 'dot' }) => ({
    type: 'line', xref: 'x', yref: 'paper', x0: x, x1: x, y0: 0, y1: 1,
    line: { color, width: 1.5, dash },
  }));
}

function OneD({ r, p, theme }) {
  const glAngles = r.metrics.grating_lobes.map(([t, ph]) => (ph === 180 ? -t : t));
  const rect = useMemo(() => ({
    data: [cutTrace(r, theme, 'Pattern')],
    layout: baseLayout(theme, {
      title: { text: 'φ = 0° cut', font: { size: 13 }, x: 0, xanchor: 'left' },
      showlegend: false,
      xaxis: { title: { text: 'θ (deg from broadside)' }, range: [-90, 90], dtick: 30 },
      yaxis: { title: { text: 'Normalized pattern (dB)' }, range: [-60, 3] },
      shapes: markerShapes(theme, [
        { x: p.theta0, color: theme.good },
        ...glAngles.map((x) => ({ x, color: theme.bad })),
      ]),
    }),
  }), [r, theme, p.theta0]);

  const polar = useMemo(() => ({
    data: [{
      type: 'scatterpolar', mode: 'lines', theta: r.polar.theta,
      r: r.polar.db.map((v) => (v == null ? -50 : Math.max(v, -50))),
      line: { color: theme.s1, width: 2 }, name: 'Pattern',
      hovertemplate: 'θ %{theta:.1f}°: %{r:.1f} dB<extra></extra>',
    }],
    layout: {
      ...baseLayout(theme, { margin: { l: 36, r: 36, t: 36, b: 28 }, showlegend: false, hovermode: 'closest' }),
      title: { text: 'Polar cut (dB)', font: { size: 13 }, x: 0, xanchor: 'left' },
      polar: {
        bgcolor: theme.surface,
        radialaxis: { range: [-50, 0], tickvals: [-40, -30, -20, -10, 0], ticktext: ['−40', '', '−20', '', '0 dB'], tickfont: { size: 10 }, gridcolor: theme.grid, linecolor: theme.grid, color: theme.muted, angle: 225, tickangle: 0 },
        angularaxis: { rotation: 90, direction: 'clockwise', dtick: 30, gridcolor: theme.grid, linecolor: theme.grid, color: theme.muted },
      },
    },
  }), [r, theme]);

  return (
    <>
      <div className="plots two">
        <div className="card"><Plot {...rect} label="Rectangular pattern cut in dB" /></div>
        <div className="card"><Plot {...polar} label="Polar pattern cut in dB" /></div>
      </div>
      <p className="legend-note">
        <Term k="pattern">Normalized pattern</Term> in a <Term k="pattern-cut">φ = 0° cut</Term> and as a{' '}
        <Term k="polar-cut">polar plot</Term>. θ is measured from <Term k="broadside">broadside</Term>; ±90° is{' '}
        <Term k="endfire">endfire</Term>. <span className="key good">Dotted green</span> = steering angle{' '}
        <Term k="theta0">θ₀</Term>; <span className="key bad">dotted red</span> = <Term k="grating-lobe">grating lobe</Term>.
      </p>
    </>
  );
}

function TwoD({ r, p, theme }) {
  const u0 = Math.sin(p.theta0 * DEG) * Math.cos(p.phi0 * DEG);
  const v0 = Math.sin(p.theta0 * DEG) * Math.sin(p.phi0 * DEG);
  const gl = r.metrics.grating_lobes.map(([t, ph]) => [Math.sin(t * DEG) * Math.cos(ph * DEG), Math.sin(t * DEG) * Math.sin(ph * DEG)]);

  const uv = useMemo(() => ({
    data: [
      {
        type: 'heatmap', x: r.uv.u, y: r.uv.v, z: r.uv.db, zmin: -50, zmax: 0,
        colorscale: theme.seq, hoverongaps: false,
        colorbar: { title: { text: 'dB', side: 'right' }, thickness: 10, len: 0.9, tickfont: { color: theme.muted }, outlinewidth: 0 },
        hovertemplate: 'u %{x:.3f}, v %{y:.3f}: %{z:.1f} dB<extra></extra>',
      },
      {
        type: 'scatter', mode: 'markers', x: [u0], y: [v0], name: 'Steering (θ₀, φ₀)',
        marker: { symbol: 'circle-open', size: 14, color: theme.good, line: { width: 2.5 } },
        hovertemplate: 'steering<extra></extra>',
      },
      ...(gl.length ? [{
        type: 'scatter', mode: 'markers', x: gl.map((g) => g[0]), y: gl.map((g) => g[1]), name: 'Grating lobe',
        marker: { symbol: 'x-open', size: 12, color: theme.bad, line: { width: 2 } },
        hovertemplate: 'grating lobe<extra></extra>',
      }] : []),
    ],
    layout: baseLayout(theme, {
      title: { text: `uv-space pattern${r.n_fft ? ` (2D FFT, ${r.n_fft}²)` : ' (direct)'}`, font: { size: 13 }, x: 0, xanchor: 'left' },
      hovermode: 'closest',
      showlegend: true,
      legend: { orientation: 'h', x: 0, y: -0.22, yanchor: 'top' },
      margin: { l: 52, r: 12, t: 28, b: 24 },
      xaxis: { title: { text: 'u = sin θ cos φ' }, range: [-1.05, 1.05], zeroline: false, constrain: 'domain' },
      yaxis: { title: { text: 'v = sin θ sin φ' }, range: [-1.05, 1.05], zeroline: false, scaleanchor: 'x', constrain: 'domain' },
      shapes: [{ type: 'circle', xref: 'x', yref: 'y', x0: -1, y0: -1, x1: 1, y1: 1, line: { color: theme.muted, width: 1 } }],
    }),
  }), [r, theme, u0, v0]);

  const glCut = r.metrics.grating_lobes
    .filter(([, ph]) => Math.abs(((ph - p.phi0 + 540) % 360) - 180) < 0.5 || Math.abs(((ph - p.phi0 + 360) % 360) - 180) < 0.5)
    .map(([t, ph]) => (Math.abs(((ph - p.phi0 + 540) % 360) - 180) < 0.5 ? t : -t));
  const cut = useMemo(() => ({
    data: [cutTrace(r, theme, 'Pattern')],
    layout: baseLayout(theme, {
      title: { text: `φ = ${p.phi0}° cut through the beam`, font: { size: 13 }, x: 0, xanchor: 'left' },
      showlegend: false,
      xaxis: { title: { text: `θ (deg); negative θ is φ = ${p.phi0 + 180 > 180 ? p.phi0 - 180 : p.phi0 + 180}°` }, range: [-90, 90], dtick: 30 },
      yaxis: { title: { text: 'Normalized pattern (dB)' }, range: [-60, 3] },
      shapes: markerShapes(theme, [{ x: p.theta0, color: theme.good }, ...glCut.map((x) => ({ x, color: theme.bad }))]),
    }),
  }), [r, theme, p.theta0, p.phi0]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div className="plots two">
        <div className="card square"><Plot {...uv} height={400} label="uv-space heatmap of the pattern" /></div>
        <div className="card"><Plot {...cut} height={400} label="Pattern cut through the beam in dB" /></div>
      </div>
      <p className="legend-note">
        Left: the pattern over the <Term k="uv-plane">uv-plane</Term>; the circle is the{' '}
        <Term k="visible-space">visible region</Term>. <span className="key good">Green ring</span> = steering
        direction (<Term k="theta0">θ₀</Term>, <Term k="phi0">φ₀</Term>); <span className="key bad">red ×</span> ={' '}
        <Term k="grating-lobe">grating lobe</Term>. Right: a <Term k="pattern-cut">cut</Term> through the beam at φ = φ₀.
      </p>
    </>
  );
}
