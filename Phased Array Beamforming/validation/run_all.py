"""Regenerate every validation figure, results.json and the LaTeX number macros.

Usage (from the project folder)::

    python validation/run_all.py            # full run (report quality, ~5 min)
    python validation/run_all.py --quick    # fewer Monte Carlo trials (CI smoke run)

Outputs
-------
report/figures/*.pdf|png    figures included by the LaTeX report
report/generated/results.tex  \\newcommand macros with every number quoted in the report
validation/results.json     the same numbers, machine-readable, plus pass/fail per spec gate
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np

import arraylab as al
from arraylab import adaptive as ad
from arraylab import beamform as bf
from arraylab import doa
from arraylab import elements as el
from arraylab import impairments as im
from arraylab import montecarlo as mc
from arraylab import taper as tp
from arraylab import wideband as wb
from arraylab.pattern import to_db, ula_af_closed_form, uv_pattern
from arraylab.plotting import MARKERS, MUTED, REFERENCE, SERIES, color, figure, save

ROOT = Path(__file__).resolve().parents[1]
FIG = ROOT / "report" / "figures"
GEN = ROOT / "report" / "generated"
RESULTS: dict = {}
MACROS: dict[str, str] = {}
GATES: list[dict] = []


def macro(name: str, value, fmt: str = "{:.2f}") -> None:
    MACROS[name] = fmt.format(value) if not isinstance(value, str) else value


def gate(name: str, reference: str, threshold: str, measured: str, passed: bool) -> None:
    GATES.append({"test": name, "reference": reference, "threshold": threshold,
                  "measured": measured, "pass": bool(passed)})


# ----------------------------------------------------------------- patterns
def patterns() -> None:
    n, d = 16, 0.5
    arr = al.ULA(n, d)
    th = np.linspace(-90, 90, 36001)
    AFC = [SERIES[0], SERIES[1], SERIES[2], SERIES[6]]  # blue, orange, aqua, violet: distinct
    fig, (a1, a2) = figure(1, 2, width=6.4, height=2.4, sharex=True)
    worst = 0.0
    for i, t0 in enumerate([0.0, 20.0, 45.0, 60.0]):
        sim = to_db(arr.pattern(bf.delay_and_sum(arr, t0), th), normalize=False)
        ref = to_db(ula_af_closed_form(n, d, th, t0), normalize=False)
        u = np.sin(np.deg2rad(th)) - np.sin(np.deg2rad(t0))
        nulls = np.rad2deg(np.arcsin(np.clip(np.array([m / (n * d) for m in range(-6, 7) if m])
                                             + np.sin(np.deg2rad(t0)), -1, 1)))
        mask = (np.abs(u) <= 6 / (n * d)) & (np.min(np.abs(th[:, None] - nulls), axis=1) >= 0.05)
        err = np.abs(sim - ref)
        worst = max(worst, float(err[mask].max()))
        if t0 in (0.0, 45.0):
            a1.plot(th, sim, color=AFC[i], label=f"ArrayLab, steered to {t0:g}°")
            a1.plot(th[::400], ref[::400], ls="none", marker="o", mfc="none", color=REFERENCE,
                    ms=3, label="grating formula" if t0 == 0 else None)
        a2.semilogy(th[mask], np.maximum(err[mask], 1e-16), ls="none", marker=".", ms=1,
                    color=AFC[i], label=f"steered to {t0:g}°")
    a1.set_ylim(-50, 2); a1.set_ylabel("pattern (dB)"); a1.legend(loc="center left", bbox_to_anchor=(1.0, 0.5))
    a1.set_title("Computed pattern vs grating formula (16 elements, spacing λ/2)")
    a2.axhline(0.01, color=REFERENCE, lw=1, ls="--"); a2.text(-88, 0.012, "0.01 dB requirement", fontsize=8)
    a2.set_ylim(1e-16, 1); a2.set_ylabel("|error| (dB)"); a2.set_xlabel("θ (deg)")
    a2.legend(loc="center left", bbox_to_anchor=(1.0, 0.5), markerscale=6)
    save(fig, FIG / "af_validation.pdf")
    RESULTS["af_max_error_db"] = worst
    macro("AFMaxErr", worst, "{:.1e}")
    gate("Interference pattern of a 16-element line, 4 steering angles", "N-slit grating formula",
         "< 0.01 dB (main lobe + 5 sidelobes)", f"{worst:.1e} dB", worst < 0.01)

    # HPBW / FNBW and scan broadening
    m = bf.pattern_metrics(arr, bf.delay_and_sum(arr, 0), n_points=36001)
    hp_th, fn_th = np.rad2deg(0.886 / (n * d)), np.rad2deg(2 / (n * d))
    RESULTS.update(hpbw_deg=m["hpbw_deg"], hpbw_theory=hp_th, fnbw_deg=m["fnbw_deg"], fnbw_theory=fn_th)
    e_hp, e_fn = abs(m["hpbw_deg"] / hp_th - 1) * 100, abs(m["fnbw_deg"] / fn_th - 1) * 100
    macro("HPBW", m["hpbw_deg"], "{:.3f}"); macro("HPBWth", hp_th, "{:.3f}")
    macro("FNBW", m["fnbw_deg"], "{:.3f}"); macro("FNBWth", fn_th, "{:.3f}")
    macro("HPBWerr", e_hp); macro("FNBWerr", e_fn)
    gate("Beamwidth at half power, beam straight ahead", "diffraction limit 0.886 λ/(N d)", "within 1 %", f"{e_hp:.2f} %", e_hp < 1)
    gate("Width between first dark fringes", "2 λ/(N d)", "within 1 %", f"{e_fn:.2f} %", e_fn < 1)
    macro("PSLLuniform", m["psll_db"])

    big = al.ULA(32, 0.5)
    scans = np.arange(0, 71, 5.0)
    th2 = np.linspace(-90, 90, 36001)
    h = np.array([bf.cut_metrics(th2, big.pattern(big.steer(s), th2)).hpbw for s in scans])
    fig, ax = figure(height=2.6)
    ax.plot(scans, h, marker="o", color=SERIES[0], label="measured (32 elements)")
    ax.plot(scans, h[0] / np.cos(np.deg2rad(scans)), color=REFERENCE, ls="--", label="HPBW(0)/cos θ0")
    ax.set_xlabel("steering angle θ0 (deg)"); ax.set_ylabel("half-power beamwidth (deg)"); ax.legend()
    ax.set_title("Steering widens the beam by 1/cos θ0")
    save(fig, FIG / "scan_beamwidth.pdf")
    RESULTS["hpbw_ratio_60"] = float(h[scans == 60][0] / h[0])
    macro("HPBWratioSixty", RESULTS["hpbw_ratio_60"])

    # grating lobes
    gn, gd = 32, 0.7
    garr = al.ULA(gn, gd)
    pred = bf.max_scan_without_grating(gd)
    thg = np.linspace(-90, 90, 18001)
    onset = None
    for t0 in np.arange(pred - 5, pred + 5, 0.02):
        f2 = np.abs(garr.array_factor(bf.delay_and_sum(garr, t0), thg)) ** 2
        u = np.sin(np.deg2rad(thg)) - np.sin(np.deg2rad(t0))
        if 10 * np.log10(f2[np.abs(u) > 2 / (gn * gd)].max()) > -0.1:
            onset = float(t0)
            break
    RESULTS.update(grating_pred_deg=pred, grating_onset_deg=onset)
    macro("GratingPred", pred); macro("GratingOnset", onset)
    gate("Steering angle where a grating lobe appears (d = 0.7λ)", "diffraction order: sin θ0 = λ/d − 1", "± 0.5°",
         f"{onset - pred:+.2f}°", abs(onset - pred) < 0.5)
    fig, ax = figure(height=2.6)
    for i, t0 in enumerate([pred - 8, pred + 8]):
        ax.plot(thg, to_db(garr.pattern(garr.steer(t0), thg)), color=SERIES[i],
                label=f"θ0 = {t0:.1f}° ({'before' if i == 0 else 'after'} onset)")
    for g in bf.grating_lobe_angles(gd, pred + 8):
        ax.axvline(g, color=REFERENCE, ls=":", lw=1)
        ax.annotate("grating lobe", (g, -3), xytext=(6, 0), textcoords="offset points", fontsize=8)
    ax.set_ylim(-50, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title(f"A grating lobe appears beyond θ0 = {pred:.1f}° (spacing 0.7λ)")
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.25), ncol=2)
    save(fig, FIG / "grating_lobes.pdf")


def tapers() -> None:
    n = 10
    arr = al.ULA(n, 0.5)
    w = tp.chebyshev(n, -30)
    th = np.linspace(-90, 90, 72001)
    p = to_db(arr.pattern(w, th))
    i0 = int(np.argmax(p))
    pk = [i for i in range(1, p.size - 1) if p[i] > p[i - 1] and p[i] >= p[i + 1] and i != i0]
    dev = float(np.max(np.abs(p[pk] + 30)))
    import scipy.signal.windows as sw
    RESULTS["chebyshev_sidelobe_dev_db"] = dev
    RESULTS["chebyshev_weights"] = w[:5].tolist()
    RESULTS["chebyshev_vs_scipy"] = float(np.max(np.abs(w - sw.chebwin(n, 30))))
    macro("ChebDev", dev, "{:.1e}")
    macro("ChebScipy", RESULTS["chebyshev_vs_scipy"], "{:.1e}")
    gate("Equal-ripple (Chebyshev) taper, 10 elements, −30 dB", "equal ripple; independent library; published weights",
         "all sidelobes ± 0.1 dB", f"max dev {dev:.1e} dB", dev < 0.1)
    terr = max(float(np.max(np.abs(tp.taylor(k, 5, -35) - sw.taylor(k, 5, 35)))) for k in (16, 17, 32, 64))
    RESULTS["taylor_weight_err"] = terr
    macro("TaylorErr", terr, "{:.1e}")
    gate("Taylor taper weights, −35 dB", "independent library (SciPy)", "weight error < 1e-6",
         f"{terr:.1e}", terr < 1e-6)

    N = 32
    arr = al.ULA(N, 0.5)
    th = np.linspace(-90, 90, 7201)
    rows = []
    fig, ax = figure(width=6.4, height=3.0)
    names = [("uniform", {}), ("hamming", {}), ("hann", {}), ("taylor", {"nbar": 5, "sll_db": -35}),
             ("chebyshev", {"sll_db": -35})]
    D0 = None
    for i, (name, kw) in enumerate(names):
        t = tp.get(name, N, **kw)
        w = bf.delay_and_sum(arr, 0, taper=t)
        m = bf.pattern_metrics(arr, w, 0)
        D0 = D0 or m["directivity"]
        rows.append({"taper": name, "psll_db": m["psll_db"], "hpbw_deg": m["hpbw_deg"],
                     "efficiency": m["taper_efficiency"],
                     "directivity_loss_db": 10 * np.log10(m["directivity"] / D0)})
        ax.plot(th, to_db(arr.pattern(w, th)), color=color(name), lw=1.2,
                label=f"{name} ({m['psll_db']:.1f} dB, {m['hpbw_deg']:.2f}°)")
    ax.set_xlim(0, 90); ax.set_ylim(-80, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title("Tapering trades sidelobe level for beamwidth (32 elements)")
    ax.legend(title="taper (largest sidelobe, beamwidth)", loc="center left", bbox_to_anchor=(1.0, 0.5))
    save(fig, FIG / "tapers.pdf")
    RESULTS["taper_table"] = rows
    lines = [r"\begin{tabular}{lrrrr}\toprule",
             r"Taper & PSLL (dB) & HPBW ($^\circ$) & $\eta_t$ & $\Delta D$ (dB)\\\midrule"]
    for r in rows:
        nm = {"taylor": r"Taylor ($\bar n$=5, $-35$ dB)", "chebyshev": r"Chebyshev ($-35$ dB)"}.get(
            r["taper"], r["taper"].capitalize())
        lines.append(f"{nm} & {r['psll_db']:.1f} & {r['hpbw_deg']:.2f} & {r['efficiency']:.3f} & "
                     f"{r['directivity_loss_db']:.2f}\\\\")
    lines.append(r"\bottomrule\end{tabular}")
    (GEN / "taper_table.tex").write_text("\n".join(lines) + "\n")


def elements_nulls_2d() -> None:
    th = np.linspace(-90, 90, 3601)
    fig, ax = figure(height=2.6)
    arr = al.ULA(8, 0.5)
    w = arr.steer(30)
    ax.plot(th, to_db(arr.array_factor(w, th)), color=MUTED, lw=1, label="array factor alone")
    for i, (e, nm) in enumerate([(el.CosineN(1.5), "× cos$^{1.5}$θ patch"),
                                 (el.HalfWaveDipole("x"), "× half-wave dipole along x")]):
        a = al.ULA(8, 0.5, element=e)
        ax.plot(th, to_db(a.pattern(w, th)), color=SERIES[i], label=nm)
    ax.set_ylim(-50, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title("Pattern multiplication (θ0 = 30°)")
    ax.legend(loc="lower center", fontsize=7)
    save(fig, FIG / "elements.pdf")

    arr = al.ULA(16, 0.5)
    w0 = bf.delay_and_sum(arr, 10, taper=tp.taylor(16, 5, -30))
    jam = [-35.0, 42.0]
    w = bf.null_steer(arr, w0, jam, theta0=10)
    depth = float(to_db(arr.array_factor(w, np.array(jam)), normalize=False).max())
    RESULTS["null_depth_db"] = depth
    macro("NullDepth", r"$<-250$" if depth < -250 else f"{depth:.0f}")
    fig, ax = figure(height=2.6)
    ax.plot(th, to_db(arr.pattern(w0, th)), color=MUTED, lw=1, label="tapered beam at 10°")
    ax.plot(th, to_db(arr.pattern(w, th), floor_db=-120), color=SERIES[0], label="after null steering")
    for j in jam:
        ax.axvline(j, color=REFERENCE, ls=":", lw=1)
    ax.set_ylim(-100, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title("Dark fringes placed on demand")
    ax.legend(loc="lower left")
    save(fig, FIG / "null_steering.pdf")

    ura = al.URA(8, 8, 0.5)
    w = tp.separable(tp.taylor(8, 4, -30), tp.taylor(8, 4, -30)) * ura.steer(30, 45)
    u, v, af = uv_pattern(ura, w, n_fft=256)
    fig, ax = figure(height=4.0, width=4.6)
    ax.grid(False)
    im_ = ax.pcolormesh(u, v, to_db(np.nan_to_num(af)) if False else 20 * np.log10(np.abs(af) / np.nanmax(np.abs(af))),
                        vmin=-50, vmax=0, cmap="Blues_r", shading="auto")
    ax.set_aspect("equal"); ax.set_xlabel("u = sin θ cos φ"); ax.set_ylabel("v = sin θ sin φ")
    ax.set_title("8×8 grid steered to θ = 30°, φ = 45°")
    fig.colorbar(im_, ax=ax, label="dB")
    save(fig, FIG / "ura_uv.pdf")


# ----------------------------------------------------------------- adaptive
def adaptive(trials: int) -> None:
    arr = al.ULA(16, 0.5)
    tgt, jams = 0.0, [-30.0, 40.0]
    X = al.sim.snapshots(arr, jams, snr_db=30, L=200, rng=0)
    w = ad.mvdr_weights(al.sim.covariance(X), arr.steer(tgt))
    th = np.linspace(-90, 90, 3601)
    fig, ax = figure(height=2.6)
    ax.plot(th, to_db(arr.pattern(bf.delay_and_sum(arr, tgt), th)), color=MUTED, lw=1, label="fixed beam")
    ax.plot(th, to_db(arr.pattern(w, th), floor_db=-90), color=SERIES[0], label="MVDR (learned from 200 snapshots)")
    for j in jams:
        ax.axvline(j, color=REFERENCE, ls=":", lw=1)
        ax.annotate("interferer", (j, -5), xytext=(4, 0), textcoords="offset points", fontsize=8)
    ax.set_ylim(-80, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title("MVDR puts dark fringes on two interferers")
    ax.legend(loc="lower left")
    save(fig, FIG / "mvdr_pattern.pdf")
    RESULTS["mvdr_null_depth_db"] = float(to_db(arr.array_factor(w, np.array(jams)), normalize=False).max())
    macro("MVDRNull", RESULTS["mvdr_null_depth_db"], "{:.0f}")

    Ls = np.array([17, 20, 24, 32, 48, 64, 96, 160, 320])
    st = ad.sinr_vs_snapshots(arr, tgt, jams, Ls, trials=trials, rng=1)
    st2 = ad.sinr_vs_snapshots(arr, tgt, jams, [32], trials=500, rng=7)
    RESULTS.update(rmb_loss_2N_db=float(st2.mean_loss_db[0]), rmb_theory_2N_db=float(st2.theory_loss_db[0]))
    macro("RMBloss", st2.mean_loss_db[0]); macro("RMBtheory", st2.theory_loss_db[0])
    gate("Interference-cancelling beam learned from 2N snapshots", "Reed–Mallett–Brennan law",
         "~3 dB loss, within 0.5 dB", f"{st2.mean_loss_db[0]:.2f} dB (theory {st2.theory_loss_db[0]:.2f})",
         abs(st2.mean_loss_db[0] + 3) < 0.5)
    fig, ax = figure(height=2.6)
    ax.semilogx(Ls, st.mean_loss_db, marker="o", color=SERIES[0], label="MVDR, Monte Carlo")
    Lf = np.linspace(16, 320, 400)
    ax.semilogx(Lf, 10 * np.log10((Lf + 2 - 16) / (Lf + 1)), color=REFERENCE, ls="--",
                label="Reed–Mallett–Brennan law")
    ax.axvline(32, color=MUTED, lw=1, ls=":"); ax.annotate("L = 2N", (32, -12), xytext=(4, 0),
                                                           textcoords="offset points", fontsize=8)
    from matplotlib.ticker import NullFormatter, ScalarFormatter
    ax.set_xticks([16, 32, 64, 128, 320]); ax.xaxis.set_major_formatter(ScalarFormatter())
    ax.xaxis.set_minor_formatter(NullFormatter())
    ax.set_xlabel("snapshots used to learn the weights, L"); ax.set_ylabel("SINR lost vs ideal (dB)")
    ax.set_title("Cost of learning from finite data (16 elements)"); ax.legend(loc="lower right")
    save(fig, FIG / "rmb.pdf")

    loads = [0, 1, 3, 10, 30, 100, 300]
    clean = ad.sinr_vs_snapshots(arr, tgt, jams, [64], snr_db=10, trials=trials // 2, rng=3).mean_loss_db[0]
    dirty = [ad.sinr_vs_snapshots(arr, tgt, jams, [64], snr_db=10, trials=trials // 2,
                                  include_target=True, loading=l, rng=3).mean_loss_db[0] for l in loads]
    RESULTS.update(cancellation_clean_db=float(clean), cancellation_dirty_db=float(dirty[0]),
                   cancellation_best_loaded_db=float(max(dirty)))
    macro("CancelClean", clean); macro("CancelDirty", dirty[0]); macro("CancelLoaded", max(dirty))
    fig, ax = figure(height=2.6)
    ax.semilogx(np.array(loads[1:]), dirty[1:], marker="s", color=SERIES[1],
                label="target in learning data, regularized")
    ax.axhline(dirty[0], color=SERIES[1], ls=":", lw=1.2)
    ax.annotate("no regularization", (300, dirty[0]), xytext=(0, 4), textcoords="offset points", fontsize=8, ha="right")
    ax.axhline(clean, color=SERIES[0], ls="--", lw=1.2)
    ax.annotate("target absent while learning", (300, clean), xytext=(0, -10), textcoords="offset points", fontsize=8, ha="right")
    ax.set_ylim(min(dirty) - 2, 1)
    ax.set_xlabel("regularization (diagonal loading) / noise power"); ax.set_ylabel("SINR lost vs ideal (dB)")
    ax.set_title("Signal cancellation (SNR 10 dB, L = 64)")
    ax.legend(loc="center right")
    save(fig, FIG / "cancellation.pdf")


# ----------------------------------------------------------------- DOA
def doa_figs(trials: int) -> None:
    arr = al.ULA(10, 0.5)
    truth = np.array([-10.0, 12.0])
    th = np.linspace(-90, 90, 1801)

    X = al.sim.snapshots(arr, [-3.0, 3.0], snr_db=10, L=200, rng=4)
    R = al.sim.covariance(X)
    fig, ax = figure(height=2.6)
    for nm, s in [("Bartlett", doa.bartlett_spectrum(R, arr, th)), ("Capon", doa.capon_spectrum(R, arr, th)),
                  ("MUSIC", doa.music_spectrum(R, arr, 2, th))]:
        ax.plot(th, 10 * np.log10(s / s.max()), color=color(nm), label=nm)
    for t in (-3, 3):
        ax.axvline(t, color=REFERENCE, ls=":", lw=1)
    ax.set_xlim(-40, 40); ax.set_ylim(-40, 2)
    ax.set_xlabel("θ (deg)"); ax.set_ylabel("method output, normalized (dB)")
    ax.set_title("Two sources 6° apart (beamwidth ≈ 10°)")
    ax.legend(loc="lower center", ncol=3)
    save(fig, FIG / "doa_spectra.pdf")

    # Root-MUSIC vs MUSIC
    dif = 0.0
    for s in range(50):
        Xs = al.sim.snapshots(arr, truth, snr_db=5, L=200, rng=200 + s)
        dif = max(dif, float(np.max(np.abs(doa.music(Xs, arr, 2, theta=th, refine=False) - doa.root_music(Xs, arr, 2)))))
    RESULTS["root_vs_music_max_diff_deg"] = dif
    macro("RootDiff", dif, "{:.3f}")
    gate("Root-MUSIC vs scanning MUSIC on the same data", "each other", "agree within grid resolution",
         f"max {dif:.3f}°", dif <= 0.05 + 1e-9)

    snrs = np.array([-15, -10, -5, -2.5, 0, 2.5, 5, 10, 15, 20, 30])
    est = mc.default_estimators(arr)
    est["ESPRIT (shift 1)"] = lambda X, a, k: doa.esprit(X, a, k, shift=1)
    r = mc.sweep(arr, "snr_db", snrs, doas=truth, L=200, estimators=est, trials=trials, rng=11)
    RESULTS["rmse_vs_snr"] = r.as_dict()
    fig, ax = figure(width=6.4, height=3.2)
    for i, nm in enumerate(est):
        ax.semilogy(snrs, r.rmse_mean(nm), marker=MARKERS[i], color=color(nm, i), label=nm, lw=1.3)
    ax.semilogy(snrs, r.crb_mean("sto"), color=MUTED, ls="--", label="Cramér–Rao bound (stochastic)")
    ax.semilogy(snrs, r.crb_mean(), color=REFERENCE, ls="-", lw=1.2, label="Cramér–Rao bound")
    thr = {}
    rows = []
    for nm in est:
        t = mc.threshold_snr(snrs, r.rmse_mean(nm), r.crb_mean())
        thr[nm] = t
        above = snrs >= t if np.isfinite(t) else np.zeros_like(snrs, bool)
        exc = mc.rmse_db_over_crb(r.rmse_mean(nm), r.crb_mean())
        rows.append({"estimator": nm, "threshold_snr_db": t,
                     "max_excess_above_threshold_db": float(exc[above].max()) if above.any() else float("nan"),
                     "excess_at_20db": float(exc[snrs == 20][0])})
    RESULTS["doa_thresholds"] = rows
    for nm in ("MUSIC", "ESPRIT"):
        row = next(x for x in rows if x["estimator"] == nm)
        gate(f"{nm} angle error, 2 sources, 10 elements", "Cramér–Rao bound",
             "within 1 dB above threshold", f"threshold {row['threshold_snr_db']:g} dB; max {row['max_excess_above_threshold_db']:.2f} dB",
             np.isfinite(row["threshold_snr_db"]) and row["max_excess_above_threshold_db"] < 1)
    macro("ThrMUSIC", thr["MUSIC"], "{:g}"); macro("ThrESPRIT", thr["ESPRIT"], "{:g}")
    macro("ThrRoot", thr["Root-MUSIC"], "{:g}")
    macro("ExcessMUSIC", next(x for x in rows if x["estimator"] == "MUSIC")["max_excess_above_threshold_db"])
    macro("ExcessESPRIT", next(x for x in rows if x["estimator"] == "ESPRIT")["max_excess_above_threshold_db"])
    macro("ExcessESPRITone", next(x for x in rows if x["estimator"] == "ESPRIT (shift 1)")["excess_at_20db"])
    macro("MCtrials", trials, "{:d}")
    ax.axvline(thr["MUSIC"], color=MUTED, ls=":", lw=1)
    ax.annotate(f"MUSIC threshold {thr['MUSIC']:g} dB", (thr["MUSIC"], 0.006), xytext=(4, 0),
                textcoords="offset points", fontsize=8)
    ax.set_xlabel("signal-to-noise ratio per element (dB)"); ax.set_ylabel("rms angle error (deg)")
    ax.set_title("Angle error vs SNR (10 elements, 200 snapshots, sources at −10° and 12°)")
    ax.legend(ncol=2, loc="upper right", fontsize=7)
    save(fig, FIG / "rmse_snr.pdf")
    lines = [r"\begin{tabular}{lrrr}\toprule",
             r"Estimator & Threshold SNR (dB) & Max excess above threshold (dB) & Excess at 20 dB (dB)\\\midrule"]
    for x in rows:
        t = "--" if not np.isfinite(x["threshold_snr_db"]) else f"{x['threshold_snr_db']:g}"
        m_ = "--" if not np.isfinite(x["max_excess_above_threshold_db"]) else f"{x['max_excess_above_threshold_db']:.2f}"
        lines.append(f"{x['estimator']} & {t} & {m_} & {x['excess_at_20db']:.2f}\\\\")
    lines.append(r"\bottomrule\end{tabular}")
    (GEN / "doa_table.tex").write_text("\n".join(lines) + "\n")

    sub = {k: v for k, v in mc.default_estimators(arr).items() if k in ("MUSIC", "ESPRIT", "Capon")}
    rl = mc.sweep(arr, "L", [10, 20, 50, 100, 200, 500, 1000], doas=truth, snr_db=0, estimators=sub,
                  trials=max(50, trials // 2), rng=12)
    rs = mc.sweep(arr, "separation", [1, 2, 3, 4, 6, 8, 12, 16, 24], snr_db=10, L=200,
                  estimators={**sub, "Bartlett": mc.default_estimators(arr)["Bartlett"]},
                  trials=max(50, trials // 2), rng=13)
    RESULTS["rmse_vs_L"] = rl.as_dict()
    RESULTS["rmse_vs_separation"] = rs.as_dict()
    fig, (a1, a2) = figure(2, 1, width=7.0, height=2.8)
    for i, nm in enumerate(sub):
        a1.loglog(rl.values, rl.rmse_mean(nm), marker=MARKERS[i], color=color(nm, i), label=nm)
    a1.loglog(rl.values, rl.crb_mean(), color=REFERENCE, label="Cramér–Rao bound")
    a1.set_xlabel("snapshots L"); a1.set_ylabel("rms angle error (deg)"); a1.set_title("vs amount of data (SNR 0 dB)")
    a1.legend(fontsize=7)
    for i, nm in enumerate(rs.rmse):
        a2.semilogy(rs.values, rs.rmse_mean(nm), marker=MARKERS[i], color=color(nm, i), label=nm)
    a2.semilogy(rs.values, rs.crb_mean(), color=REFERENCE, label="Cramér–Rao bound")
    a2.axvline(np.rad2deg(0.886 / 5), color=MUTED, ls=":", lw=1)
    a2.annotate("beamwidth", (np.rad2deg(0.886 / 5), 0.02), xytext=(3, 0), textcoords="offset points", fontsize=8)
    a2.set_xlabel("source separation (deg)"); a2.set_title("vs separation (SNR 10 dB, L = 200)")
    a2.legend(fontsize=7)
    save(fig, FIG / "rmse_L_sep.pdf")

    # MDL / AIC
    snr_m = [-10, -7.5, -5, -2.5, 0, 2.5, 5, 10]
    pm, pa = [], []
    T = max(100, trials // 2)
    for s in snr_m:
        cm = ca = 0
        for t in range(T):
            Rr = al.sim.covariance(al.sim.snapshots(arr, truth, snr_db=s, L=200, rng=10_000 + t))
            cm += doa.mdl(Rr, 200) == 2
            ca += doa.aic(Rr, 200) == 2
        pm.append(cm / T); pa.append(ca / T)
    T10 = 500
    c10 = sum(doa.mdl(al.sim.covariance(al.sim.snapshots(arr, truth, snr_db=10, L=200, rng=50_000 + t)), 200) == 2
              for t in range(T10)) / T10
    RESULTS.update(mdl_correct_10db=c10, mdl_curve=pm, aic_curve=pa)
    macro("MDLcorrect", 100 * c10, "{:.1f}")
    gate("Counting the sources (MDL), SNR 10 dB", "true count K = 2", "≥ 95 % correct", f"{100 * c10:.1f} % (500 trials)", c10 >= 0.95)
    fig, ax = figure(height=2.4)
    ax.plot(snr_m, pm, marker="o", color=SERIES[0], label="MDL")
    ax.plot(snr_m, pa, marker="s", color=SERIES[1], label="AIC")
    ax.axhline(0.95, color=REFERENCE, ls="--", lw=1)
    ax.set_xlabel("signal-to-noise ratio (dB)"); ax.set_ylabel("probability of correct count"); ax.set_ylim(0, 1.05)
    ax.set_title("Counting the sources (10 elements, 200 snapshots)"); ax.legend(loc="lower right")
    save(fig, FIG / "mdl.pdf")

    # coherent sources
    Xc = al.sim.snapshots(arr, truth, snr_db=10, L=200, coherent=True, rng=5)
    Rc = al.sim.covariance(Xc)
    fig, ax = figure(height=2.6)
    s0 = doa.music_spectrum(Rc, arr, 2, th)
    ax.plot(th, 10 * np.log10(s0 / s0.max()), color=MUTED, label="MUSIC, no smoothing")
    for i, (mode, fb) in enumerate([("forward", False), ("forward–backward", True)]):
        m = doa.default_subarray(10, 2, fb)
        Rs = doa.spatial_smoothing(Rc, m, fb)
        s = doa.music_spectrum(Rs, doa.music.__globals__["subarray_ula"](arr, m), 2, th)
        ax.plot(th, 10 * np.log10(s / s.max()), color=SERIES[i], label=f"MUSIC + {mode} smoothing")
    for t in truth:
        ax.axvline(t, color=REFERENCE, ls=":", lw=1)
    ax.set_xlim(-60, 60); ax.set_ylim(-40, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title("Echoes (coherent sources): smoothing restores MUSIC")
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.25), fontsize=7)
    save(fig, FIG / "coherent.pdf")
    RESULTS["coherent_bias_plain_deg"] = float(np.max(np.abs(doa.music(Xc, arr, 2) - truth)))
    RESULTS["coherent_bias_fb_deg"] = float(np.max(np.abs(doa.music(Xc, arr, 2, smoothing="fb") - truth)))
    macro("CohPlain", RESULTS["coherent_bias_plain_deg"]); macro("CohFB", RESULTS["coherent_bias_fb_deg"])


# ----------------------------------------------------------------- impairments
def impairments_figs(trials: int) -> None:
    rng = np.random.default_rng(0)
    arr = al.ULA(32, 0.5)
    w = al.taper.taylor(32, 5, -40) * arr.steer(0)
    th = np.linspace(-90, 90, 3601)
    floor = im.expected_error_floor_db(w, 0.5, 5.0)
    u = np.sin(np.deg2rad(th)); far = np.abs(u) > 0.2
    ideal = np.abs(arr.array_factor(w, th)) ** 2
    acc = []
    fig, ax = figure(height=2.6)
    for t in range(200):
        we = im.apply_errors(w, im.random_gain_phase(32, 0.5, 5.0, rng))
        f = np.abs(arr.array_factor(we, th)) ** 2
        acc.append(np.mean(f[far] - ideal[far]) / np.abs(arr.array_factor(we, 0.0)) ** 2)
        if t == 0:
            ax.plot(th, to_db(np.sqrt(f)), color=SERIES[1], lw=1, label="with random errors (0.5 dB, 5° rms)")
    ax.plot(th, to_db(np.sqrt(ideal)), color=SERIES[0], label="ideal, −40 dB taper")
    ax.axhline(floor, color=REFERENCE, ls="--", lw=1)
    ax.annotate(f"predicted floor {floor:.1f} dB", (40, floor), xytext=(0, 4), textcoords="offset points", fontsize=8)
    ax.set_ylim(-70, 2); ax.set_xlabel("θ (deg)"); ax.set_ylabel("Normalized (dB)")
    ax.set_title("Random errors raise a floor under the pattern"); ax.legend(loc="upper right")
    save(fig, FIG / "errors_floor.pdf")
    RESULTS.update(error_floor_theory_db=floor, error_floor_mc_db=float(10 * np.log10(np.mean(acc))))
    macro("FloorTheory", floor); macro("FloorMC", RESULTS["error_floor_mc_db"])

    # quantization
    N = 256
    qarr = al.ULA(N, 0.5)
    t = al.taper.chebyshev(N, -90)
    uu = np.linspace(-1, 1, 80001); thq = np.rad2deg(np.arcsin(uu))
    rows = []
    fig, (a1, a2) = figure(2, 1, width=7.0, height=2.8)
    for b in [2, 3, 4, 5, 6, 7]:
        q = 2 * np.pi / 2**b
        t0 = np.rad2deg(np.arcsin(q / 8 / np.pi))
        out = {}
        for dither in (False, True):
            wq = im.quantize_phase(t * qarr.steer(t0), b, dither=dither, rng=0)
            p = to_db(qarr.array_factor(wq, thq), normalize=False) - to_db(qarr.array_factor(wq, t0), normalize=False)
            m = np.abs(uu - np.sin(np.deg2rad(t0))) > 1 / 8
            out[dither] = float(p[m].max())
            if b == 3:
                ax = a2
                ax.plot(uu, p, color=SERIES[1] if dither else SERIES[0], lw=0.8,
                        label="3-bit, random dither" if dither else "3-bit, no dither")
        worst = -999.0
        for s0 in np.linspace(0.2, 30, 150):
            arr64 = al.ULA(64, 0.5)
            wq = im.quantize_phase(al.taper.chebyshev(64, -80) * arr64.steer(s0), b)
            p = to_db(arr64.array_factor(wq, thq[::4]), normalize=False) - to_db(arr64.array_factor(wq, s0), normalize=False)
            worst = max(worst, float(p[np.abs(uu[::4] - np.sin(np.deg2rad(s0))) > 0.15].max()))
        rows.append({"bits": b, "lobe_db": out[False], "dither_peak_db": out[True], "theory_db": -6.02 * b,
                     "worst_case_db": worst})
    bits = [r["bits"] for r in rows]
    a1.plot(bits, [r["lobe_db"] for r in rows], marker="o", color=SERIES[0], label="periodic (sawtooth) case")
    a1.plot(bits, [r["worst_case_db"] for r in rows], marker="^", color=SERIES[3], label="worst steering angle")
    a1.plot(bits, [r["dither_peak_db"] for r in rows], marker="s", color=SERIES[1], label="with dither")
    a1.plot(bits, [-6.02 * b for b in bits], color=REFERENCE, ls="--", label="−6.02 b dB")
    a1.set_xlabel("phase-shifter bits b"); a1.set_ylabel("strongest spurious lobe (dB)"); a1.legend(fontsize=7)
    a1.set_title("Spurious lobes from rounded phases")
    a2.set_ylim(-80, 2); a2.set_xlabel("sin θ − sin θ0"); a2.set_title("256 elements, 3-bit phase shifters")
    a2.legend(fontsize=7, loc="lower right")
    save(fig, FIG / "quantization.pdf")
    RESULTS["quantization"] = rows
    ok = all(abs(r["lobe_db"] + 6.02 * r["bits"]) < 2 for r in rows if 3 <= r["bits"] <= 7)
    gate("Spurious lobes from 3–7-bit phase shifters", "−6 dB per bit", "within 2 dB",
         "max dev {:.2f} dB".format(max(abs(r["lobe_db"] + 6.02 * r["bits"]) for r in rows if r["bits"] >= 3)), ok)
    lines = [r"\begin{tabular}{rrrrr}\toprule",
             r"$b$ & $-6.02b$ & Sawtooth scan & Worst case over scan & With dither\\\midrule"]
    for r in rows:
        lines.append(f"{r['bits']} & {r['theory_db']:.1f} & {r['lobe_db']:.1f} & {r['worst_case_db']:.1f} & {r['dither_peak_db']:.1f}\\\\")
    lines.append(r"\bottomrule\end{tabular}")
    (GEN / "quant_table.tex").write_text("\n".join(lines) + "\n")

    # failed elements
    fr = [0.0, 0.03, 0.06, 0.1, 0.15, 0.2, 0.3]
    tt = tp.taylor(32, 5, -35)
    ps, ds = [], []
    for f in fr:
        vals, dv = [], []
        for s in range(60):
            m = im.failed_mask(32, f, rng=s)
            wv = bf.delay_and_sum(arr, 0, taper=tt) * m
            vals.append(bf.cut_metrics(th, arr.array_factor(wv, th)).psll_db)
            dv.append(10 * np.log10(bf.directivity(arr, wv, 0) / bf.directivity(arr, bf.delay_and_sum(arr, 0, taper=tt), 0)))
        ps.append(np.mean(vals)); ds.append(np.mean(dv))
    fig, ax = figure(height=2.4)
    ax.plot(np.array(fr) * 100, ps, marker="o", color=SERIES[0], label="largest sidelobe (mean of 60 draws)")
    ax.set_xlabel("failed elements (%)"); ax.set_ylabel("largest sidelobe (dB)")
    ax.set_title("Failed elements (32 elements, −35 dB design)"); ax.legend()
    save(fig, FIG / "failures.pdf")
    RESULTS.update(failure_fracs=fr, failure_psll=ps, failure_dloss=ds)
    macro("FailTenPSLL", ps[fr.index(0.1)]); macro("FailTenD", ds[fr.index(0.1)])

    # coupling bias
    a10 = al.ULA(10, 0.5)
    truth = np.array([-10.0, 12.0])
    cs = [0, 0.05, 0.1, 0.2, 0.3, 0.4]
    bias, fixed = [], []
    for c in cs:
        C = im.coupling_matrix(10, [c * np.exp(0.8j), 0.3 * c])
        e1, e2 = [], []
        for s in range(max(20, trials // 10)):
            X = al.sim.snapshots(a10, truth, snr_db=20, L=500, coupling=C, rng=900 + s)
            e1.append(doa.music(X, a10, 2) - truth)
            e2.append(doa.music(im.decouple(X, C), a10, 2) - truth)
        bias.append(float(np.max(np.abs(np.mean(e1, axis=0)))))
        fixed.append(float(np.max(np.abs(np.mean(e2, axis=0)))))
    fig, ax = figure(height=2.4)
    ax.semilogy(cs, np.maximum(bias, 1e-4), marker="o", color=SERIES[0], label="MUSIC, coupling ignored")
    ax.semilogy(cs, np.maximum(fixed, 1e-4), marker="s", color=SERIES[2], label="MUSIC, measured coupling undone")
    ax.set_xlabel("coupling to nearest neighbour (fraction)"); ax.set_ylabel("systematic angle error (deg)")
    ax.set_title("Coupling between neighbours biases MUSIC"); ax.legend()
    save(fig, FIG / "coupling.pdf")
    RESULTS.update(coupling_c=cs, coupling_bias=bias, coupling_fixed=fixed)
    macro("CouplingBias", bias[cs.index(0.3)])

    # calibration
    g = im.random_gain_phase(10, 1.0, 20.0, rng=4)
    Xc = al.sim.snapshots(a10, [30.0], snr_db=20, L=500, gains=g, rng=1)
    gh = im.calibrate(Xc, a10, 30.0)
    gt = g * np.exp(-1j * np.angle(g[0])); gt /= np.mean(np.abs(gt))
    eb, ea = [], []
    for s in range(max(50, trials // 4)):
        X = al.sim.snapshots(a10, truth, snr_db=10, L=200, gains=g, rng=300 + s)
        eb.append(doa.music(X, a10, 2) - truth)
        ea.append(doa.music(im.apply_calibration(X, gh), a10, 2) - truth)
    RESULTS.update(cal_gain_err=float(np.max(np.abs(gh - gt))),
                   cal_rmse_before=float(np.sqrt(np.mean(np.square(eb)))),
                   cal_rmse_after=float(np.sqrt(np.mean(np.square(ea)))),
                   cal_crb=float(np.sqrt(np.mean(doa.crb_rmse_deg(doa.crb_det(a10, truth, 10, 200)) ** 2))))
    macro("CalGainErr", RESULTS["cal_gain_err"], "{:.3f}")
    macro("CalBefore", RESULTS["cal_rmse_before"], "{:.3f}"); macro("CalAfter", RESULTS["cal_rmse_after"], "{:.3f}")
    macro("CalCRB", RESULTS["cal_crb"], "{:.3f}")

    # position errors
    sig = [0, 0.01, 0.02, 0.05, 0.1]
    a16 = al.ULA(16, 0.5)
    rm = []
    for sg in sig:
        e = []
        for s in range(max(50, trials // 4)):
            pe = im.position_errors(a16, sg, rng=700 + s)
            X = al.sim.snapshots(a16, [-10.0, 12.0], snr_db=20, L=200, positions_error=pe, rng=800 + s)
            e.append(doa.music(X, a16, 2) - truth)
        rm.append(float(np.sqrt(np.mean(np.square(e)))))
    crb16 = float(np.sqrt(np.mean(doa.crb_rmse_deg(doa.crb_det(a16, truth, 20, 200)) ** 2)))
    fig, ax = figure(height=2.4)
    ax.semilogy(sig, rm, marker="o", color=SERIES[0], label="MUSIC rms error")
    ax.axhline(crb16, color=REFERENCE, ls="--", lw=1, label="Cramér–Rao bound (perfect array)")
    ax.set_xlabel("element position error σ (wavelengths)"); ax.set_ylabel("rms angle error (deg)")
    ax.set_title("Misplaced elements (16 elements, SNR 20 dB)"); ax.legend()
    save(fig, FIG / "positions.pdf")
    RESULTS.update(pos_sigma=sig, pos_rmse=rm, pos_crb=crb16)
    macro("PosFive", rm[sig.index(0.05)], "{:.3f}"); macro("PosCRB", crb16, "{:.3f}")


def wideband_fig() -> None:
    arr = al.ULA(32, 0.5)
    f0 = arr.freq
    fr = np.linspace(0.9, 1.1, 41)
    fig, (a1, a2) = figure(2, 1, width=7.0, height=2.8)
    for i, t0 in enumerate([15.0, 30.0, 45.0, 60.0]):
        sq = wb.beam_squint(arr, t0, f0 * fr, "phase")
        a1.plot(fr * 100 - 100, sq - t0, color=SERIES[i], label=f"steered to {t0:g}°")
        a1.plot(fr[::8] * 100 - 100, wb.predicted_squint(t0, f0, f0 * fr[::8]) - t0, ls="none", marker="o",
                mfc="none", color=REFERENCE, ms=3, label="dispersion formula" if i == 0 else None)
    a1.set_xlabel("frequency offset (%)"); a1.set_ylabel("beam shift, squint (deg)")
    a1.set_title("Phase steering: the beam moves"); a1.legend(fontsize=7)
    a2.plot(fr * 100 - 100, wb.gain_at_target(arr, 45, f0 * fr, "phase"), color=SERIES[0], label="phase shifters")
    a2.plot(fr * 100 - 100, wb.gain_at_target(arr, 45, f0 * fr, "ttd"), color=SERIES[2], ls="--", label="true-time delay")
    a2.set_xlabel("frequency offset (%)"); a2.set_ylabel("strength toward 45° (dB)"); a2.set_ylim(-25, 1)
    a2.set_title("Strength toward 45°"); a2.legend(fontsize=7)
    save(fig, FIG / "wideband.pdf")
    sq = wb.beam_squint(arr, 45, [0.9 * f0, 1.1 * f0])
    RESULTS.update(squint_45_lo=float(sq[0] - 45), squint_45_hi=float(sq[1] - 45),
                   squint_loss_45_db=float(wb.gain_at_target(arr, 45, [1.1 * f0])[0]))
    macro("SquintLo", sq[0] - 45); macro("SquintHi", sq[1] - 45); macro("SquintLoss", RESULTS["squint_loss_45_db"])


def gate_table() -> None:
    lines = [r"\begin{tabular}{p{4.3cm}p{3.2cm}p{2.8cm}p{3.4cm}c}\toprule",
             r"What is checked & Compared against & Pass threshold & Measured & Pass\\\midrule"]
    esc = lambda s: (s.replace("{", r"\{").replace("}", r"\}").replace("%", r"\%").replace("λ", r"$\lambda$").replace("θ0", r"$\theta_0$")
                     .replace("θ", r"$\theta$").replace("∈", r"$\in$").replace("≥", r"$\geq$")
                     .replace("±", r"$\pm$").replace("−", "-").replace("°", r"$^\circ$")
                     .replace("n̄", r"$\bar n$").replace("≈", r"$\approx$").replace("~", r"$\sim$")
                     .replace("–", "--").replace("é", r"\'e"))
    for g in GATES:
        lines.append(" & ".join(esc(x) for x in (g["test"], g["reference"], g["threshold"], g["measured"]))
                     + (r" & \checkmark\\" if g["pass"] else r" & \textbf{FAIL}\\"))
    lines.append(r"\bottomrule\end{tabular}")
    (GEN / "gate_table.tex").write_text("\n".join(lines) + "\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--quick", action="store_true", help="fewer Monte Carlo trials")
    args = ap.parse_args()
    trials = 100 if args.quick else 500
    FIG.mkdir(parents=True, exist_ok=True)
    GEN.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    for step in (patterns, tapers, elements_nulls_2d, lambda: adaptive(trials), lambda: doa_figs(trials),
                 lambda: impairments_figs(trials), wideband_fig):
        s = time.time()
        step()
        print(f"  {getattr(step, '__name__', 'step'):>20s}  {time.time() - s:6.1f} s", flush=True)
    gate_table()
    RESULTS["gates"] = GATES
    RESULTS["trials"] = trials
    RESULTS["arraylab_version"] = al.__version__
    macro("NGates", len(GATES), "{:d}")
    macro("NPassed", sum(g["pass"] for g in GATES), "{:d}")
    (ROOT / "validation" / "results.json").write_text(json.dumps(RESULTS, indent=1, default=float))
    (GEN / "results.tex").write_text("% generated by validation/run_all.py - do not edit\n" + "".join(
        f"\\newcommand{{\\{k}}}{{{v}}}\n" for k, v in sorted(MACROS.items())))
    print(f"{sum(g['pass'] for g in GATES)}/{len(GATES)} gates passed in {time.time() - t0:.0f} s")
    for g in GATES:
        print(("PASS " if g["pass"] else "FAIL ") + g["test"] + ": " + g["measured"])
    if not all(g["pass"] for g in GATES):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
