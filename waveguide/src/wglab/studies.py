"""Device-level studies shared by the examples, the validation suite and the
gallery. Each returns a plain dict so results are easy to plot and save."""

from __future__ import annotations

import warnings

import numpy as np

from . import analysis as an
from . import analytic
from .bpm import propagate
from .geometry import BendEquivalent, Slab
from .grid import Grid1D
from .modesolver import solve_modes_1d
from .reference import N_CLAD, N_CORE, S1, WAVELENGTH, coupler, mmi_1x2, y_branch


def _mode(profile, grid, wl=WAVELENGTH):
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        return solve_modes_1d(profile, grid, wl)[0]


# ----------------------------------------------------------------------------- coupler

def coupler_study(gap: float, h: float = 0.05, n_lc: float = 2.2, steps_per_lc: int = 400,
                  method: str = "cn", window: float = 40.0, wavelength: float = WAVELENGTH,
                  sample_every: int = 4) -> dict:
    """Predict L_c from the supermodes and measure it with BPM (BACKGROUND.md §8)."""
    dc = coupler(gap)
    g = Grid1D.from_spacing(-window, window, h)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        sm = solve_modes_1d(dc, g, wavelength, num_modes=4)
    Lc_pred = analytic.coupling_length(sm[0].beta, sm[1].beta)
    launch = _mode(dc.guide(0), g, wavelength)
    res = propagate(dc, g, wavelength, launch.field, n_lc * Lc_pred, Lc_pred / steps_per_lc,
                    method=method, sample_every=sample_every)
    z, P1, P2 = an.transfer_curve(res, (-window, 0), (0, window))
    Lc_fit = an.fit_coupling_length(z, P2, Lc_guess=Lc_pred)
    return {"gap": gap, "profile": dc, "grid": g, "supermodes": sm, "launch": launch, "Lc_pred": Lc_pred,
            "Lc_fit": Lc_fit, "result": res, "z": z, "P1": P1, "P2": P2,
            "rel_err": Lc_fit / Lc_pred - 1}


def coupler_lc_sweep(gaps, h: float = 0.05) -> dict:
    """L_c vs gap from the mode solver and from BPM fits."""
    pred, fit = [], []
    for gp in gaps:
        s = coupler_study(gp, h=h, steps_per_lc=200, sample_every=4)
        pred.append(s["Lc_pred"])
        fit.append(s["Lc_fit"])
    pred, fit = np.array(pred), np.array(fit)
    return {"gaps": np.array(gaps, float), "Lc_pred": pred, "Lc_fit": fit,
            "fit": an.linear_r2(gaps, np.log(fit))}


# ----------------------------------------------------------------------------- MMI

def mmi_study(width: float = 20.0, h: float = 0.05, dz: float = 0.5, wavelength: float = WAVELENGTH) -> dict:
    """1×2 MMI self-imaging.

    * Predicts the length 3L_π/8 (Soldano & Pennings) and, independently, the
      optimum from an exact modal-propagation analysis (MPA) with the
      mode solver's β values.
    * Runs BPM through an over-long MMI section and tracks the power that would
      couple into the two output guides at every z, giving the BPM optimum.
    * Simulates the actual device at the predicted length and reports
      imbalance and excess loss from overlaps (BACKGROUND.md §11).
    """
    We = analytic.mmi_effective_width(width, N_CORE, N_CLAD, wavelength)
    Lpi = analytic.mmi_L_pi(We, N_CORE, wavelength)
    L_pred = 3 * Lpi / 8
    xo = We / 4
    window = width / 2 + 25
    g = Grid1D.from_spacing(-window, window, h)
    inp = _mode(Slab(4.0, N_CORE, N_CLAD), g, wavelength)
    out1 = _mode(Slab(4.0, N_CORE, N_CLAD, -xo), g, wavelength)
    out2 = _mode(Slab(4.0, N_CORE, N_CLAD, +xo), g, wavelength)

    # exact modal propagation analysis
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        mm = solve_modes_1d(Slab(width, N_CORE, N_CLAD), g, wavelength, num_modes=20)
    F = np.array([m.field for m in mm])
    b = np.array([m.beta for m in mm])
    c = F @ inp.field * g.dx
    Ls = np.linspace(0.5 * L_pred, 1.6 * L_pred, 600)
    eta_mpa = []
    for L in Ls:
        Af = (c * np.exp(1j * (b - b[0]) * L)) @ F
        eta_mpa.append(an.coupled_power(Af, out1, g.dx) + an.coupled_power(Af, out2, g.dx))
    eta_mpa = np.array(eta_mpa)
    L_mpa = float(Ls[np.argmax(eta_mpa)])

    # BPM through a long MMI section
    acc = 30.0
    long = mmi_1x2(1.7 * L_pred, width, out_offset=xo, access_length=acc)
    res_long = propagate(long, g, wavelength, inp.field, acc + 1.7 * L_pred, dz, sample_every=2)
    zm = res_long.z - acc
    p0 = res_long.power[0]
    e1 = np.array([an.coupled_power(A, out1, g.dx) for A in res_long.fields]) / p0
    e2 = np.array([an.coupled_power(A, out2, g.dx) for A in res_long.fields]) / p0
    sel = (zm > 0.6 * L_pred) & (zm < 1.5 * L_pred)
    L_bpm = float(zm[sel][np.argmax((e1 + e2)[sel])])

    # the real device at the predicted length
    dev = mmi_1x2(L_pred, width, out_offset=xo)
    res_dev = propagate(dev, g, wavelength, inp.field, dev.total_length, dz, sample_every=4)
    d1 = an.coupled_power(res_dev.final, out1, g.dx) / res_dev.power[0]
    d2 = an.coupled_power(res_dev.final, out2, g.dx) / res_dev.power[0]
    return {"width": width, "We": We, "Lpi": Lpi, "L_pred": L_pred, "L_mpa": L_mpa, "L_bpm": L_bpm,
            "out_offset": xo, "mpa_L": Ls, "mpa_eta": eta_mpa, "mode_powers": np.abs(c) ** 2,
            "mmi_modes": mm, "grid": g, "result_long": res_long, "z_mmi": zm, "eta1": e1, "eta2": e2,
            "device": dev, "result_device": res_dev, "dev_eta": (d1, d2),
            "imbalance_db": an.imbalance_db(d1, d2), "excess_loss_db": an.excess_loss_db([d1, d2])}


# ----------------------------------------------------------------------------- Y-branch

def y_branch_study(half_angle: float, h: float = 0.05, dz: float = 0.5, separation: float = 20.0,
                   wavelength: float = WAVELENGTH, sample_every: int = 10) -> dict:
    """Excess loss of a Y-branch with straight diverging arms.

    The loss is measured while the arms are still diverging (where their
    centres are ``separation`` apart), by overlap with the arm modes *tilted*
    by ±half_angle. Ending the arms with an abrupt turn to parallel would add a
    second scatterer whose radiation interferes with that from the split point,
    making the result depend on where the turn is placed.
    """
    yb = y_branch(half_angle, separation, input_length=100.0, output_length=0.0)
    window = separation / 2 + 30
    g = Grid1D.from_spacing(-window, window, h)
    inp = _mode(S1, g, wavelength)
    res = propagate(yb, g, wavelength, inp.field, yb.total_length, dz, sample_every=sample_every)
    c = separation / 2
    kx = 2 * np.pi / wavelength * inp.neff * np.sin(np.radians(half_angle))
    etas = []
    for sgn in (-1, 1):
        psi = np.interp(g.x - sgn * c, g.x, inp.field) * np.exp(1j * sgn * kx * g.x)
        etas.append(an.coupled_power(res.final, psi, g.dx) / res.power[0])
    e1, e2 = etas
    return {"half_angle": half_angle, "profile": yb, "result": res, "eta": (e1, e2),
            "excess_loss_db": an.excess_loss_db([e1, e2]), "imbalance_db": an.imbalance_db(e1, e2)}


# ----------------------------------------------------------------------------- bends

def bend_study(radius: float, z_end: float = 4000.0, h: float = 0.05, dz: float = 1.0,
               window=(-30.0, 60.0), wavelength: float = WAVELENGTH, sample_every: int = 20) -> dict:
    """Bend loss from the decay of guided power in the conformally mapped guide
    (BACKGROUND.md §10). The loss rate is fitted over the second half of the
    run, after the launched straight-guide mode has settled into the bend mode."""
    g = Grid1D.from_spacing(window[0], window[1], h)
    m = _mode(S1, g, wavelength)
    bend = BendEquivalent(S1, radius)
    res = propagate(bend, g, wavelength, m.field, z_end, dz, n_ref=m.neff, boundary="tbc",
                    sample_every=sample_every)
    core = (res.x > -6) & (res.x < 8)
    P = np.sum(np.abs(res.fields[:, core]) ** 2, axis=1) * g.dx
    sel = res.z >= z_end / 2
    slope = np.polyfit(res.z[sel], np.log(P[sel]), 1)[0]
    loss_db_per_mm = float(-slope * 1e3 * 10 / np.log(10))
    return {"radius": radius, "result": res, "P_core": P, "loss_db_per_mm": loss_db_per_mm,
            "loss_db_per_90deg": loss_db_per_mm * (np.pi / 2 * radius) / 1e3, "profile": bend, "grid": g}
