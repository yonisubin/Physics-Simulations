/// <reference lib="webworker" />
// Runs semisim-core (WASM) off the main thread (NFR-4) and streams one message
// per bias point so plots update progressively (FR-17).
import init, { WasmSimulation, version } from '../wasm/pkg/semisim_wasm.js';
import { FIELD_NAMES } from '../physics/types';

declare const self: DedicatedWorkerGlobalScope;

type InMsg = { type: 'run'; id: number; request: unknown } | { type: 'cancel'; id: number };

const ready = init().then(() => self.postMessage({ type: 'ready', version: version() }));
let current = 0;

const yieldToEvents = () => new Promise<void>((r) => setTimeout(r, 0));

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    if (current === msg.id) current = 0;
    return;
  }
  await ready;
  const id = msg.id;
  current = id;
  let sim: WasmSimulation | null = null;
  try {
    const t0 = performance.now();
    sim = new WasmSimulation(JSON.stringify(msg.request));
    self.postMessage({
      type: 'info',
      id,
      info: JSON.parse(sim.info_json()),
      equilibrium: JSON.parse(sim.equilibrium_json()),
      total: sim.total_points(),
      ms: performance.now() - t0,
    });
    while (true) {
      await yieldToEvents();
      if (current !== id) break; // superseded or cancelled
      const t1 = performance.now();
      if (!sim.step()) break;
      const meta = JSON.parse(sim.meta_json());
      const fields: Record<string, Float64Array> = {};
      const transfer: ArrayBuffer[] = [];
      for (const name of FIELD_NAMES) {
        const f = sim.field(name);
        if (f) {
          fields[name] = f;
          transfer.push(f.buffer as ArrayBuffer);
        }
      }
      const hasFields = Object.keys(fields).length > 0;
      self.postMessage({ type: 'point', id, meta, fields: hasFields ? fields : null, ms: performance.now() - t1 }, transfer);
    }
    self.postMessage({ type: 'done', id, ms: performance.now() - t0 });
  } catch (e) {
    self.postMessage({ type: 'error', id, message: e instanceof Error ? e.message : String(e) });
  } finally {
    sim?.free();
  }
};
