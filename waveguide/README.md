# Waveguide Lab

**A simulator, written from scratch, for how light is trapped and steered inside the tiny glass "wires" on optical chips, and a set of interactive visuals for exploring it.**

Optical fibres and photonic chips move light around in *waveguides*: strips of glass with a slightly higher refractive index than their surroundings. This project builds the two standard tools for simulating them, checks both against exact pen-and-paper results, and uses them to explain the classic devices: couplers, splitters, Y-branches and bends.

![Light tunnelling between two waveguides: a top view of the intensity, and the power in each guide](docs/figures/04_coupler_headline.png)

*Light starts in the lower guide and leaks into its neighbour a few micrometres away, then comes back, like energy sloshing between two coupled pendulums. One calculation predicts the crossing distance (816.6 µm) from the guide's cross-section alone; a completely different one simulates the light and measures 816.9 µm. That agreement is the project's headline result.*

You only need first-year physics: waves, interference, Snell's law and some calculus. Everything else is explained along the way. [`BACKGROUND.md`](BACKGROUND.md) tells the physics story in full, and [`SPECIFICATION.md`](SPECIFICATION.md) is the design document.

For a fuller treatment, written for readers with a physics degree, read the **14-page report** [`docs/report/report.pdf`](docs/report/report.pdf) (LaTeX source alongside). It derives the slab and fibre modes, the numerical methods, supermode tunnelling, self-imaging and bend radiation, and discusses every validation result.

---

## Try it

```bash
cd waveguide
pip install -e ".[dev]"
python -m wglab open      # build the interactive page and open it in your browser
python -m wglab demo      # run everything: ~4 minutes, all figures, animations and checks
```

### The interactive page

`python -m wglab open` opens a page where **the simulations run live in your browser**: drag a slider and the wave equation is solved again on the spot. It walks through the physics in eight steps. Each step says what you're looking at, suggests things to try, and has an optional box with the maths:

1. **Trapping light**: rays bouncing inside a guide, and when they escape (total internal reflection).
2. **Modes**: the special light patterns that travel without changing shape, and how many fit.
3. **Following a beam**: watch a beam spread, zig-zag, or hold its shape.
4. **Tunnelling between guides**: the coupler, with the "beats" picture that explains it.
5. **Splitting light in two**: self-imaging in a wide guide.
6. **The Y-branch**: why sharp forks lose light.
7. **Bends**: why curved guides leak, and how fast the leak grows.
8. **Optical fibres**: 2D mode patterns.

A copy that works without installing anything is in [`docs/interactive.html`](docs/interactive.html). Download it and open it in any browser.

![The coupler panel of the interactive page](docs/figures/gallery_coupler.png)

### What `python -m wglab demo` makes

| Folder | Contents |
|---|---|
| `output/figures/` | 24 figures, like the ones below |
| `output/animations/` | 9 GIF animations of light moving through each device |
| `output/gallery/index.html` | the interactive page, also linking all figures and animations |
| `output/data/` | every result saved as numbers, with notes on exactly how it was made |

Other commands: `python -m wglab demo coupler` runs one topic (choose from slab, fiber, propagation, coupler, mmi, ybranch, bend), `python -m wglab validate` runs the accuracy checks, and `pytest` runs the test suite.

### Using it from Python

```python
from wglab import Grid1D, Slab, DirectionalCoupler, solve_modes_1d, propagate, viz

grid = Grid1D.from_spacing(-30, 30, 0.05)                       # sample points across the guide, in µm
guide = Slab(width=4.0, n_core=1.46, n_clad=1.45)               # a 4 µm wide strip of glass
mode = solve_modes_1d(guide, grid, wavelength=1.55)[0]          # its trapped light pattern
coupler = DirectionalCoupler(width=4, gap=3, length=2000, n_core=1.46, n_clad=1.45)
launch = solve_modes_1d(coupler.guide(0), grid, 1.55)[0].field  # light in the left guide only
result = propagate(coupler, grid, 1.55, launch, z_end=2000, dz=1.0)  # follow it for 2 mm
viz.save(viz.plot_propagation(result), "coupler.png")
```

---

## The ideas in five minutes

**Why light stays in.** Light travels at c/n in a material of refractive index n. At a boundary from high to low index, a ray hitting at a shallow enough angle is reflected completely (*total internal reflection*). A waveguide is a high-index **core** inside a lower-index **cladding**, so light bounces along the core. Here the core is 1.46 and the cladding 1.45, typical of glass chips.

**Modes.** Light is a wave, so the bouncing waves interfere with themselves, and only certain patterns survive, just as a guitar string only vibrates at its harmonics. These patterns are the **modes**. Across the guide a mode is a standing wave; along the guide it travels without changing shape. Each mode moves at its own speed, written as an **effective index** n<sub>eff</sub> (the mode travels at c/n<sub>eff</sub>), which always lies between the cladding and core indices. A mode doesn't stop sharply at the core edge: it fades out exponentially into the cladding (the **evanescent tail**).

![Modes of a 12 µm guide, drawn at the height of their effective index](docs/figures/01_s2_modes.png)

**Tool 1: the mode solver.** Writing the wave equation on a grid of points turns "find the patterns that keep their shape" into "find the eigenvectors of a big matrix", which a computer does in milliseconds.

**Tool 2: the beam propagator (BPM).** For structures that change along their length (forks, bends, tapers), we follow the light step by step. Since its shape changes slowly compared with its wavelength, we only track the slowly varying *envelope*, a bit like following the envelope of an AM radio signal instead of every carrier wiggle.

**Tunnelling between guides.** Two guides close together share two patterns: an even one (both halves the same sign) and an odd one (opposite signs). They travel at slightly different speeds, so light that starts in one guide drifts into the other and back. These are **beats**, as with two tuning forks. The crossing distance is the **coupling length** L<sub>c</sub> = π/(β<sub>even</sub> − β<sub>odd</sub>), where β = 2π n<sub>eff</sub>/λ is how fast each pattern's phase advances.

| | |
|---|---|
| ![Light crossing between guides](docs/figures/04_coupler_transfer.gif) | ![Even and odd patterns beating](docs/figures/04_supermode_beating.gif) |

---

## Gallery

| | |
|---|---|
| ![New modes appear as the guide widens](docs/figures/01_modes_vs_width.gif) **Modes appear one by one** as the guide gets wider, like extra harmonics on a longer string. | ![Effective index vs width](docs/figures/01_dispersion.png) **Computer vs exact answer.** Dots from the mode solver sit on the exact curves. |
| ![Zig-zag beam](docs/figures/03_zigzag.png) **A tilted beam zig-zags** in a wide guide: the ray picture, emerging from interfering waves. | ![Boundaries](docs/figures/03_boundaries.png) **The edges of the simulation.** A hard wall reflects light back in; a "transparent" edge lets it leave as if the world continued. |
| ![Coupling length vs gap](docs/figures/04_lc_vs_gap.png) **Each extra µm of gap roughly doubles L<sub>c</sub>**, because the evanescent tails fall off exponentially. | ![MMI self-imaging](docs/figures/05_mmi_selfimaging.png) **Self-imaging.** In a wide guide the input pattern breaks up and re-forms; at the right length it appears as two copies, a 50/50 splitter. |
| ![Y-branch](docs/figures/06_ybranch_maps.png) **Y-branch.** Sharper forks lose more light. | ![Bend radiation](docs/figures/07_bend_maps.png) **Bends leak.** Light on the outside of the curve can't keep up and is flung off (log brightness scale). |
| ![Bend loss](docs/figures/07_bend_loss_vs_radius.png) **Bend loss grows exponentially** as the radius shrinks. | ![Fibre modes](docs/figures/02_f2_modes.png) **Fibre modes**: the 2D patterns of a round fibre core. |

---

## How we know it's right

Every part is checked against exact results. `python -m wglab validate` prints this table, and the same checks run in the test suite.

| ID | What it checks, in plain words | Result | Target | |
|---|---|---|---|---|
| V1 | Solver's effective indices vs the exact formula | off by ≤ 2.6×10⁻⁷ | < 10⁻⁵ | ✅ |
| V2 | Solver's mode shapes vs the exact shapes | 100.0000 % match | > 99.99 % | ✅ |
| V3 | Halving the grid spacing cuts the error 4× (2nd-order accuracy) | slopes 2.00, 2.14, 2.08 | 1.8–2.2 | ✅ |
| V4 | 2D fibre solver vs the exact (Bessel-function) answer | off by ≤ 4.8×10⁻⁷ | < 10⁻⁴ | ✅ |
| V5 | Two fibre patterns that symmetry says are twins really are | difference 0 | < 10⁻⁶ | ✅ |
| V6 | A launched mode keeps its shape over 5 mm | 100.0000 % / 99.9996 % | > 99.9 % | ✅ |
| V7 | The simulated phase advances at the theoretical rate | off by 1.2×10⁻⁷ | < 10⁻⁶ | ✅ |
| V8 | No light is created or destroyed with closed walls | drift 8×10⁻¹³ | < 10⁻¹⁰ | ✅ |
| V9 | Light hitting the window edge leaves instead of bouncing back | 4.7×10⁻⁵ / 5.2×10⁻⁴ left | < 10⁻⁴ / 10⁻³ | ✅ |
| V10 | The two propagation methods (CN, SSF) agree | 99.995 % match | > 99.9 % | ✅ |
| V11 | Halving the step size cuts the error 4× | slopes 2.00, 1.95 | 1.8–2.2 | ✅ |
| V12 | **Coupling length: prediction vs simulation** | within 0.10 % | < 1 % | ✅ |
| V13 | Coupling length grows exponentially with the gap | R² = 1.00000 | > 0.99 | ✅ |
| V14 | MMI splits 50/50 with little loss, at the length a mode-by-mode calculation predicts | 0.000 dB imbalance, 0.21 dB loss, length within 0.4 % | < 0.1 dB, < 0.5 dB, ±2 % | ✅ |
| V15 | Bend loss falls exponentially with radius | R² = 0.9999 | > 0.98 | ✅ |

The in-browser engine is checked against the Python one too (`tests/test_web_engine.py`): same effective indices, same coupling length, same edge behaviour.

**Speed.** On one laptop core, all well inside the targets: a mode solve takes 7 ms, a 2D fibre solve 0.7 s, and 10,000 propagation steps take 1.3 s (CN) or 0.6 s (SSF).

### Honest notes

- **The textbook MMI formula is about 6 % off here.** The formula 3L<sub>π</sub>/8 assumes the wide guide holds many modes. With an index difference of only 0.01 it holds five, so the best length is 6 % longer. An exact calculation that adds up the five modes one by one agrees with the simulation to 0.4 %, so the simulation is right and the shortcut formula is approximate. The length check (V14) therefore compares against that exact calculation.
- **Bend loss is only measurable for radii of about 2–5 mm.** Tighter bends lose all their light within a millimetre; gentler ones lose too little to measure in a short simulation. The spec suggested 1–20 mm.
- **Two checks needed careful setups.** V3 uses a guide whose width doesn't line up with the grid. The standard 12 µm width happens to fit the grid exactly and would hide errors. V11 measures the error in the trapped light only, because a sliver of light that escapes contains wiggles too fine for any practical step size.
- **Y-branch loss** is measured while the arms are still separating. Ending them with a sharp turn would add a second source of loss that muddies the trend.
- **Reference values.** The slab check uses an exactly solvable point (normalised index b = ½ at V = π/(2√2)); the fibre check uses a published approximation accurate to 0.2 %.

---

## What this model can't do

| It assumes… | So it isn't reliable for… |
|---|---|
| light is a single wave number, ignoring polarisation | high-contrast chips such as silicon photonics |
| light travels nearly parallel to the guide | very sharp bends or wide-angle forks (above ~3°) |
| light only goes forwards | mirrors, abrupt ends, anything that reflects |
| the glass is perfectly clear | absorbing or amplifying materials (the code is ready to accept them) |
| one colour at a time | short pulses, which contain many colours |

---

## Glossary

| Term | Meaning |
|---|---|
| refractive index n | how much a material slows light: speed = c/n |
| core / cladding | the higher-index centre of a guide / the lower-index surroundings |
| mode | a light pattern that travels down a guide without changing shape |
| effective index n<sub>eff</sub> | the index a mode "feels"; it travels at c/n<sub>eff</sub> |
| propagation constant β | phase gained per µm along the guide, β = 2π n<sub>eff</sub>/λ₀ |
| evanescent tail | the part of a mode that fades exponentially into the cladding |
| V-number | one number combining width, index contrast and wavelength; it sets how many modes fit (one mode if V < π/2) |
| supermode | a mode of two coupled guides together (even or odd) |
| coupling length L<sub>c</sub> | the distance for light to cross fully from one guide to its neighbour |
| BPM | beam propagation method: following the light step by step along z |
| paraxial | "nearly parallel to the axis", the approximation BPM relies on |
| CN / SSF | the two stepping methods used: Crank–Nicolson (grid-based) and split-step Fourier (frequency-based) |
| dB (decibel) | loss in dB = −10 log₁₀(P<sub>out</sub>/P<sub>in</sub>); 3 dB = half the power, 0.1 dB ≈ 2 % |
| MMI | multimode interference coupler: a wide section that splits light by self-imaging |

---

## Project layout

```
waveguide/
├── src/wglab/          the Python package
│   ├── geometry.py       the structures (guides, couplers, splitters, bends, fibres)
│   ├── analytic.py       exact pen-and-paper answers used as checks
│   ├── modesolver.py     tool 1: finds the modes
│   ├── bpm.py            tool 2: follows a beam step by step
│   ├── validation.py     the checks in the table above
│   ├── viz.py, animate.py  figures and animations
│   └── web/              the interactive page (engine.js is the in-browser solver)
├── examples/           one short, readable script per topic
├── notebooks/          a guided walkthrough, from a single guide to the coupler
├── tests/              automated tests
└── docs/               images for this page and the stand-alone interactive page
```

Lengths are in micrometres (1 µm = 0.001 mm). The light is λ₀ = 1.55 µm infrared, the colour used for fibre-optic internet.
