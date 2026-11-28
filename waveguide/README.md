# Waveguide Lab

A from-scratch photonic waveguide simulator: a **finite-difference mode solver** and a **beam propagation method (BPM)**, validated against analytic theory and used to reproduce the classic integrated-optics devices: the directional coupler, MMI splitter, Y-branch and bend.

The two programs answer different questions. The mode solver asks which light patterns can travel down a guide unchanged. The BPM asks what light actually does once launched. The headline result is that they agree on something non-obvious: how far light travels before it tunnels into a neighbouring guide.

![Directional coupler: BPM intensity map and power transfer, with the coupling length predicted by the mode solver](docs/figures/04_coupler_headline.png)

*The mode solver predicts L<sub>c</sub> = π/(β<sub>even</sub> − β<sub>odd</sub>) = 816.6 µm from a single cross-section. The BPM, which knows nothing about supermodes, measures 816.9 µm from where the light goes. Across gaps of 1.5–5 µm the two agree within 0.25 %.*

The physics is explained from first principles in [`BACKGROUND.md`](BACKGROUND.md); the design and acceptance criteria are in [`SPECIFICATION.md`](SPECIFICATION.md).

---

## Quick start

```bash
cd waveguide
pip install -e ".[dev]"          # numpy, scipy, matplotlib, pillow (+ pytest)
python -m wglab demo             # every example, all figures + animations, the gallery, the validation table
```

That one command writes:

| Folder | What's inside |
|---|---|
| `output/figures/` | 24 publication-style PNG figures |
| `output/animations/` | GIF animations of light propagating through each device |
| `output/gallery/index.html` | an **interactive gallery**: open it in a browser and drag the sliders |
| `output/data/` | every result as `.npz` + `.json` metadata, enough to regenerate any figure |

Other commands:

```bash
python -m wglab demo coupler mmi   # just some demos (slab, fiber, propagation, coupler, mmi, ybranch, bend)
python -m wglab validate           # the V1–V15 validation table
python -m wglab gallery            # rebuild the HTML gallery from saved data
pytest                             # fast tests (~15 s);  pytest -m slow  for the rest
```

### Use it from Python

```python
from wglab import Grid1D, Slab, DirectionalCoupler, solve_modes_1d, propagate, viz

grid = Grid1D.from_spacing(-30, 30, 0.05)                      # µm
guide = Slab(width=4.0, n_core=1.46, n_clad=1.45)
mode = solve_modes_1d(guide, grid, wavelength=1.55)[0]         # fundamental TE mode
coupler = DirectionalCoupler(width=4, gap=3, length=2000, n_core=1.46, n_clad=1.45)
launch = solve_modes_1d(coupler.guide(0), grid, 1.55)[0].field # light in the left guide only
result = propagate(coupler, grid, 1.55, launch, z_end=2000, dz=1.0)
viz.save(viz.plot_propagation(result), "coupler.png")
print(mode.neff, result.power[-1])
```

---

## The interactive gallery

`output/gallery/index.html` is a single self-contained page with no internet access needed. The **slab explorer** solves the exact mode equations live as you change the width, index contrast and wavelength. The **device panels** replay saved simulations: drag the coupler gap, the MMI length or the bend radius and watch the light, the transfer curves and the metrics update.

![Gallery: directional coupler panel](docs/figures/gallery_coupler.png)

---

## What it shows

### Modes: light as a standing wave across the guide
Guided modes are drawn as bound states in an index "well", each at its own effective index, the same picture as a particle in a quantum well. The dashed black lines are the analytic solutions.

| | |
|---|---|
| ![S2 modes](docs/figures/01_s2_modes.png) | ![Modes appear as the slab widens](docs/figures/01_modes_vs_width.gif) |
| ![Dispersion](docs/figures/01_dispersion.png) | ![Convergence](docs/figures/01_convergence.png) |

The convergence plot shows why the index profile is sub-pixel averaged. With the core edges falling at arbitrary positions inside grid cells, smoothing gives clean second-order convergence; a staircased index stalls at first order with erratic errors.

### Fiber modes with the 2D solver
| | |
|---|---|
| ![F2 modes](docs/figures/02_f2_modes.png) | ![b–V curves](docs/figures/02_fiber_bV.png) |

### Beam propagation
A tilted beam in a multimode slab zig-zags, so the ray picture emerges from interfering modes. The second figure shows what the edges of the simulation window do: a hard wall reflects everything, while the transparent boundary condition and the absorbing layer let light leave.

![Zig-zag](docs/figures/03_zigzag.png)
![Boundaries](docs/figures/03_boundaries.png)

### Directional coupler: tunnelling as beats between supermodes
| | |
|---|---|
| ![Transfer animation](docs/figures/04_coupler_transfer.gif) | ![Supermode beating](docs/figures/04_supermode_beating.gif) |
| ![Supermodes](docs/figures/04_supermodes.png) | ![Lc vs gap](docs/figures/04_lc_vs_gap.png) |

### MMI splitter: self-imaging
![MMI self-imaging](docs/figures/05_mmi_selfimaging.png)

| | |
|---|---|
| ![MMI animation](docs/figures/05_mmi_device.gif) | ![MMI device](docs/figures/05_mmi_device.png) |

### Y-branch and bends
| | |
|---|---|
| ![Y-branch](docs/figures/06_ybranch_maps.png) | ![Y-branch loss](docs/figures/06_ybranch_loss.png) |
| ![Bend radiation](docs/figures/07_bend_maps.png) | ![Bend loss](docs/figures/07_bend_loss_vs_radius.png) |

---

## Validation

Every solver is checked against closed-form theory. The table below is produced by `python -m wglab validate`, and the same functions back the pytest suite.

| ID | Test | Measured | Criterion | Result |
|---|---|---|---|---|
| V1 | Slab TE n_eff vs analytic (S1, S2) | max \|Δn_eff\| = 2.6e-07 | < 1e-5 | ✅ |
| V2 | Slab mode field vs analytic | min η = 1.0000000 | > 0.9999 | ✅ |
| V3 | Mode solver convergence order (3 modes) | slopes 2.00, 2.14, 2.08 | in [1.8, 2.2] | ✅ |
| V4 | Fiber LP01/LP11 n_eff vs analytic (F1, F2) | max \|Δn_eff\| = 4.8e-07 | < 1e-4 | ✅ |
| V5 | LP11 degeneracy (F2) | \|Δn_eff\| = 0.0e+00 | < 1e-6 | ✅ |
| V6 | Mode stationarity, 5 mm (CN, SSF) | η = 1.000000000 / 0.999996 | > 0.999 | ✅ |
| V7 | BPM phase rate (CN) | rel. error = 1.2e-07 | < 1e-6 | ✅ |
| V8 | Power conservation (CN, Dirichlet) | max drift = 8.2e-13 | < 1e-10 | ✅ |
| V9 | Boundary absorption (tilted beam) | TBC 4.7e-05, absorber 5.2e-04 | < 1e-4 (TBC), < 1e-3 (abs.) | ✅ |
| V10 | CN vs SSF agreement (C1, g = 3 µm) | η = 0.999954 | > 0.999 | ✅ |
| V11 | BPM Δz convergence order | CN 2.00, SSF 1.95 | ≈ 2 (in [1.8, 2.2]) | ✅ |
| V12 | Coupler L_c: BPM vs mode solver (C1) | max \|ΔL_c\|/L_c = 0.099 % | < 1 % | ✅ |
| V13 | ln L_c vs gap is linear | R² = 1.00000 | > 0.99 | ✅ |
| V14 | MMI 1×2 self-imaging (M1) | imbalance 0.000 dB, loss 0.21 dB, L_opt −0.4 % vs MPA (+6.2 % vs 3L_π/8) | imb < 0.1 dB, loss < 0.5 dB, L_opt ±2 %* | ✅ |
| V15 | Bend loss vs radius (R1) | monotonic, ln-linear R² = 0.9999 | monotonic, R² > 0.98 | ✅ |

**Performance** (`python examples/benchmark.py`, one process; all within the spec §9 targets): 1D mode solve (N = 2000) 0.007 s · 2D mode solve (200 × 200) 0.74 s · CN-BPM (N = 2000, 10⁴ steps) 1.3 s · SSF-BPM (N = 2048, 10⁴ steps) 0.6 s · fast test suite ≈ 15 s.

### Where the validation needed judgement

Some criteria in the specification were targets to confirm in the first convergence study. These are the places where the study changed how a test is set up:

- **V14 (MMI length).** At this low index contrast (Δn = 0.01) the 20 µm MMI holds only five modes. Their β spacing departs from the ideal ν(ν+2) law that the 3L<sub>π</sub>/8 formula relies on (see `05_mmi_modes.png`), so the best length is 6 % longer than 3L<sub>π</sub>/8. An independent exact modal-propagation analysis (MPA), using the mode solver's β values and no BPM, puts the optimum within 0.4 % of the BPM's. The 2 % criterion is therefore applied against the MPA prediction, and the 3L<sub>π</sub>/8 gap is reported as a finding. Imbalance and excess loss at the 3L<sub>π</sub>/8 length both pass as specified.
- **V3 (grid convergence)** uses a slab whose width (≈12.07 µm) is incommensurate with the grid. The S2 width of 12 µm is an exact multiple of every grid spacing tried, which would hide staircasing errors by luck.
- **V11 (Δz convergence)** measures the error in the guided supermode amplitudes over Δz = 2 → 0.25 µm. The ~10⁻³ of power that radiates from a non-modal launch contains components too stiff for any practical Δz, and they would otherwise mask the asymptotic order. SSF needs Δz ≲ 0.5 µm at sharp index steps to be in its asymptotic regime.
- **V15 (bends).** With Δn = 0.01, bend loss is measurable in a few-mm simulation for R ≈ 2–5 mm. Below that the light is gone within a millimetre; above it the loss drops below 10⁻⁴ dB/mm. The test uses R = 2–4.5 mm rather than the full 1–20 mm range.
- **Y-branch.** Loss is measured while the arms are still diverging, by overlap with tilted arm modes. Ending the arms with an abrupt turn to parallel adds a second scatterer, and its interference with the split point makes the loss depend on where the turn is placed.
- **A-2 (published values).** The slab check uses the closed-form point b = ½ at V = π/(2√2) on the universal b–V curve. The fiber check uses the Rudolph–Neumann LP<sub>01</sub> approximation, which is accurate to 0.2 % for 1.5 < V < 2.5.

---

## What this model can't do

| Simplification | Breaks down for |
|---|---|
| Scalar field (no polarization) | High index contrast, e.g. silicon photonics. The results here are **not** valid there. |
| Paraxial (light nearly parallel to z) | Sharp bends, wide-angle branches (Y-branch losses above ~3° become unreliable) |
| One-way propagation | Reflections: mirrors, abrupt ends, gratings |
| Real index (lossless) | Absorption and gain (the API already accepts complex n) |
| One wavelength at a time | Short pulses |
| Conformal bend model | Very tight bends where n(x)(1 + x/R) is far from linear over the mode |

---

## Layout

```
waveguide/
├── src/wglab/
│   ├── grid.py, geometry.py     grids; index profiles (slab, coupler, MMI, Y-branch, bend, fiber) with sub-pixel smoothing
│   ├── analytic.py              exact slab/fiber dispersion, L_c, MMI L_π
│   ├── modesolver.py            sparse FD eigenmodes (1D and 2D), shift-invert
│   ├── bpm.py                   Crank–Nicolson + split-step Fourier, Hadley TBC, absorber
│   ├── analysis.py              overlaps, transfer curves, L_c fitting, dB metrics
│   ├── studies.py               device studies shared by examples, tests and gallery
│   ├── validation.py            V1–V15
│   ├── viz.py, animate.py       figures (always return a Figure) and GIF/MP4 animations
│   ├── gallery.py               the interactive HTML page
│   └── io.py                    .npz + JSON sidecar
├── examples/01…07_*.py          one readable script per topic (each runs standalone)
├── notebooks/walkthrough.ipynb  guided tour, slab modes → directional coupler
├── tests/                       pytest; slow tests marked @pytest.mark.slow
└── docs/figures/                images used in this README
```

Units are micrometres throughout, with λ₀ = 1.55 µm, time convention e<sup>−iωt</sup> and forward propagation e<sup>+iβz</sup>.
