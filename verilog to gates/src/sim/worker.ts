/// <reference lib="webworker" />
import { EventSim } from './event';
import { analyzeInputChange, glitchingNets } from './glitch';
import { FromWorker, HazardReport, ToWorker } from './protocol';

let sim: EventSim | null = null;
let reported = 0; // history index already sent
let violationsSent = 0;

const post = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

function report(hazards: HazardReport[] | null = null, glitching: number[] | null = null) {
  if (!sim) return;
  const h = sim.history;
  const start = Math.max(0, reported - sim.historyOffset);
  const n = h.length - start;
  const txNet = new Int32Array(n);
  const txTime = new Float64Array(n);
  const txValue = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = h[start + i];
    txNet[i] = t.net;
    txTime[i] = t.time;
    txValue[i] = t.value;
  }
  reported = sim.historyOffset + h.length;
  const values = sim.v.slice();
  const violations = sim.violations.slice(violationsSent);
  violationsSent = sim.violations.length;
  post(
    { type: 'state', now: sim.now, values, pending: sim.pending, nextEvent: sim.nextEventTime() ?? null, txNet, txTime, txValue, violations, hazards, glitching, evaluations: sim.evaluations },
    [values.buffer, txNet.buffer, txTime.buffer, txValue.buffer],
  );
}

self.onmessage = (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  try {
    switch (m.type) {
      case 'init':
        sim = new EventSim(m.netlist, { delays: m.delays, model: m.model, overrides: new Map(m.overrides) });
        reported = 0;
        violationsSent = 0;
        sim.settle();
        report();
        break;
      case 'config':
        if (!sim) return;
        if (m.model) sim.model = m.model;
        if (m.delays) Object.assign(sim.delays, m.delays);
        if (m.overrides) sim.overrides = new Map(m.overrides);
        sim.recomputeDelays();
        report();
        break;
      case 'setInputs': {
        if (!sim) return;
        let hazards: HazardReport[] | null = null;
        let glitching: number[] | null = null;
        const values: Record<string, bigint> = {};
        for (const [k, v] of Object.entries(m.values)) values[k] = BigInt(v);
        if (m.analyze && sim.pending === 0) {
          hazards = analyzeInputChange(sim, values);
          // Nets that glitch in the transport view (for flashing), via a second shadow run.
          const shadow = new EventSim(sim.nl, { delays: sim.delays, model: 'transport', overrides: sim.overrides });
          shadow.settle();
          shadow.copyStateFrom(sim);
          const t0 = shadow.now;
          for (const [k, v] of Object.entries(values)) shadow.setInput(k, v, t0);
          shadow.settle();
          glitching = [...glitchingNets(shadow, t0)];
        }
        for (const [k, v] of Object.entries(values)) sim.setInput(k, v);
        report(hazards, glitching);
        break;
      }
      case 'clockEdge':
        if (!sim) return;
        sim.setInput(m.name, m.level);
        report();
        break;
      case 'advance':
        if (!sim) return;
        if (m.until === null) sim.settle();
        else sim.runUntil(m.until);
        report();
        break;
      case 'reset':
        if (!sim) return;
        sim = new EventSim(sim.nl, { delays: sim.delays, model: sim.model, overrides: sim.overrides });
        reported = 0;
        violationsSent = 0;
        sim.settle();
        report();
        break;
    }
  } catch (e) {
    post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
  }
};
