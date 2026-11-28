import { useEffect, useState } from 'react';
import { init, onStatus } from './compute.js';
import { useTheme } from './Plot.jsx';
import PatternView from './views/PatternView.jsx';
import AdaptiveView from './views/AdaptiveView.jsx';
import DoaView from './views/DoaView.jsx';

const TABS = [
  ['pattern', 'Pattern'],
  ['adaptive', 'Adaptive nulling'],
  ['doa', 'DOA'],
];

const tabFromHash = () => {
  const h = window.location.hash.replace('#', '');
  return TABS.some(([k]) => k === h) ? h : 'pattern';
};

export default function App() {
  const theme = useTheme();
  const [tab, setTab] = useState(tabFromHash);
  const [boot, setBoot] = useState({ ready: false, text: 'Starting…', info: null, error: null });

  useEffect(() => {
    const off = onStatus((text) => setBoot((b) => ({ ...b, text })));
    init()
      .then(({ result }) => setBoot({ ready: true, text: '', info: result, error: null }))
      .catch((err) => setBoot((b) => ({ ...b, error: err.message })));
    return off;
  }, []);

  useEffect(() => {
    const onHash = () => setTab(tabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const select = (k) => {
    setTab(k);
    history.replaceState(null, '', `#${k}`);
  };

  return (
    <div className="app" data-ready={boot.ready ? 'true' : 'false'}>
      <header className="header">
        <div className="brand">
          <h1>ArrayLab</h1>
          <p>Phased-array beamforming, adaptive nulling and direction finding — the tested <code>arraylab</code> Python library, running in your browser.</p>
        </div>
        <nav className="links" aria-label="Project links">
          <a href="../docs/">Docs</a>
          <a href="../report/arraylab_report.pdf">Report (PDF)</a>
        </nav>
      </header>

      <div className="tabs" role="tablist" aria-label="Views">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" type="button" aria-selected={tab === k}
            className={tab === k ? 'on' : ''} onClick={() => select(k)}>{label}</button>
        ))}
      </div>

      <main>
        {!boot.ready ? (
          <div className="boot" role="status">
            {boot.error ? (
              <p className="err">Could not start Python: {boot.error}</p>
            ) : (
              <>
                <div className="spinner" aria-hidden="true" />
                <p>{boot.text}</p>
                <p className="note">First load downloads Pyodide, NumPy and SciPy (about 15 MB, cached afterwards).</p>
              </>
            )}
          </div>
        ) : (
          <>
            {tab === 'pattern' && <PatternView theme={theme} />}
            {tab === 'adaptive' && <AdaptiveView theme={theme} />}
            {tab === 'doa' && <DoaView theme={theme} />}
          </>
        )}
      </main>

      <footer className="footer">
        {boot.info ? (
          <span>arraylab {boot.info.arraylab} · NumPy {boot.info.numpy} · SciPy {boot.info.scipy} · Pyodide 0.26.4 · ready in {(boot.info.bootMs / 1000).toFixed(1)} s</span>
        ) : <span>Pyodide 0.26.4</span>}
      </footer>
    </div>
  );
}
