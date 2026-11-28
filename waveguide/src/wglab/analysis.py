"""Overlaps, powers and fits (BACKGROUND.md §8, §11)."""

from __future__ import annotations

import numpy as np
from scipy.optimize import curve_fit


def _field(mode_or_array):
    return mode_or_array.field if hasattr(mode_or_array, "field") else np.asarray(mode_or_array)


def overlap(A, mode) -> float:
    """Normalised overlap η = |∫A ψ* dx|² / (∫|A|² dx ∫|ψ|² dx) ∈ [0, 1]."""
    A = np.asarray(A)
    psi = _field(mode)
    num = np.abs(np.vdot(psi, A)) ** 2
    den = np.vdot(A, A).real * np.vdot(psi, psi).real
    return float(num / den) if den > 0 else 0.0


def coupled_power(A, mode, dx: float) -> float:
    """Power carried by ``mode`` in field ``A``: |∫A ψ* dx|² / ∫|ψ|² dx
    (absolute, not normalised by the power of A)."""
    psi = _field(mode)
    return float(np.abs(np.vdot(psi, A) * dx) ** 2 / (np.vdot(psi, psi).real * dx))


def power(A, dx: float) -> float:
    return float(np.sum(np.abs(A) ** 2) * dx)


def power_in_region(A, grid, xmin: float, xmax: float) -> float:
    """∫_{xmin}^{xmax} |A|² dx (sample-wise)."""
    x = grid.x if hasattr(grid, "x") else np.asarray(grid)
    sel = (x >= xmin) & (x <= xmax)
    return float(np.sum(np.abs(np.asarray(A)[..., sel]) ** 2) * (x[1] - x[0]))


def transfer_curve(result, region_left, region_right, normalize: bool = True):
    """Power in two x-regions vs z from a PropagationResult.

    Returns ``(z, P1, P2)``; normalised to the launched power by default.
    """
    x = result.x
    dx = x[1] - x[0]
    I = np.abs(result.fields) ** 2
    s1 = (x >= region_left[0]) & (x <= region_left[1])
    s2 = (x >= region_right[0]) & (x <= region_right[1])
    P1 = I[:, s1].sum(axis=1) * dx
    P2 = I[:, s2].sum(axis=1) * dx
    if normalize:
        p0 = I[0].sum() * dx
        P1, P2 = P1 / p0, P2 / p0
    return result.z.copy(), P1, P2


def _sin2_model(z, amp, Lc, phase, offset):
    return amp * np.sin(np.pi * z / (2 * Lc) + phase) ** 2 + offset


def fit_coupling_length(z, P2, Lc_guess: float | None = None, return_params: bool = False):
    """Fit P2(z) = a·sin²(πz/(2Lc) + φ) + c and return L_c.

    The amplitude, phase and offset are free so that imperfect launch conditions
    (a launch field that is not exactly an equal supermode mix) do not bias L_c,
    which is set only by the beating period. The initial guess comes from the
    dominant FFT frequency of P2.
    """
    z = np.asarray(z, float)
    P2 = np.asarray(P2, float)
    if Lc_guess is None:
        y = P2 - P2.mean()
        dzs = z[1] - z[0]
        nfft = 16 * z.size
        F = np.abs(np.fft.rfft(y * np.hanning(y.size), nfft))
        f = np.fft.rfftfreq(nfft, dzs)
        k = int(np.argmax(F[1:])) + 1
        period = 1 / f[k]  # P2 period = 2 Lc
        Lc_guess = period / 2
    p0 = [max(P2.max() - P2.min(), 1e-3), Lc_guess, 0.0, P2.min()]
    popt, _ = curve_fit(_sin2_model, z, P2, p0=p0, maxfev=20000)
    Lc = abs(popt[1])
    return (Lc, popt) if return_params else Lc


def excess_loss_db(etas) -> float:
    """Excess loss −10 log10(Σ η_i) for output fractions η_i of the input power."""
    return float(-10 * np.log10(np.sum(etas)))


def imbalance_db(eta1: float, eta2: float) -> float:
    """|10 log10(η1/η2)|: how unevenly a splitter divides the light."""
    return float(abs(10 * np.log10(eta1 / eta2)))


def convergence_order(hs, errors) -> float:
    """Slope of log(error) vs log(h) (least squares)."""
    return float(np.polyfit(np.log(hs), np.log(np.abs(errors)), 1)[0])


def linear_r2(x, y) -> tuple[float, float, float]:
    """Least-squares line y = a x + b; returns (a, b, R²)."""
    a, b = np.polyfit(x, y, 1)
    yhat = a * np.asarray(x) + b
    ss_res = np.sum((np.asarray(y) - yhat) ** 2)
    ss_tot = np.sum((np.asarray(y) - np.mean(y)) ** 2)
    return float(a), float(b), float(1 - ss_res / ss_tot)


def phase_rate(z, A_series, mode) -> float:
    """Rate dφ/dz of the projection of fields ``A_series`` onto ``mode``."""
    psi = _field(mode)
    c = np.array([np.vdot(psi, A) for A in A_series])
    ph = np.unwrap(np.angle(c))
    return float(np.polyfit(z, ph, 1)[0])
