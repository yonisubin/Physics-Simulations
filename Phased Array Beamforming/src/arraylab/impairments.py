r"""Array impairments and calibration (FR6).

Interference depends on phase, and phase is fragile. Each impairment here distorts
either the transmit/receive weights or the true array manifold:

* **Gain/phase errors** :math:`g_n = (1+\delta a_n)e^{j\delta\phi_n}`. They multiply the
  manifold, :math:`\mathbf{a}\to\mathbf{g}\odot\mathbf{a}`, which is equivalent to effective
  weights :math:`\mathbf{w}_{\text{eff}} = \mathbf{g}^*\odot\mathbf{w}`. They fill in nulls and
  raise an average sidelobe floor :math:`\overline{SL} \approx \sigma^2\sum|w_n|^2/|\sum w_n|^2`,
  with :math:`\sigma^2 = \sigma_a^2 + \sigma_\phi^2`.
* **Failed elements**: :math:`g_n = 0`.
* **b-bit phase shifters** round each phase to a multiple of :math:`2\pi/2^b`. The error is
  a periodic sawtooth across the aperture: a weak grating that radiates *quantization lobes*
  with peak level :math:`\approx 2^{-2b}` (−6.02 b dB). Random phase dithering
  decorrelates the error and spreads that energy into a floor.
* **Mutual coupling** :math:`\mathbf{a}\to\mathbf{C}\mathbf{a}`, with :math:`\mathbf{C}`
  banded Toeplitz (each element re-radiates part of what its neighbours receive).
* **Position errors**: :math:`\mathbf{p}_n\to\mathbf{p}_n+\boldsymbol\epsilon_n`.
"""

from __future__ import annotations

from typing import Sequence

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.linalg import toeplitz

from .geometry import Array
from .sim import as_rng

__all__ = [
    "random_gain_phase", "apply_errors", "expected_error_floor_db", "failed_mask",
    "quantize_phase", "coupling_matrix", "decouple", "position_errors", "calibrate",
    "apply_calibration",
]


def random_gain_phase(n: int, gain_std_db: float = 0.5, phase_std_deg: float = 5.0,
                      rng: int | np.random.Generator | None = None) -> NDArray[np.complex128]:
    r"""Random per-element complex gains :math:`g_n = 10^{\delta G_n/20}e^{j\delta\phi_n}`,
    with Gaussian :math:`\delta G` (dB) and :math:`\delta\phi` (deg)."""
    rng = as_rng(rng)
    amp = 10 ** (rng.normal(0, gain_std_db, n) / 20)
    return amp * np.exp(1j * np.deg2rad(rng.normal(0, phase_std_deg, n)))


def apply_errors(w: ArrayLike, g: ArrayLike) -> NDArray[np.complex128]:
    r"""Effective weights when the hardware applies gains g: :math:`\mathbf{w}^H\mathrm{diag}(\mathbf{g})\mathbf{a} = (\mathbf{g}^*\odot\mathbf{w})^H\mathbf{a}`."""
    return np.conj(np.asarray(g, complex)) * np.asarray(w, complex)


def expected_error_floor_db(w: ArrayLike, gain_std_db: float = 0.5,
                            phase_std_deg: float = 5.0) -> float:
    r"""Average sidelobe floor from random errors, relative to the beam peak (dB).

    .. math:: \overline{SL} = \sigma^2\frac{\sum|w_n|^2}{|\sum w_n|^2},\qquad
              \sigma^2 = \sigma_a^2 + \sigma_\phi^2,\ \sigma_a = \frac{\ln 10}{20}\sigma_{G,\mathrm{dB}}
    """
    w = np.abs(np.asarray(w))
    s2 = (np.log(10) / 20 * gain_std_db) ** 2 + np.deg2rad(phase_std_deg) ** 2
    return float(10 * np.log10(s2 * np.sum(w**2) / np.sum(w) ** 2))


def failed_mask(n: int, failed: int | Sequence[int] | float,
                rng: int | np.random.Generator | None = None) -> NDArray[np.float64]:
    """0/1 mask with failed elements zeroed.

    ``failed`` is a list of indices, a count (int), or a fraction in (0, 1) chosen at random.
    """
    mask = np.ones(n)
    if isinstance(failed, (list, tuple, np.ndarray)):
        mask[np.asarray(failed, int)] = 0
        return mask
    count = int(round(failed * n)) if isinstance(failed, float) and failed < 1 else int(failed)
    idx = as_rng(rng).choice(n, size=min(count, n), replace=False)
    mask[idx] = 0
    return mask


def quantize_phase(w: ArrayLike, bits: int, dither: bool = False,
                   rng: int | np.random.Generator | None = None) -> NDArray[np.complex128]:
    r"""Round weight phases to b-bit phase-shifter states :math:`q = 2\pi/2^b`.

    Without dither: :math:`\hat\phi_n = q\,\mathrm{round}(\phi_n/q)`. With dither (a fixed,
    known random offset :math:`\delta_n\sim\mathcal{U}(-q/2,q/2)` per element, e.g. from
    feed-line lengths): :math:`\hat\phi_n = q\,\mathrm{round}((\phi_n+\delta_n)/q) - \delta_n`.
    Same error variance :math:`q^2/12`, but no longer periodic, so no quantization lobes.
    """
    if bits < 1:
        raise ValueError("bits must be >= 1")
    w = np.asarray(w, complex)
    q = 2 * np.pi / 2**bits
    ph = np.angle(w)
    if dither:
        d = as_rng(rng).uniform(-q / 2, q / 2, w.shape)
        ph_q = q * np.round((ph + d) / q) - d
    else:
        ph_q = q * np.round(ph / q)
    return np.abs(w) * np.exp(1j * ph_q)


def coupling_matrix(n: int, coeffs: Sequence[complex] | float = 0.2) -> NDArray[np.complex128]:
    r"""Banded symmetric Toeplitz mutual-coupling matrix.

    :math:`C_{mn} = c_{|m-n|}` with :math:`c_0 = 1`, the given ``coeffs`` = :math:`(c_1, c_2, \dots)`,
    and zero beyond the band. A scalar ``c`` gives :math:`c_1 = c` only.
    """
    c = np.atleast_1d(np.asarray(coeffs, complex))
    col = np.zeros(n, complex)
    col[0] = 1.0
    m = min(c.size, n - 1)
    col[1 : m + 1] = c[:m]
    return toeplitz(col, col)  # symmetric (reciprocity), not Hermitian


def decouple(X: ArrayLike, C: ArrayLike) -> NDArray[np.complex128]:
    r"""Remove known coupling from data: :math:`\mathbf{x}' = \mathbf{C}^{-1}\mathbf{x}`."""
    return np.linalg.solve(np.asarray(C, complex), np.asarray(X, complex))


def position_errors(arr: Array, sigma_wl: float, planar: bool = False,
                    rng: int | np.random.Generator | None = None) -> NDArray[np.float64]:
    """Gaussian element position errors (meters) with std ``sigma_wl`` wavelengths per axis.

    ``planar=True`` perturbs only x and y.
    """
    e = as_rng(rng).normal(0, sigma_wl * arr.wavelength, (arr.n, 3))
    if planar:
        e[:, 2] = 0
    return e


def calibrate(X: ArrayLike, arr: Array, theta_cal: float, phi_cal: float = 0.0,
              ref: int = 0) -> NDArray[np.complex128]:
    r"""Estimate per-element complex gains from data dominated by one known calibration source.

    With :math:`\mathbf{R}\approx p\,(\mathbf{g}\odot\mathbf{a}_c)(\mathbf{g}\odot\mathbf{a}_c)^H+\sigma^2\mathbf{I}`,
    the principal eigenvector is :math:`\mathbf{v}\propto\mathbf{g}\odot\mathbf{a}_c`, so

    .. math:: \hat{g}_n \propto v_n / a_{c,n}

    The common complex factor is unobservable, so the estimate is normalized to unit mean
    magnitude and zero phase at element ``ref``.
    """
    X = np.asarray(X, complex)
    R = X @ X.conj().T / X.shape[1]
    lam, V = np.linalg.eigh(R)
    v = V[:, -1]
    g = v / arr.steer(theta_cal, phi_cal)
    g = g * np.exp(-1j * np.angle(g[ref]))
    return g / np.mean(np.abs(g))


def apply_calibration(X: ArrayLike, g_hat: ArrayLike) -> NDArray[np.complex128]:
    r"""Undo estimated gains on the data: :math:`x_n \to x_n/\hat g_n`."""
    return np.asarray(X, complex) / np.asarray(g_hat, complex)[:, None]
