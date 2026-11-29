// The main interaction: a bias slider that scrubs through the computed sweep
// (every view follows), a play button that animates it, and the MOSFET sweep
// controls (mode, fixed bias, run/cancel with progress).
import { useEffect, useRef } from 'react';
import { useStore, selectedIndex } from '../state/store';
import { PRIMARY } from '../state/params';
import { runNow, cancelRun } from '../state/runner';
import { volts } from '../physics/format';
import { Segmented, Sym, Term } from './controls';

export function BiasBar() {
  const device = useStore((s) => s.device);
  const bias = useStore((s) => s.bias[s.device]);
  const devices = useStore((s) => s.devices);
  const results = useStore((s) => s.results);
  const playing = useStore((s) => s.playing);
  const stale = useStore((s) => s.stale);
  const set = useStore((s) => s.set);
  const setBias = useStore((s) => s.setBias);
  const idx = useStore(selectedIndex);
  const raf = useRef(0);

  const mf = devices.mosfet.sweep;
  const output = device === 'mosfet' && mf.mode === 'output';
  let lo: number;
  let hi: number;
  let step: number;
  if (device === 'mosfet') {
    lo = output ? 0 : mf.vgs_start;
    hi = output ? mf.vds_stop : mf.vgs_stop;
    step = (hi - lo) / Math.max(1, (output ? mf.vds_steps : mf.vgs_steps) - 1);
  } else {
    const sw = devices[device].sweep;
    lo = Math.min(sw.start, sw.stop);
    hi = Math.max(sw.start, sw.stop);
    step = sw.step;
  }
  const label = output ? 'V_DS' : PRIMARY[device].label;

  // Play: sweep the bias across the computed points at ~4 s per full range.
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let dir = 1;
    const tick = (t: number) => {
      const s = useStore.getState();
      const dt = (t - last) / 1000;
      last = t;
      let v = s.bias[s.device] + (dir * (hi - lo) * dt) / 4;
      if (v >= hi) {
        v = hi;
        dir = -1;
      } else if (v <= lo) {
        v = lo;
        dir = 1;
      }
      s.setBias(v);
      raf.current = requestAnimationFrame(tick);
    };
    if (bias >= hi - 1e-9) setBias(lo);
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, lo, hi]);

  const running = results.status === 'running';
  const done = results.points.length;
  const total = results.total || 1;
  const sel = idx >= 0 ? results.points[idx] : null;
  const shown = sel ? (output ? sel.meta.biases.drain : sel.meta.biases[PRIMARY[device].contact]) ?? 0 : bias;

  const updSweep = (patch: Partial<typeof mf>) => set({ devices: { ...devices, mosfet: { ...devices.mosfet, sweep: { ...mf, ...patch } } } });
  const updSweep1D = (patch: Partial<{ start: number; stop: number }>) => {
    if (device === 'mosfet') return;
    const d = devices[device];
    set({ devices: { ...devices, [device]: { ...d, sweep: { ...d.sweep, ...patch } } } });
  };

  return (
    <div className="card bias-bar" data-testid="bias-bar">
      <button className={`play ${playing ? 'on' : ''}`} onClick={() => set({ playing: !playing, follow: false })} aria-label={playing ? 'Pause' : 'Play bias sweep'} disabled={!done} data-testid="play">
        {playing ? (
          <svg viewBox="0 0 24 24" width="20" height="20"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" /></svg>
        ) : (
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M7 5l12 7-12 7z" fill="currentColor" /></svg>
        )}
      </button>
      <div className="bias-main">
        <div className="bias-head">
          <span className="bias-label">
            <Term k={label === 'V_A' ? 'V_bi' : label}><Sym s={label} /></Term>
          </span>
          <span className="bias-value" data-testid="bias-value">{volts(shown)}</span>
          {device === 'diode' && <span className="bias-hint">{shown > 0.05 ? 'forward bias' : shown < -0.05 ? 'reverse bias' : 'equilibrium'}</span>}
          {device === 'moscap' && results.info && <span className="bias-hint">{mosRegime(shown, results.info.analytic.vfb, results.info.analytic.vth)}</span>}
          {device === 'mosfet' && results.info && !output && <span className="bias-hint">{shown < results.info.analytic.vth ? 'below threshold' : 'channel on'}</span>}
        </div>
        <input
          className="bias-slider"
          type="range"
          min={lo}
          max={hi}
          step={step}
          value={Math.min(hi, Math.max(lo, bias))}
          onChange={(e) => {
            set({ playing: false });
            setBias(+e.target.value);
          }}
          aria-label={`${label} bias`}
          data-testid="bias-slider"
        />
        <div className="bias-scale">
          <span>{volts(lo)}</span>
          {device !== 'mosfet' && (
            <span className="sweep-edit">
              sweep
              <input type="number" step="0.1" value={devices[device].sweep.start} onChange={(e) => updSweep1D({ start: +e.target.value })} aria-label="sweep start" />
              to
              <input type="number" step="0.1" value={devices[device].sweep.stop} onChange={(e) => updSweep1D({ stop: +e.target.value })} aria-label="sweep stop" />
              V
            </span>
          )}
          <span>{volts(hi)}</span>
        </div>
      </div>
      {device === 'mosfet' && (
        <div className="mosfet-run">
          <Segmented
            value={mf.mode}
            onChange={(v) => updSweep({ mode: v })}
            options={[
              { value: 'transfer', label: 'I_D–V_GS' },
              { value: 'output', label: 'I_D–V_DS' },
            ]}
            testId="mosfet-mode"
          />
          {mf.mode === 'transfer' ? (
            <label className="inline">
              V_DS
              <select className="select" value={mf.vds_fixed} onChange={(e) => updSweep({ vds_fixed: +e.target.value })}>
                {[0.05, 0.1, 0.5, 1, 1.5, 2].map((v) => (
                  <option key={v} value={v}>
                    {v} V
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="inline">
              V_GS
              <input
                className="text"
                defaultValue={mf.vgs_family.join(', ')}
                onBlur={(e) => {
                  const vals = e.target.value.split(/[ ,;]+/).map(Number).filter((v) => Number.isFinite(v)).slice(0, 6);
                  if (vals.length) updSweep({ vgs_family: vals });
                }}
                aria-label="Gate voltages of the output family"
              />
            </label>
          )}
          {running ? (
            <button className="btn" onClick={cancelRun} data-testid="cancel">
              Stop
            </button>
          ) : (
            <button className={`btn primary ${stale ? 'pulse' : ''}`} onClick={() => runNow()} data-testid="run">
              {stale ? 'Run sweep' : 'Re-run'}
            </button>
          )}
        </div>
      )}
      {running && (
        <div className="progress" title={`${done} of ${total} bias points`}>
          <div className="progress-bar" style={{ width: `${(100 * done) / total}%` }} />
        </div>
      )}
    </div>
  );
}

export function mosRegime(vg: number, vfb: number, vth: number): string {
  const p = vth > vfb;
  if (p ? vg < vfb - 0.05 : vg > vfb + 0.05) return 'accumulation';
  if (p ? vg < vth : vg > vth) return Math.abs(vg - vfb) < 0.05 ? 'flat band' : 'depletion';
  return 'inversion';
}
