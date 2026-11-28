"""02 — Modes of a round optical fibre, from the 2D solver (BACKGROUND.md §6).

A fibre's core is a circle, so its modes are 2D patterns: one round blob (LP01),
two-lobed patterns (LP11), four-lobed ones (LP21) and so on. This script:

* solves for the modes of a single-mode fibre (like standard telecom fibre) and a
  fibre wide enough to carry a few modes
* shows that the two LP11 patterns are twins (same speed, rotated by 90°)
* compares the solver with the exact Bessel-function answer on the universal
  "b–V" chart that fibre engineers use
"""

import warnings

import numpy as np

from wglab import Grid2D, StepFiber, analytic, io, output_dirs, solve_modes_2d, viz
from wglab.modesolver import align_degenerate_pair, label_lp_modes
from wglab.reference import F1, F2, WAVELENGTH as LAM


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)
    warnings.simplefilter("ignore", RuntimeWarning)

    for name, fiber, half, n, k in (("F1", F1, 16.0, 200, 1), ("F2", F2, 22.0, 240, 6)):
        grid = Grid2D.from_extent(-half, half, n)
        modes = label_lp_modes(solve_modes_2d(fiber, grid, LAM, num_modes=k + 2))[:k]
        fields = [np.real(m.field) for m in modes]
        # rotate degenerate pairs into their cos/sin forms for a tidy picture
        for i in range(len(modes) - 1):
            if modes[i].label.endswith("a") and modes[i + 1].label.endswith("b"):
                fields[i], fields[i + 1] = align_degenerate_pair(modes[i], modes[i + 1])
        V = analytic.v_number_fiber(fiber.radius, fiber.n_core, fiber.n_clad, LAM)
        fig = viz.plot_modes_2d(modes, fields, radius=fiber.radius, extent_um=min(half, 2.2 * fiber.radius),
                                title=f"{name}: core radius {fiber.radius:g} µm, V = {V:.2f}")
        viz.save(fig, figs / f"02_{name.lower()}_modes.png")
        io.save(data / f"02_{name.lower()}_modes",
                {"fields": np.array(fields, dtype=np.float32), "neff": np.array([np.real(m.neff) for m in modes]),
                 "x": grid.x, "y": grid.y},
                {"labels": [m.label for m in modes], "radius": fiber.radius, "V": V, "profile": fiber.params()})
        for m in modes:
            l = int(m.label[2])
            exact = analytic.fiber_lp_neff(fiber.radius, fiber.n_core, fiber.n_clad, LAM, l)
            err = min(abs(np.real(m.neff) - e) for e in exact) if exact else float("nan")
            print(f"{name} {m.label:6s} n_eff = {np.real(m.neff):.7f}   |Δ| vs Bessel = {err:.1e}")

    # universal b–V curves
    Vs = np.linspace(0.6, 6.0, 300)
    curves = {}
    for l in range(3):
        for mm in range(1, 3):
            pts = [(V, b[mm - 1]) for V in Vs if len(b := analytic.fiber_lp_b(V, l)) >= mm]
            if pts:
                curves[f"LP{l}{mm}"] = np.array(pts)
    num_pts = {k: [] for k in curves}
    for a in (2.0, 3.0, 4.1, 5.5, 7.0, 8.5):
        fib = StepFiber.from_na(a, 1.444, 0.14)
        V = analytic.v_number_fiber(a, fib.n_core, fib.n_clad, LAM)
        half = max(2.6 * a, 14.0)
        g = Grid2D.from_extent(-half, half, 180)
        ms = label_lp_modes(solve_modes_2d(fib, g, LAM, num_modes=8))
        for m in ms:
            key = m.label.rstrip("ab")
            if key in num_pts and not m.label.endswith("b"):
                b = (np.real(m.neff) ** 2 - fib.n_clad ** 2) / (fib.n_core ** 2 - fib.n_clad ** 2)
                num_pts[key].append((V, b))
    with viz.style():
        import matplotlib.pyplot as plt
        fig, ax = plt.subplots(figsize=(7, 4.5))
        for i, (k, c) in enumerate(curves.items()):
            col = viz.MODE_COLORS[i % 8]
            ax.plot(c[:, 0], c[:, 1], color=col, lw=1.8)
            ax.text(c[-1, 0], c[-1, 1], f" {k}", color=col, fontsize=9, va="center", fontweight="bold")
            if num_pts[k]:
                p = np.array(num_pts[k])
                ax.plot(p[:, 0], p[:, 1], "o", color=col, mfc="white", mew=1.5, ms=6)
        ax.axvline(2.405, color="0.5", ls="--", lw=0.8)
        ax.text(2.405, 0.95, " single-mode limit V = 2.405", fontsize=8, color="0.3")
        ax.plot([], [], "k-", label="exact (Bessel functions)")
        ax.plot([], [], "ko", mfc="white", label="2D FD mode solver")
        ax.set_xlim(0.5, 6.6)
        ax.set_ylim(0, 1)
        ax.set_xlabel("V number")
        ax.set_ylabel("normalised propagation constant b")
        ax.set_title("Step-index fiber: universal b–V curves")
        ax.legend(fontsize=8, loc="lower right")
        fig.tight_layout()
    viz.save(fig, figs / "02_fiber_bV.png")
    print("02: done")


if __name__ == "__main__":
    main()
