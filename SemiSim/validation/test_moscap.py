"""MOS capacitor validation: V-8, V-9."""
import matplotlib.pyplot as plt
import numpy as np

from common import ELECTRON, HOLE, NEUTRAL, THEORY, pct, record, run, savefig


def sweep(tox, n, start=-5.0, stop=5.0, steps=201, **kw):
    dev = {"type": "mos_cap", "tox_nm": tox, "doping": n}
    dev.update(kw)
    return run({"device": dev, "sweep": {"type": "sweep", "contact": "gate", "start": start, "stop": stop, "steps": steps},
                "include_fields": False})


def arrays(res):
    v = np.array([p.bias("gate") for p in res.points])
    psis = np.array([p.scalars["surface_potential"] for p in res.points])
    clf = np.array([p.scalars["c_lf"] for p in res.points])
    chf = np.array([p.scalars["c_hf"] for p in res.points])
    return v, psis, clf, chf


def test_v8_flatband_and_threshold():
    rows = []
    worst = 0.0
    cases = [(10, 1e17, {}), (20, 1e17, {}), (10, 1e17, {"qf_cm2": 5e11}), (10, 3e17, {"gate": {"type": "p_poly"}})]
    for tox, n, extra in cases:
        res = sweep(tox, n, start=-4, stop=4, steps=401, **extra)
        a = res.info["analytic"]
        v, psis, _, _ = arrays(res)
        vfb = float(np.interp(0.0, psis, v))
        vth = float(np.interp(2 * a["phi_f"], psis, v))
        efb, eth = abs(pct(vfb, a["vfb"])), abs(pct(vth, a["vth"]))
        worst = max(worst, efb, eth)
        label = f"{tox} nm, {n:.0e}" + (", Q_f = 5e11" if "qf_cm2" in extra else "") + (", p⁺ gate" if "gate" in extra else "")
        rows.append(f"| {label} | {vfb:.4f} | {a['vfb']:.4f} | {efb:.2f}% | {vth:.4f} | {a['vth']:.4f} | {eth:.2f}% |")
    notes = ("Simulated V_FB and V_th are the gate voltages at which the surface potential (relative to the bulk) "
             "equals 0 and 2φ_F.\n\n| device | V_FB sim | V_FB analytic | err | V_th sim | V_th analytic | err |\n"
             "|---|---|---|---|---|---|---|\n" + "\n".join(rows))
    record(vid="V-8", title="MOS-C flat-band and threshold voltage",
           reference="V_FB = φ_ms − Q_f/C_ox,  V_th = V_FB + 2φ_F + √(2ε_s qN_A 2φ_F)/C_ox",
           measured="see table", expected="analytic", error=f"worst {worst:.2f}%", tolerance="< 2%",
           passed=worst < 2, notes=notes)
    assert worst < 2


def test_v9_cv_limits():
    # C_ox: strong accumulation of the default device (10 nm oxide, N_A = 1e17).
    res = sweep(10, 1e17)
    a = res.info["analytic"]
    v, psis, clf, chf = arrays(res)
    cacc = clf[0]
    e_ox = abs(pct(cacc, a["cox"]))
    # C_min: depletion-approximation formula, in its regime of validity (oxide-dominated stack).
    thick = sweep(100, 1e17, start=-12, stop=12, steps=241)
    at = thick.info["analytic"]
    _, _, _, chf_t = arrays(thick)
    e_min = abs(pct(chf_t.min(), at["cmin"]))
    others = []
    for tox, n in [(10, 1e17), (20, 1e17), (50, 1e17), (10, 1e16)]:
        r = sweep(tox, n)
        an = r.info["analytic"]
        others.append(f"| {tox} nm, {n:.0e} | {arrays(r)[3].min():.4e} | {an['cmin']:.4e} | {pct(arrays(r)[3].min(), an['cmin']):+.2f}% |")

    fig, ax = plt.subplots(figsize=(7, 4))
    ax.plot(v, clf / a["cox"], color=ELECTRON, lw=2, label="low frequency")
    ax.plot(v, chf / a["cox"], color=HOLE, lw=2, label="high frequency (QSA)")
    ax.axhline(1.0, color=NEUTRAL, ls=":", lw=1)
    ax.axhline(a["cmin"] / a["cox"], color=THEORY, ls="--", lw=1.2, label="C_min (depletion approx.)")
    ax.axvline(a["vfb"], color=NEUTRAL, ls="--", lw=1)
    ax.axvline(a["vth"], color=NEUTRAL, ls="--", lw=1)
    ax.text(a["vfb"], 0.05, " V_FB", color=NEUTRAL)
    ax.text(a["vth"], 0.05, " V_th", color=NEUTRAL)
    ax.text(-4.6, 0.85, "accumulation", color=NEUTRAL)
    ax.text(-0.6, 0.12, "depletion", color=NEUTRAL)
    ax.text(2.4, 0.85, "inversion (LF)", color=NEUTRAL)
    ax.set_ylim(0, 1.08)
    ax.set_xlabel("V_G (V)")
    ax.set_ylabel("C / C_ox")
    ax.set_title("p-substrate MOS-C, t_ox = 10 nm, N_A = 1e17 cm⁻³, n⁺-poly gate")
    ax.legend(loc="center right")
    f = savefig(fig, "v9_cv.png")
    notes = (f"C_ox check: C(V_G = −5 V) / C_ox = {cacc / a['cox']:.4f} (10 nm oxide). The remaining ~1% is the "
             "accumulation-layer capacitance in series with the oxide, which classical drift-diffusion "
             "correctly retains.\n\n"
             f"C_min check (100 nm oxide — a typical C–V test structure, N_A = 1e17): {chf_t.min():.4e} vs {at['cmin']:.4e} F/cm².\n\n"
             "The depletion-approximation C_min assumes the surface potential stops at 2φ_F. In the simulation it "
             "keeps rising by several kT/q in strong inversion, so the depletion region is slightly wider and "
             "C_min slightly lower. The formula is within 2% only when the oxide dominates the series "
             "capacitance:\n\n| device | C_min sim (F/cm²) | C_min formula | difference |\n|---|---|---|---|\n"
             + "\n".join(others))
    passed = e_ox < 2 and e_min < 2
    record(vid="V-9", title="MOS-C C–V limits", reference="C_ox = ε_ox/t_ox;  C_min = (1/C_ox + W_max/ε_s)⁻¹",
           measured=f"C_acc {cacc:.4e}, C_min {chf_t.min():.4e} F/cm²",
           expected=f"{a['cox']:.4e}, {at['cmin']:.4e}", error=f"{e_ox:.2f}%, {e_min:.2f}%", tolerance="< 2% each",
           passed=passed, figure=f, notes=notes)
    assert passed
