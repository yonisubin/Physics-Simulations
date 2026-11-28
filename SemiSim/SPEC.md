# SemiSim — Interactive Semiconductor Device Simulator
## Software Specification Document

| Field | Value |
|---|---|
| Version | 0.1 (Draft) |
| Author | Yoni Subin |
| Status | Proposed |
| Companion document | `SemiSim_Technical_Background.md` |

---

## 1. Overview

SemiSim is a browser-based, interactive semiconductor device simulator. It numerically solves the coupled Poisson and drift-diffusion equations for semiconductor devices — progressing from a 1D p-n junction, to a 1D MOS capacitor, to a 2D MOSFET — and visualizes the internal physics (band diagrams, potential, carrier densities, current flow) in real time as the user changes device parameters and bias.

The project has three goals of equal weight:

1. **Physical correctness** — results validated against analytic models and published reference data.
2. **Numerical engineering** — a robust, well-tested solver for a stiff, nonlinear PDE system.
3. **Visual explanation** — a UI that makes the link between device internals and terminal behavior (I–V curves) intuitive.

### 1.1 Goals

- Solve steady-state drift-diffusion for 1D and 2D silicon devices with standard physical models.
- Run entirely client-side in the browser (no backend), deployable as a static site.
- Provide interactive, animated visualizations synchronized with bias sweeps.
- Include a reproducible validation suite comparing results to analytic theory.
- Serve as the basis for an explainer video on device physics.

### 1.2 Non-Goals

- Competing with commercial TCAD tools (Sentaurus, Silvaco) in accuracy or feature set.
- Quantum transport (NEGF), hot-carrier/hydrodynamic models, or Monte Carlo transport.
- Arbitrary user-drawn geometries (devices are parameterized templates).
- Materials other than silicon in v1 (the design must allow adding them later).
- Process simulation (oxidation, implantation, diffusion of dopants during fabrication).

### 1.3 Target Audience

- **Primary:** technical recruiters and engineers evaluating the project as a portfolio piece.
- **Secondary:** EE/physics students learning device physics.

---

## 2. Scope by Phase

| Phase | Device | Dimensionality | Solver | Key output |
|---|---|---|---|---|
| 1 | p-n junction (equilibrium) | 1D | Nonlinear Poisson | Band diagram, built-in potential, depletion region |
| 2 | p-n junction (biased) | 1D | Poisson + drift-diffusion | Diode I–V curve, quasi-Fermi levels |
| 3 | MOS capacitor | 1D | Poisson (+ minority carriers) | C–V curve, accumulation/depletion/inversion |
| 4 | n-channel MOSFET | 2D | Poisson + drift-diffusion | Output and transfer characteristics, channel formation |
| 5 | Polish | — | — | Guided lessons, presets, export, performance |

Each phase must be complete, validated, and deployed before the next begins.

---

## 3. Functional Requirements

### 3.1 Physics Engine

**FR-1 Governing equations.** The engine shall solve, in steady state:

- Poisson's equation: $\nabla \cdot (\varepsilon \nabla \psi) = -q\,(p - n + N_D^+ - N_A^-)$
- Electron continuity: $\nabla \cdot \mathbf{J}_n = q\,R$
- Hole continuity: $\nabla \cdot \mathbf{J}_p = -q\,R$

with drift-diffusion current densities:

- $\mathbf{J}_n = q\mu_n n \mathbf{E} + qD_n \nabla n$
- $\mathbf{J}_p = q\mu_p p \mathbf{E} - qD_p \nabla p$

**FR-2 Carrier statistics.** Boltzmann statistics with full ionization of dopants (v1). The design shall isolate statistics behind an interface so Fermi–Dirac and incomplete ionization can be added later.

**FR-3 Recombination models.**
- Shockley–Read–Hall (SRH), with configurable lifetimes $\tau_n, \tau_p$ and trap level. Required.
- Auger recombination. Optional (Phase 5).

**FR-4 Mobility models.**
- Constant mobility. Required.
- Doping-dependent mobility (Caughey–Thomas). Required by Phase 2.
- Field-dependent (velocity saturation). Required by Phase 4.

**FR-5 Boundary conditions.**
- Ohmic contacts: charge neutrality and thermal equilibrium at the contact, with applied bias.
- Gate contact: potential set by gate voltage minus work-function difference, coupled through an oxide layer.
- Insulating/symmetry boundaries: zero normal field and zero normal current.

**FR-6 Material parameters.** Silicon at 300 K by default (see Background §7). Temperature shall be a user parameter affecting $n_i$, $V_T$, and mobility.

### 3.2 Numerical Methods

**FR-7 Scaling.** All equations shall be solved in normalized units (potential in $V_T$, concentration in a reference density, length in the intrinsic Debye length) to keep the system well conditioned.

**FR-8 Discretization.**
- Finite-volume (box) method on structured, non-uniform meshes.
- Scharfetter–Gummel discretization for current densities.
- The Bernoulli function $B(x) = x/(e^x - 1)$ shall be evaluated with series expansion near $x=0$ and asymptotic forms for large $|x|$ to avoid cancellation and overflow.

**FR-9 Nonlinear solvers.**
- Gummel (decoupled) iteration — used for initial guesses and low bias.
- Fully coupled Newton–Raphson — used for high bias and 2D.
- Damping of Newton potential updates (e.g. logarithmic or Bank–Rose damping).
- Bias ramping (continuation): large voltage steps are split automatically, with step size reduced on non-convergence.

**FR-10 Linear solvers.**
- 1D: tridiagonal (Thomas) or banded solver.
- 2D: sparse direct (LU) solver; iterative solver (BiCGSTAB with ILU preconditioning) as an option for large meshes.

**FR-11 Meshing.** Automatic refinement near metallurgical junctions and the oxide interface, based on doping gradients and the local Debye length. Mesh shall be viewable in the UI.

**FR-12 Convergence reporting.** Every solve shall report iteration count, residual norms per equation, and the update norm. Non-convergence must surface clearly in the UI, never as silently wrong results.

### 3.3 Device Templates

**FR-13 p-n diode.** Parameters: length, junction position, $N_A$, $N_D$, abrupt or linearly graded profile, lifetimes, contact bias.

**FR-14 MOS capacitor.** Parameters: oxide thickness, substrate doping, gate work function (or flat-band voltage), fixed oxide charge, gate bias.

**FR-15 MOSFET.** Parameters: channel length, width (for current scaling), oxide thickness, substrate doping, source/drain doping and junction depth, gate work function, $V_{GS}$, $V_{DS}$, $V_{BS}$.

### 3.4 Simulation Workflows

**FR-16 Single operating point.** Solve at one bias configuration and display all fields.

**FR-17 Bias sweep.** Sweep one terminal voltage over a range; store full solution at each step for scrubbing; plot terminal current as the sweep progresses.

**FR-18 Family of curves.** Nested sweeps (e.g. $I_D$–$V_{DS}$ for several $V_{GS}$).

**FR-19 Small-signal C–V (Phase 3).** Compute capacitance by finite difference of charge with respect to gate voltage; support low-frequency and high-frequency (quasi-static approximation) curves.

### 3.5 Visualization

**FR-20 Band diagram view (1D, and 1D cuts of 2D).** Plot $E_C$, $E_V$, $E_i$, $E_{Fn}$, $E_{Fp}$ along position, animated across the bias sweep.

**FR-21 Field plots (1D).** Potential, electric field, charge density, $n$ and $p$ (log scale), current components (drift/diffusion, electron/hole).

**FR-22 2D heatmaps (Phase 4).** Potential, $\log_{10} n$, $\log_{10} p$, electric field magnitude, recombination rate; overlaid current streamlines; device outline (oxide, gate, contacts, junctions).

**FR-23 Cutlines.** User can draw a line across a 2D device and see 1D profiles (including a band diagram) along it.

**FR-24 Linked views.** Hovering or scrubbing a point on an I–V curve updates all field views to that bias point.

**FR-25 Guided lessons (Phase 5).** Short scripted walkthroughs (e.g. "Why does the drain current saturate?") that set parameters, run a sweep, and highlight relevant regions with annotations.

**FR-26 Export.** CSV export of terminal curves and 1D profiles; PNG export of any plot; shareable URL encoding the device and bias configuration.

---

## 4. Non-Functional Requirements

| ID | Requirement | Target |
|---|---|---|
| NFR-1 | 1D operating point solve time | < 20 ms (≤ 1,000 nodes) |
| NFR-2 | 1D sweep (50 points) | < 1 s |
| NFR-3 | 2D operating point solve time | < 2 s (≈ 10,000 nodes) on a mid-range laptop |
| NFR-4 | UI responsiveness | Solver runs in a Web Worker; UI never blocks |
| NFR-5 | Rendering | 60 fps when scrubbing stored sweep results |
| NFR-6 | Browser support | Latest Chrome, Firefox, Safari; usable on tablet |
| NFR-7 | Hosting | Static site, zero backend cost |
| NFR-8 | Reproducibility | Same inputs produce bit-identical outputs on the same platform |
| NFR-9 | Code quality | Core library has ≥ 80% test coverage; CI on every push |

---

## 5. System Architecture

```
┌──────────────────────────────────────────────────────────┐
│                     Browser (static site)                │
│                                                          │
│  ┌───────────────────────┐     ┌──────────────────────┐  │
│  │  UI (TypeScript/React)│◄───►│  Web Worker          │  │
│  │  - parameter panels   │ msg │  ┌────────────────┐  │  │
│  │  - plots (D3/Plotly)  │     │  │ semisim-core   │  │  │
│  │  - heatmaps (WebGL)   │     │  │ (Rust → WASM)  │  │  │
│  │  - lesson engine      │     │  └────────────────┘  │  │
│  └───────────────────────┘     └──────────────────────┘  │
└──────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────┐
│  Offline: validation harness (Python)                    │
│  - calls semisim-core via Python bindings (PyO3)         │
│  - compares to analytic models / reference data          │
│  - generates validation report + plots for README        │
└──────────────────────────────────────────────────────────┘
```

### 5.1 Components

**semisim-core (Rust).** Pure numerical library with no UI dependencies. Modules:

| Module | Responsibility |
|---|---|
| `material` | Material constants, temperature dependence, mobility and recombination models |
| `mesh` | 1D/2D structured non-uniform meshes, refinement, geometry regions |
| `device` | Device templates: doping profiles, regions, contacts |
| `discretize` | Finite-volume assembly, Scharfetter–Gummel, Bernoulli function |
| `solver` | Gummel and Newton iteration, damping, continuation |
| `linalg` | Banded/tridiagonal and sparse solvers (wrapping `faer` or `nalgebra-sparse`) |
| `postprocess` | Terminal currents, charge, capacitance, band energies |
| `api` | Serializable input/output types; WASM and Python bindings |

**Web Worker.** Loads the WASM module, receives simulation requests, streams results back per bias point.

**UI.** React + TypeScript. 1D plots with D3 or Plotly; 2D fields rendered as WebGL textures with a perceptually uniform colormap (viridis/magma); streamlines computed on the main thread from the current-density field.

**Validation harness (Python).** pytest-based suite; produces a validation report (Markdown + figures) committed to the repo.

### 5.2 Data Model (core API)

```rust
struct SimulationRequest {
    device: DeviceSpec,        // template + parameters
    mesh: MeshSpec,            // resolution / refinement options
    models: ModelSpec,         // mobility, recombination, statistics
    temperature_k: f64,
    sweep: SweepSpec,          // operating point or (nested) sweep
    solver: SolverOptions,     // tolerances, max iters, damping
}

struct BiasPointResult {
    biases: HashMap<ContactId, f64>,
    converged: bool,
    iterations: u32,
    residuals: Residuals,
    terminal_currents: HashMap<ContactId, f64>, // A (2D: A/µm)
    fields: Fields,            // psi, n, p, phi_n, phi_p, J_n, J_p, E, R
}
```

Results are streamed as one `BiasPointResult` per sweep step, so plots update progressively.

---

## 6. Validation Requirements

Validation is a first-class deliverable. Each test states the reference, the comparison, and the tolerance.

| ID | Test | Reference | Tolerance |
|---|---|---|---|
| V-1 | Built-in potential, abrupt junction | $V_{bi} = V_T \ln(N_A N_D / n_i^2)$ | < 0.5% |
| V-2 | Depletion width vs. reverse bias | Depletion approximation | < 5% (approx. itself is inexact) |
| V-3 | Peak field at junction | Depletion approximation | < 5% |
| V-4 | Charge neutrality far from junction | $n \approx N_D$, $p \approx N_A$ | < 0.1% |
| V-5 | Equilibrium: zero current, flat Fermi level | Exact | $|J| < 10^{-12}$ A/cm², $E_F$ variation < $10^{-6}$ V |
| V-6 | Long-diode forward I–V | Shockley equation, ideality ≈ 1 at moderate bias | Slope within 2% of 60 mV/decade (300 K) |
| V-7 | Low-bias forward current dominated by depletion-region recombination | Ideality factor → 2 | Qualitative + fitted $n$ in 1.7–2.0 |
| V-8 | MOS-C threshold and flat-band voltage | Analytic $V_{FB}$, $V_{th}$ | < 2% |
| V-9 | MOS-C low-frequency C–V shape | Analytic accumulation / depletion / inversion limits | $C_{ox}$ and $C_{min}$ within 2% |
| V-10 | Long-channel MOSFET, linear region | Square-law model | < 10% |
| V-11 | MOSFET subthreshold slope | $S = V_T \ln 10\,(1 + C_d/C_{ox})$ | < 10% |
| V-12 | Mesh convergence | Halving mesh spacing changes terminal current < 1% | — |
| V-13 | Current continuity | Terminal currents sum to zero | Relative error < $10^{-6}$ |

Optional stretch: cross-check one diode and one MOSFET case against an open-source simulator (e.g. DEVSIM or Charon) and report differences.

---

## 7. Testing Strategy

- **Unit tests (Rust):** Bernoulli function accuracy across $|x|$ from $10^{-12}$ to $10^{3}$; matrix assembly on tiny hand-checked meshes; mobility/recombination model values.
- **Method of manufactured solutions:** prescribe smooth $\psi, n, p$, derive source terms, verify second-order convergence of the discretization.
- **Physics validation:** Section 6 suite, run in CI, with plots regenerated on release.
- **UI tests:** Playwright smoke tests that load presets, run a sweep, and check plots render.
- **Performance tests:** benchmark NFR-1–3 in CI; fail on > 20% regression.

---

## 8. Milestones

| # | Milestone | Deliverables | Exit criteria |
|---|---|---|---|
| M0 | Project setup | Rust workspace, WASM build, React shell, CI, Python bindings | "Hello WASM" plot deployed |
| M1 | 1D equilibrium | Nonlinear Poisson, p-n template, band diagram view | V-1 to V-5 pass |
| M2 | 1D drift-diffusion | Gummel + Newton, SRH, bias sweeps, diode I–V | V-6, V-7, V-12, V-13 pass |
| M3 | Visualization pass | Linked views, field plots, sweep scrubbing, export | NFR-1, NFR-2, NFR-4 met |
| M4 | MOS capacitor | Oxide region, gate contact, C–V | V-8, V-9 pass |
| M5 | 2D MOSFET | 2D mesh, sparse solver, heatmaps, streamlines, cutlines | V-10, V-11 pass; NFR-3 met |
| M6 | Polish | Guided lessons, presets, shareable URLs, docs, validation report | Public launch |
| M7 | Explainer video | Manim-style video using simulator output | Published and linked from README |

---

## 9. Risks and Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Newton fails to converge at high bias | High | High | Normalization, damping, bias continuation, Gummel initial guess |
| Floating-point overflow from exponentials | High | Medium | Solve in quasi-Fermi potentials or Slotboom variables where appropriate; careful Bernoulli evaluation |
| 2D solve too slow in WASM | Medium | High | Coarser default meshes, sparse direct solver tuning, WASM SIMD, solving in Worker with progressive results |
| Scope creep (new models, materials) | High | Medium | Strict phase gating; non-goals list |
| Subtle physics bugs producing plausible-looking wrong results | Medium | High | Validation suite in CI; manufactured solutions; conservation checks shown in UI |

---

## 10. Deliverables

1. Public GitHub repository (MIT license) with core library, web app, and validation harness.
2. Deployed static web app.
3. Validation report (Markdown + figures) linked from the README.
4. Technical write-up / blog post describing the numerical methods.
5. Explainer video.

---

## 11. Acceptance Criteria (v1.0)

- All Phase 1–4 functional requirements implemented.
- All validation tests V-1 through V-13 pass in CI.
- NFR-1 through NFR-7 met on a mid-range laptop.
- A first-time visitor can, without instructions, load the MOSFET preset, sweep $V_{GS}$, and watch the inversion channel form.

---

## 12. References

See the reference list in `SemiSim_Technical_Background.md`, §9.
