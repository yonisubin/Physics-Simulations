# Waveguide Lab — Project Specification

**Version:** 0.1 (draft)
**Companion document:** `BACKGROUND.md` (physics and numerical methods)

---

## 1. Purpose

Build a from-scratch photonic waveguide simulator consisting of a finite-difference **mode solver** and a **beam propagation method (BPM)** propagator, validated against analytic theory. The project serves as a portfolio piece demonstrating an understanding of guided-wave optics, numerical PDE methods, and scientific software engineering, and as source material for an explanatory video series.

## 2. Goals and non-goals

### Goals

1. Solve for guided modes of 1D slab and 2D cross-section waveguides.
2. Propagate fields through $z$-varying structures with BPM.
3. Validate every solver against closed-form results, with documented convergence.
4. Reproduce the canonical integrated-optics devices: directional coupler, MMI splitter, Y-branch, and bend.
5. Produce clear, publication-quality figures and animations.
6. Keep the code readable, tested, and documented well enough for a reviewer to follow the physics from the code.

### Non-goals

- Full-vectorial or time-domain (FDTD) simulation in v1.0 (listed as stretch goals).
- High-contrast photonics (e.g. silicon-on-insulator) accuracy. The scalar, paraxial model is not valid there, and the docs should say so rather than hide it.
- A GUI. Interaction is through a Python API, scripts, and notebooks.
- Use of existing photonics solvers (Meep, Tidy3D, EMpy, etc.) in the core. They may be used **only** as external cross-checks in the validation suite.

## 3. Technology

| Area | Choice |
|---|---|
| Language | Python ≥ 3.11 |
| Numerics | NumPy, SciPy (`sparse`, `sparse.linalg`, `linalg.solve_banded`, `special`, `optimize`) |
| Acceleration (optional) | Numba for inner loops if profiling shows need |
| Plotting | Matplotlib |
| Testing | pytest, with slow tests marked `@pytest.mark.slow` |
| Packaging | `pyproject.toml`, installable with `pip install -e .` |
| Video (separate) | Manim, consuming saved simulation output |

## 4. Conventions

- **Units:** all lengths in micrometres (µm); wavelength $\lambda_0$ in µm; $k_0 = 2\pi/\lambda_0$ in µm⁻¹.
- **Time convention:** $e^{-i\omega t}$; forward propagation is $e^{+i\beta z}$.
- **Coordinates:** $z$ is the propagation axis; $x$ is the in-plane transverse axis; $y$ is vertical (2D cross-sections only).
- **Index:** real-valued in v1.0; the API accepts complex values so absorption can be added without interface changes.
- **Field normalization:** modes are returned normalized to $\int|\psi|^2 dA = 1$.
- **Arrays:** fields are stored as `complex128`; index distributions as `float64` (or `complex128` when lossy).

## 5. Repository layout

```
waveguide-lab/
├── pyproject.toml
├── README.md
├── BACKGROUND.md
├── SPECIFICATION.md
├── src/wglab/
│   ├── __init__.py
│   ├── grid.py          # Grid1D, Grid2D
│   ├── geometry.py      # index-profile builders
│   ├── analytic.py      # closed-form benchmarks
│   ├── modesolver.py    # FD eigenmode solvers
│   ├── bpm.py           # propagators (SSF, CN), boundaries
│   ├── analysis.py      # overlaps, power, fitting
│   ├── io.py            # save/load results (.npz + JSON metadata)
│   └── viz.py           # plotting helpers
├── tests/
│   ├── test_analytic.py
│   ├── test_modesolver.py
│   ├── test_bpm.py
│   └── test_devices.py
├── examples/
│   ├── 01_slab_modes.py
│   ├── 02_fiber_lp_modes.py
│   ├── 03_mode_propagation.py
│   ├── 04_directional_coupler.py
│   ├── 05_mmi_splitter.py
│   ├── 06_y_branch.py
│   └── 07_bend_loss.py
└── notebooks/
    └── walkthrough.ipynb
```

## 6. Module specifications

Signatures are indicative; exact names may change during implementation.

### 6.1 `grid.py`

```python
@dataclass(frozen=True)
class Grid1D:
    x: np.ndarray            # uniform, ascending
    @property
    def dx(self) -> float: ...
    @classmethod
    def from_extent(cls, xmin: float, xmax: float, n: int) -> "Grid1D": ...

@dataclass(frozen=True)
class Grid2D:
    x: np.ndarray
    y: np.ndarray
    # dx, dy, meshgrid helpers
```

### 6.2 `geometry.py`

Index profiles are callables returning $n$ on a grid. $z$-varying structures take $z$ as an argument.

```python
class IndexProfile(Protocol):
    def n(self, grid, z: float = 0.0) -> np.ndarray: ...

Slab(width, n_core, n_clad, center=0.0)
StepFiber(radius, n_core, n_clad)              # 2D
RibWaveguide(width, height, etch_depth, n_core, n_clad, n_sub)   # 2D, stretch
DirectionalCoupler(width, gap, length, n_core, n_clad, s_bend=None)
MMI(width_mmi, length_mmi, width_io, input_offsets, output_offsets, n_core, n_clad)
YBranch(width, half_angle, length, n_core, n_clad)
BendEquivalent(base: IndexProfile, radius)     # conformal n(x)(1 + x/R)
```

Requirements:

- **G-1.** Interface cells shall support optional sub-pixel averaging of $n^2$ (`smoothing=True`).
- **G-2.** Every profile shall expose its parameters for metadata/serialization.
- **G-3.** Profiles shall be composable (e.g. union of two slabs) via a simple `Composite` helper.

### 6.3 `analytic.py`

```python
slab_te_neff(width, n_core, n_clad, wavelength) -> list[float]   # all guided TE modes
slab_te_field(mode_index, width, n_core, n_clad, wavelength, x) -> np.ndarray
fiber_lp_neff(radius, n_core, n_clad, wavelength, l) -> list[float]
v_number_slab(width, n_core, n_clad, wavelength) -> float
v_number_fiber(radius, n_core, n_clad, wavelength) -> float
coupling_length(beta_even, beta_odd) -> float
mmi_L_pi(width_eff, n_core, wavelength) -> float
```

Requirements:

- **A-1.** Roots shall be bracketed using the branch structure of tan/cot (slab) and Bessel zeros (fiber), not found by blind search.
- **A-2.** Results shall match tabulated literature values for at least one published case each (slab and fiber).

### 6.4 `modesolver.py`

```python
@dataclass
class Mode:
    neff: float | complex
    beta: float | complex
    field: np.ndarray        # normalized
    grid: Grid1D | Grid2D
    wavelength: float
    label: str | None        # e.g. "TE0", "LP11a"

solve_modes_1d(profile, grid, wavelength, num_modes=4, smoothing=True) -> list[Mode]
solve_modes_2d(profile, grid, wavelength, num_modes=4, smoothing=True) -> list[Mode]
```

Requirements:

- **M-1.** Assemble the operator $D_2 + k_0^2\,\text{diag}(n^2)$ as a `scipy.sparse` matrix (CSR/CSC).
- **M-2.** Use shift-invert eigensolving with the shift at $k_0^2 n_\text{max}^2$.
- **M-3.** Discard eigenvalues with $n_\text{eff} \le n_\text{clad}$ (box/radiation modes) and report how many were discarded.
- **M-4.** Return modes sorted by descending $n_\text{eff}$.
- **M-5.** Apply a deterministic sign/phase convention so mode fields do not flip sign between runs (e.g. make the largest-magnitude sample real and positive).
- **M-6.** Warn if the field at the window edge exceeds $10^{-4}$ of its peak (window too small).

### 6.5 `bpm.py`

```python
@dataclass
class PropagationResult:
    z: np.ndarray                # sampled planes
    fields: np.ndarray           # shape (len(z), *grid_shape), downsampled
    final: np.ndarray            # full-resolution final field
    power: np.ndarray            # ∫|A|² at each sampled plane
    meta: dict

propagate(
    profile, grid, wavelength, A0,
    z_end, dz,
    n_ref=None,                  # default: neff of launched mode or n_clad
    method="cn",                 # "cn" | "ssf"
    boundary="tbc",              # "tbc" | "pml" | "absorber" | "dirichlet"
    sample_every=10,
) -> PropagationResult
```

Requirements:

- **B-1.** Crank–Nicolson in 1D shall use a banded tridiagonal solve with $O(N)$ cost per step.
- **B-2.** Split-step Fourier shall use symmetric (Strang) splitting.
- **B-3.** Boundaries: implement Hadley TBC for CN, and a smooth absorbing mask for SSF. PML is a stretch requirement.
- **B-4.** The index profile shall be re-evaluated every step (or at a configurable interval) for $z$-varying structures.
- **B-5.** Power shall be tracked at every sampled plane. With `boundary="dirichlet"` and real $n$, CN shall conserve power to within $10^{-10}$ relative.
- **B-6.** 2D cross-section propagation (stretch) shall use ADI splitting so each half-step is tridiagonal.
- **B-7.** Memory: only sampled planes are stored; the full $z$-history is never held in memory.

### 6.6 `analysis.py`

```python
overlap(A, mode) -> float                       # fractional power η
power_in_region(A, grid, xmin, xmax) -> float
transfer_curve(result, region_left, region_right) -> (z, P1, P2)
fit_coupling_length(z, P2) -> float             # fit sin²(πz / 2Lc)
excess_loss_db(etas) -> float
imbalance_db(eta1, eta2) -> float
convergence_order(hs, errors) -> float          # slope on log–log
```

### 6.7 `viz.py`

Plots required for the examples and README:

- Index profile with mode fields overlaid (1D) and as colour maps (2D).
- $n_\text{eff}$ vs. wavelength or width (dispersion curves), numerical points over analytic curves.
- BPM intensity maps $|A(x,z)|^2$ with the waveguide outline drawn.
- Power-transfer curves with fitted and predicted $L_c$ marked.
- Convergence plots (log–log error vs. $h$ and vs. $\Delta z$), with the reference slope drawn.

All plotting functions shall return the Matplotlib `Figure` and never call `plt.show()` internally.

### 6.8 `io.py`

- Save results as `.npz` (arrays) plus a sidecar JSON with all geometry, grid, wavelength, solver settings, and package version, so any figure can be regenerated exactly.
- The Manim video pipeline reads only these files and never runs the solver itself.

## 7. Reference test structures

Default parameters, chosen to stay in the weak-guidance, paraxial regime. Values are starting points and may be adjusted during implementation.

| ID | Structure | Parameters | Notes |
|---|---|---|---|
| S1 | Single-mode slab | $n_\text{core}=1.46$, $n_\text{clad}=1.45$, $d=4$ µm, $\lambda_0=1.55$ µm | $V \approx 1.38 < \pi/2$: single TE mode |
| S2 | Multimode slab | as S1, $d=12$ µm | Several modes; tests mode ordering and odd/even modes |
| F1 | Step-index fiber | $a=4.1$ µm, $n_\text{clad}=1.444$, NA $=0.14$, $\lambda_0=1.55$ µm | $V \approx 2.33$: single-mode, SMF-28-like |
| F2 | Few-mode fiber | as F1, $a=7$ µm | Supports LP$_{11}$; tests degeneracy |
| C1 | Directional coupler | two S1 guides, gap $g \in \{2, 3, 4\}$ µm | $L_c$ vs. gap should be near-exponential |
| M1 | 1×2 MMI | MMI width 20 µm, S1 access guides | Length from $3L_\pi/8$ |
| Y1 | Y-branch | S1 guides, half-angles 0.5°–3° | Loss vs. angle; paraxial limits |
| R1 | Bend | S1 guide, $R \in [1, 20]$ mm | Bend loss vs. radius |

## 8. Validation suite and acceptance criteria

Each test is automated in `tests/`. Tolerances are targets to be confirmed in the first convergence study and tightened if possible.

| ID | Test | Acceptance criterion |
|---|---|---|
| V1 | Slab TE $n_\text{eff}$ (S1, S2) vs. analytic | $\lvert\Delta n_\text{eff}\rvert < 10^{-5}$ at the reference grid |
| V2 | Slab mode field vs. analytic | Overlap $\eta > 0.9999$ |
| V3 | Mode solver convergence order | Fitted log–log slope in $[1.8, 2.2]$ |
| V4 | Fiber LP$_{01}$ and LP$_{11}$ $n_\text{eff}$ (F1, F2) vs. analytic | $\lvert\Delta n_\text{eff}\rvert < 10^{-4}$ |
| V5 | LP$_{11}$ degeneracy | Two modes with $\lvert\Delta n_\text{eff}\rvert < 10^{-6}$ (by symmetry) |
| V6 | Mode stationarity under BPM | Launch S1 fundamental, propagate 5 mm: overlap with launched mode $> 0.999$ |
| V7 | BPM phase rate | Observed phase rate matches $(\beta^2 - \bar{k}^2)/(2\bar{k})$ to $< 10^{-6}$ relative |
| V8 | Power conservation (CN, Dirichlet) | Relative drift $< 10^{-10}$ |
| V9 | Boundary absorption | Gaussian beam launched at an angle toward the edge: reflected power $< 10^{-4}$ (TBC), $< 10^{-3}$ (absorber) |
| V10 | CN vs. SSF agreement | Final-field overlap $> 0.999$ on C1 |
| V11 | BPM $\Delta z$ convergence | Second-order slope for both methods |
| V12 | Coupler $L_c$: BPM vs. mode solver | Agreement within 1% for all gaps in C1 |
| V13 | Gap dependence | $\ln L_c$ vs. $g$ linear with $R^2 > 0.99$ |
| V14 | MMI self-imaging | At predicted length: imbalance $< 0.1$ dB, excess loss $< 0.5$ dB; optimum length within 2% of $3L_\pi/8$ |
| V15 | Bend loss trend | Loss decreases monotonically with $R$; $\ln(\text{loss})$ vs. $R$ approximately linear |

## 9. Performance targets

Measured on a typical laptop, single-threaded.

| Task | Size | Target |
|---|---|---|
| 1D mode solve | $N=2000$, 4 modes | < 0.5 s |
| 2D mode solve | $200 \times 200$, 4 modes | < 10 s |
| 1D CN-BPM | $N=2000$, $10^4$ steps | < 5 s |
| 1D SSF-BPM | $N=2048$, $10^4$ steps | < 3 s |
| Full test suite (excluding `slow`) | | < 60 s |

## 10. Milestones

Each milestone is "done" when its code, tests, example script, and figure exist and its validation tests pass.

| # | Milestone | Deliverables | Validation |
|---|---|---|---|
| 1 | Foundations | `grid`, `geometry` (Slab), `analytic` (slab) | A-2 for slab |
| 2 | 1D mode solver | `solve_modes_1d`, dispersion plot, convergence plot | V1–V3 |
| 3 | 1D BPM | CN + SSF, TBC + absorber, mode-propagation example | V6–V9, V11 |
| 4 | Directional coupler | C1 geometry, transfer curves, $L_c$ comparison | V10, V12, V13 |
| 5 | MMI and Y-branch | M1, Y1 examples, overlap-based metrics | V14 |
| 6 | Bends | Conformal mapping, bend-loss sweep | V15 |
| 7 | 2D mode solver | `solve_modes_2d`, fiber LP modes | V4, V5 |
| 8 | Polish | README with figures, walkthrough notebook, saved datasets for video | Full suite green |

Milestones 1–4 form a complete, presentable project on their own. Later milestones add breadth.

## 11. Documentation deliverables

- **README:** what the project is, one headline figure (coupler power transfer with predicted $L_c$ marked), installation, a 10-line usage example, the validation summary table, and an honest statement of model limitations.
- **BACKGROUND.md:** physics and numerics (complete).
- **Docstrings:** every public function documents units, shapes, and the equation it implements, referencing the relevant section of `BACKGROUND.md`.
- **Notebook:** a guided walkthrough from slab modes to the directional coupler.

## 12. Video tie-in (optional)

Suggested episode beats, each backed by saved simulation data:

1. Why light stays in a waveguide: total internal reflection to evanescent fields.
2. Modes as eigenvectors: building and solving the matrix.
3. Light as a quantum particle: the paraxial equation as the Schrödinger equation.
4. Tunnelling between waveguides: supermodes, beating, and $L_c$, with prediction and simulation side by side.
5. Self-imaging in MMIs.

## 13. Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Boundary reflections corrupt BPM results | Wrong device metrics | V9 boundary test; always plot the full window during development |
| Poor $n_\text{ref}$ choice | Slow convergence, phase errors | Default to the launched mode's $n_\text{eff}$; V7 test |
| Staircasing at interfaces | Reduced accuracy, broken $h^2$ convergence | Sub-pixel index averaging (G-1); convergence plots |
| Box modes mistaken for guided modes | Wrong mode list | Cutoff filter and edge-field warning (M-3, M-6) |
| Paraxial error at large angles | Y-branch and bend results off | Restrict tests to small angles; document the limitation; wide-angle BPM as stretch |
| Scope creep into vector or FDTD methods | Unfinished core | Stretch goals gated behind milestone 8 |

## 14. Stretch goals

- PML boundaries for CN-BPM.
- Wide-angle (Padé 1,1) BPM.
- 2D cross-section BPM via ADI.
- Semi-vectorial mode solver (quasi-TE/TM), showing birefringence in rib waveguides.
- Complex index: absorption and gain.
- Wavelength sweeps: coupler and MMI spectra.
- Cross-check against an independent solver (e.g. Meep) on one structure.
- Inverse design: optimize MMI length or coupler gap for a target split ratio.
