"""06 — The Y-branch: splitting light at a fork (BACKGROUND.md §11–12).

By symmetry a Y-shaped fork always splits light 50/50, but some light is lost at
the fork because the light pattern can't reshape instantly. Gentler forks lose
less. Loss is quoted in decibels: dB = −10 log10(P_out / P_in), so 0.1 dB ≈ 2 %.
"""

import warnings

import matplotlib.pyplot as plt
import numpy as np

from wglab import io, output_dirs, viz
from wglab.animate import animate_propagation
from wglab.reference import Y1_ANGLES
from wglab.studies import y_branch_study


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)
    warnings.simplefilter("ignore", RuntimeWarning)

    studies = {a: y_branch_study(a) for a in Y1_ANGLES}
    for a, s in studies.items():
        print(f"half-angle {a:.1f}°: excess loss {s['excess_loss_db']:.3f} dB, imbalance {s['imbalance_db']:.1e} dB")

    with viz.style():
        fig, axs = plt.subplots(3, 1, figsize=(9, 8))
        for ax, a in zip(axs, (0.5, 1.5, 3.0)):
            s = studies[a]
            viz.plot_propagation(s["result"], ax=ax, colorbar=False, xlim=(-20, 20), saturate=99.5, z_unit="µm")
            ax.set_title(f"half-angle {a:g}°: excess loss {s['excess_loss_db']:.2f} dB", fontsize=10)
        fig.suptitle("Y-branch: steeper branches scatter more light", fontweight="bold")
        fig.tight_layout()
    viz.save(fig, figs / "06_ybranch_maps.png")

    angles = np.array(list(studies))
    loss = np.array([s["excess_loss_db"] for s in studies.values()])
    fig = viz.plot_xy({"BPM (overlap with output modes)": (angles, loss)}, "branch half-angle (°)", "excess loss (dB)",
                      "Y-branch excess loss vs angle")
    viz.save(fig, figs / "06_ybranch_loss.png")
    io.save(data / "06_ybranch", {"angles": angles, "loss_db": loss})

    animate_propagation(studies[1.0]["result"], anims / "06_ybranch.gif", title="Y-branch splitter, 1° half-angle",
                        regions={"arm 1": (-40, 0), "arm 2": (0, 40)}, xlim=(-20, 20))
    print("06: done")


if __name__ == "__main__":
    main()
