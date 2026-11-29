// Terminal characteristics (I–V, C–V, transfer/output) with analytic overlays.
// Clicking or dragging on the curve scrubs every other view to that bias (FR-24).
import { useMemo } from 'react';
import { useStore, selectedIndex, sweptValue } from '../state/store';
import { Plot, type Series, type Marker } from '../plots/Plot';
import { cssVar } from '../plots/canvas';
import { diodeTheory, squareLaw } from '../physics/theory';
import { eng, fixed } from '../physics/format';
import { Segmented, Term, Toggle } from './controls';

const PALETTE = ['--electron', '--hole', '--accent', '--ok', '--theory', '--warn'];

export function CurveCard() {
  const device = useStore((s) => s.device);
  const results = useStore((s) => s.results);
  const devices = useStore((s) => s.devices);
  const models = useStore((s) => s.models);
  const logI = useStore((s) => s.logCurrent);
  const theory = useStore((s) => s.showTheory);
  const curve = useStore((s) => s.curve);
  const set = useStore((s) => s.set);
  const setBias = useStore((s) => s.setBias);
  const idx = useStore(selectedIndex);
  const info = results.device === device ? results.info : null;
  const pts = results.points;
  const sel = idx >= 0 ? pts[idx] : null;
  const output = device === 'mosfet' && devices.mosfet.sweep.mode === 'output';

  const content = useMemo(() => {
    if (!info || !pts.length) return null;
    const series: Series[] = [];
    const markers: Marker[] = [];
    const vlines: { x: number; color: string; label?: string }[] = [];
    const hlines: { y: number; color: string; label?: string }[] = [];
    let xLabel = '';
    let yLabel = '';
    let yLog = false;
    let yDomain: [number, number] | undefined;
    let readout = '';
    if (device === 'diode') {
      const v = pts.map((p) => p.meta.biases.anode ?? 0);
      const i = pts.map((p) => p.meta.terminal_currents.anode);
      const y = i.map((c) => (logI ? Math.abs(c) : c * 1e3));
      xLabel = 'anode voltage V_A (V)';
      yLabel = logI ? '|I| (A)' : 'I (mA)';
      yLog = logI;
      series.push({ x: v, y, color: cssVar('--electron'), width: 2.6, label: 'SemiSim', mask: v.map((_, k) => pts[k].meta.converged) });
      if (theory) {
        const th = diodeTheory(info, devices.diode.params, models, v);
        const f = (a: number[]) => a.map((c) => (logI ? Math.abs(c) : c * 1e3));
        series.push({ x: v, y: f(th.ideal), color: cssVar('--theory'), dash: [6, 4], width: 1.6, label: 'Shockley (n = 1)' });
        if (models.srh) series.push({ x: v, y: f(th.recomb), color: cssVar('--warn'), dash: [2, 3], width: 1.6, label: 'depletion recomb. (n = 2)' });
      }
      if (logI) {
        const finite = y.filter((q) => q > 0);
        const top = Math.max(...finite);
        yDomain = [Math.max(Math.min(...finite), top * 1e-16), top * 3];
      }
      if (sel) {
        const k = idx;
        const val = sel.meta.terminal_currents.anode;
        markers.push({ x: sel.meta.biases.anode ?? 0, y: logI ? Math.abs(val) : val * 1e3, color: cssVar('--fg') });
        let n = NaN;
        if (k > 0 && k < pts.length - 1) {
          const a = pts[k - 1];
          const b = pts[k + 1];
          const ia = a.meta.terminal_currents.anode;
          const ib = b.meta.terminal_currents.anode;
          if (ia > 0 && ib > 0) n = ((b.meta.biases.anode ?? 0) - (a.meta.biases.anode ?? 0)) / (info.vt * Math.log(ib / ia));
        }
        readout = `I = ${Math.abs(val) < 1e-20 ? '0 A (equilibrium)' : eng(val, 'A')}${Number.isFinite(n) && n > 0.8 && n < 5 ? ` · ideality n = ${n.toFixed(2)}` : ''}`;
      }
    } else if (device === 'moscap') {
      const a = info.analytic;
      const v = pts.map((p) => p.meta.biases.gate ?? 0);
      const lf = pts.map((p) => p.meta.scalars.c_lf / a.cox);
      const hf = pts.map((p) => p.meta.scalars.c_hf / a.cox);
      xLabel = 'gate voltage V_G (V)';
      yLabel = 'C / C_ox';
      yDomain = [0, 1.1];
      const ok = pts.map((q) => q.meta.converged);
      series.push({ x: v, y: lf, color: cssVar('--electron'), width: 2.6, label: 'low frequency', mask: ok });
      series.push({ x: v, y: hf, color: cssVar('--hole'), width: 2.6, label: 'high frequency', mask: ok });
      if (theory) {
        hlines.push({ y: 1, color: cssVar('--theory'), label: 'C_ox' });
        hlines.push({ y: a.cmin / a.cox, color: cssVar('--theory'), label: 'C_min (depl. approx.)' });
        vlines.push({ x: a.vfb, color: cssVar('--muted'), label: 'V_FB' });
        vlines.push({ x: a.vth, color: cssVar('--muted'), label: 'V_th' });
      }
      if (sel) {
        const vg = sel.meta.biases.gate ?? 0;
        markers.push({ x: vg, y: sel.meta.scalars.c_lf / a.cox, color: cssVar('--electron') });
        markers.push({ x: vg, y: sel.meta.scalars.c_hf / a.cox, color: cssVar('--hole') });
        readout = `C_LF = ${fixed(sel.meta.scalars.c_lf / a.cox, 3)} C_ox · C_HF = ${fixed(sel.meta.scalars.c_hf / a.cox, 3)} C_ox · C_ox = ${(a.cox * 1e9).toFixed(1)} nF/cm²`;
      }
    } else {
      const p = devices.mosfet.params;
      const w = p.width_um;
      const a = info.analytic;
      if (!output) {
        const v = pts.map((q) => q.meta.biases.gate ?? 0);
        const i = pts.map((q) => q.meta.terminal_currents.drain * w);
        xLabel = 'gate voltage V_GS (V)';
        yLabel = logI ? 'I_D (A)' : 'I_D (µA)';
        yLog = logI;
        series.push({ x: v, y: i.map((c) => (logI ? Math.abs(c) : c * 1e6)), color: cssVar('--electron'), width: 2.6, label: `SemiSim, V_DS = ${devices.mosfet.sweep.vds_fixed} V`, points: true, mask: pts.map((q) => q.meta.converged) });
        if (theory) {
          const vs = Array.from({ length: 80 }, (_, k) => devices.mosfet.sweep.vgs_start + ((devices.mosfet.sweep.vgs_stop - devices.mosfet.sweep.vgs_start) * k) / 79);
          series.push({ x: vs, y: vs.map((g) => squareLaw(info, p, g, devices.mosfet.sweep.vds_fixed) * w * (logI ? 1 : 1e6)), color: cssVar('--theory'), dash: [6, 4], width: 1.6, label: 'square law' });
          vlines.push({ x: a.vth, color: cssVar('--muted'), label: 'V_th' });
        }
        if (sel) {
          const c = sel.meta.terminal_currents.drain * w;
          markers.push({ x: sel.meta.biases.gate ?? 0, y: logI ? Math.abs(c) : c * 1e6, color: cssVar('--fg') });
          readout = `I_D = ${eng(c, 'A')} (W = ${w} µm)`;
        }
      } else {
        xLabel = 'drain voltage V_DS (V)';
        yLabel = 'I_D (µA)';
        const top = Math.max(1e-9, ...pts.map((q) => q.meta.terminal_currents.drain * w * 1e6));
        yDomain = [0, top * (theory ? 1.6 : 1.12)];
        const curves = [...new Set(pts.map((q) => q.meta.curve))];
        curves.forEach((c, k) => {
          const cp = pts.filter((q) => q.meta.curve === c);
          const vgs = cp[0].meta.biases.gate ?? 0;
          series.push({
            x: cp.map((q) => q.meta.biases.drain ?? 0),
            y: cp.map((q) => q.meta.terminal_currents.drain * w * 1e6),
            color: cssVar(PALETTE[k % PALETTE.length]),
            width: c === curve ? 3 : 1.8,
            label: `V_GS = ${vgs} V`,
            points: true,
            mask: cp.map((q) => q.meta.converged),
          });
          if (theory) {
            const vs = Array.from({ length: 60 }, (_, j) => (devices.mosfet.sweep.vds_stop * j) / 59);
            series.push({ x: vs, y: vs.map((d) => squareLaw(info, p, vgs, d) * w * 1e6), color: cssVar(PALETTE[k % PALETTE.length]), dash: [4, 4], width: 1 });
          }
        });
        if (sel) {
          const c = sel.meta.terminal_currents.drain * w;
          markers.push({ x: sel.meta.biases.drain ?? 0, y: c * 1e6, color: cssVar('--fg') });
          readout = `V_GS = ${sel.meta.biases.gate} V · I_D = ${eng(c, 'A')}${theory ? ' · dashed: square law' : ''}`;
        }
      }
    }
    return { series, markers, vlines, hlines, xLabel, yLabel, yLog, yDomain, readout };
  }, [info, pts, sel, idx, device, devices, models, logI, theory, output, curve]);

  const onPick = (x: number) => {
    if (!pts.length) return;
    if (output) {
      // Pick the nearest point (any curve) by V_DS, keep the selected curve.
      setBias(x);
      return;
    }
    setBias(x);
  };

  const title = device === 'diode' ? 'Current–voltage' : device === 'moscap' ? <><Term k="C–V">C–V</Term> characteristic</> : output ? 'Output characteristics' : 'Transfer characteristic';
  return (
    <div className="card curve-card" data-testid="curve-card">
      <div className="card-head">
        <h2>{title}</h2>
        <div className="card-tools">
          {device !== 'moscap' && !output && (
            <Segmented
              value={logI ? 'log' : 'lin'}
              onChange={(v) => set({ logCurrent: v === 'log' })}
              options={[
                { value: 'log', label: 'log' },
                { value: 'lin', label: 'linear' },
              ]}
            />
          )}
          <Toggle label="Theory" value={theory} onChange={(v) => set({ showTheory: v })} testId="theory-toggle" />
        </div>
      </div>
      <div className="card-body">
        {content ? (
          <Plot
            testId="curve-plot"
            series={content.series}
            markers={content.markers}
            vlines={content.vlines}
            hlines={content.hlines}
            xLabel={content.xLabel}
            yLabel={content.yLabel}
            yLog={content.yLog}
            yDomain={content.yDomain}
            legend
            onClickX={onPick}
          />
        ) : (
          <div className="placeholder small">{results.status === 'running' ? 'Running sweep…' : 'No data yet'}</div>
        )}
      </div>
      <div className="card-foot">{content?.readout ?? ' '}</div>
      {output && (
        <div className="curve-picker">
          {devices.mosfet.sweep.vgs_family.map((g, k) => (
            <button key={k} className={k === curve ? 'chip on' : 'chip'} onClick={() => set({ curve: k })}>
              V_GS = {g} V
            </button>
          ))}
        </div>
      )}
      {void sweptValue}
    </div>
  );
}
