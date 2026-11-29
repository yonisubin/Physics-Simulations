import { useMemo, useState } from 'react';
import Plot, { baseLayout } from '../Plot.jsx';
import { useCompute } from '../compute.js';
import { Slider, Select, Toggle, Group, Metric, Timing, Segmented } from '../controls.jsx';
import Term from '../Term.jsx';

const DEFAULTS = { n: 10, d: 0.5, sources: [-12, 8, 40], k: 3, snr: 5, L: 200, coherent: false, smoothing: 'none', seed: 1 };

const list = (v) => (Array.isArray(v) ? v.map((x) => (x == null ? '—' : `${x.toFixed(2)}°`)).join(', ') : `failed: ${v.error}`);

export default function DoaView({ theme }) {
  const [p, setP] = useState(DEFAULTS);
  const set = (k) => (v) => setP((s) => ({ ...s, [k]: v }));
  const setSrc = (i) => (v) => setP((s) => ({ ...s, sources: s.sources.map((x, k) => (k === i ? v : x)) }));

  const params = useMemo(() => {
    const { k, ...rest } = p;
    return { ...rest, sources: p.sources.slice(0, k) };
  }, [p]);
  const state = useCompute('doa', params);
  const r = state.data;

  const plot = useMemo(() => {
    if (!r) return null;
    const est = (key, name, symbol, y, color) => (Array.isArray(r[key]) ? [{
      x: r[key].filter((v) => v != null), y: r[key].filter((v) => v != null).map(() => y),
      type: 'scatter', mode: 'markers', name, cliponaxis: false,
      marker: { symbol, size: 10, color, line: { width: 1.5, color } },
      hovertemplate: `${name} %{x:.2f}°<extra></extra>`,
    }] : []);
    return {
      data: [
        { x: r.theta, y: r.bartlett_db, type: 'scatter', mode: 'lines', name: 'Bartlett', line: { color: theme.neutral, width: 1.5 }, hovertemplate: '%{y:.1f} dB' },
        { x: r.theta, y: r.capon_db, type: 'scatter', mode: 'lines', name: 'Capon', line: { color: theme.s2, width: 2 }, hovertemplate: '%{y:.1f} dB' },
        ...(r.music_db ? [{ x: r.theta, y: r.music_db, type: 'scatter', mode: 'lines', name: 'MUSIC', line: { color: theme.s1, width: 2 }, hovertemplate: '%{y:.1f} dB' }] : []),
        ...est('music', 'MUSIC est.', 'triangle-down', 3, theme.s1),
        ...est('root_music', 'Root-MUSIC est.', 'diamond-open', 6.5, theme.s3),
        ...est('esprit', 'ESPRIT est.', 'x-thin-open', 10, theme.text),
      ],
      layout: baseLayout(theme, {
        hovermode: 'x',
        legend: { orientation: 'h', x: 0, y: -0.2, yanchor: 'top' },
        margin: { l: 52, r: 12, t: 16, b: 44 },
        xaxis: { title: { text: 'θ (deg from broadside)' }, range: [-90, 90], dtick: 30 },
        yaxis: { title: { text: 'Normalized spectrum (dB)' }, range: [-50, 13] },
        shapes: r.true.map((x) => ({
          type: 'line', xref: 'x', yref: 'paper', x0: x, x1: x, y0: 0, y1: 1,
          line: { color: theme.good, width: 1.5, dash: 'dot' },
        })),
        annotations: r.true.length ? [{
          x: r.true[0], y: 1, xref: 'x', yref: 'paper', yanchor: 'bottom', showarrow: false,
          text: 'true', font: { color: theme.muted, size: 11 },
        }] : [],
      }),
    };
  }, [r, theme]);

  return (
    <div className="view">
      <aside className="panel">
        <Group title="Array (ULA)">
          <Slider label="N elements" value={p.n} onChange={set('n')} min={3} max={32} />
          <Slider label="Spacing d/λ" value={p.d} onChange={set('d')} min={0.2} max={1} step={0.01} format={(v) => v.toFixed(2)} />
        </Group>
        <Group title="Sources">
          <Segmented label="Number of sources" value={p.k} onChange={set('k')} options={[[1, '1 source'], [2, '2'], [3, '3']]} />
          {p.sources.slice(0, p.k).map((s, i) => (
            <Slider key={i} term="source" label={`Source ${i + 1}`} value={s} onChange={setSrc(i)} min={-85} max={85} step={0.5} unit="°" />
          ))}
          <Slider label="SNR (per source, per element)" value={p.snr} onChange={set('snr')} min={-20} max={30} unit=" dB" />
          <Slider label="Snapshots L" value={p.L} onChange={set('L')} min={5} max={1000} step={5} />
          <Toggle label="Coherent sources (multipath)" checked={p.coherent} onChange={set('coherent')} />
          <Select label="Spatial smoothing (subspace methods)" value={p.smoothing} onChange={set('smoothing')}
            options={[['none', 'None'], ['forward', 'Forward'], ['fb', 'Forward–backward']]} />
          <button type="button" className="btn" onClick={() => set('seed')(p.seed + 1)}>New noise draw</button>
        </Group>
      </aside>
      <section className="results">
        <p className="view-intro">
          <Term k="tab-doa">DOA</Term>: estimate each source’s <Term k="doa">direction of arrival</Term> from{' '}
          <Term k="snapshots">L snapshots</Term>, by peaks of a <Term k="spatial-spectrum">spatial spectrum</Term> or
          directly from the <Term k="subspace">signal subspace</Term>.
        </p>
        <Timing state={state} />
        {r ? (
          <>
            <div className="metrics">
              <Metric label="MDL source count" value={`${r.mdl}`} warn={r.mdl !== r.true.length} hint={`AIC says ${r.aic}; true count ${r.true.length}`} />
              <Metric label="True" value={list(r.true)} />
              <Metric label="MUSIC" value={list(r.music)} />
              <Metric label="Root-MUSIC" value={list(r.root_music)} />
              <Metric label="ESPRIT" value={list(r.esprit)} />
            </div>
            {p.coherent && p.smoothing === 'none' ? (
              <div className="alert info"><Term k="coherent">Coherent sources</Term> make the source <Term k="covariance">covariance</Term> rank-deficient; <Term k="subspace">subspace methods</Term> need <Term k="spatial-smoothing">spatial smoothing</Term> to resolve them.</div>
            ) : null}
            <div className="plots">
              <div className="card"><Plot {...plot} height={400} label="Bartlett, Capon and MUSIC spectra with estimate markers" /></div>
            </div>
            <p className="legend-note">
              <Term k="spatial-spectrum">Normalized spectrum</Term> in <Term k="db">dB</Term>:{' '}
              <span className="key neutral">grey</span> = <Term k="bartlett">Bartlett</Term>,{' '}
              <span className="key s2">orange</span> = <Term k="capon">Capon</Term>,{' '}
              <span className="key s1">blue</span> = <Term k="music">MUSIC</Term>. Markers above the plot are the{' '}
              <Term k="music">MUSIC</Term>, <Term k="root-music">Root-MUSIC</Term> and <Term k="esprit">ESPRIT</Term>{' '}
              estimates; <span className="key good">dotted green</span> = <Term k="true-doa">true directions</Term>.
            </p>
            <p className="note">Bartlett and Capon use the full sample <Term k="covariance">covariance</Term>; MUSIC, Root-MUSIC and ESPRIT use the smoothed covariance when smoothing is on and are told the true source count (the <Term k="mdl">MDL</Term> metric shows how well it could be estimated; hover it for the <Term k="aic">AIC</Term> count). Every method compares the data with the <Term k="steering-vector">steering vector</Term> a(θ) of each candidate angle. No unbiased method can beat the <Term k="crb">Cramér–Rao bound</Term> on accuracy.</p>
          </>
        ) : <div className="placeholder">Computing…</div>}
      </section>
    </div>
  );
}
