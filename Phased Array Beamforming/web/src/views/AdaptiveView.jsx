import { useMemo, useState } from 'react';
import Plot, { baseLayout } from '../Plot.jsx';
import { useCompute } from '../compute.js';
import { Slider, Toggle, Group, Metric, Timing, fmt } from '../controls.jsx';

const DEFAULTS = {
  n: 16, d: 0.5, target: 0, snr: 0, L: 64, loading_on: true, loading_db: 0,
  target_in_training: false, seed: 1,
  jammers: [{ theta: 32, jnr: 30 }, { theta: -45, jnr: 40 }],
};
const NEW_JAMMERS = [{ theta: 32, jnr: 30 }, { theta: -45, jnr: 40 }, { theta: 60, jnr: 20 }];

export default function AdaptiveView({ theme }) {
  const [p, setP] = useState(DEFAULTS);
  const set = (k) => (v) => setP((s) => ({ ...s, [k]: v }));
  const setJam = (i, k) => (v) => setP((s) => ({
    ...s, jammers: s.jammers.map((j, idx) => (idx === i ? { ...j, [k]: v } : j)),
  }));

  const params = useMemo(() => {
    const { loading_on, ...rest } = p;
    return { ...rest, loading_db: loading_on ? p.loading_db : null };
  }, [p]);
  const state = useCompute('adaptive', params);
  const r = state.data;

  const plot = useMemo(() => {
    if (!r) return null;
    const shapes = [
      { x: r.target, color: theme.good, dash: 'dash' },
      ...r.jammers.map((j) => ({ x: j.theta, color: theme.bad, dash: 'dot' })),
    ].map(({ x, color, dash }) => ({
      type: 'line', xref: 'x', yref: 'paper', x0: x, x1: x, y0: 0, y1: 1, line: { color, width: 1.5, dash },
    }));
    return {
      data: [
        {
          x: r.theta, y: r.quiescent_db, type: 'scatter', mode: 'lines', name: 'Quiescent (delay-and-sum)',
          line: { color: theme.neutral, width: 1.5, dash: 'dash' }, hovertemplate: '%{y:.1f} dB',
        },
        {
          x: r.theta, y: r.mvdr_db, type: 'scatter', mode: 'lines', name: 'MVDR (sample covariance)',
          line: { color: theme.s1, width: 2 }, hovertemplate: '%{y:.1f} dB',
        },
        {
          x: r.jammers.map((j) => j.theta), y: r.jammers.map(() => 6), type: 'scatter', mode: 'markers+text',
          name: 'Jammer', text: r.jammers.map((j) => `J ${j.jnr} dB`), textposition: 'top center',
          textfont: { color: theme.text, size: 11 }, cliponaxis: false,
          marker: { symbol: 'triangle-down', size: 11, color: theme.bad }, hovertemplate: 'jammer %{x}°<extra></extra>',
        },
        {
          x: [r.target], y: [6], type: 'scatter', mode: 'markers', name: 'Target',
          marker: { symbol: 'star', size: 13, color: theme.good }, hovertemplate: 'target %{x}°<extra></extra>',
        },
      ],
      layout: baseLayout(theme, {
        xaxis: { title: { text: 'θ (deg from broadside)' }, range: [-90, 90], dtick: 30 },
        yaxis: { title: { text: 'Response re. target (dB)' }, range: [-90, 14] },
        shapes,
      }),
    };
  }, [r, theme]);

  return (
    <div className="view">
      <aside className="panel">
        <Group title="Array (ULA)">
          <Slider label="N elements" value={p.n} onChange={set('n')} min={4} max={64} />
          <Slider label="Spacing d/λ" value={p.d} onChange={set('d')} min={0.2} max={1} step={0.01} format={(v) => v.toFixed(2)} />
        </Group>
        <Group title="Target">
          <Slider label="Target angle" value={p.target} onChange={set('target')} min={-80} max={80} step={0.5} unit="°" />
          <Slider label="Target SNR" value={p.snr} onChange={set('snr')} min={-20} max={20} unit=" dB" />
        </Group>
        <Group title="Jammers">
          {p.jammers.map((j, i) => (
            <div className="jam" key={i}>
              <div className="jam-head">
                <span>Jammer {i + 1}</span>
                {p.jammers.length > 1 ? (
                  <button type="button" className="link" onClick={() => setP((s) => ({ ...s, jammers: s.jammers.filter((_, k) => k !== i) }))}>
                    Remove
                  </button>
                ) : null}
              </div>
              <Slider label="Angle" value={j.theta} onChange={setJam(i, 'theta')} min={-89} max={89} step={0.5} unit="°" />
              <Slider label="JNR" value={j.jnr} onChange={setJam(i, 'jnr')} min={0} max={60} unit=" dB" />
            </div>
          ))}
          {p.jammers.length < 3 ? (
            <button type="button" className="btn" onClick={() => setP((s) => ({ ...s, jammers: [...s.jammers, NEW_JAMMERS[s.jammers.length]] }))}>
              Add jammer
            </button>
          ) : null}
        </Group>
        <Group title="Training data">
          <Slider label="Snapshots L" value={p.L} onChange={set('L')} min={4} max={512} />
          <Toggle label="Diagonal loading" checked={p.loading_on} onChange={set('loading_on')} />
          {p.loading_on ? (
            <Slider label="Loading δ / σ²" value={p.loading_db} onChange={set('loading_db')} min={-20} max={30} unit=" dB" />
          ) : null}
          <Toggle label="Target present in training data" checked={p.target_in_training} onChange={set('target_in_training')} />
          <button type="button" className="btn" onClick={() => set('seed')(p.seed + 1)}>New training data</button>
        </Group>
      </aside>
      <section className="results">
        <Timing state={state} />
        {r ? (
          <>
            <div className="metrics">
              <Metric label="MVDR SINR" value={fmt(r.sinr_mvdr_db, 2)} unit="dB" />
              <Metric label="Optimum SINR" value={fmt(r.sinr_opt_db, 2)} unit="dB" hint="σₛ² aₛᴴ R_in⁻¹ aₛ with the true covariance" />
              <Metric label="Loss vs optimum" value={fmt(r.sinr_loss_db, 2)} unit="dB" warn={r.sinr_loss_db < -3} />
              <Metric label="Quiescent SINR" value={fmt(r.sinr_quiescent_db, 2)} unit="dB" />
              <Metric label="RMB expected loss" value={fmt(r.rmb_expected_loss_db, 2)} unit="dB"
                hint="Reed–Mallett–Brennan: (L+2−N)/(L+1), target-free training, no loading" />
              {r.jammers.map((j, i) => (
                <Metric key={i} label={`Null at J${i + 1} (${j.theta}°)`} value={fmt(j.mvdr_db, 1)} unit="dB"
                  hint={`Quiescent response there: ${fmt(j.quiescent_db, 1)} dB`} />
              ))}
              {r.warning ? <div className="alert">{r.warning}</div> : null}
              {p.target_in_training && p.snr > -10 ? (
                <div className="alert info">With the target in the training data, small mismatch and finite L make MVDR partially cancel the target (signal self-nulling); loading helps.</div>
              ) : null}
            </div>
            <div className="plots">
              <div className="card"><Plot {...plot} height={380} label="Quiescent and MVDR beam patterns with jammer markers" /></div>
            </div>
          </>
        ) : <div className="placeholder">Computing…</div>}
      </section>
    </div>
  );
}
