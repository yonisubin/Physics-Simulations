// Central visual: band diagram (1D) or 2D field map (MOSFET).
import { useMemo } from 'react';
import { useStore, useSelectedPoint, type Field2D } from '../state/store';
import type { BiasPoint, DeviceInfo, Fields } from '../physics/types';
import { BandDiagram, type BandData } from '../plots/BandDiagram';
import { Heatmap2D, fieldSpec } from '../plots/Heatmap2D';
import { Plot } from '../plots/Plot';
import { linearAxis, mosAxis, type PosAxis } from '../plots/axis';
import { Segmented, Term, Toggle } from './controls';
import { cssVar } from '../plots/canvas';

/** Node lies in the semiconductor (1D: adjacent cell is region 0). */
export function semiMask1D(info: DeviceInfo): boolean[] {
  const n = info.nx;
  return Array.from({ length: n }, (_, k) => (k > 0 && info.regions[k - 1] === 0) || (k < n - 1 && info.regions[k] === 0));
}

export function bandData1D(info: DeviceInfo, f: Fields, semi: boolean[]): BandData {
  return { x: info.x_um, semi, ec: f.ec, ev: f.ev, ei: f.ei, efn: f.efn, efp: f.efp, n: f.n, p: f.p, netDoping: info.net_doping, jn: f.jn_x, jp: f.jp_x };
}

export function axis1D(info: DeviceInfo): PosAxis {
  if (info.kind === 'moscap') return mosAxis(info.analytic.tox_um, info.x_um[info.nx - 1]);
  return linearAxis(info.x_um[0], info.x_um[info.nx - 1]);
}

/** Stable energy range over the whole sweep so the diagram does not jump while scrubbing. */
export function energyRange(points: BiasPoint[], semi: ArrayLike<boolean>, gate: boolean): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    const f = p.fields;
    if (!f) continue;
    for (let i = 0; i < f.ec.length; i++) {
      if (!semi[i]) continue;
      lo = Math.min(lo, f.ev[i], f.efp[i]);
      hi = Math.max(hi, f.ec[i], f.efn[i]);
    }
    if (gate) {
      const vg = p.meta.biases.gate ?? 0;
      lo = Math.min(lo, -vg);
      hi = Math.max(hi, -vg);
    }
  }
  if (!Number.isFinite(lo)) return [-1, 1];
  const pad = 0.12 * (hi - lo);
  return [lo - pad, hi + pad];
}

export function topDecade(info: DeviceInfo): number {
  let m = 1;
  for (const v of info.net_doping) m = Math.max(m, Math.abs(v));
  return Math.log10(m);
}

const FIELDS: { value: Field2D; label: string }[] = [
  { value: 'logn', label: 'Electrons' },
  { value: 'logp', label: 'Holes' },
  { value: 'psi', label: 'Potential' },
  { value: 'ec', label: 'E_C' },
  { value: 'efield', label: '|E|' },
  { value: 'current', label: 'Current' },
  { value: 'rho', label: 'Charge' },
  { value: 'r', label: 'Recomb.' },
];

export function defaultCutline(info: DeviceInfo) {
  const a = info.analytic;
  const xm = 0.5 * (a.gate_x0_um + a.gate_x1_um);
  return { x0: xm, y0: info.y_um[0], x1: xm, y1: Math.min(info.y_um[info.ny - 1], 0.25) };
}

export function MainView() {
  const results = useStore((s) => s.results);
  const device = useStore((s) => s.device);
  const view1d = useStore((s) => s.view1d);
  const field2d = useStore((s) => s.field2d);
  const stretch = useStore((s) => s.stretchY);
  const cut = useStore((s) => s.cutline);
  const particles = useStore((s) => s.showParticles);
  const hoverX = useStore((s) => s.hoverX);
  const highlight = useStore((s) => s.highlight);
  const showMesh = useStore((s) => s.showMesh);
  const set = useStore((s) => s.set);
  const point = useSelectedPoint();
  const info = results.info && results.device === device ? results.info : null;

  const semi = useMemo(() => (info && info.dim === 1 ? semiMask1D(info) : []), [info]);
  // Energy window: the selected point, padded; eased in the diagram.
  const yRange = useMemo(() => (point ? energyRange([point], semi, device === 'moscap') : ([-1, 1] as [number, number])), [point, semi, device]);
  const axis = useMemo(() => (info && info.dim === 1 ? axis1D(info) : null), [info]);
  const data = useMemo(() => (info && point?.fields && info.dim === 1 ? bandData1D(info, point.fields, semi) : null), [info, point, semi]);
  const ranges = useMemo(() => {
    if (!info || info.dim !== 2) return undefined;
    const out: Partial<Record<Field2D, [number, number]>> = {};
    for (const k of ['psi', 'ec', 'current'] as Field2D[]) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const p of results.points) {
        if (!p.fields) continue;
        const sp = fieldSpec(p.fields, k);
        lo = Math.min(lo, sp.range[0]);
        hi = Math.max(hi, sp.range[1]);
      }
      if (Number.isFinite(lo)) out[k] = [lo, hi];
    }
    return out;
  }, [info, results.points]);

  const title = device === 'mosfet' ? '2D cross-section' : view1d === 'bands' ? 'Energy-band diagram' : 'Carrier densities';

  return (
    <div className="card main-view" data-testid="main-view">
      <div className="card-head">
        <h2>{title}</h2>
        <div className="card-tools">
          {device !== 'mosfet' ? (
            <>
              <Segmented
                value={view1d}
                onChange={(v) => set({ view1d: v })}
                options={[
                  { value: 'bands', label: 'Bands' },
                  { value: 'carriers', label: 'Carriers' },
                ]}
                testId="view1d"
              />
              {view1d === 'bands' && <Toggle label="Particles" value={particles} onChange={(v) => set({ showParticles: v })} />}
            </>
          ) : (
            <>
              <select className="select" value={field2d} onChange={(e) => set({ field2d: e.target.value as Field2D })} data-testid="field2d" aria-label="Field shown in the 2D map">
                {FIELDS.map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
              <Toggle label="Stretch depth" value={stretch} onChange={(v) => set({ stretchY: v })} />
            </>
          )}
          <Toggle label="Mesh" value={showMesh} onChange={(v) => set({ showMesh: v })} testId="mesh-toggle" />
        </div>
      </div>
      <div className="card-body">
        {!info || !point?.fields ? (
          <Placeholder />
        ) : info.dim === 2 ? (
          <Heatmap2D
            info={info}
            fields={point.fields}
            field={field2d}
            biases={point.meta.biases}
            stretch={stretch}
            cutline={cut ?? defaultCutline(info)}
            onCutline={(c) => set({ cutline: c })}
            ranges={ranges}
            showMesh={showMesh}
            testId="heatmap"
          />
        ) : view1d === 'bands' && data && axis ? (
          <BandDiagram
            data={data}
            axis={axis}
            yRange={yRange}
            kind={info.kind === 'moscap' ? 'moscap' : 'diode'}
            hoverX={hoverX}
            onHover={(x) => set({ hoverX: x })}
            particles={particles}
            gateLevel={info.kind === 'moscap' ? -(point.meta.biases.gate ?? 0) : null}
            highlight={highlight}
            topDecade={topDecade(info)}
            meshNodes={showMesh ? info.x_um : null}
            testId="band-diagram"
          />
        ) : (
          <CarriersPlot info={info} f={point.fields} semi={semi} />
        )}
        {device === 'mosfet' && info && point?.fields && (
          <div className="map-legend">
            <Term k="streamlines">— — electron flow</Term> · <span className="dash-white">- - -</span> metallurgical junction · <Term k="cutline">cutline</Term>
          </div>
        )}
      </div>
    </div>
  );
}

function CarriersPlot({ info, f, semi }: { info: DeviceInfo; f: Fields; semi: boolean[] }) {
  const hoverX = useStore((s) => s.hoverX);
  const set = useStore((s) => s.set);
  const absN = info.net_doping.map((v) => Math.abs(v));
  const xd: [number, number] | undefined = info.kind === 'moscap' ? [0, Math.min(info.x_um[info.nx - 1], 3 * info.analytic.wmax_um)] : undefined;
  return (
    <Plot
      testId="carriers-plot"
      yLog
      xDomain={xd}
      xLabel={info.kind === 'moscap' ? 'depth below the oxide (µm)' : 'x (µm)'}
      yLabel="concentration (cm⁻³)"
      legend
      crosshairX={hoverX}
      onHoverX={(x) => set({ hoverX: x })}
      series={[
        { x: info.x_um, y: absN, color: cssVar('--muted'), dash: [5, 4], width: 1.5, label: '|N_D − N_A|', mask: semi },
        { x: info.x_um, y: f.n, color: cssVar('--electron'), width: 2.5, label: 'electrons n', mask: semi },
        { x: info.x_um, y: f.p, color: cssVar('--hole'), width: 2.5, label: 'holes p', mask: semi },
      ]}
      hlines={[{ y: info.ni, color: cssVar('--ei'), label: 'n_i' }]}
    />
  );
}

function Placeholder() {
  const status = useStore((s) => s.results.status);
  const error = useStore((s) => s.results.error);
  return (
    <div className="placeholder">
      {status === 'error' ? (
        <div className="err">Simulation failed: {error}</div>
      ) : (
        <>
          <div className="spinner" />
          <div>Solving drift-diffusion equations…</div>
        </>
      )}
    </div>
  );
}
