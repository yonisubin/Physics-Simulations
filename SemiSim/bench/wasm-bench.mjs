// NFR-1..3 measured on the WebAssembly build (what the browser runs).
//   wasm-pack build crates/semisim-wasm --target nodejs --release --out-dir <dir>
//   node bench/wasm-bench.mjs <dir>
import { createRequire } from 'node:module';
import path from 'node:path';

const dir = path.resolve(process.argv[2] ?? 'target/wasm-node');
const require = createRequire(import.meta.url);
const { WasmSimulation } = require(path.join(dir, 'semisim_wasm.js'));

function time(req, reps = 3) {
  let best = Infinity;
  let nodes = 0;
  for (let r = 0; r < reps; r++) {
    const t = performance.now();
    const sim = new WasmSimulation(JSON.stringify(req));
    nodes = JSON.parse(sim.info_json()).nx * JSON.parse(sim.info_json()).ny;
    while (sim.step()) {
      const m = JSON.parse(sim.meta_json());
      if (!m.converged) throw new Error('not converged: ' + m.message);
    }
    sim.free();
    best = Math.min(best, performance.now() - t);
  }
  return { ms: +best.toFixed(1), nodes };
}

const out = {
  nfr1_1d_operating_point: time({ device: { type: 'diode' }, mesh: { subdivide: 7 }, sweep: { type: 'operating_point', biases: { anode: 0.6 } } }, 5),
  nfr2_1d_sweep50: time({ device: { type: 'diode' }, sweep: { type: 'sweep', contact: 'anode', start: -1, stop: 0.8, steps: 50 } }, 3),
  nfr3_2d_operating_point_default: time({ device: { type: 'mosfet' }, sweep: { type: 'operating_point', biases: { gate: 1.5, drain: 0.5 } } }, 1),
  nfr3_2d_operating_point_10k: time({ device: { type: 'mosfet' }, mesh: { density: 1.7 }, sweep: { type: 'operating_point', biases: { gate: 1.5, drain: 0.5 } } }, 1),
  mosfet_transfer_11_points: time({ device: { type: 'mosfet' }, sweep: { type: 'sweep', contact: 'gate', start: 0, stop: 2, steps: 11, fixed: { drain: 0.1 } } }, 1),
};
console.log(JSON.stringify(out, null, 2));
