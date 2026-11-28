"""03 — Following a beam step by step (BACKGROUND.md §7).

The beam propagation method (BPM) follows the slowly changing envelope of the light
along the guide, one small step at a time. This script:

* launches a guide's mode and checks that it keeps its shape over 5 mm, which is
  the defining property of a mode
* launches a tilted beam into a wide guide: it zig-zags like the ray picture, but
  smoothly, because it is several modes interfering
* aims a beam at the edge of the simulation window to compare a reflecting wall, a
  "transparent" edge that lets light leave, and a soft absorbing layer
* checks that halving the step size cuts the error by 4 (second-order accuracy)
* animates the wave crests of a mode, and the zig-zag beam
"""

import matplotlib.pyplot as plt
import numpy as np

from wglab import Grid1D, analysis, io, output_dirs, propagate, solve_modes_1d, viz
from wglab.animate import animate_carrier_wave, animate_propagation
from wglab.bpm import gaussian_beam
from wglab.reference import S1, S2, WAVELENGTH as LAM
from wglab.validation import boundary_reflection, dz_convergence


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)

    # 1. a mode is stationary
    grid = Grid1D.from_spacing(-25, 25, 0.05)
    mode = solve_modes_1d(S1, grid, LAM)[0]
    res = propagate(S1, grid, LAM, mode.field, 5000.0, 1.0, sample_every=25)
    eta = analysis.overlap(res.final, mode)
    with viz.style():
        fig, (a1, a2) = plt.subplots(1, 2, figsize=(11, 3.6), gridspec_kw={"width_ratios": [2.4, 1]})
        viz.plot_propagation(res, ax=a1, z_unit="mm", xlim=(-10, 10), colorbar=False,
                             title="S1 fundamental mode over 5 mm: the shape never changes")
        a2.plot(grid.x, np.abs(mode.field) ** 2, color="k", lw=2.5, label="launched, z = 0")
        a2.plot(grid.x, np.abs(res.final) ** 2, color="#ff7f0e", lw=1.5, ls="--", label="after 5 mm")
        a2.set_xlim(-8, 8)
        a2.set_xlabel("x (µm)")
        a2.set_ylabel("|A|²")
        a2.set_title(f"overlap η = {eta:.10f}")
        a2.legend(fontsize=8)
        fig.tight_layout()
    viz.save(fig, figs / "03_mode_stationary.png")
    animate_carrier_wave(mode, anims / "03_carrier_wave.gif")

    # 2. zig-zag of an off-axis, tilted beam in the multimode slab S2
    grid2 = Grid1D.from_spacing(-30, 30, 0.05)
    A0 = gaussian_beam(grid2.x, x0=-3.0, w0=3.5, angle_deg=2.5, n=1.46)
    zz = propagate(S2, grid2, LAM, A0, 3000.0, 0.5, sample_every=6)
    fig = viz.plot_propagation(zz, z_unit="mm", xlim=(-12, 12), saturate=99.8,
                               title="Tilted beam in a 12 µm multimode slab: rays bounce, modes interfere")
    viz.save(fig, figs / "03_zigzag.png")
    io.save_propagation(data / "03_zigzag", zz)
    animate_propagation(zz, anims / "03_zigzag.gif", title="Off-axis beam bouncing in a multimode slab",
                        xlim=(-12, 12), z_unit="mm")

    # 3. boundaries: a beam aimed at the window edge
    with viz.style():
        fig, axs = plt.subplots(1, 3, figsize=(13, 3.6), sharey=True)
        for ax, (method, bc, label) in zip(axs, [("cn", "dirichlet", "hard wall (Dirichlet)"),
                                                 ("cn", "tbc", "transparent edge (Hadley TBC)"),
                                                 ("ssf", "absorber", "soft absorbing layer")]):
            refl, r = boundary_reflection(method, bc)
            viz.plot_propagation(r, ax=ax, log=True, vmin_db=-50, colorbar=False, outline=False)
            ax.set_title(f"{label}\npower left in window: {refl:.1e}", fontsize=10)
            if ax is not axs[0]:
                ax.set_ylabel("")
        fig.suptitle("A beam hitting the edge of the simulation window (log brightness)", fontweight="bold")
        fig.tight_layout()
    viz.save(fig, figs / "03_boundaries.png")

    # 4. Δz convergence
    dzs, ec = dz_convergence("cn")
    _, es = dz_convergence("ssf")
    fig = viz.plot_convergence(dzs, {"Crank–Nicolson": ec, "split-step Fourier": es}, xlabel="step Δz (µm)",
                               ylabel="error in the trapped light",
                               title="Halving the step size cuts the error 4×")
    viz.save(fig, figs / "03_dz_convergence.png")
    print(f"03: mode overlap after 5 mm = {eta:.12f}; done")


if __name__ == "__main__":
    main()
