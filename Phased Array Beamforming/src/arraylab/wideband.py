r"""Wideband steering: phase shifters versus true-time delay (stretch goal).

A phase shifter applies a fixed phase :math:`\alpha_n = k_0 x_n\sin\theta_0` designed at the
centre frequency :math:`f_0`. At another frequency f the phasors align where
:math:`k x_n\sin\theta = k_0 x_n\sin\theta_0`, so the beam *squints*:

.. math:: \sin\theta_{\text{peak}}(f) = \frac{f_0}{f}\sin\theta_0
          \quad\Rightarrow\quad \Delta(\sin\theta) \approx -\frac{\Delta f}{f_0}\sin\theta_0

True-time delay applies :math:`\tau_n = x_n\sin\theta_0/c`, i.e. phase
:math:`2\pi f\tau_n` that scales with frequency, so the beam stays at :math:`\theta_0`
across the band. Squint is negligible at broadside and grows with scan angle and fractional bandwidth.
"""

from __future__ import annotations

from typing import Sequence

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.optimize import minimize_scalar

from .constants import C0
from .geometry import Array

__all__ = ["steering_weights", "pattern_vs_frequency", "beam_peak", "beam_squint",
           "predicted_squint", "gain_at_target", "time_delays"]


def steering_weights(arr: Array, theta0: float, freq: float, mode: str = "phase",
                     taper: ArrayLike | None = None, phi0: float = 0.0) -> NDArray[np.complex128]:
    r"""Weights applied at frequency ``freq`` for a beam designed at ``arr.freq``.

    ``mode="phase"``: :math:`w_n = t_n e^{\,jk_0\mathbf{p}_n\cdot\mathbf{u}_0}` (frequency independent).
    ``mode="ttd"``: :math:`w_n = t_n e^{\,j2\pi f\,\tau_n}`, :math:`\tau_n = \mathbf{p}_n\cdot\mathbf{u}_0/c`.
    """
    if mode not in ("phase", "ttd"):
        raise ValueError("mode must be 'phase' or 'ttd'")
    t = np.ones(arr.n) if taper is None else np.asarray(taper, float)
    f_design = arr.freq if mode == "phase" else freq
    return t * arr.copy_with(freq=f_design).steer(theta0, phi0)


def pattern_vs_frequency(arr: Array, theta0: float, freqs: Sequence[float], mode: str = "phase",
                         theta: ArrayLike = np.linspace(-90, 90, 3601),
                         taper: ArrayLike | None = None) -> NDArray[np.complex128]:
    """Array factor (rows = frequencies) normalized to unit gain at the design point."""
    th = np.asarray(theta, float)
    norm = (np.ones(arr.n) if taper is None else np.asarray(taper, float)).sum()
    rows = []
    for f in freqs:
        af = arr.copy_with(freq=f)
        rows.append(af.array_factor(steering_weights(arr, theta0, f, mode, taper), th) / norm)
    return np.array(rows)


def beam_peak(arr: Array, theta0: float, freq: float, mode: str = "phase",
              taper: ArrayLike | None = None) -> float:
    """Main-beam direction (deg) at ``freq``, refined by bounded optimization near the prediction."""
    af = arr.copy_with(freq=freq)
    w = steering_weights(arr, theta0, freq, mode, taper)
    guess = predicted_squint(theta0, arr.freq, freq) if mode == "phase" else theta0
    bw = np.rad2deg(arr.wavelength / max(arr.aperture, arr.wavelength))
    lo, hi = max(-90.0, guess - bw), min(90.0, guess + bw)
    r = minimize_scalar(lambda t: -abs(af.array_factor(w, t)), bounds=(lo, hi), method="bounded",
                        options={"xatol": 1e-8})
    return float(r.x)


def beam_squint(arr: Array, theta0: float, freqs: Sequence[float], mode: str = "phase",
                taper: ArrayLike | None = None) -> NDArray[np.float64]:
    """Beam-peak angle (deg) for each frequency."""
    return np.array([beam_peak(arr, theta0, f, mode, taper) for f in freqs])


def predicted_squint(theta0: float, f0: float, f: float | ArrayLike) -> NDArray[np.float64] | float:
    r"""Phase-shifter beam direction :math:`\arcsin((f_0/f)\sin\theta_0)` in degrees (NaN if it leaves visible space)."""
    s = f0 / np.asarray(f, float) * np.sin(np.deg2rad(theta0))
    with np.errstate(invalid="ignore"):
        out = np.rad2deg(np.arcsin(np.where(np.abs(s) <= 1, s, np.nan)))
    return float(out) if np.ndim(out) == 0 else out


def gain_at_target(arr: Array, theta0: float, freqs: Sequence[float], mode: str = "phase",
                   taper: ArrayLike | None = None) -> NDArray[np.float64]:
    """Normalized gain (dB) toward the intended direction across the band (squint loss)."""
    return 20 * np.log10(np.abs(pattern_vs_frequency(arr, theta0, freqs, mode, [theta0], taper)[:, 0]))


def time_delays(arr: Array, theta0: float, phi0: float = 0.0) -> NDArray[np.float64]:
    r"""True-time delays :math:`\tau_n = \mathbf{p}_n\cdot\mathbf{u}_0/c` in seconds (relative to the origin)."""
    from .geometry import direction
    return arr.positions @ direction(theta0, phi0) / C0
