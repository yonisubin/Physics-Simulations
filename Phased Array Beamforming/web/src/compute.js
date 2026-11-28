// Main-thread client for the Pyodide worker plus a React hook with
// debouncing and "latest request wins" so slider drags never queue up work.
import { useEffect, useRef, useState } from 'react';

let worker = null;
let nextId = 1;
const pending = new Map();
const statusListeners = new Set();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (ev) => {
    const msg = ev.data;
    if (msg.type === 'status') {
      statusListeners.forEach((fn) => fn(msg.text));
      return;
    }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    const rtt = performance.now() - p.t0;
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve({ result: msg.result, ms: msg.ms, rtt });
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || 'worker error');
    pending.forEach((p) => p.reject(err));
    pending.clear();
  };
  return worker;
}

/** Send {id, cmd, params}; resolves to {result, ms, rtt}. */
export function call(cmd, params) {
  const w = getWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, t0: performance.now() });
    w.postMessage({ id, cmd, params });
  });
}

let initPromise = null;
export function init() {
  if (!initPromise) initPromise = call('init', { baseUrl: document.baseURI });
  return initPromise;
}

export function onStatus(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

// Handy for benchmarking and debugging from the console / Playwright.
if (typeof window !== 'undefined') window.__arraylab = { call, init };

/**
 * Run `cmd` whenever `params` change (debounced). Only one request per hook is in
 * flight; newer params replace older queued ones. Returns {data, ms, rtt, error, busy}.
 */
export function useCompute(cmd, params, { enabled = true, debounce = 60 } = {}) {
  const [state, setState] = useState({ data: null, ms: null, rtt: null, error: null, busy: false });
  const key = JSON.stringify(params);
  const inflight = useRef(false);
  const queued = useRef(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const run = async (k) => {
      if (inflight.current) { queued.current = k; return; }
      inflight.current = true;
      if (alive.current) setState((s) => ({ ...s, busy: true }));
      try {
        const { result, ms, rtt } = await call(cmd, JSON.parse(k));
        if (alive.current) setState({ data: result, ms, rtt, error: null, busy: false });
      } catch (err) {
        if (alive.current) setState((s) => ({ ...s, error: err.message, busy: false }));
      } finally {
        inflight.current = false;
        if (queued.current) { const q = queued.current; queued.current = null; run(q); }
      }
    };
    const t = setTimeout(() => run(key), debounce);
    return () => clearTimeout(t);
  }, [cmd, key, enabled, debounce]);

  return state;
}
