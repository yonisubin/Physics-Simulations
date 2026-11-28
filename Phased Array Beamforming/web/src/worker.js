// Pyodide worker: runs the real arraylab Python package off the main thread.
//
// Protocol
//   main -> worker  {id, cmd, params}
//   worker -> main  {id, result, ms}        ms = time spent inside Python (worker clock)
//                   {id, error}
//                   {type: 'status', text}  progress while booting
//
// The first message must be {cmd: 'init', params: {baseUrl}}; baseUrl is the page URL
// the wheel manifest is resolved against (keeps the app working under any sub-path).
import appSource from './py/app.py?raw';

const PYODIDE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';

let pyodide = null;
let dispatch = null;
let ready = null;

const status = (text) => self.postMessage({ type: 'status', text });

async function boot(baseUrl) {
  const t0 = performance.now();
  status('Loading Python runtime…');
  const { loadPyodide } = await import(/* @vite-ignore */ `${PYODIDE_URL}pyodide.mjs`);
  pyodide = await loadPyodide({ indexURL: PYODIDE_URL });

  status('Loading NumPy and SciPy…');
  await pyodide.loadPackage(['numpy', 'scipy']);

  status('Installing arraylab…');
  const manifestUrl = new URL('wheels/manifest.json', baseUrl);
  const manifest = await (await fetch(manifestUrl, { cache: 'no-cache' })).json();
  const wheelUrl = new URL(`wheels/${manifest.wheel}?v=${manifest.sha256 || ''}`, baseUrl);
  const resp = await fetch(wheelUrl);
  if (!resp.ok) throw new Error(`could not fetch ${manifest.wheel} (${resp.status})`);
  // A pure-Python wheel is a zip: unpack it straight into site-packages.
  pyodide.unpackArchive(await resp.arrayBuffer(), 'wheel');

  status('Starting ArrayLab…');
  pyodide.FS.writeFile('/home/pyodide/arraylab_web.py', appSource);
  const mod = pyodide.pyimport('arraylab_web');
  dispatch = mod.dispatch;
  const info = JSON.parse(dispatch('ping', '{}'));
  // warm the code paths (imports, caches) so the first real request is representative
  dispatch('pattern', JSON.stringify({ geometry: 'ula', n: 16 }));
  return { ...info, bootMs: Math.round(performance.now() - t0) };
}

self.onmessage = async (ev) => {
  const { id, cmd, params } = ev.data || {};
  try {
    if (cmd === 'init') {
      if (!ready) ready = boot(params.baseUrl);
      const result = await ready;
      self.postMessage({ id, result, ms: result.bootMs });
      return;
    }
    if (!ready) throw new Error('worker not initialised');
    await ready;
    const t0 = performance.now();
    const out = dispatch(cmd, JSON.stringify(params ?? {}));
    const ms = performance.now() - t0;
    self.postMessage({ id, result: JSON.parse(out), ms });
  } catch (err) {
    let msg = String(err && err.message ? err.message : err);
    // Python tracebacks are long; keep the last line (the actual exception)
    const lines = msg.trim().split('\n');
    if (lines.length > 3) msg = lines[lines.length - 1];
    self.postMessage({ id, error: msg });
  }
};
