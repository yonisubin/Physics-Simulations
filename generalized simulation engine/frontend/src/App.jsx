import React, { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import Viewer from "./Viewer.jsx";
import Plots from "./Plots.jsx";
import Equations from "./Equations.jsx";
import Badges from "./Badges.jsx";
import Controls from "./Controls.jsx";
import Snapshot from "./Snapshot.jsx";

const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
];

function Describe({ onScene }) {
  const [text, setText] = useState("");
  const [model, setModel] = useState(MODELS[0].id);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);
  const [msg, setMsg] = useState(null);

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await api.describe({ text, model, history });
      if (res.kind === "scene") {
        setHistory([]);
        setMsg({ kind: "ok", text: `Scene built in ${res.attempts} attempt(s), ${res.latency_s.toFixed(1)} s, $${res.cost_usd.toFixed(4)}` });
        onScene(res.scene, res.model);
      } else if (res.kind === "question") {
        setHistory([...history, { role: "user", content: text }, { role: "assistant", content: res.question }]);
        setMsg({ kind: "question", text: res.question });
        setText("");
      } else if (res.kind === "decline") {
        setHistory([]);
        setMsg({ kind: "decline", text: res.reason });
      } else {
        setMsg({ kind: "error", text: res.error });
        if (res.scene) onScene(res.scene, null);
      }
    } catch (e) {
      setMsg({ kind: "error", text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="describe">
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2}
        placeholder={history.length ? "Answer the question…" : "Describe a system, e.g. “a pendulum hanging from a spring on a sliding cart”"}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit(); }} aria-label="System description" />
      <div className="row">
        <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
          {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <button className="primary" onClick={submit} disabled={busy}>{busy ? "Working…" : history.length ? "Answer" : "Build simulation"}</button>
        {history.length > 0 && <button onClick={() => { setHistory([]); setMsg(null); }}>Start over</button>}
      </div>
      {msg && <div className={`notice ${msg.kind}`}>{msg.kind === "question" ? "Question: " : msg.kind === "decline" ? "Out of scope: " : ""}{msg.text}</div>}
    </div>
  );
}

export default function App() {
  const [scenes, setScenes] = useState([]);
  const [sceneName, setSceneName] = useState("double_pendulum");
  const [scene, setScene] = useState(null);
  const [info, setInfo] = useState(null);
  const [frames, setFrames] = useState(null);
  const [checks, setChecks] = useState(null);
  const [params, setParams] = useState({});
  const [q0, setQ0] = useState({});
  const [qd0, setQd0] = useState({});
  const [duration, setDuration] = useState(15);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [trails, setTrails] = useState(true);
  const [tab, setTab] = useState("equations");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [visual, setVisual] = useState(null);
  const [tNow, setTNow] = useState(0);
  const [sceneText, setSceneText] = useState("");
  const frameRef = useRef(0);

  useEffect(() => { api.scenes().then(setScenes).catch((e) => setError(e.message)); }, []);

  const loadInfo = useCallback((sc, inf) => {
    setScene(sc);
    setSceneText(JSON.stringify(sc, null, 2));
    setFrames(null);
    setInfo(inf);
    setChecks(inf.checks);
    setVisual(null);
    setParams(Object.fromEntries(inf.parameters.map((p) => [p.name, p.value])));
    setQ0(Object.fromEntries(inf.coordinates.map((c) => [c.name, c.initial])));
    setQd0(Object.fromEntries(inf.coordinates.map((c) => [c.name, c.velocity])));
    frameRef.current = 0;
  }, []);

  const loadScene = useCallback(async (sc) => {
    setBusy(true);
    setError(null);
    try {
      loadInfo(sc, await api.model(sc));
    } catch (e) {
      setError(e.message);
      setScene(sc);
      setSceneText(JSON.stringify(sc, null, 2));
    } finally {
      setBusy(false);
    }
  }, [loadInfo]);

  useEffect(() => {
    if (!sceneName) return;
    api.scene(sceneName).then(loadScene).catch((e) => setError(e.message));
  }, [sceneName, loadScene]);

  // Re-simulate whenever parameters or initial conditions change (debounced).
  useEffect(() => {
    if (!info || Object.keys(params).length === 0) return undefined;
    const handle = setTimeout(async () => {
      setBusy(true);
      try {
        const res = await api.simulate({ id: info.id, scene, params, q0, qd0, duration, fps: 60 });
        setFrames({ ...res.frames, id: res.id });
        setChecks(res.checks);
        setError(null);
        frameRef.current = Math.min(frameRef.current, res.frames.t.length - 1);
      } catch (e) {
        setError(e.message);
      } finally {
        setBusy(false);
      }
    }, 200);
    return () => clearTimeout(handle);
  }, [info, scene, params, q0, qd0, duration]);

  // Playback clock
  useEffect(() => {
    if (!frames) return undefined;
    let raf = 0;
    let last = performance.now();
    let lastUi = 0;
    const n = frames.t.length;
    const fps = (n - 1) / frames.t[n - 1];
    const loop = (now) => {
      const dt = (now - last) / 1000;
      last = now;
      if (playing) {
        frameRef.current += dt * fps * speed;
        if (frameRef.current >= n - 1) frameRef.current = 0;
      }
      if (now - lastUi > 100) {
        lastUi = now;
        setTNow(frames.t[Math.min(n - 1, frameRef.current | 0)]);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [frames, playing, speed]);

  const shownChecks = checks && visual
    ? { ...checks, visual: { ...checks.visual, status: visual, summary: visual === "pass" ? "you confirmed the animation matches your picture" : "you reported a mismatch: check attachment points and sign conventions" } }
    : checks;

  const downloadManim = async () => {
    try {
      const src = await api.manim({ id: info.id, scene, params, q0, qd0, duration: Math.min(duration, 20) });
      const blob = new Blob([src], { type: "text/x-python" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(info.title || "scene").toLowerCase().replace(/[^a-z0-9]+/g, "_")}_manim.py`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      setError(e.message);
    }
  };

  const nframes = frames ? frames.t.length : 1;

  return (
    <div className="app">
      <header>
        <div className="brand">
          <h1>Generalized Simulation Engine</h1>
          <span className="muted small">description → scene → SymPy → verified simulation</span>
        </div>
        <label className="scene-pick">
          <span className="muted small">Reference scene</span>
          <select value={sceneName} onChange={(e) => setSceneName(e.target.value)}>
            <option value="">—</option>
            {scenes.map((s) => <option key={s.name} value={s.name}>{s.title}</option>)}
          </select>
        </label>
      </header>

      <Describe onScene={(sc, model) => { setSceneName(""); if (model) loadInfo(sc, model); else loadScene(sc); }} />

      {error && <div className="notice error" role="alert">{error}</div>}

      {info && frames && frames.id === info.id && (
        <main>
          <section className="stage">
            <div className="stage-head">
              <div>
                <h2>{info.title || "Untitled system"}</h2>
                {info.dof && <div className="muted small">{info.dof.count} DOF · {info.dof.justification}</div>}
              </div>
              {busy && <span className="spinner" aria-label="Working" />}
            </div>
            <Viewer info={info} frames={frames} frameRef={frameRef} trails={trails} />
            <div className="transport">
              <button onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"}</button>
              <input type="range" min={0} max={nframes - 1} step={1} value={Math.round(frameRef.current)}
                onChange={(e) => { frameRef.current = Number(e.target.value); setTNow(frames.t[frameRef.current]); }}
                aria-label="Time" />
              <span className="mono time">t = {tNow.toFixed(2)} s</span>
              <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} aria-label="Playback speed">
                {[0.25, 0.5, 1, 2].map((s) => <option key={s} value={s}>{s}×</option>)}
              </select>
              <label className="check"><input type="checkbox" checked={trails} onChange={(e) => setTrails(e.target.checked)} /> Trails</label>
              <button onClick={downloadManim}>Manim export</button>
            </div>
            <Plots info={info} frames={frames} frameRef={frameRef} />
          </section>

          <aside>
            <Badges checks={shownChecks} onVisual={setVisual} />
            <div className="tabs" role="tablist">
              {["equations", "snapshot", "controls", "scene"].map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
                  {t[0].toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
            <div className="tab-body">
              {tab === "equations" && <Equations latex={info.latex} />}
              {tab === "snapshot" && <Snapshot info={info} frames={frames} />}
              {tab === "controls" && (
                <Controls info={info} params={params} q0={q0} qd0={qd0} setParams={setParams} setQ0={setQ0}
                  setQd0={setQd0} duration={duration} setDuration={setDuration} />
              )}
              {tab === "scene" && (
                <div className="scene-edit">
                  <textarea value={sceneText} onChange={(e) => setSceneText(e.target.value)} spellCheck={false} rows={24} aria-label="Scene JSON" />
                  <button onClick={() => { try { setSceneName(""); loadScene(JSON.parse(sceneText)); } catch (e) { setError(`invalid JSON: ${e.message}`); } }}>
                    Rebuild from JSON
                  </button>
                </div>
              )}
            </div>
          </aside>
        </main>
      )}
    </div>
  );
}
