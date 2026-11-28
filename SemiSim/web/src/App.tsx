import { useEffect, useState } from 'react';
import { solver } from './worker/client';
import type { BiasPoint, DeviceInfo } from './physics/types';
import { Plot } from './plots/Plot';

// M0 shell: proves the WASM solver runs in a worker and its output plots.
export function App() {
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [pt, setPt] = useState<BiasPoint | null>(null);
  const [version, setVersion] = useState('');
  useEffect(() => {
    const s = solver();
    s.readyPromise.then(setVersion);
    s.run(
      { device: { type: 'diode' }, sweep: { type: 'operating_point', biases: { anode: 0.4 } } },
      { onInfo: (i) => setInfo(i), onPoint: (p) => setPt(p) },
    );
  }, []);
  const x = info?.x_um ?? [];
  const f = pt?.fields;
  return (
    <div style={{ padding: 24, height: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <h1 style={{ margin: 0 }}>SemiSim</h1>
      <div style={{ color: 'var(--muted)' }}>semisim-core {version || '…'} (WebAssembly) — p-n diode at V = 0.4 V</div>
      <div style={{ flex: 1, minHeight: 300 }}>
        {f && (
          <Plot
            testId="hello-plot"
            xLabel="x (µm)"
            yLabel="Energy (eV)"
            legend
            series={[
              { x, y: f.ec, color: 'var(--band)'.length ? '#94a3b8' : '', label: 'E_C' },
              { x, y: f.ev, color: '#94a3b8', label: 'E_V' },
              { x, y: f.efn, color: '#60a5fa', label: 'E_Fn' },
              { x, y: f.efp, color: '#fb923c', label: 'E_Fp' },
            ]}
          />
        )}
      </div>
    </div>
  );
}
