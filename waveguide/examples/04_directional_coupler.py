"""04 — Light tunnelling between two guides: the directional coupler (BACKGROUND.md §8).

The headline result. Two guides a few µm apart share an even and an odd pattern
(supermodes) that travel at slightly different speeds; their beating moves the
light from one guide to the other over the coupling length L_c = π/(β_even − β_odd).

The mode solver *predicts* L_c from one cross-section. The beam simulation, which
knows nothing about supermodes, *measures* it from where the light goes. They
agree to about 0.1 %. The script also shows that L_c grows exponentially with the
gap, a realistic device with curved input/output guides, and that unequal guides
never transfer all the light.
"""

import warnings

import matplotlib.pyplot as plt
import numpy as np

from wglab import Grid1D, analysis, io, output_dirs, propagate, solve_modes_1d, viz
from wglab.animate import animate_propagation, animate_supermode_beating
from wglab.reference import WAVELENGTH as LAM, coupler
from wglab.studies import coupler_lc_sweep, coupler_study


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)
    warnings.simplefilter("ignore", RuntimeWarning)

    # 1. headline: gap 3 µm
    s = coupler_study(3.0)
    print(f"gap 3 µm: L_c predicted {s['Lc_pred']:.2f} µm, BPM {s['Lc_fit']:.2f} µm "
          f"({100 * s['rel_err']:+.3f} %)")
    fig = viz.plot_coupler_headline(s["result"], s["z"], s["P1"], s["P2"], s["Lc_pred"], s["Lc_fit"], 3.0)
    viz.save(fig, figs / "04_coupler_headline.png")
    fig = viz.plot_supermodes(s["profile"], s["supermodes"], s["grid"])
    fig.axes[0].set_xlim(-14, 14)
    viz.save(fig, figs / "04_supermodes.png")
    io.save_propagation(data / "04_coupler_gap3", s["result"],
                        {"P1": s["P1"], "P2": s["P2"]}, {"Lc_pred": s["Lc_pred"], "Lc_fit": s["Lc_fit"], "gap": 3.0})
    animate_supermode_beating(s["supermodes"][0], s["supermodes"][1], s["Lc_pred"], anims / "04_supermode_beating.gif",
                              profile_n=np.real(s["profile"].n(s["grid"], smoothing=False)))

    # 2. L_c vs gap
    sw = coupler_lc_sweep(np.arange(1.5, 5.01, 0.5))
    fig = viz.plot_lc_vs_gap(sw["gaps"], sw["Lc_pred"], sw["Lc_fit"], sw["fit"])
    viz.save(fig, figs / "04_lc_vs_gap.png")
    for g, a, b in zip(sw["gaps"], sw["Lc_pred"], sw["Lc_fit"]):
        print(f"  gap {g:.1f} µm: L_c {a:8.1f} µm predicted, {b:8.1f} µm BPM ({100 * (b / a - 1):+.3f} %)")

    # 3. data for the interactive gallery: one map per gap
    gaps = np.round(np.arange(2.0, 4.01, 0.25), 2)
    maps, curves, lcs = [], [], []
    for g in gaps:
        sg = coupler_study(g, h=0.1, steps_per_lc=150, n_lc=2.0, sample_every=1, window=30.0)
        r = sg["result"]
        zi = np.linspace(0, r.z[-1], 240)
        xi = np.linspace(-12, 12, 160)
        I = np.abs(r.fields) ** 2
        Iz = np.array([np.interp(zi, r.z, I[:, j]) for j in range(I.shape[1])]).T
        maps.append(np.array([np.interp(xi, r.x, row) for row in Iz]))
        curves.append(np.interp(zi, sg["z"], sg["P2"]))
        lcs.append((sg["Lc_pred"], sg["Lc_fit"], zi[-1]))
    io.save(data / "04_coupler_gallery", {"gaps": gaps, "maps": np.array(maps, dtype=np.float32),
                                          "P2": np.array(curves), "lc": np.array(lcs), "x": xi},
            {"description": "intensity maps (z normalised to 2 L_c) and P2(z) for each gap"})

    # 4. a realistic device with S-bends, animated
    dev = coupler(3.0, length=0.5 * s["Lc_pred"], s_bend={"length": 400.0, "offset": 8.0})
    grid = Grid1D.from_spacing(-30, 30, 0.05)
    launch = solve_modes_1d(dev.guide(0, 0.0), grid, LAM)[0]
    r = propagate(dev, grid, LAM, launch.field, dev.total_length, 1.0, sample_every=5)
    fig = viz.plot_propagation(r, xlim=(-20, 20), title="3 dB coupler with S-bends: half of the light crosses over")
    viz.save(fig, figs / "04_sbend_coupler.png")
    animate_propagation(r, anims / "04_sbend_coupler.gif", title="Directional coupler with S-bend access guides",
                        regions={"left guide": (-30, 0), "right guide": (0, 30)}, xlim=(-20, 20))

    # 5. full transfer animation for the straight coupler
    animate_propagation(s["result"], anims / "04_coupler_transfer.gif",
                        title=f"Light sloshing between guides, L_c = {s['Lc_pred']:.0f} µm",
                        regions={"P₁": (-40, 0), "P₂": (0, 40)}, xlim=(-12, 12))

    # 6. phase mismatch: guides of different width never transfer fully
    with viz.style():
        fig, axs = plt.subplots(2, 1, figsize=(9, 5.6), sharex=True)
        for ax, w2 in zip(axs, (4.0, 3.4)):
            dc = coupler(2.0, width2=w2)
            g = Grid1D.from_spacing(-30, 30, 0.05)
            l0 = solve_modes_1d(dc.guide(0), g, LAM)[0]
            rr = propagate(dc, g, LAM, l0.field, 1500.0, 1.0, sample_every=5)
            _, _, P2 = analysis.transfer_curve(rr, (-30, 0), (0, 30))
            viz.plot_propagation(rr, ax=ax, colorbar=False, xlim=(-10, 10))
            ax.set_title(f"right guide {w2:g} µm wide: maximum transfer {P2.max():.0%}", fontsize=10)
            if ax is axs[0]:
                ax.set_xlabel("")
        fig.suptitle("Complete transfer needs phase matching (identical guides)", fontweight="bold")
        fig.tight_layout()
    viz.save(fig, figs / "04_mismatch.png")
    print("04: done")


if __name__ == "__main__":
    main()
