// Top bar: device tabs, presets, lessons, export, theme, solver status.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useStore, selectedIndex } from '../state/store';
import { PRESETS, type DeviceKind } from '../state/params';
import { runNow } from '../state/runner';
import { shareUrl } from '../state/url';
import { Plot } from '../plots/Plot';
import { cssVar, clearVarCache } from '../plots/canvas';
import { eng } from '../physics/format';
import { FIELD_NAMES } from '../physics/types';
import { LESSONS } from '../lessons/lessons';

const TABS: { id: DeviceKind; label: string; sub: string }[] = [
  { id: 'diode', label: 'p-n Diode', sub: '1D' },
  { id: 'moscap', label: 'MOS Capacitor', sub: '1D' },
  { id: 'mosfet', label: 'MOSFET', sub: '2D' },
];

function useClickOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open, close]);
  return ref;
}

function Menu({ label, children, testId, icon }: { label: string; children: (close: () => void) => ReactNode; testId?: string; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const ref = useClickOutside(open, close);
  return (
    <div className="menu" ref={ref}>
      <button className="btn ghost" onClick={() => setOpen(!open)} aria-expanded={open} data-testid={testId}>
        {icon}
        {label}
        <svg viewBox="0 0 12 12" width="10" height="10"><path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.6" fill="none" /></svg>
      </button>
      {open && <div className="menu-pop">{children(close)}</div>}
    </div>
  );
}

export function applyPreset(id: string) {
  const p = PRESETS.find((q) => q.id === id);
  if (!p) return;
  const s = useStore.getState();
  const r = p.apply(s.devices, s.models);
  s.setDevice(p.device);
  useStore.setState({ devices: r.d, models: r.m, bias: { ...useStore.getState().bias, [p.device]: r.bias ?? 0 }, cutline: null, curve: 0 });
  setTimeout(() => runNow(), 0);
}

function download(name: string, text: string | Blob, type = 'text/csv') {
  const blob = typeof text === 'string' ? new Blob([text], { type }) : text;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportCurveCsv() {
  const s = useStore.getState();
  const pts = s.results.points;
  if (!pts.length) return;
  const contacts = Object.keys(pts[0].meta.terminal_currents);
  const scal = Object.keys(pts[0].meta.scalars);
  const head = ['curve', ...contacts.map((c) => `V_${c}`), ...contacts.map((c) => `I_${c} (${s.results.info?.current_unit})`), ...scal, 'converged', 'iterations'];
  const rows = pts.map((p) => [p.meta.curve, ...contacts.map((c) => p.meta.biases[c] ?? 0), ...contacts.map((c) => p.meta.terminal_currents[c]), ...scal.map((k) => p.meta.scalars[k]), p.meta.converged, p.meta.iterations].join(','));
  download(`semisim-${s.device}-curve.csv`, [head.join(','), ...rows].join('\n'));
}

function exportProfileCsv() {
  const s = useStore.getState();
  const i = selectedIndex(s);
  const p = s.results.points[i];
  const info = s.results.info;
  if (!p?.fields || !info) return;
  const head = ['x_um', 'y_um', 'net_doping', ...FIELD_NAMES];
  const rows: string[] = [];
  for (let k = 0; k < info.nx * info.ny; k++) {
    rows.push([info.x_um[k % info.nx], info.y_um[Math.floor(k / info.nx)], info.net_doping[k], ...FIELD_NAMES.map((f) => p.fields![f][k])].join(','));
  }
  const b = Object.entries(p.meta.biases).map(([c, v]) => `${c}=${v}`).join('_');
  download(`semisim-${s.device}-profile-${b}.csv`, [head.join(','), ...rows].join('\n'));
}

function exportPng(selector: string, name: string) {
  const root = document.querySelector(selector);
  if (!root) return;
  const canvases = Array.from(root.querySelectorAll('canvas'));
  if (!canvases.length) return;
  const w = Math.max(...canvases.map((c) => c.width));
  const h = Math.max(...canvases.map((c) => c.height));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = cssVar('--panel');
  ctx.fillRect(0, 0, w, h);
  for (const c of canvases) ctx.drawImage(c, 0, 0);
  out.toBlob((b) => b && download(name, b, 'image/png'));
}

function ConvergenceBadge() {
  const results = useStore((s) => s.results);
  const idx = useStore(selectedIndex);
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(open, () => setOpen(false));
  const pts = results.points;
  const failed = pts.filter((p) => !p.meta.converged);
  const sel = idx >= 0 ? pts[idx] : null;
  let cls = 'ok';
  let text = 'Converged';
  if (results.status === 'running') {
    cls = 'run';
    text = `Solving ${pts.length}/${results.total || '…'}`;
  } else if (results.status === 'error') {
    cls = 'bad';
    text = 'Solver error';
  } else if (failed.length) {
    cls = 'bad';
    text = `${failed.length} point${failed.length > 1 ? 's' : ''} failed`;
  } else if (pts.some((p) => p.meta.method !== 'newton')) {
    cls = 'warn';
    text = 'Converged (fallback)';
  } else if (!pts.length) {
    cls = 'idle';
    text = 'Idle';
  }
  const ms = results.elapsedMs;
  return (
    <div className="menu" ref={ref}>
      <button className={`badge ${cls}`} onClick={() => setOpen(!open)} data-testid="convergence-badge" data-state={cls}>
        <span className="dot" />
        {text}
        {pts.length > 0 && results.status !== 'running' && <span className="badge-sub">{pts.length} pts · {ms < 1000 ? `${ms.toFixed(0)} ms` : `${(ms / 1000).toFixed(1)} s`}</span>}
      </button>
      {open && (
        <div className="menu-pop wide">
          <h4>Solver report (FR-12)</h4>
          {sel ? (
            <>
              <table className="kv">
                <tbody>
                  <tr><td>bias</td><td>{Object.entries(sel.meta.biases).map(([k, v]) => `${k} ${v.toFixed(3)} V`).join(', ')}</td></tr>
                  <tr><td>status</td><td>{sel.meta.converged ? 'converged' : `FAILED — ${sel.meta.message}`}</td></tr>
                  <tr><td>method</td><td>{sel.meta.method}, {sel.meta.iterations} iterations, {sel.meta.bias_steps} continuation step(s)</td></tr>
                  <tr><td>last update</td><td>{sel.meta.residuals.update_norm.toExponential(1)} kT/q</td></tr>
                  <tr><td>residuals</td><td>Poisson {sel.meta.residuals.poisson.toExponential(1)} · electrons {sel.meta.residuals.electron.toExponential(1)} · holes {sel.meta.residuals.hole.toExponential(1)}</td></tr>
                  {results.info && <tr><td>terminal sum</td><td>{eng(Object.values(sel.meta.terminal_currents).reduce((a, b) => a + b, 0), results.info.current_unit)} (current continuity)</td></tr>}
                </tbody>
              </table>
              <div style={{ height: 150 }}>
                <Plot
                  yLog
                  title="Newton update norm per iteration"
                  xLabel="iteration"
                  series={[{ x: sel.meta.residuals.history.map((_, i) => i + 1), y: sel.meta.residuals.history.map((v) => Math.max(v, 1e-17)), color: cssVar('--accent'), points: true }]}
                />
              </div>
            </>
          ) : (
            <p>No bias point selected.</p>
          )}
          {failed.length > 0 && <p className="err">Failed points are hidden from the curves and never drawn as valid results.</p>}
        </div>
      )}
    </div>
  );
}

export function Header() {
  const device = useStore((s) => s.device);
  const theme = useStore((s) => s.theme);
  const set = useStore((s) => s.set);
  const setDevice = useStore((s) => s.setDevice);
  const [copied, setCopied] = useState(false);
  return (
    <header className="header">
      <div className="brand">
        <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden>
          <rect width="32" height="32" rx="8" fill="var(--panel-2)" />
          <path d="M4 10 C12 10 14 22 28 22" stroke="var(--electron)" strokeWidth="2.6" fill="none" />
          <path d="M4 16 C12 16 14 28 28 28" stroke="var(--hole)" strokeWidth="2.6" fill="none" />
          <circle cx="9" cy="7" r="1.8" fill="var(--electron)" />
          <circle cx="24" cy="25.5" r="1.8" fill="none" stroke="var(--hole)" strokeWidth="1.2" />
        </svg>
        <div>
          <div className="brand-name">SemiSim</div>
          <div className="brand-sub">drift-diffusion device simulator</div>
        </div>
      </div>
      <nav className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={device === t.id} className={device === t.id ? 'tab on' : 'tab'} onClick={() => device !== t.id && setDevice(t.id)} data-testid={`tab-${t.id}`}>
            {t.label}
            <span className="tab-sub">{t.sub}</span>
          </button>
        ))}
      </nav>
      <div className="header-tools">
        <Menu label="Presets" testId="presets">
          {(close) =>
            PRESETS.map((p) => (
              <button
                key={p.id}
                className="menu-item"
                onClick={() => {
                  applyPreset(p.id);
                  close();
                }}
                data-testid={`preset-${p.id}`}
              >
                <strong>{p.name}</strong>
                <span>{p.description}</span>
              </button>
            ))
          }
        </Menu>
        <Menu label="Lessons" testId="lessons">
          {(close) =>
            LESSONS.map((l) => (
              <button
                key={l.id}
                className="menu-item"
                onClick={() => {
                  useStore.setState({ lesson: { id: l.id, step: 0 } });
                  close();
                }}
                data-testid={`lesson-${l.id}`}
              >
                <strong>{l.title}</strong>
                <span>{l.summary}</span>
              </button>
            ))
          }
        </Menu>
        <Menu label="Export" testId="export">
          {(close) => (
            <>
              <button className="menu-item" onClick={() => { exportCurveCsv(); close(); }}><strong>Terminal curve (CSV)</strong><span>All bias points: voltages, currents, capacitances</span></button>
              <button className="menu-item" onClick={() => { exportProfileCsv(); close(); }}><strong>Profiles at this bias (CSV)</strong><span>Every field at every mesh node</span></button>
              <button className="menu-item" onClick={() => { exportPng('[data-testid="main-view"]', `semisim-${device}-view.png`); close(); }}><strong>Main view (PNG)</strong><span>Band diagram or 2D map</span></button>
              <button className="menu-item" onClick={() => { exportPng('[data-testid="curve-card"]', `semisim-${device}-curve.png`); close(); }}><strong>Curve (PNG)</strong><span>I–V / C–V plot</span></button>
              <button
                className="menu-item"
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl());
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                  close();
                }}
              >
                <strong>Copy share link</strong>
                <span>URL with this device, parameters and bias</span>
              </button>
            </>
          )}
        </Menu>
        {copied && <span className="toast">Link copied</span>}
        <ConvergenceBadge />
        <button
          className="btn ghost icon"
          onClick={() => {
            const t = theme === 'dark' ? 'light' : 'dark';
            document.documentElement.dataset.theme = t;
            clearVarCache();
            set({ theme: t });
          }}
          aria-label="Toggle light/dark theme"
          title="Toggle theme"
        >
          {theme === 'dark' ? (
            <svg viewBox="0 0 24 24" width="18" height="18"><circle cx="12" cy="12" r="4.5" fill="currentColor" /><g stroke="currentColor" strokeWidth="2">{[0, 45, 90, 135, 180, 225, 270, 315].map((a) => <line key={a} x1={12 + 7.5 * Math.cos((a * Math.PI) / 180)} y1={12 + 7.5 * Math.sin((a * Math.PI) / 180)} x2={12 + 9.5 * Math.cos((a * Math.PI) / 180)} y2={12 + 9.5 * Math.sin((a * Math.PI) / 180)} />)}</g></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="18" height="18"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" fill="currentColor" /></svg>
          )}
        </button>
      </div>
    </header>
  );
}
