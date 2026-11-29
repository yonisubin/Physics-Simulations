import { useEffect, useState } from 'react';
import { useStore } from './state/store';
import { useRunner } from './state/runner';
import { loadFromHash, useUrlSync } from './state/url';
import { solver } from './worker/client';
import { Header } from './panels/Header';
import { Sidebar } from './panels/Sidebar';
import { BiasBar } from './panels/BiasBar';
import { MainView } from './panels/MainView';
import { CurveCard } from './panels/CurveCard';
import { ProfilesCard } from './panels/ProfilesCard';
import { LessonPanel } from './lessons/LessonPanel';

let hydrated = false;

function Hint() {
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem('semisim-hint') !== '1';
    } catch {
      return true;
    }
  });
  if (!show) return null;
  return (
    <div className="hint" data-testid="hint">
      <span>
        <strong>Drag the bias slider</strong> — every view follows. Hover the band diagram for values, click the curve to jump to a bias, or start a <strong>Lesson</strong>.
      </span>
      <button
        className="btn ghost icon"
        aria-label="Dismiss tip"
        onClick={() => {
          setShow(false);
          try {
            localStorage.setItem('semisim-hint', '1');
          } catch {
            /* storage unavailable */
          }
        }}
      >
        ✕
      </button>
    </div>
  );
}

export function App() {
  if (!hydrated) {
    hydrated = true;
    loadFromHash();
    const prefersLight = window.matchMedia?.('(prefers-color-scheme: light)').matches;
    if (prefersLight) useStore.setState({ theme: 'light' });
  }
  const theme = useStore((s) => s.theme);
  const [version, setVersion] = useState('');
  useRunner();
  useUrlSync();
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    solver().readyPromise.then(setVersion);
  }, []);
  return (
    <div className="app" key={theme}>
      <Header />
      <main className="layout">
        <Sidebar />
        <div className="center">
          <Hint />
          <BiasBar />
          <MainView />
          <div className="bottom">
            <CurveCard />
            <ProfilesCard />
          </div>
        </div>
      </main>
      <LessonPanel />
      <footer className="footer">
        SemiSim · Poisson + drift-diffusion, Scharfetter–Gummel finite volumes, Newton–Raphson · solver core {version || '…'} running in a Web Worker (WebAssembly) · silicon, Boltzmann statistics, n_i = 10¹⁰ cm⁻³ at 300 K
      </footer>
    </div>
  );
}
