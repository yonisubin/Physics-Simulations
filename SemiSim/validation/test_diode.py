"""p-n diode validation: V-1 … V-7, V-12, V-13."""
import math

import matplotlib.pyplot as plt
import numpy as np
import pytest

from common import (ELECTRON, EPS_SI, HOLE, LN10, NEUTRAL, NI, Q, THEORY, VT, ideality, pct, record, run,
                    savefig)

NA, ND = 1e16, 1e17


def diode(**kw):
    d = {"type": "diode", "na": NA, "nd": ND, "length_um": 4.0, "junction_um": 2.0}
    d.update(kw)
    return d


def vbi(na, nd):
    return VT * math.log(na * nd / NI**2)


def w_dep_um(v, na=NA, nd=ND):
    return math.sqrt(2 * EPS_SI * (vbi(na, nd) - v) / Q * (na + nd) / (na * nd)) * 1e4


@pytest.fixture(scope="module")
def equilibrium():
    return run({"device": diode(), "sweep": {"type": "operating_point", "biases": {"anode": 0.0}}})


@pytest.fixture(scope="module")
def reverse():
    return run({"device": diode(), "sweep": {"type": "sweep", "contact": "anode", "start": 0.0, "stop": -5.0, "steps": 11}})


def test_v1_built_in_potential():
    rows = []
    worst = 0.0
    for na, nd in [(1e15, 1e15), (1e16, 1e17), (1e17, 1e17), (1e18, 1e16), (1e19, 1e19)]:
        res = run({"device": diode(na=na, nd=nd), "sweep": {"type": "operating_point", "biases": {}}})
        psi = res.points[0].fields["psi"]
        sim = psi[-1] - psi[0]
        ref = vbi(na, nd)
        err = abs(pct(sim, ref))
        worst = max(worst, err)
        rows.append(f"| {na:.0e} | {nd:.0e} | {sim:.5f} | {ref:.5f} | {err:.4f}% |")
    notes = "| N_A (cm⁻³) | N_D (cm⁻³) | V_bi sim (V) | V_bi analytic (V) | error |\n|---|---|---|---|---|\n" + "\n".join(rows)
    record(vid="V-1", title="Built-in potential, abrupt junction", reference="V_bi = V_T ln(N_A N_D / n_i²)",
           measured=f"worst {worst:.4f}%", expected="analytic", error=f"{worst:.4f}%", tolerance="< 0.5%",
           passed=worst < 0.5, notes=notes)
    assert worst < 0.5


def test_v2_v3_depletion_width_and_peak_field(reverse):
    v = np.array([p.bias("anode") for p in reverse.points])
    w = np.array([p.scalars["depletion_width_um"] for p in reverse.points])
    e = np.array([p.scalars["max_field"] for p in reverse.points])
    w_ref = np.array([w_dep_um(x) for x in v])
    e_ref = 2 * (vbi(NA, ND) - v) / (w_ref * 1e-4)
    # The depletion approximation ignores the majority-carrier tails, which
    # matter at small reverse bias. Compare where |V| >= 1 V (where the
    # approximation is meant to hold) and report the whole range in the figure.
    sel = v <= -1.0
    werr = np.max(np.abs(w[sel] / w_ref[sel] - 1)) * 100
    eerr = np.max(np.abs(e[sel] / e_ref[sel] - 1)) * 100
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(10, 3.6))
    a1.plot(-v, w, "o-", color=ELECTRON, label="SemiSim")
    a1.plot(-v, w_ref, "--", color=THEORY, label="depletion approx.")
    a1.set_xlabel("reverse bias (V)")
    a1.set_ylabel("depletion width (µm)")
    a1.legend()
    a2.plot(-v, e / 1e3, "o-", color=HOLE, label="SemiSim")
    a2.plot(-v, e_ref / 1e3, "--", color=THEORY, label="depletion approx.")
    a2.set_xlabel("reverse bias (V)")
    a2.set_ylabel("peak field (kV/cm)")
    a2.legend()
    fig.suptitle(f"Abrupt junction N_A = {NA:.0e}, N_D = {ND:.0e} cm⁻³")
    f = savefig(fig, "v2_v3_depletion.png")
    note = ("Simulated width = depleted charge divided by doping on each side. At zero bias the "
            f"error is {abs(w[0] / w_ref[0] - 1) * 100:.1f}% (majority-carrier tails, the well-known "
            "2V_T correction); it falls below 1% at a few volts of reverse bias.")
    record(vid="V-2", title="Depletion width vs. reverse bias", reference="W = √(2ε(V_bi−V)/q · (N_A+N_D)/(N_A N_D))",
           measured=f"W(−5 V) = {w[-1]:.4f} µm", expected=f"{w_ref[-1]:.4f} µm", error=f"max {werr:.2f}% (1–5 V)",
           tolerance="< 5%", passed=werr < 5, figure=f, notes=note)
    record(vid="V-3", title="Peak field at junction", reference="E_max = 2(V_bi−V)/W",
           measured=f"E_max(−5 V) = {e[-1]:.4g} V/cm", expected=f"{e_ref[-1]:.4g} V/cm", error=f"max {eerr:.2f}% (1–5 V)",
           tolerance="< 5%", passed=eerr < 5, figure=f)
    assert werr < 5 and eerr < 5


def test_v4_neutrality(equilibrium):
    res = equilibrium
    x = res.x
    p0 = res.points[0]
    i_p = np.argmin(np.abs(x - 0.4))
    i_n = np.argmin(np.abs(x - 3.6))
    ep = abs(pct(p0.fields["p"][i_p], NA))
    en = abs(pct(p0.fields["n"][i_n], ND))
    worst = max(ep, en)
    fig, ax = plt.subplots()
    ax.semilogy(x, p0.fields["n"], color=ELECTRON, label="n")
    ax.semilogy(x, p0.fields["p"], color=HOLE, label="p")
    ax.axhline(NA, color=NEUTRAL, ls=":", lw=1)
    ax.axhline(ND, color=NEUTRAL, ls=":", lw=1)
    ax.set_xlabel("x (µm)")
    ax.set_ylabel("density (cm⁻³)")
    ax.legend()
    ax.set_title("Equilibrium carrier densities")
    f = savefig(fig, "v4_densities.png")
    record(vid="V-4", title="Charge neutrality far from junction", reference="p ≈ N_A, n ≈ N_D in the neutral regions",
           measured=f"p = {p0.fields['p'][i_p]:.6g}, n = {p0.fields['n'][i_n]:.6g}", expected=f"{NA:.0e}, {ND:.0e}",
           error=f"{worst:.2e}%", tolerance="< 0.1%", passed=worst < 0.1, figure=f)
    assert worst < 0.1


def test_v5_equilibrium(equilibrium):
    p0 = equilibrium.points[0]
    area = equilibrium.info["analytic"]["area_cm2"]
    j = max(abs(c) for c in p0.raw["terminal_currents"].values()) / area
    f = p0.fields
    ef_var = max(np.ptp(f["efn"]), np.ptp(f["efp"]))
    jn = np.max(np.abs(f["jn_x"]))
    drift = np.max(np.abs(f["jn_drift"]))
    record(vid="V-5", title="Equilibrium: zero current, flat Fermi level", reference="exact",
           measured=f"|J| = {j:.1e} A/cm², ΔE_F = {ef_var:.1e} eV", expected="0", error="—",
           tolerance="|J| < 1e-12 A/cm², ΔE_F < 1e-6 V", passed=j < 1e-12 and ef_var < 1e-6,
           notes=f"Electron drift and diffusion currents reach {drift:.3g} A/cm² inside the junction and cancel to "
                 f"{jn:.1e} A/cm² (node-averaged).")
    assert j < 1e-12 and ef_var < 1e-6


def iv(tau, vmax=0.7, steps=29, **kw):
    lt = {"tau_n": tau, "tau_p": tau}
    return run({"device": diode(lifetimes=lt, **kw),
                "sweep": {"type": "sweep", "contact": "anode", "start": 0.0, "stop": vmax, "steps": steps},
                "include_fields": False})


def test_v6_v7_ideality():
    long_ = iv(1e-6)
    short = iv(1e-9)
    v1, i1 = long_.curve("anode")
    v2, i2 = short.curve("anode")
    v1, i1, v2, i2 = v1[1:], i1[1:], v2[1:], i2[1:]
    # V-6: slope at moderate forward bias, long lifetime (diffusion current)
    sel = (v1 >= 0.45) & (v1 <= 0.6)
    slope = np.polyfit(np.log10(i1[sel]), v1[sel], 1)[0] * 1e3  # mV/decade
    ideal = VT * LN10 * 1e3
    e6 = abs(pct(slope, ideal))
    # V-7: low bias, short lifetime: depletion-region recombination
    sel2 = (v2 >= 0.1) & (v2 <= 0.3)
    n_fit = np.polyfit(v2[sel2], np.log(i2[sel2]), 1)[0]
    n7 = 1.0 / (n_fit * VT)
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(10, 3.8))
    a1.semilogy(v1, i1, color=ELECTRON, label="τ = 1 µs")
    a1.semilogy(v2, i2, color=HOLE, label="τ = 1 ns")
    is_ = np.exp(np.mean(np.log(i1[sel]) - v1[sel] / VT))
    a1.semilogy(v1, is_ * np.expm1(v1 / VT), "--", color=THEORY, label="Shockley fit (n = 1)")
    a1.set_xlabel("V (V)")
    a1.set_ylabel("I (A)")
    a1.legend()
    a2.plot(0.5 * (v1[1:] + v1[:-1]), ideality(v1, i1), color=ELECTRON, label="τ = 1 µs")
    a2.plot(0.5 * (v2[1:] + v2[:-1]), ideality(v2, i2), color=HOLE, label="τ = 1 ns")
    a2.axhline(1, color=NEUTRAL, ls=":")
    a2.axhline(2, color=NEUTRAL, ls=":")
    a2.set_ylim(0.8, 2.3)
    a2.set_xlabel("V (V)")
    a2.set_ylabel("local ideality factor")
    a2.legend()
    f = savefig(fig, "v6_v7_iv.png")
    record(vid="V-6", title="Forward I–V slope (diffusion current)", reference="Shockley: 60 mV/decade at 300 K",
           measured=f"{slope:.2f} mV/dec", expected=f"{ideal:.2f} mV/dec", error=f"{e6:.2f}%", tolerance="< 2%",
           passed=e6 < 2, figure=f, notes="Fit over 0.45–0.60 V, τ_n = τ_p = 1 µs. At higher bias high-level "
                                          "injection and series resistance bend the curve, as expected.")
    record(vid="V-7", title="Low-bias ideality (depletion recombination)", reference="Sah–Noyce–Shockley: n → 2",
           measured=f"n = {n7:.3f}", expected="1.7 – 2.0", error="—", tolerance="1.7 ≤ n ≤ 2.0",
           passed=1.7 <= n7 <= 2.0, figure=f, notes="Fit over 0.10–0.30 V with τ_n = τ_p = 1 ns.")
    assert e6 < 2 and 1.7 <= n7 <= 2.0


def test_v12_mesh_convergence():
    rows = []
    vals = {}
    for sd in (1, 2, 4):
        res = run({"device": diode(), "mesh": {"subdivide": sd},
                   "sweep": {"type": "sweep", "contact": "anode", "start": 0.3, "stop": 0.6, "steps": 4},
                   "include_fields": False})
        vals[sd] = np.array([p.current("anode") for p in res.points])
        rows.append(f"| ×{sd} | {res.info['nx']} | " + " | ".join(f"{c:.6e}" for c in vals[sd]) + " |")
    change = np.max(np.abs(vals[2] / vals[1] - 1)) * 100
    change2 = np.max(np.abs(vals[4] / vals[2] - 1)) * 100
    notes = ("| refinement | nodes | I(0.3 V) | I(0.4 V) | I(0.5 V) | I(0.6 V) |\n|---|---|---|---|---|---|\n"
             + "\n".join(rows) + f"\n\nSecond halving changes the current by {change2:.4f}%.")
    record(vid="V-12", title="Mesh convergence (1D diode)", reference="halving all mesh spacings",
           measured=f"max change {change:.4f}%", expected="< 1%", error=f"{change:.4f}%", tolerance="< 1%",
           passed=change < 1, notes=notes)
    assert change < 1


def test_v13_current_continuity():
    res = run({"device": diode(), "sweep": {"type": "sweep", "contact": "anode", "start": -3.0, "stop": 0.8, "steps": 39},
               "include_fields": False})
    worst = 0.0
    for p in res.points:
        a, c = p.current("anode"), p.current("cathode")
        if a == 0.0:
            continue
        worst = max(worst, abs(a + c) / abs(a))
    record(vid="V-13", title="Current continuity (1D diode)", reference="I_anode + I_cathode = 0",
           measured=f"max |ΣI|/|I| = {worst:.1e}", expected="0", error=f"{worst:.1e}", tolerance="< 1e-6",
           passed=worst < 1e-6,
           notes="Checked over −3 … +0.8 V, including reverse-bias leakage (~1e-8 A/cm²) where the net current is "
                 "~10⁻⁹ of the drift and diffusion terms that cancel. Two numerical details make this possible: "
                 "Scharfetter–Gummel fluxes are evaluated in the cancellation-free quasi-Fermi form "
                 "J = −c B(Δψ) n expm1(Δφ), and quasi-Fermi potentials are stored as reference + increment so "
                 "the final Newton corrections are resolved below ulp(φ).")
    assert worst < 1e-6
