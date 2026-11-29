# Explainer video (milestone M7): capture plan

The video itself is out of scope for this implementation. This plan lists what to capture from the simulator. Every shot can be reproduced from a share link or from the Python API (for Manim-style renders).

| # | Topic | How to capture |
|---|---|---|
| 1 | Bands and carriers at an unbiased junction | Diode preset, Bands view, particles on, V_A = 0; slowly hover the depletion region |
| 2 | Drift and diffusion cancel | Profiles panel → "drift / diffusion" at V_A = 0 (both ~10⁴ A/cm², net 0) |
| 3 | Forward vs reverse bias | Press play on the diode, from −2 V to +0.8 V; split screen with the I–V curve and its moving marker |
| 4 | Ideality 2 → 1 | "Leaky diode" preset, I–V in log; the readout shows the local n |
| 5 | MOS regimes and the C–V curve | MOS preset, play the gate sweep; the C–V marker tracks the band bending |
| 6 | The channel forms | MOSFET preset, Electrons field, play V_GS; the cutline band diagram shows MOS band bending |
| 7 | Saturation and pinch-off | "MOSFET output curves" preset, V_GS = 2 V curve, scrub V_DS; Source → drain cutline |
| 8 | Short-channel DIBL | "Short-channel MOSFET" preset; compare transfer curves at V_DS = 0.1 V and 1 V |
| 9 | Under the hood | Mesh toggle, the convergence badge's Newton history, the validation report figures |

Python renders: `semisim.simulate(...)` returns NumPy arrays (`res.grid(point, "n")`) for custom frames; `validation/report/figures` already contains publication-style plots.
