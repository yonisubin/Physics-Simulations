// Main-thread side of the solver worker: one simulation in flight at a time,
// newer requests supersede older ones (live slider mode).
import type { BiasPoint, Convergence, DeviceInfo, Fields, PointMeta, SimulationRequest } from '../physics/types';

export interface RunHandlers {
  onInfo?: (info: DeviceInfo, eq: Convergence, total: number) => void;
  onPoint?: (p: BiasPoint, ms: number) => void;
  onDone?: (ms: number) => void;
  onError?: (message: string) => void;
}

type OutMsg =
  | { type: 'ready'; version: string }
  | { type: 'info'; id: number; info: DeviceInfo; equilibrium: Convergence; total: number }
  | { type: 'point'; id: number; meta: PointMeta; fields: Fields | null; ms: number }
  | { type: 'done'; id: number; ms: number }
  | { type: 'error'; id: number; message: string };

export class SolverClient {
  private worker: Worker;
  private nextId = 1;
  private active = 0;
  private handlers = new Map<number, RunHandlers>();
  version = '';
  readyPromise: Promise<string>;

  constructor() {
    this.worker = new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' });
    let resolveReady: (v: string) => void = () => {};
    this.readyPromise = new Promise((r) => (resolveReady = r));
    this.worker.onmessage = (ev: MessageEvent<OutMsg>) => {
      const m = ev.data;
      if (m.type === 'ready') {
        this.version = m.version;
        resolveReady(m.version);
        return;
      }
      const h = this.handlers.get(m.id);
      if (!h || m.id !== this.active) return;
      switch (m.type) {
        case 'info':
          h.onInfo?.(m.info, m.equilibrium, m.total);
          break;
        case 'point':
          h.onPoint?.({ meta: m.meta, fields: m.fields }, m.ms);
          break;
        case 'done':
          h.onDone?.(m.ms);
          this.handlers.delete(m.id);
          break;
        case 'error':
          h.onError?.(m.message);
          this.handlers.delete(m.id);
          break;
      }
    };
  }

  run(request: SimulationRequest, handlers: RunHandlers): number {
    if (this.active) this.cancel();
    const id = this.nextId++;
    this.active = id;
    this.handlers.set(id, handlers);
    this.worker.postMessage({ type: 'run', id, request });
    return id;
  }

  cancel() {
    if (!this.active) return;
    this.worker.postMessage({ type: 'cancel', id: this.active });
    this.handlers.delete(this.active);
    this.active = 0;
  }
}

let client: SolverClient | null = null;
export function solver(): SolverClient {
  if (!client) client = new SolverClient();
  return client;
}
