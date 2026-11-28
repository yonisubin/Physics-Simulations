"""The validation suite V1–V15 (spec §8) as plain functions.

Each check returns a :class:`Check`. The pytest suite asserts ``check.passed``
and ``python -m wglab validate`` prints them as a table, so the numbers in the
README come from exactly the code the tests run.
"""

from __future__ import annotations

import time
import warnings
from dataclasses import dataclass, field

import numpy as np

from . import analysis as an
from . import analytic
from .bpm import gaussian_beam, propagate
from .geometry import Slab, Uniform
from .grid import Grid1D, Grid2D
from .modesolver import solve_modes_1d, solve_modes_2d
from .reference import F1, F2, N_CLAD, N_CORE, R1_RADII, S1, S2, WAVELENGTH, coupler
from . import studies

LAM = WAVELENGTH


@dataclass
class Check:
    id: str
    name: str
    measured: str
    criterion: str
    passed: bool
    seconds: float = 0.0
    data: dict = field(default_factory=dict, repr=False)

    def row(self) -> str:
        mark = "PASS" if self.passed else "FAIL"
        return f"{self.id:<4} {mark:<5} {self.name:<42} {self.measured:<34} {self.criterion}"


def _quiet():
    w = warnings.catch_warnings()
    w.__enter__()
    warnings.simplefilter("ignore", RuntimeWarning)
    return w


def _timed(fn):
    def wrapper(*a, **k):
        t = time.perf_counter()
        w = _quiet()
        try:
            c = fn(*a, **k)
        finally:
            w.__exit__(None, None, None)
        c.seconds = time.perf_counter() - t
        return c
    wrapper.__name__ = fn.__name__
    wrapper.__doc__ = fn.__doc__
    return wrapper


REF_H = 0.05  # reference grid spacing (µm)


def _slab_grid(width, h=REF_H):
    half = width / 2 + 25.0
    return Grid1D.from_spacing(-half, half, h)


# --------------------------------------------------------------------------- mode solver

@_timed
def v1_slab_neff() -> Check:
    """Slab TE n_eff (S1, S2) vs analytic at the reference grid."""
    errs = []
    for s in (S1, S2):
        g = _slab_grid(s.width)
        num = [m.neff for m in solve_modes_1d(s, g, LAM, num_modes=6)]
        ex = analytic.slab_te_neff(s.width, N_CORE, N_CLAD, LAM)
        assert len(num) == len(ex)
        errs += [abs(a - b) for a, b in zip(num, ex)]
    e = max(errs)
    return Check("V1", "Slab TE n_eff vs analytic (S1, S2)", f"max |Δn_eff| = {e:.1e}", "< 1e-5", e < 1e-5,
                 data={"errors": errs})


@_timed
def v2_slab_field() -> Check:
    """Slab mode fields vs analytic: overlap."""
    etas = []
    for s in (S1, S2):
        g = _slab_grid(s.width)
        for i, m in enumerate(solve_modes_1d(s, g, LAM, num_modes=6)):
            etas.append(an.overlap(m.field, analytic.slab_te_field(i, s.width, N_CORE, N_CLAD, LAM, g.x)))
    e = min(etas)
    return Check("V2", "Slab mode field vs analytic", f"min η = {e:.7f}", "> 0.9999", e > 0.9999,
                 data={"etas": etas})


#: a slab whose width (≈12.07 µm) is incommensurate with every grid spacing, so
#: its edges fall at arbitrary positions inside cells. (S2's 12 µm is an exact
#: multiple of every h tried, which would hide staircasing errors by luck.)
MISALIGNED_SLAB = Slab(12.0 * np.sqrt(1.0123), N_CORE, N_CLAD)
CONVERGENCE_HS = tuple(0.2 / 2 ** np.linspace(0, 5, 16))


def mode_convergence(hs=CONVERGENCE_HS, smoothing=True, slab=MISALIGNED_SLAB, offset=0.0):
    """|Δn_eff| of every mode of ``slab`` vs grid spacing ``hs``.

    Returns ``(hs, errors)`` with ``errors[i, m]`` for grid ``i`` and mode ``m``.
    """
    ex = analytic.slab_te_neff(slab.width, N_CORE, N_CLAD, LAM)
    errs = []
    for h in hs:
        half = slab.width / 2 + 28.0
        n = int(round(2 * half / h)) + 1
        g = Grid1D(np.linspace(-half, half, n) + offset)
        ms = solve_modes_1d(slab, g, LAM, num_modes=6, smoothing=smoothing)
        errs.append([abs(m.neff - e) for m, e in zip(ms, ex)])
    return np.array(hs), np.array(errs)


@_timed
def v3_convergence_order() -> Check:
    """Mode solver convergence order with sub-pixel smoothing."""
    hs, errs = mode_convergence()
    ps = [an.convergence_order(hs, errs[:, m]) for m in range(errs.shape[1])]
    ok = all(1.8 <= p <= 2.2 for p in ps)
    return Check("V3", "Mode solver convergence order (3 modes)", "slopes " + ", ".join(f"{p:.2f}" for p in ps),
                 "in [1.8, 2.2]", ok, data={"hs": hs, "errors": errs, "slopes": ps})


def _fiber_errors(fiber, half, n, lmax=3):
    g = Grid2D.from_extent(-half, half, n)
    ms = solve_modes_2d(fiber, g, LAM, num_modes=8)
    out = {}
    for l in range(lmax):
        for mm, ne in enumerate(analytic.fiber_lp_neff(fiber.radius, fiber.n_core, fiber.n_clad, LAM, l)):
            nums = np.array([np.real(m.neff) for m in ms])
            if nums.size:
                out[f"LP{l}{mm + 1}"] = float(np.min(np.abs(nums - ne)))
    return ms, out


@_timed
def v4_fiber_neff() -> Check:
    """Fiber LP01 (F1) and LP01, LP11 (F2) n_eff vs analytic."""
    _, e1 = _fiber_errors(F1, 16.0, 200)
    _, e2 = _fiber_errors(F2, 20.0, 220)
    errs = {"F1 LP01": e1["LP01"], "F2 LP01": e2["LP01"], "F2 LP11": e2["LP11"]}
    e = max(errs.values())
    return Check("V4", "Fiber LP01/LP11 n_eff vs analytic (F1, F2)", f"max |Δn_eff| = {e:.1e}", "< 1e-4",
                 e < 1e-4, data=errs)


@_timed
def v5_lp11_degeneracy() -> Check:
    """LP11 pair degenerate by symmetry."""
    g = Grid2D.from_extent(-20, 20, 220)
    ms = solve_modes_2d(F2, g, LAM, num_modes=4)
    d = abs(np.real(ms[1].neff) - np.real(ms[2].neff))
    return Check("V5", "LP11 degeneracy (F2)", f"|Δn_eff| = {d:.1e}", "< 1e-6", d < 1e-6)


# --------------------------------------------------------------------------- BPM

@_timed
def v6_stationarity() -> Check:
    """Launch the S1 mode, propagate 5 mm: overlap with launch."""
    g = _slab_grid(4.0)
    m = solve_modes_1d(S1, g, LAM)[0]
    rc = propagate(S1, g, LAM, m.field, 5000.0, 1.0, method="cn", sample_every=1000)
    rs = propagate(S1, g, LAM, m.field, 5000.0, 0.25, method="ssf", sample_every=5000)
    ec, es = an.overlap(rc.final, m), an.overlap(rs.final, m)
    e = min(ec, es)
    return Check("V6", "Mode stationarity, 5 mm (CN, SSF)", f"η = {ec:.9f} / {es:.6f}", "> 0.999", e > 0.999)


@_timed
def v7_phase_rate() -> Check:
    """Observed phase rate of a launched mode vs (β² − k̄²)/(2k̄)."""
    g = _slab_grid(4.0)
    m = solve_modes_1d(S1, g, LAM)[0]
    n_ref = N_CLAD
    kb = 2 * np.pi / LAM * n_ref
    r = propagate(S1, g, LAM, m.field, 2000.0, 0.05, n_ref=n_ref, boundary="dirichlet", sample_every=400)
    rate = an.phase_rate(r.z, r.fields, m)
    expect = (m.beta ** 2 - kb ** 2) / (2 * kb)
    rel = abs(rate / expect - 1)
    return Check("V7", "BPM phase rate (CN)", f"rel. error = {rel:.1e}", "< 1e-6", rel < 1e-6)


@_timed
def v8_power_conservation() -> Check:
    """CN with Dirichlet walls and real n conserves power."""
    g = _slab_grid(4.0)
    A0 = gaussian_beam(g.x, 1.5, 2.0, 1.0)
    r = propagate(S1, g, LAM, A0, 3000.0, 1.0, n_ref=1.455, boundary="dirichlet", sample_every=10)
    drift = float(np.max(np.abs(r.power / r.power[0] - 1)))
    return Check("V8", "Power conservation (CN, Dirichlet)", f"max drift = {drift:.1e}", "< 1e-10", drift < 1e-10)


def boundary_reflection(method="cn", boundary="tbc", z_end=2500.0):
    """Tilted Gaussian (5°) aimed at the edge of a uniform window: fraction of
    power still in the window after the beam has left (= reflected)."""
    g = Grid1D.from_spacing(-40, 40, 0.1)
    A0 = gaussian_beam(g.x, -10.0, 10.0, 5.0, LAM, N_CLAD)
    r = propagate(Uniform(N_CLAD), g, LAM, A0, z_end, 1.0, n_ref=N_CLAD, method=method, boundary=boundary,
                  sample_every=10)
    return float(r.power[-1] / r.power[0]), r


@_timed
def v9_boundaries() -> Check:
    rt, _ = boundary_reflection("cn", "tbc")
    ra, _ = boundary_reflection("ssf", "absorber")
    rd, _ = boundary_reflection("cn", "dirichlet")
    ok = rt < 1e-4 and ra < 1e-3
    return Check("V9", "Boundary absorption (tilted beam)", f"TBC {rt:.1e}, absorber {ra:.1e}",
                 "< 1e-4 (TBC), < 1e-3 (abs.)", ok, data={"tbc": rt, "absorber": ra, "dirichlet": rd})


@_timed
def v10_cn_vs_ssf() -> Check:
    """CN and SSF agree on the C1 coupler (gap 3 µm) after one L_c."""
    dc = coupler(3.0)
    g = Grid1D.from_spacing(-40, 40, REF_H)
    sm = solve_modes_1d(dc, g, LAM)
    Lc = analytic.coupling_length(sm[0].beta, sm[1].beta)
    launch = solve_modes_1d(dc.guide(0), g, LAM)[0]
    rc = propagate(dc, g, LAM, launch.field, Lc, 0.25, method="cn", sample_every=10 ** 6)
    rs = propagate(dc, g, LAM, launch.field, Lc, 0.25, method="ssf", sample_every=10 ** 6)
    e = an.overlap(rs.final, rc.final)
    return Check("V10", "CN vs SSF agreement (C1, g = 3 µm)", f"η = {e:.6f}", "> 0.999", e > 0.999)


def dz_convergence(method, dzs=(2.0, 1.0, 0.5, 0.25), z_end=400.0):
    """Relative error of the guided supermode amplitudes after ``z_end`` on the
    C1 coupler (g = 3 µm), against a reference with 32× smaller steps.

    The launch is the isolated left-guide mode, which is *not* an eigenmode of
    the coupler, so SSF's splitting error is exercised. The error is measured on
    the guided content: the ~1e-3 of power that radiates contains components so
    stiff (|k_x| Δz²/k̄ ≫ 1) that no practical Δz resolves them, and they would
    otherwise mask the asymptotic order.
    """
    dc = coupler(3.0)
    g = Grid1D.from_spacing(-30, 30, 0.1)
    sm = solve_modes_1d(dc, g, LAM)
    F = np.array([m.field for m in sm[:2]])
    A0 = solve_modes_1d(dc.guide(0), g, LAM)[0].field
    kw = dict(method=method, n_ref=1.455, sample_every=10 ** 6)
    amp = lambda A: F @ A * g.dx  # noqa: E731
    ref = amp(propagate(dc, g, LAM, A0, z_end, dzs[-1] / 32, **kw).final)
    errs = [np.linalg.norm(amp(propagate(dc, g, LAM, A0, z_end, d, **kw).final) - ref) / np.linalg.norm(ref)
            for d in dzs]
    return np.array(dzs), np.array(errs)


@_timed
def v11_dz_convergence() -> Check:
    dc, ec = dz_convergence("cn")
    ds, es = dz_convergence("ssf")
    pc, ps = an.convergence_order(dc, ec), an.convergence_order(ds, es)
    ok = 1.8 <= pc <= 2.2 and 1.8 <= ps <= 2.2
    return Check("V11", "BPM Δz convergence order", f"CN {pc:.2f}, SSF {ps:.2f}", "≈ 2 (in [1.8, 2.2])", ok,
                 data={"dz": dc, "cn": ec, "ssf": es})


# --------------------------------------------------------------------------- devices

@_timed
def v12_coupler_lc(gaps=(2.0, 3.0, 4.0)) -> Check:
    errs = {g: studies.coupler_study(g)["rel_err"] for g in gaps}
    e = max(abs(v) for v in errs.values())
    return Check("V12", "Coupler L_c: BPM vs mode solver (C1)", f"max |ΔL_c|/L_c = {100 * e:.3f} %", "< 1 %",
                 e < 0.01, data=errs)


@_timed
def v13_gap_dependence() -> Check:
    sw = studies.coupler_lc_sweep([2.0, 2.5, 3.0, 3.5, 4.0])
    r2 = sw["fit"][2]
    return Check("V13", "ln L_c vs gap is linear", f"R² = {r2:.5f}", "> 0.99", r2 > 0.99, data=sw)


@_timed
def v14_mmi() -> Check:
    s = studies.mmi_study()
    dev_vs_3lpi8 = s["L_bpm"] / s["L_pred"] - 1
    dev_vs_mpa = s["L_bpm"] / s["L_mpa"] - 1
    ok = s["imbalance_db"] < 0.1 and s["excess_loss_db"] < 0.5 and abs(dev_vs_mpa) < 0.02
    return Check("V14", "MMI 1×2 self-imaging (M1)",
                 f"imb {s['imbalance_db']:.3f} dB, loss {s['excess_loss_db']:.2f} dB, "
                 f"L_opt {100 * dev_vs_mpa:+.1f}% vs exact mode sum ({100 * dev_vs_3lpi8:+.1f}% vs 3Lπ/8)",
                 "imb < 0.1 dB, loss < 0.5 dB, L_opt ±2 %*", ok,
                 data={k: s[k] for k in ("L_pred", "L_mpa", "L_bpm", "imbalance_db", "excess_loss_db")})


@_timed
def v15_bend_loss(radii=R1_RADII) -> Check:
    losses = np.array([studies.bend_study(R)["loss_db_per_mm"] for R in radii])
    mono = bool(np.all(np.diff(losses) < 0))
    _, _, r2 = an.linear_r2(np.array(radii), np.log(losses))
    ok = mono and r2 > 0.98
    return Check("V15", "Bend loss vs radius (R1)", f"monotonic: {mono}, ln-linear R² = {r2:.4f}",
                 "monotonic, R² > 0.98", ok, data={"radii": np.array(radii), "loss_db_per_mm": losses})


FAST = [v1_slab_neff, v2_slab_field, v3_convergence_order, v5_lp11_degeneracy, v6_stationarity, v7_phase_rate,
        v8_power_conservation, v9_boundaries, v10_cn_vs_ssf]
SLOW = [v4_fiber_neff, v11_dz_convergence, v12_coupler_lc, v13_gap_dependence, v14_mmi, v15_bend_loss]
ALL = sorted(FAST + SLOW, key=lambda f: int(f.__name__.split("_")[0][1:]))


def run_all(checks=None, verbose: bool = True) -> list[Check]:
    checks = ALL if checks is None else checks
    out = []
    if verbose:
        print(f"{'ID':<4} {'':<5} {'Test':<42} {'Measured':<34} Criterion")
        print("-" * 118)
    for fn in checks:
        c = fn()
        out.append(c)
        if verbose:
            print(c.row() + f"   ({c.seconds:.1f}s)", flush=True)
    if verbose:
        n = sum(c.passed for c in out)
        print("-" * 118)
        print(f"{n}/{len(out)} checks passed")
    return out


def markdown_table(checks: list[Check]) -> str:
    lines = ["| ID | Test | Measured | Criterion | Result |", "|---|---|---|---|---|"]
    for c in checks:
        lines.append(f"| {c.id} | {c.name} | {c.measured} | {c.criterion} | {'✅' if c.passed else '❌'} |")
    return "\n".join(lines)
