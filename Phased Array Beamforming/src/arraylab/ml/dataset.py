r"""Training data for learned DOA estimation (NumPy only; no torch needed).

Each example is a sample covariance :math:`\hat{\mathbf{R}}` from
:func:`arraylab.sim`-style snapshots of K sources at random angles and SNR. The network
input is the trace-normalized covariance as a 2-channel image,

.. math:: \mathbf{F} = \left[\mathrm{Re}\,\tilde{\mathbf{R}},\ \mathrm{Im}\,\tilde{\mathbf{R}}\right],
          \qquad \tilde{\mathbf{R}} = N\hat{\mathbf{R}} / \mathrm{tr}\,\hat{\mathbf{R}}

and the target is a "soft" spatial spectrum on an angle grid: a Gaussian bump of width
``sigma_deg`` at each true angle, so the problem is multi-label classification with
sub-grid information preserved.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import ArrayLike, NDArray

from ..geometry import Array
from ..sim import as_rng

__all__ = ["DOAGrid", "random_doas", "simulate_covariances", "features", "soft_targets",
           "decode_peaks"]


@dataclass(frozen=True)
class DOAGrid:
    """Output angle grid of the network (degrees)."""

    lo: float = -60.0
    hi: float = 60.0
    step: float = 1.0

    @property
    def angles(self) -> NDArray[np.float64]:
        return np.arange(self.lo, self.hi + self.step / 2, self.step)

    @property
    def size(self) -> int:
        return self.angles.size


def random_doas(n: int, k: int, grid: DOAGrid = DOAGrid(), min_sep: float = 3.0,
                rng: int | np.random.Generator | None = None) -> NDArray[np.float64]:
    """``(n, k)`` sorted random angles inside the grid, at least ``min_sep`` apart."""
    rng = as_rng(rng)
    out = np.empty((n, k))
    margin = 2 * grid.step
    for i in range(n):
        while True:
            t = np.sort(rng.uniform(grid.lo + margin, grid.hi - margin, k))
            if k == 1 or np.min(np.diff(t)) >= min_sep:
                out[i] = t
                break
    return out


def simulate_covariances(arr: Array, doas: ArrayLike, snr_db: ArrayLike, L: int = 200,
                         coupling: ArrayLike | None = None,
                         rng: int | np.random.Generator | None = None) -> NDArray[np.complex128]:
    r"""Batch of sample covariances, shape ``(B, N, N)``, for ``doas`` of shape ``(B, K)``.

    Same model as :func:`arraylab.sim.snapshots`: unit noise power, independent circular
    Gaussian sources of power :math:`10^{\mathrm{SNR}/10}`, optional coupling
    :math:`\mathbf{A}\to\mathbf{C}\mathbf{A}`.
    """
    rng = as_rng(rng)
    th = np.atleast_2d(np.asarray(doas, float))
    B, K = th.shape
    snr = np.broadcast_to(np.asarray(snr_db, float), (B,))
    A = arr.steering(th).transpose(1, 0, 2)  # (B, N, K)
    if coupling is not None:
        A = np.asarray(coupling, complex)[None] @ A
    amp = np.sqrt(10 ** (snr / 10))[:, None, None]
    S = amp * (rng.standard_normal((B, K, L)) + 1j * rng.standard_normal((B, K, L))) / np.sqrt(2)
    Nn = (rng.standard_normal((B, arr.n, L)) + 1j * rng.standard_normal((B, arr.n, L))) / np.sqrt(2)
    X = A @ S + Nn
    return X @ X.conj().transpose(0, 2, 1) / L


def features(R: ArrayLike) -> NDArray[np.float32]:
    """Trace-normalized Re/Im covariance image, shape ``(B, 2, N, N)``."""
    R = np.asarray(R, complex)
    if R.ndim == 2:
        R = R[None]
    tr = np.real(np.trace(R, axis1=1, axis2=2))[:, None, None]
    Rn = R.shape[1] * R / tr  # unit average diagonal
    return np.stack([Rn.real, Rn.imag], axis=1).astype(np.float32)


def soft_targets(doas: ArrayLike, grid: DOAGrid = DOAGrid(), sigma_deg: float = 1.0) -> NDArray[np.float32]:
    """Gaussian-smoothed multi-hot targets, shape ``(B, G)``, peak value 1 at each source."""
    th = np.atleast_2d(np.asarray(doas, float))
    g = grid.angles
    bumps = np.exp(-0.5 * ((g[None, None, :] - th[:, :, None]) / sigma_deg) ** 2)
    return np.clip(bumps.sum(axis=1), 0, 1).astype(np.float32)


def decode_peaks(spec: ArrayLike, k: int, grid: DOAGrid = DOAGrid()) -> NDArray[np.float64]:
    """Top-k local maxima of each output spectrum, refined by parabolic interpolation.

    Returns ``(B, k)`` sorted angles in degrees (NaN where fewer than k peaks exist).
    """
    P = np.atleast_2d(np.asarray(spec, float))
    g = grid.angles
    out = np.full((P.shape[0], k), np.nan)
    for b, p in enumerate(P):
        left = np.r_[-np.inf, p[:-1]]
        right = np.r_[p[1:], -np.inf]
        idx = np.flatnonzero((p > left) & (p >= right))
        idx = idx[np.argsort(p[idx])[::-1]][:k]
        est = []
        for i in idx:
            if 0 < i < p.size - 1:
                den = p[i - 1] - 2 * p[i] + p[i + 1]
                off = 0.5 * (p[i - 1] - p[i + 1]) / den if den < 0 else 0.0
                est.append(g[i] + np.clip(off, -0.5, 0.5) * grid.step)
            else:
                est.append(g[i])
        est = np.sort(est)
        out[b, : est.size] = est
    return out
