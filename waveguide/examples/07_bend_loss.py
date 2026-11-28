"""07 — Why bent guides leak (BACKGROUND.md §10).

On a bend, light on the outside of the curve has further to go and must travel
faster to keep up. Far enough out it would have to beat the speed of light in the
cladding, so it breaks away and radiates. A neat trick turns a bend of radius R
into a *straight* guide whose index rises towards the outside, n(x)(1 + x/R), so
the same tools work unchanged. The loss grows exponentially as R shrinks.
"""

import warnings

import matplotlib.pyplot as plt
import numpy as np

from wglab import Grid1D, analysis, io, output_dirs, solve_modes_1d, viz
from wglab.animate import animate_propagation
from wglab.geometry import BendEquivalent
from wglab.reference import N_CLAD, R1_RADII, S1, WAVELENGTH as LAM
from wglab.studies import bend_study


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)
    warnings.simplefilter("ignore", RuntimeWarning)
    g = Grid1D.from_spacing(-30, 60, 0.05)
    neff = solve_modes_1d(S1, g, LAM)[0].neff

    # 1. the conformal-mapping picture
    with viz.style():
        fig, ax = plt.subplots(figsize=(8, 4))
        for i, R in enumerate((2000.0, 3000.0, 5000.0)):
            n = BendEquivalent(S1, R).n(g, smoothing=False)
            ax.plot(g.x, n, color=viz.MODE_COLORS[i], lw=1.8, label=f"R = {R / 1000:g} mm")
            xc = R * (neff / N_CLAD - 1)
            ax.plot([xc], [neff], "o", color=viz.MODE_COLORS[i])
            ax.annotate("caustic", (xc, neff), textcoords="offset points", xytext=(4, -14), fontsize=8,
                        color=viz.MODE_COLORS[i])
        ax.plot(g.x, S1.n(g, smoothing=False), color="0.5", lw=1, ls=":", label="straight guide")
        ax.axhline(neff, color="k", lw=1, ls="--", label=f"mode n_eff = {neff:.5f}")
        ax.set_xlabel("x (µm), outside of the bend → +x")
        ax.set_ylabel("equivalent index n(x)(1 + x/R)")
        ax.set_title("A bend is a tilted index profile: beyond the caustic, light radiates")
        ax.legend(fontsize=8, loc="upper left")
        fig.tight_layout()
    viz.save(fig, figs / "07_bend_equivalent_index.png")

    # 2. radiation maps (log scale)
    with viz.style():
        fig, axs = plt.subplots(3, 1, figsize=(9, 8), sharex=True)
        maps = {}
        for ax, R in zip(axs, (2000.0, 3000.0, 4500.0)):
            s = bend_study(R)
            maps[R] = s
            viz.plot_propagation(s["result"], ax=ax, log=True, vmin_db=-50, colorbar=False, z_unit="mm")
            ax.set_title(f"R = {R / 1000:g} mm: {s['loss_db_per_mm']:.3g} dB/mm", fontsize=10)
            if ax is not axs[-1]:
                ax.set_xlabel("")
        fig.suptitle("Bend loss: radiation leaving the outside of the bend (log intensity)", fontweight="bold")
        fig.tight_layout()
    viz.save(fig, figs / "07_bend_maps.png")
    animate_propagation(maps[2000.0]["result"], anims / "07_bend_radiation.gif", log=True, z_unit="mm",
                        title="Light radiating out of a 2 mm bend (log intensity)")

    # 3. loss vs radius
    radii = np.arange(1750.0, 5001.0, 250.0)
    loss = np.array([bend_study(R)["loss_db_per_mm"] for R in radii])
    sel = np.isin(radii, R1_RADII)
    a, b, r2 = analysis.linear_r2(radii[sel], np.log(loss[sel]))
    with viz.style():
        fig, ax = plt.subplots(figsize=(6.5, 4.2))
        ax.semilogy(radii / 1000, loss, "o", color="#d62728", mfc="white", mew=2, label="BPM")
        rr = np.linspace(radii[0], radii[-1], 100)
        ax.semilogy(rr / 1000, np.exp(a * rr + b), "k:", lw=1.2, label=f"exponential fit (R²={r2:.4f})")
        ax.set_xlabel("bend radius R (mm)")
        ax.set_ylabel("bend loss (dB/mm)")
        ax.set_title("Bend loss falls exponentially with radius")
        ax.grid(True, which="both", alpha=0.25)
        ax.legend(fontsize=8)
        fig.tight_layout()
    viz.save(fig, figs / "07_bend_loss_vs_radius.png")
    for R, L in zip(radii, loss):
        print(f"R = {R / 1000:.2f} mm: {L:.3e} dB/mm  ({L * np.pi / 2 * R / 1000:.3g} dB per 90° turn)")

    # 4. gallery data: a map per radius
    gal = []
    for R in radii:
        s = bend_study(R, sample_every=40)
        r = s["result"]
        I = np.abs(r.fields) ** 2
        I = I / I.max()
        xi = np.linspace(-15, 60, 150)
        gal.append(np.array([np.interp(xi, r.x, row) for row in I]))
    io.save(data / "07_bend_gallery", {"radii": radii, "loss_db_per_mm": loss, "maps": np.array(gal, dtype=np.float32),
                                       "z": r.z, "x": xi}, {"fit": [a, b, r2]})
    print("07: done")


if __name__ == "__main__":
    main()
