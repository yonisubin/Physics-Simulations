// Field profiles (FR-21): linked small multiples for 1D devices, and the
// band diagram + densities along the cutline for the 2D MOSFET (FR-23).
import { useMemo, useState } from 'react';
import { useStore, useSelectedPoint } from '../state/store';
import { Plot } from '../plots/Plot';
import { BandDiagram } from '../plots/BandDiagram';
import { cssVar } from '../plots/canvas';
import { linearAxis } from '../plots/axis';
import { Grid } from '../plots/grid';
import { semiMask1D, defaultCutline, topDecade, energyRange } from './MainView';
import { Segmented } from './controls';
import type { DeviceInfo, Fields } from '../physics/types';

export function ProfilesCard() {
  const device = useStore((s) => s.device);
  return device === 'mosfet' ? <CutlineCard /> : <SmallMultiples />;
}

function SmallMultiples() {
  const results = useStore((s) => s.results);
  const device = useStore((s) => s.device);
  const hoverX = useStore((s) => s.hoverX);
  const set = useStore((s) => s.set);
  const point = useSelectedPoint();
  const [cur, setCur] = useState<'total' | 'split'>('total');
  const info = results.device === device ? results.info : null;
  const semi = useMemo(() => (info && info.dim === 1 ? semiMask1D(info) : []), [info]);
  if (!info || info.dim !== 1 || !point?.fields) return <div className="card profiles"><div className="placeholder small">Profiles appear here</div></div>;
  const f = point.fields;
  const x = info.x_um;
  const xd: [number, number] | undefined = info.kind === 'moscap' ? [-info.analytic.tox_um, Math.min(x[x.length - 1], 2.5 * info.analytic.wmax_um)] : undefined;
  const common = { crosshairX: hoverX, onHoverX: (v: number | null) => set({ hoverX: v }), xDomain: xd, height: '100%' };
  const kv = (a: ArrayLike<number>, s: number) => Array.from(a, (v) => v * s);
  return (
    <div className="card profiles" data-testid="profiles">
      <div className="card-head">
        <h2>Inside the device</h2>
        <div className="card-tools">
          <Segmented
            value={cur}
            onChange={setCur}
            options={[
              { value: 'total', label: 'J_n, J_p' },
              { value: 'split', label: 'drift / diffusion' },
            ]}
          />
        </div>
      </div>
      <div className="multiples">
        <Plot {...common} title="Electric field (kV/cm)" series={[{ x, y: kv(f.ex, 1e-3), color: cssVar('--accent'), fillTo: 0, fillColor: 'rgba(167,139,250,0.15)' }]} />
        <Plot {...common} title="Charge density ρ/q (cm⁻³)" series={[{ x, y: f.rho, color: cssVar('--theory'), fillTo: 0, fillColor: 'rgba(244,114,182,0.15)', mask: semi }]} />
        <Plot {...common} title="Potential ψ (V)" minSpan={0.1} series={[{ x, y: f.psi, color: cssVar('--fg') }]} />
        {cur === 'total' ? (
          <Plot
            {...common}
            title="Current density (A/cm²)"
            legend
            minSpan={1e-6}
            series={[
              { x, y: f.jn_x, color: cssVar('--electron'), label: 'J_n', mask: semi },
              { x, y: f.jp_x, color: cssVar('--hole'), label: 'J_p', mask: semi },
              { x, y: Array.from(f.jn_x, (v, i) => v + f.jp_x[i]), color: cssVar('--fg'), dash: [4, 3], width: 1.5, label: 'total', mask: semi },
            ]}
          />
        ) : (
          <Plot
            {...common}
            title="Electron current: drift vs diffusion (A/cm²)"
            legend
            minSpan={1e-6}
            series={[
              { x, y: f.jn_drift, color: cssVar('--electron'), label: 'drift', mask: semi },
              { x, y: f.jn_diff, color: cssVar('--ok'), label: 'diffusion', mask: semi },
              { x, y: f.jn_x, color: cssVar('--fg'), dash: [4, 3], width: 1.5, label: 'net', mask: semi },
            ]}
          />
        )}
      </div>
    </div>
  );
}

function CutlineCard() {
  const results = useStore((s) => s.results);
  const cutline = useStore((s) => s.cutline);
  const set = useStore((s) => s.set);
  const point = useSelectedPoint();
  const info = results.device === 'mosfet' ? results.info : null;
  const grid = useMemo(() => (info && info.dim === 2 ? new Grid(info) : null), [info]);
  const c = info ? cutline ?? defaultCutline(info) : null;
  const data = useMemo(() => (grid && c && point?.fields ? grid.cut(point.fields, c) : null), [grid, c, point]);
  const yr = useMemo(() => {
    if (!grid || !c) return [-1, 1] as [number, number];
    const cuts = results.points.filter((p) => p.fields).map((p) => ({ meta: p.meta, fields: cutFields(grid, p.fields!, c) }));
    return energyRange(cuts as never, cuts[0] ? (cuts[0].fields as unknown as { semi: boolean[] }).semi : [], false);
  }, [grid, c, results.points]);
  const horizontal = c ? Math.abs(c.y1 - c.y0) < Math.abs(c.x1 - c.x0) : false;
  if (!info || !data || !c) return <div className="card profiles"><div className="placeholder small">Cutline profiles appear here</div></div>;
  const len = data.s[data.s.length - 1];
  return (
    <div className="card profiles" data-testid="cutline-card">
      <div className="card-head">
        <h2>Along the cutline</h2>
        <div className="card-tools">
          <Segmented
            value={horizontal ? 'h' : 'v'}
            onChange={(v) => set({ cutline: v === 'v' ? defaultCutline(info) : surfaceCut(info) })}
            options={[
              { value: 'v', label: 'Gate → substrate' },
              { value: 'h', label: 'Source → drain' },
            ]}
            testId="cutline-preset"
          />
        </div>
      </div>
      <div className="cut-grid">
        <BandDiagram
          data={data}
          axis={linearAxis(0, len)}
          yRange={yr}
          kind="cut"
          particles={false}
          annotations={false}
          xLabel="distance along the cutline (µm)"
          topDecade={topDecade(info)}
          testId="cut-bands"
        />
        <Plot
          yLog
          title="n, p along the cut (cm⁻³)"
          xLabel="distance along cut (µm)"
          legend
          series={[
            { x: data.s, y: data.n, color: cssVar('--electron'), label: 'n', mask: data.semi },
            { x: data.s, y: data.p, color: cssVar('--hole'), label: 'p', mask: data.semi },
          ]}
        />
      </div>
    </div>
  );
}

function cutFields(grid: Grid, f: Fields, c: { x0: number; y0: number; x1: number; y1: number }) {
  return grid.cut(f, c, 80);
}

export function surfaceCut(info: DeviceInfo) {
  const y = 0.0005;
  return { x0: info.analytic.contact_s_um, y0: y, x1: info.analytic.contact_d_um, y1: y };
}
