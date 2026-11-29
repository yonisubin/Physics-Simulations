# SemiSim — Interactive Semiconductor Device Simulator

SemiSim solves the coupled **Poisson + drift-diffusion** equations for silicon devices and shows you what happens *inside* them as you drag the bias: bands bending, depletion regions widening, quasi-Fermi levels splitting, inversion channels forming, current flowing. It runs entirely in the browser. The numerical core is Rust compiled to WebAssembly, solving in a Web Worker, so the UI never blocks.

| p-n diode, forward bias | MOS capacitor in inversion |
|---|---|
| ![diode](docs/images/diode.png) | ![MOS capacitor](docs/images/moscap.png) |
| **2D MOSFET: transfer sweep** | **2D MOSFET: output characteristics** |
| ![MOSFET](docs/images/mosfet.png) | ![MOSFET output](docs/images/mosfet-output.png) |

## What you can do

- **Drag the bias slider and watch.** In 1D, every parameter change re-solves a fine bias sweep, which takes 0.1–0.7 s in the browser. The slider then scrubs through the stored solutions, so the band diagram, carrier profiles, fields and the I–V/C–V curve all move together at 60 fps. Click anywhere on the curve to jump to that bias.
- **Band diagrams with animated carriers.** E_C, E_V, E_i and the quasi-Fermi levels E_Fn/E_Fp are drawn with depletion and inversion regions shaded. Electrons (dots) and holes (rings) are drawn with density following log n and log p and drift following the local current. The MOS view stretches the oxide and the nanometre-thin inversion layer so they are visible.
- **2D MOSFET cross-section.** A WebGL heatmap shows electrons, holes, potential, E_C, |E|, current, charge or recombination, on a depth axis stretched near the surface. It overlays the electrodes, the metallurgical junction, the mesh and animated electron-flow streamlines whose spacing ∝ current density. A draggable cutline shows its own band diagram and density profiles.
- **Theory overlays:** the Shockley and Sah–Noyce–Shockley currents, C_ox and C_min with V_FB and V_th, and the square law. You can see where textbook models hold and where they break.
- **Eight presets and six guided lessons**, for example "Where does the built-in potential come from?", "MOS capacitor: accumulation → inversion" and "Why does the drain current saturate?".
- **Export:** CSV of the terminal curve or of every field at every node, PNG of any view, and a **share link** that encodes the full device and bias.
- **Honest numerics:** every bias point reports its iterations, residuals and continuation steps (click the status badge). Failed points are flagged and never drawn as valid data.

## Devices and physics

| Device | Dim. | Parameters | Outputs |
|---|---|---|---|
| p-n diode | 1D | N_A, N_D, abrupt / linearly graded, length, junction position, lifetime τ | I–V (log/linear), ideality factor, depletion width, band diagram, n/p, E, ρ, J_n/J_p, drift vs diffusion |
| MOS capacitor | 1D | t_ox, substrate type & doping, n⁺/p⁺ poly or metal gate (Φ_m), fixed charge Q_f | LF and HF (quasi-static) C–V, surface potential, regime, inversion charge |
| n-MOSFET | 2D | L, W, t_ox, substrate N_A, S/D peak doping, junction depth, gate material | transfer (I_D–V_GS) and output (I_D–V_DS family) characteristics, 2D fields, cutlines |

Models: Boltzmann statistics with full ionization (behind a `CarrierStatistics` trait), SRH recombination with a trap level, optional Auger, constant or Caughey–Thomas mobility, and velocity saturation. Temperature dependence covers n_i(T) with Varshni E_g(T), V_T, and lattice mobility. Silicon at 300 K uses **n_i = 1.0 × 10¹⁰ cm⁻³**. That is a documented choice; the literature ranges from 9.65 × 10⁹ to 1.5 × 10¹⁰.

## Validation

All 13 tests in the specification's validation table pass. The full report, with figures, is in **[validation/report/report.md](validation/report/report.md)**.

| ID | Test | Result | Tolerance |
|---|---|---|---|
| V-1 | Built-in potential (5 doping pairs) | 0.0000 % | < 0.5 % |
| V-2 | Depletion width vs reverse bias | 1.4 % | < 5 % |
| V-3 | Peak junction field | 1.8 % | < 5 % |
| V-4 | Neutrality far from the junction | 1 × 10⁻¹⁰ % | < 0.1 % |
| V-5 | Equilibrium: zero current, flat E_F | J ≈ 10⁻²⁵ A/cm², ΔE_F ≈ 10⁻²¹ eV | 10⁻¹² A/cm², 10⁻⁶ V |
| V-6 | Forward slope (diffusion current) | 59.95 mV/dec (0.7 %) | < 2 % |
| V-7 | Low-bias ideality (depletion recombination) | n = 1.84 | 1.7–2.0 |
| V-8 | MOS-C V_FB and V_th (4 devices) | worst 0.25 % | < 2 % |
| V-9 | MOS-C C_ox and C_min | 1.3 %, 1.2 % | < 2 % |
| V-10 | Long-channel MOSFET, linear region | 6.2 % | < 10 % |
| V-11 | Subthreshold slope | 101.5 vs 93.9 mV/dec (8.1 %) | < 10 % |
| V-12 | Mesh convergence (1D and 2D) | 0.11 % / 0.56 % | < 1 % |
| V-13 | Current continuity (1D and 2D) | 5 × 10⁻¹⁴ / 9 × 10⁻¹⁶ | < 10⁻⁶ |

The report also documents *where* the simulation departs from the textbook formulas, and why. Three examples:
- **C_min:** the depletion-approximation formula is within 2% only for oxide-dominated stacks, because the surface potential keeps rising past 2φ_F in strong inversion.
- **V_th:** the threshold extracted from the 2D linear region sits 0.13 V above the textbook value, because of inversion-layer capacitance and that same surface-potential rise.
- **C_ox:** strong accumulation is ~1% below C_ox, which is the accumulation-layer capacitance.

Verification goes beyond the validation table:
- **Method of manufactured solutions:** the coupled Poisson + Scharfetter–Gummel discretization converges at **second order** on uniform and on graded meshes.
- **Hand-checked assembly** on a 3-node mesh.
- **Unit tests** for the Bernoulli function from |x| = 10⁻¹² to 10³, the Jacobians against finite differences, and the models.
- **Integration tests** for every solver path: Newton, Gummel, BiCGSTAB and Bank–Rose damping.
- **A bit-for-bit reproducibility test.**

Core line coverage is **94%** (`cargo llvm-cov`).

## Performance

Measured on the development container's CPU. Native times come from `cargo run --release --example perf`. WebAssembly times come from `node bench/wasm-bench.mjs`, which uses the same engine as Chrome.

| Requirement | Target | Native | WebAssembly (browser) |
|---|---|---|---|
| NFR-1: 1D operating point, 925 nodes | < 20 ms | 12–14 ms ✅ | 18–21 ms ✅ (borderline) |
| NFR-2: 1D sweep, 50 points | < 1 s | 18–23 ms ✅ | 31–35 ms ✅ |
| NFR-3: 2D operating point | < 2 s at ≈ 10k nodes | 1.3–1.7 s at 3.5k nodes ⚠️ | 3.3–3.5 s at 3.5k nodes ❌; 11.6 s at 7.6k nodes ❌ |
| NFR-4: UI never blocks | Web Worker | ✅ | ✅ |
| NFR-8: bit-identical outputs | — | ✅ (test) | — |

**NFR-3 is not met.** A 2D operating point means ramping from equilibrium (~45 Newton steps), and each step needs a sparse LU of a ~10k-unknown Jacobian. faer's COLAMD ordering is not ideal for 2D grids, and WebAssembly runs it about 2.5× slower than native, even with SIMD128 enabled. Two mitigations are in place: sweeps stream one point at a time, so a MOSFET transfer curve fills in over ~7 s with the view following the newest point; and the default MOSFET mesh is 3.5k nodes, which V-12 shows is mesh-converged to 0.6%. The next steps would be a geometric nested-dissection ordering for the tensor mesh and multithreaded WASM.

## Architecture

```
Browser (static site)                               Offline
┌──────────────────────────┐   postMessage   ┌──────────────────────┐   ┌──────────────────────────┐
│ React + TypeScript UI    │ ◄─────────────► │ Web Worker           │   │ Python validation suite  │
│ canvas plots, WebGL map, │  meta JSON +    │  semisim-wasm        │   │  pytest + matplotlib     │
│ particles, lessons       │  Float64Arrays  │  (Rust → WebAssembly)│   │  semisim-py (PyO3)       │
└──────────────────────────┘                 └──────────┬───────────┘   └────────────┬─────────────┘
                                                        └──────── semisim-core (Rust) ┘
```

`crates/semisim-core` is the numerical library. It has no UI dependencies.

| Module | Responsibility |
|---|---|
| `scaling` | Normalization: kT/q, n_i, intrinsic Debye length (Poisson has no prefactor) |
| `material`, `stats`, `mobility`, `recomb`, `model` | Silicon parameters and temperature dependence, Boltzmann statistics, mobility and SRH/Auger models |
| `mesh` | Box-method graph for 1D/2D tensor grids (regions: semiconductor/oxide/void), graded refinement at junctions and interfaces |
| `device` | Diode, MOS-C and MOSFET templates: doping profiles, contacts, analytic reference values |
| `discretize` | Scharfetter–Gummel fluxes (cancellation-free quasi-Fermi form), Bernoulli function, coupled Jacobian assembly |
| `solver` | Damped Newton (direction-preserving logarithmic or Bank–Rose), Gummel, adaptive bias continuation |
| `linalg` | Allocation-free block-tridiagonal LU (1D), faer sparse LU with cached symbolic factorization (2D), ILU(0)-BiCGSTAB |
| `postprocess` | Terminal currents, node fields, band energies, charges, LF/HF small-signal capacitance |
| `api` | Serializable `SimulationRequest` / `BiasPointResult`, streaming `Simulation` |

The numerical methods are explained in **[docs/numerical-methods.md](docs/numerical-methods.md)**.

## Running it

```bash
# Requirements: Rust (with the wasm32-unknown-unknown target), wasm-pack, Node 20+, Python 3.9+

# Web app
cd web
npm install
npm run wasm        # builds the solver to web/src/wasm/pkg (SIMD128)
npm run dev         # http://localhost:5173
npm run build       # static site in web/dist (deployable anywhere)

# Core tests, coverage, benchmarks
cargo test -p semisim-core --release
cargo llvm-cov -p semisim-core --release --summary-only
cargo run --release -p semisim-core --example perf -- --check bench/baseline.json

# Validation report (regenerates validation/report/)
maturin build --release -m crates/semisim-py/Cargo.toml -o dist && pip install dist/*.whl
pytest validation

# End-to-end UI tests (Playwright)
cd web && npm run build && npm run test:e2e
```

From Python:

```python
import semisim
res = semisim.simulate({
    "device": {"type": "mosfet", "channel_length_um": 0.5},
    "models": {"mobility": "doping_dependent", "velocity_saturation": True},
    "sweep": {"type": "sweep", "contact": "drain", "start": 0, "stop": 2, "steps": 11, "fixed": {"gate": 1.5}},
})
vd, i_d = res.curve("drain")
n = res.grid(res.points[-1], "n")   # (ny, nx) electron density
```

## Known limitations

- Boltzmann statistics and full ionization only, so degenerate S/D regions are approximate. Silicon only.
- Classical (no quantum confinement in the inversion layer), steady state, isothermal.
- NFR-3 (2D speed in the browser) is not met; see Performance.
- Tested in Chromium (desktop and tablet viewport). Firefox and Safari have not been tested in this environment.
- The high-frequency C–V uses the quasi-static approximation: the minority-carrier charge is frozen and the majority carriers respond.

## Project files

- [SPEC.md](SPEC.md): software specification. [BACKGROUND.md](BACKGROUND.md): physics and numerics background.
- [validation/report/report.md](validation/report/report.md): validation report.
- [docs/numerical-methods.md](docs/numerical-methods.md): technical write-up.
- [docs/video-notes.md](docs/video-notes.md): plan for the explainer video (M7).

MIT License © Yoni Subin
