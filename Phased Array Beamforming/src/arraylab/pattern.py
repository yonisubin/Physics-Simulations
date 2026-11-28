r"""Far-field patterns: array factor, pattern multiplication and fast uv-space evaluation.

.. math::
    AF(\theta,\phi) = \mathbf{w}^H\mathbf{a}(\theta,\phi) = \sum_n w_n^* e^{\,jk\mathbf{p}_n^T\mathbf{u}},
    \qquad F = E\cdot AF

For a ULA steered to :math:`\theta_0` with uniform weights this reduces to the
closed form used in validation (:func:`ula_af_closed_form`):

.. math::
    AF(\theta) = \frac{\sin\!\left(\frac{N\pi d}{\lambda}(\sin\theta-\sin\theta_0)\right)}
                      {N\sin\!\left(\frac{\pi d}{\lambda}(\sin\theta-\sin\theta_0)\right)}
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import numpy as np
from numpy.typing import ArrayLike, NDArray

from .geometry import direction

if TYPE_CHECKING:
    from .geometry import Array, URA

__all__ = ["array_factor", "pattern", "to_db", "ula_af_closed_form", "uv_pattern",
           "uv_to_angles"]


def array_factor(arr: Array, w: ArrayLike, theta: ArrayLike,
                 phi: ArrayLike = 0.0) -> NDArray[np.complex128]:
    r"""Array factor :math:`\mathbf{w}^H\mathbf{a}(\theta,\phi)` over any broadcastable grid."""
    w = np.asarray(w, complex)
    if w.shape != (arr.n,):
        raise ValueError(f"weights must have shape ({arr.n},)")
    u = direction(theta, phi)
    shape = u.shape[1:]
    phase = arr.k * (arr.positions @ u.reshape(3, -1))
    af = w.conj() @ np.exp(1j * phase)
    return af.reshape(shape)


def pattern(arr: Array, w: ArrayLike, theta: ArrayLike, phi: ArrayLike = 0.0,
            element: bool = True) -> NDArray[np.complex128]:
    r"""Total far-field pattern :math:`F = E(\theta,\phi)\,\mathbf{w}^H\mathbf{a}(\theta,\phi)`."""
    af = array_factor(arr, w, theta, phi)
    if element:
        af = af * arr.element(theta, phi)
    return af


def to_db(f: ArrayLike, normalize: bool = True, floor_db: float = -300.0,
          ref: float | None = None) -> NDArray[np.float64]:
    r"""Power in dB, :math:`20\log_{10}|F|`, optionally normalized to the peak (or ``ref``)."""
    mag = np.abs(np.asarray(f))
    if ref is not None:
        mag = mag / ref
    elif normalize and mag.size and mag.max() > 0:
        mag = mag / mag.max()
    with np.errstate(divide="ignore"):
        out = 20 * np.log10(mag)
    return np.maximum(out, floor_db)


def ula_af_closed_form(n: int, d_wl: float, theta: ArrayLike,
                       theta0: float = 0.0) -> NDArray[np.float64]:
    r"""Closed-form normalized ULA array factor magnitude (independent reference).

    .. math:: |AF| = \left|\frac{\sin(N\psi/2)}{N\sin(\psi/2)}\right|,\quad
              \psi = 2\pi d/\lambda\,(\sin\theta - \sin\theta_0)
    """
    psi = 2 * np.pi * d_wl * (np.sin(np.deg2rad(np.asarray(theta, float)))
                              - np.sin(np.deg2rad(theta0)))
    num = np.sin(n * psi / 2)
    den = n * np.sin(psi / 2)
    out = np.ones_like(psi)
    ok = np.abs(den) > 1e-12
    out[ok] = num[ok] / den[ok]
    # at psi = 2*pi*m the limit is (-1)^{m(N-1)}; magnitude 1 either way
    return np.abs(out)


def uv_pattern(arr: URA, w: ArrayLike, n_fft: int = 256,
               visible_only: bool = True) -> tuple[NDArray, NDArray, NDArray[np.complex128]]:
    r"""Array factor of a URA on a direction-cosine grid via a zero-padded 2D FFT.

    For :math:`x_m = (m-\tfrac{N_x-1}{2})d_x`, :math:`y_n = (n-\tfrac{N_y-1}{2})d_y`:

    .. math::
        AF(u,v) = \sum_{m,n} w_{mn}^* e^{\,jk(x_m u + y_n v)}, \quad
        u = \sin\theta\cos\phi,\; v = \sin\theta\sin\phi

    sampled at :math:`u_q = q\lambda/(M d_x)`, which is an inverse DFT of the
    conjugated weight grid. Cost :math:`O(M^2\log M)` regardless of N, which keeps a
    64-element 2D pattern inside the web app's 50 ms budget.

    Returns ``(u, v, AF)`` with ``AF`` of shape ``(len(v), len(u))``; points outside
    the unit circle (invisible space) are NaN when ``visible_only``.
    """
    w = np.asarray(w, complex).reshape(arr.ny, arr.nx)
    M = int(n_fft)
    grid = np.zeros((M, M), complex)
    grid[: arr.ny, : arr.nx] = w.conj()
    # sum_m c_m e^{+j 2pi q m / M} = M * ifft
    af = np.fft.fftshift(np.fft.ifft2(grid)) * (M * M)
    q = np.arange(M) - M // 2
    u = q * arr.wavelength / (M * arr.dx)
    v = q * arr.wavelength / (M * arr.dy)
    # undo the index offset: x_m = (m - (Nx-1)/2) dx
    cx = np.exp(-1j * 2 * np.pi * q * (arr.nx - 1) / 2 / M)
    cy = np.exp(-1j * 2 * np.pi * q * (arr.ny - 1) / 2 / M)
    af = af * cy[:, None] * cx[None, :]
    keep = (np.abs(u) <= 1)
    keepv = (np.abs(v) <= 1)
    u, v, af = u[keep], v[keepv], af[np.ix_(keepv, keep)]
    if visible_only:
        U, V = np.meshgrid(u, v)
        af = np.where(U**2 + V**2 <= 1.0, af, np.nan)
    return u, v, af


def uv_to_angles(u: ArrayLike, v: ArrayLike) -> tuple[NDArray, NDArray]:
    """Convert direction cosines (u, v) to (theta, phi) in degrees (front hemisphere)."""
    u = np.asarray(u, float)
    v = np.asarray(v, float)
    s = np.clip(np.hypot(u, v), 0, 1)
    return np.rad2deg(np.arcsin(s)), np.rad2deg(np.arctan2(v, u))
