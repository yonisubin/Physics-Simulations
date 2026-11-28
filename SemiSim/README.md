# SemiSim — Interactive Semiconductor Device Simulator

SemiSim solves the coupled **Poisson + drift-diffusion** equations for silicon devices — a p-n diode, a MOS capacitor and a 2D n-channel MOSFET — and shows what happens inside them (band diagrams, carrier densities, fields, current flow) as you drag the bias. It runs entirely in the browser: the numerical core is Rust compiled to WebAssembly, running in a Web Worker.

> Work in progress — see [SPEC.md](SPEC.md) for the requirements and [BACKGROUND.md](BACKGROUND.md) for the physics.

## Layout

| Path | What |
|---|---|
| `crates/semisim-core` | Numerical library: scaling, models, meshes, Scharfetter–Gummel assembly, Newton/Gummel, continuation, post-processing |
| `crates/semisim-wasm` | WebAssembly bindings used by the web worker |
| `crates/semisim-py` | Python bindings (PyO3) used by the validation harness |
| `web/` | React + TypeScript app |
| `validation/` | pytest validation suite (V-1 … V-13) and report generator |

## Building

```bash
# core + tests
cargo test -p semisim-core --release

# web app
cd web && npm install && npm run wasm && npm run dev

# Python bindings + validation
maturin build --release -m crates/semisim-py/Cargo.toml -o dist && pip install dist/*.whl
pytest validation
```
