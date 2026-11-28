"""2D MOSFET validation: V-10, V-11, V-12 (2D), V-13 (2D)."""

import matplotlib.pyplot as plt
import numpy as np
import pytest

from common import ELECTRON, EPS_SI, LN10, NEUTRAL, THEORY, VT, record, run, savefig

LONG = {"type": "mosfet", "channel_length_um": 2.0, "tox_nm": 20.0, "substrate_doping": 1e17}
VDS_LIN = 0.05


@pytest.fixture(scope="module")
def transfer():
    return run({"device": LONG, "sweep": {"type": "sweep", "contact": "gate", "start": 0.0, "stop": 3.0, "steps": 31,
                                          "fixed": {"drain": VDS_LIN}}, "include_fields": False})


def test_v10_square_law_linear(transfer):
    a = transfer.info["analytic"]
    vg, idr = transfer.curve("gate", "drain")
    mu, cox = a["mu_n_const"], a["cox"]
    w_over_l = 1.0 / a["channel_length_um"]  # per µm of width
    beta = mu * cox * w_over_l
    # Threshold by maximum-transconductance linear extrapolation (standard extraction).
    gm = np.gradient(idr, vg)
    k = int(np.argmax(gm))
    vth_ext = vg[k] - idr[k] / gm[k] - VDS_LIN / 2
    sel = vg >= vth_ext + 0.5
    model = beta * ((vg - vth_ext) * VDS_LIN - VDS_LIN**2 / 2)
    err = np.max(np.abs(idr[sel] / model[sel] - 1)) * 100
    model_an = beta * np.clip((vg - a["vth"]) * VDS_LIN - VDS_LIN**2 / 2, 0, None)
    fig, ax = plt.subplots(figsize=(6.6, 4))
    ax.plot(vg, idr * 1e6, "o-", color=ELECTRON, ms=3, label="SemiSim (2D)")
    ax.plot(vg, model * 1e6, "--", color=THEORY, label=f"square law, V_th = {vth_ext:.3f} V (extracted)")
    ax.plot(vg, model_an * 1e6, ":", color=NEUTRAL, label=f"square law, V_th = {a['vth']:.3f} V (analytic)")
    ax.set_ylim(bottom=0)
    ax.set_xlabel("V_GS (V)")
    ax.set_ylabel("I_D (µA/µm)")
    ax.set_title(f"Linear region, V_DS = {VDS_LIN} V, L = 2 µm, t_ox = 20 nm")
    ax.legend()
    f = savefig(fig, "v10_linear.png")
    notes = (f"Constant mobility μ_n = {mu:.0f} cm²/Vs, compared for V_GS ≥ V_th + 0.5 V. The threshold is extracted "
             f"from the simulated curve by maximum-g_m extrapolation ({vth_ext:.3f} V). That is {vth_ext - a['vth']:+.3f} V "
             f"from the textbook value {a['vth']:.3f} V, because in strong inversion the surface potential keeps rising "
             "past 2φ_F and the inversion layer has finite thickness (inversion-layer capacitance). The square law "
             "ignores both. With the analytic V_th the model overestimates the current by the dotted margin.")
    record(vid="V-10", title="Long-channel MOSFET, linear region", reference="I_D = μC_ox(W/L)[(V_GS−V_th)V_DS − V_DS²/2]",
           measured=f"I_D(3 V) = {idr[-1] * 1e6:.3f} µA/µm", expected=f"{model[-1] * 1e6:.3f} µA/µm",
           error=f"max {err:.2f}%", tolerance="< 10%", passed=err < 10, figure=f, notes=notes)
    assert err < 10


def test_v11_subthreshold_slope(transfer):
    a = transfer.info["analytic"]
    vg, idr = transfer.curve("gate", "drain")
    # Weak inversion: currents three to six decades below the on-current.
    lo, hi = idr.max() * 1e-7, idr.max() * 1e-4
    sel = (idr > lo) & (idr < hi) & (vg < a["vth"])
    s_sim = 1e3 / np.polyfit(vg[sel], np.log10(idr[sel]), 1)[0]
    wmax = a["wmax_um"] * 1e-4
    cd = EPS_SI / wmax
    s_ref = VT * LN10 * (1 + cd / a["cox"]) * 1e3
    err = abs(s_sim / s_ref - 1) * 100
    fig, ax = plt.subplots(figsize=(6.6, 4))
    ax.semilogy(vg, idr, "o-", color=ELECTRON, ms=3, label="SemiSim")
    k0 = np.where(sel)[0][0]
    ax.semilogy(vg, idr[k0] * 10 ** ((vg - vg[k0]) / (s_ref / 1e3)), "--", color=THEORY,
                label=f"S = {s_ref:.1f} mV/dec (analytic)")
    ax.set_ylim(idr.min() / 3, idr.max() * 3)
    ax.set_xlabel("V_GS (V)")
    ax.set_ylabel("I_D (A/µm)")
    ax.set_title(f"Transfer characteristic, V_DS = {VDS_LIN} V")
    ax.legend()
    f = savefig(fig, "v11_subthreshold.png")
    record(vid="V-11", title="MOSFET subthreshold slope", reference="S = V_T ln10 (1 + C_d/C_ox), C_d = ε_s/W_max",
           measured=f"{s_sim:.1f} mV/dec", expected=f"{s_ref:.1f} mV/dec", error=f"{err:.2f}%", tolerance="< 10%",
           passed=err < 10, figure=f,
           notes=f"Fitted over {sel.sum()} points between 1e-7 and 1e-4 of the on-current, below the analytic V_th.")
    assert err < 10


def test_v12_v13_mosfet_mesh_and_continuity():
    vals = {}
    sums = []
    nodes = {}
    for sd in (1, 2):
        res = run({"device": {"type": "mosfet"}, "mesh": {"subdivide": sd},
                   "sweep": {"type": "operating_point", "biases": {"gate": 1.5, "drain": 1.0}}, "include_fields": False})
        p = res.points[0]
        vals[sd] = p.current("drain")
        nodes[sd] = res.info["nx"] * res.info["ny"]
        cur = p.raw["terminal_currents"]
        sums.append(abs(sum(cur.values())) / abs(cur["drain"]))
    change = abs(vals[2] / vals[1] - 1) * 100
    worst = max(sums)
    record(vid="V-12", title="Mesh convergence (2D MOSFET)", reference="halving all mesh spacings",
           measured=f"I_D {vals[1]:.5e} → {vals[2]:.5e} A/µm", expected="< 1% change", error=f"{change:.3f}%",
           tolerance="< 1%", passed=change < 1,
           notes=f"V_GS = 1.5 V, V_DS = 1.0 V; {nodes[1]} → {nodes[2]} nodes.")
    record(vid="V-13", title="Current continuity (2D MOSFET)", reference="I_S + I_D + I_B + I_G = 0",
           measured=f"max |ΣI|/|I_D| = {worst:.1e}", expected="0", error=f"{worst:.1e}", tolerance="< 1e-6",
           passed=worst < 1e-6)
    assert change < 1 and worst < 1e-6


def test_mosfet_figures():
    """Not a pass/fail test: output characteristics and the 2D electron density for the report."""
    res = run({"device": {"type": "mosfet"}, "models": {"mobility": "doping_dependent", "velocity_saturation": True},
               "sweep": {"type": "family", "outer_contact": "gate", "outer_values": [0.75, 1.0, 1.5, 2.0],
                         "contact": "drain", "start": 0.0, "stop": 2.0, "steps": 11}, "include_fields": True})
    fig, ax = plt.subplots(figsize=(6.6, 4))
    for c, vgs in enumerate([0.75, 1.0, 1.5, 2.0]):
        vd, idr = res.curve("drain", curve=c)
        ax.plot(vd, idr * 1e6, "o-", ms=3, label=f"V_GS = {vgs} V")
    ax.set_xlabel("V_DS (V)")
    ax.set_ylabel("I_D (µA/µm)")
    ax.set_title("Output characteristics (L = 1 µm, Caughey–Thomas + v_sat)")
    ax.legend()
    savefig(fig, "mosfet_output.png")
    p = res.points[-1]
    x, y = res.x, res.y
    n = res.grid(p, "n")
    reg = np.array(res.info["regions"]).reshape(len(y) - 1, len(x) - 1)
    ln = np.log10(np.where(n > 0, n, np.nan))
    fig, (ax, az) = plt.subplots(2, 1, figsize=(8, 6.4), gridspec_kw={"height_ratios": [3, 2]})
    for axis, ylim, title in [(ax, (min(0.6, y.max()), y.min()), "whole device"),
                              (az, (0.02, -0.0005), "top 20 nm (inversion layer)")]:
        m = axis.pcolormesh(x, y, ln, shading="gouraud", cmap="magma", vmin=0, vmax=20)
        axis.contour(0.5 * (x[1:] + x[:-1]), 0.5 * (y[1:] + y[:-1]), (reg == 1).astype(float), levels=[0.5],
                     colors="w", linewidths=0.8)
        axis.set_ylim(*ylim)
        axis.set_ylabel("depth (µm)")
        axis.set_title(title, fontsize=9, loc="left")
    az.set_xlabel("x (µm)")
    fig.suptitle("log₁₀ n at V_GS = 2 V, V_DS = 2 V: the inversion channel thins toward the drain")
    fig.colorbar(m, ax=[ax, az], label="log₁₀ n (cm⁻³)")
    savefig(fig, "mosfet_electron_density.png")
    assert all(p.converged for p in res.points)
