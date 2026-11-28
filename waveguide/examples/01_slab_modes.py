"""01 — Modes: the light patterns a flat waveguide can carry (BACKGROUND.md §3–6).

A slab waveguide is a flat strip of higher-index glass (the core) inside lower-index
glass (the cladding). Only certain light patterns, the modes, travel along it without
changing shape. This script:

* draws the modes of a 4 µm guide (one mode) and a 12 µm guide (three modes), each
  at the height of its effective index, like energy levels in a quantum well
* plots effective index vs core width: dots from our grid-based solver sit on the
  exact pen-and-paper curves
* shows the error shrinking 4× each time the grid spacing halves, provided the
  core edges are blurred correctly over a grid cell ("sub-pixel smoothing")
* animates new modes appearing one by one as the core widens
"""

import warnings

import numpy as np

from wglab import Grid1D, Slab, analytic, io, output_dirs, solve_modes_1d, viz
from wglab.animate import animate_modes_vs_width
from wglab.reference import N_CLAD, N_CORE, S1, S2, WAVELENGTH as LAM
from wglab.validation import mode_convergence


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)

    # 1. guided modes of S1 and S2, with the analytic fields dashed on top
    for name, slab in (("S1", S1), ("S2", S2)):
        grid = Grid1D.from_spacing(-slab.width / 2 - 25, slab.width / 2 + 25, 0.05)
        modes = solve_modes_1d(slab, grid, LAM, num_modes=6)
        exact = {i: analytic.slab_te_field(i, slab.width, N_CORE, N_CLAD, LAM, grid.x) for i in range(len(modes))}
        V = analytic.v_number_slab(slab.width, N_CORE, N_CLAD, LAM)
        fig = viz.plot_modes_1d(slab, modes, grid, analytic=exact,
                                title=f"{name}: d = {slab.width:g} µm slab, V = {V:.2f} → {len(modes)} guided mode(s)")
        fig.axes[0].set_xlim(-slab.width - 6, slab.width + 6)
        viz.save(fig, figs / f"01_{name.lower()}_modes.png")
        io.save_modes(data / f"01_{name.lower()}_modes", modes, {"profile": slab.params()})
        for m in modes:
            print(f"{name} {m.label}: n_eff = {m.neff:.8f}")

    # 2. dispersion: n_eff vs width
    w_exact = np.linspace(0.5, 20, 300)
    exact = [analytic.slab_te_neff(w, N_CORE, N_CLAD, LAM) for w in w_exact]
    w_num = np.arange(1.0, 20.5, 1.5)
    num = []
    for w in w_num:
        grid = Grid1D.from_spacing(-w / 2 - 40, w / 2 + 40, 0.05)
        with warnings.catch_warnings():  # modes right at cutoff have long tails
            warnings.simplefilter("ignore", RuntimeWarning)
            num.append([m.neff for m in solve_modes_1d(Slab(w, N_CORE, N_CLAD), grid, LAM, num_modes=8)])
    fig = viz.plot_dispersion(w_num, num, w_exact, exact, n_core=N_CORE, n_clad=N_CLAD,
                              title="Effective index vs core width (points: FD solver, lines: exact)")
    viz.save(fig, figs / "01_dispersion.png")

    # 3. convergence: smoothing vs staircasing on a slab whose edges fall inside cells
    hs, e_s = mode_convergence(smoothing=True)
    _, e_n = mode_convergence(smoothing=False)
    fig = viz.plot_convergence(hs, {"TE0, sub-pixel smoothing": e_s[:, 0], "TE2, sub-pixel smoothing": e_s[:, 2],
                                    "TE0, staircased index": e_n[:, 0]},
                               title="Grid convergence of n_eff (d = 12.07 µm, edges off-grid)")
    viz.save(fig, figs / "01_convergence.png")

    # 4. animation
    animate_modes_vs_width(anims / "01_modes_vs_width.gif")
    print("01: done")


if __name__ == "__main__":
    main()
