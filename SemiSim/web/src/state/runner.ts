// Drives the solver worker from the store: 1D devices re-run their (cheap)
// bias sweep whenever anything changes; the 2D MOSFET runs on demand and
// streams points, with the view following the newest point.
import { useEffect } from 'react';
import { solver } from '../worker/client';
import type { BiasPoint } from '../physics/types';
import { buildRequest, PRIMARY } from './params';
import { emptyResults, sweptValue, useStore, type AppState } from './store';

export function requestFor(s: AppState) {
  return buildRequest(s.device, s.devices, s.models, s.temperature);
}

export function requestKey(s: AppState) {
  return JSON.stringify(requestFor(s));
}

let queue: BiasPoint[] = [];
let flushScheduled = false;

export function runNow(opts: { follow?: boolean } = {}) {
  const s = useStore.getState();
  const req = requestFor(s);
  const key = JSON.stringify(req);
  const device = s.device;
  const follow = opts.follow ?? device === 'mosfet';
  queue = [];
  useStore.setState({
    results: { ...emptyResults(device), key, status: 'running', startedAt: performance.now() },
    stale: false,
    playing: false,
    follow,
  });
  const flush = () => {
    flushScheduled = false;
    if (!queue.length) return;
    const batch = queue;
    queue = [];
    const st = useStore.getState();
    if (st.results.key !== key) return;
    const points = st.results.points.concat(batch);
    const patch: Partial<AppState> = { results: { ...st.results, points, elapsedMs: performance.now() - st.results.startedAt } };
    if (st.follow) {
      const last = batch[batch.length - 1];
      const output = device === 'mosfet' && st.devices.mosfet.sweep.mode === 'output';
      patch.bias = { ...st.bias, [device]: sweptValue(last, device, output) };
      patch.curve = last.meta.curve;
    }
    useStore.setState(patch);
  };
  solver().run(req, {
    onInfo: (info, equilibrium, total) => {
      const st = useStore.getState();
      if (st.results.key !== key) return;
      useStore.setState({ results: { ...st.results, info, equilibrium, total } });
    },
    onPoint: (p) => {
      queue.push(p);
      if (!flushScheduled) {
        flushScheduled = true;
        requestAnimationFrame(flush);
      }
    },
    onDone: () => {
      flush();
      const st = useStore.getState();
      if (st.results.key !== key) return;
      useStore.setState({ results: { ...st.results, status: 'done', elapsedMs: performance.now() - st.results.startedAt } });
    },
    onError: (message) => {
      flush();
      const st = useStore.getState();
      if (st.results.key !== key) return;
      useStore.setState({ results: { ...st.results, status: 'error', error: message } });
    },
  });
}

export function cancelRun() {
  solver().cancel();
  const st = useStore.getState();
  if (st.results.status === 'running') useStore.setState({ results: { ...st.results, status: 'done' }, stale: true });
}

/** Keep results in sync with the parameters. */
export function useRunner() {
  const key = useStore(requestKey);
  const device = useStore((s) => s.device);
  const resultsKey = useStore((s) => s.results.key);
  const status = useStore((s) => s.results.status);
  useEffect(() => {
    if (key === resultsKey) return;
    if (device !== 'mosfet' || resultsKey === '') {
      const t = setTimeout(() => runNow(), device === 'mosfet' ? 300 : 120);
      return () => clearTimeout(t);
    }
    useStore.setState({ stale: true });
  }, [key, resultsKey, device]);
  // Keep the 1D bias control inside the swept range.
  useEffect(() => {
    if (status !== 'done') return;
    const s = useStore.getState();
    if (s.device === 'mosfet') return;
    const sw = s.devices[s.device].sweep;
    const v = s.bias[s.device];
    const c = Math.min(Math.max(v, Math.min(sw.start, sw.stop)), Math.max(sw.start, sw.stop));
    if (c !== v) s.setBias(c);
  }, [status]);
  void PRIMARY;
}
