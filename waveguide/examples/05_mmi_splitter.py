"""05 — Splitting light 50/50 by self-imaging: the MMI splitter (BACKGROUND.md §9).

A narrow guide feeds a wide section that carries several modes. Each mode travels
at its own speed, so their interference pattern keeps changing, and at special
lengths the input pattern re-forms: once, or as two side-by-side copies. Putting
two output guides at the two copies gives a 50/50 splitter.

An honest finding: with this small index difference (0.01) the wide section holds
only five modes, so the textbook length 3L_π/8 (which assumes many modes) is about
6 % too short. An exact calculation that adds up the five modes one by one agrees
with the beam simulation to better than 1 %.
"""

import copy
import warnings

import matplotlib.pyplot as plt
import numpy as np

from wglab import io, output_dirs, viz
from wglab.animate import animate_propagation
from wglab.studies import mmi_study


def main(outdir="output"):
    figs, anims, data = output_dirs(outdir)
    warnings.simplefilter("ignore", RuntimeWarning)
    s = mmi_study()
    acc = 30.0  # access length used for the long run in mmi_study
    print(f"W_e = {s['We']:.2f} µm, L_pi = {s['Lpi']:.1f} µm")
    print(f"3 L_pi/8 = {s['L_pred']:.1f} µm | exact mode-by-mode optimum {s['L_mpa']:.1f} µm | simulation optimum {s['L_bpm']:.1f} µm")
    print(f"device at 3L_pi/8: imbalance {s['imbalance_db']:.4f} dB, excess loss {s['excess_loss_db']:.3f} dB")

    # 1. the device
    r = s["result_device"]
    fig = viz.plot_propagation(r, xlim=(-16, 16),
                               title=f"1×2 MMI, {s['width']:g} µm × {s['L_pred']:.0f} µm: imbalance "
                                     f"{s['imbalance_db']:.3f} dB, excess loss {s['excess_loss_db']:.2f} dB")
    viz.save(fig, figs / "05_mmi_device.png")
    animate_propagation(r, anims / "05_mmi_device.gif", title="1×2 MMI splitter: self-imaging",
                        regions={"out 1": (-30, 0), "out 2": (0, 30)}, xlim=(-16, 16))

    # 2. self-images in an over-long MMI section
    rl = copy.copy(s["result_long"])
    rl.z = rl.z - acc  # measure z from the MMI entrance
    with viz.style():
        fig, (a1, a2) = plt.subplots(2, 1, figsize=(10, 6.4), sharex=True, gridspec_kw={"height_ratios": [1.3, 1]})
        viz.plot_propagation(rl, ax=a1, colorbar=False, xlim=(-14, 14))
        a1.set_xlabel("")
        a1.set_title("Self-imaging in a long multimode section: the input splits, merges and re-forms")
        for L, c, lab, y, va, ha in ((s["L_pred"], "white", "3L_π/8 ", 12.5, "top", "right"),
                                     (s["L_bpm"], "#7fdbff", " BPM optimum", -12.5, "bottom", "left")):
            a1.axvline(L, color=c, ls="--", lw=1)
            a1.text(L, y, lab, color=c, fontsize=8, va=va, ha=ha)
        a2.plot(s["z_mmi"], s["eta1"] + s["eta2"], color="#d62728", lw=2, label="BPM: power into both outputs")
        a2.plot(s["mpa_L"], s["mpa_eta"], "k:", lw=1.5, label="exact mode-by-mode calculation")
        a2.axvline(s["L_pred"], color="0.4", ls="--", lw=1, label=f"3L_π/8 = {s['L_pred']:.0f} µm")
        a2.axvline(s["L_bpm"], color="#1f77b4", ls="--", lw=1, label=f"BPM optimum = {s['L_bpm']:.0f} µm")
        a2.set_ylim(0, 1.05)
        a2.set_xlabel("z from the MMI entrance (µm)")
        a2.set_ylabel("η₁ + η₂")
        a2.legend(fontsize=8, loc="lower right")
        fig.tight_layout()
    viz.save(fig, figs / "05_mmi_selfimaging.png")

    # 3. why 3L_π/8 is off: modal content and β spacing
    mm = s["mmi_modes"]
    b = np.array([m.beta for m in mm])
    ratio = (b[0] - b) / (b[0] - b[1])
    ideal = np.array([v * (v + 2) / 3 for v in range(len(mm))])
    with viz.style():
        fig, (a1, a2) = plt.subplots(1, 2, figsize=(10, 3.8))
        a1.bar([m.label for m in mm], s["mode_powers"], color=viz.MODE_COLORS[: len(mm)])
        a1.set_ylabel("fraction of input power")
        a1.set_title("Modes excited by a centred input (odd ones: 0)")
        a2.plot(range(len(mm)), ideal, "k--o", mfc="white", label="ideal ν(ν+2)/3 (3L_π/8 theory)")
        a2.plot(range(len(mm)), ratio, "o-", color="#d62728", label="mode solver")
        a2.set_xlabel("mode number ν")
        a2.set_ylabel("(β₀ − β_ν) / (β₀ − β₁)")
        a2.set_title("Why the textbook length is off: mode speeds aren't quite quadratic")
        a2.legend(fontsize=8)
        fig.tight_layout()
    viz.save(fig, figs / "05_mmi_modes.png")

    # 4. data for the gallery
    zi = np.linspace(rl.z[0], rl.z[-1], 300)
    xi = np.linspace(-14, 14, 160)
    I = np.abs(rl.fields) ** 2
    Iz = np.array([np.interp(zi, rl.z, I[:, j]) for j in range(I.shape[1])]).T
    mp = np.array([np.interp(xi, rl.x, row) for row in Iz])
    io.save(data / "05_mmi_gallery",
            {"map": mp.astype(np.float32), "z": zi, "x": xi, "eta1": np.interp(zi, s["z_mmi"], s["eta1"]),
             "eta2": np.interp(zi, s["z_mmi"], s["eta2"])},
            {k: float(s[k]) for k in ("L_pred", "L_mpa", "L_bpm", "We", "Lpi", "width")})
    io.save_propagation(data / "05_mmi_device", r, extra_meta={"imbalance_db": s["imbalance_db"],
                                                               "excess_loss_db": s["excess_loss_db"]})
    print("05: done")


if __name__ == "__main__":
    main()
