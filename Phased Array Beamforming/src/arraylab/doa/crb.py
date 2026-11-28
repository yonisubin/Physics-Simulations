r"""Cramér–Rao bounds on DOA estimation (Stoica & Nehorai 1989, 1990).

With :math:`\mathbf{D} = [\partial\mathbf{a}(\theta_1)/\partial\theta_1,\dots]`,
:math:`\mathbf{P}_A^\perp = \mathbf{I} - \mathbf{A}(\mathbf{A}^H\mathbf{A})^{-1}\mathbf{A}^H`,
L snapshots and noise power :math:`\sigma^2`:

Deterministic (conditional) model, :math:`\hat{\mathbf{P}} = \frac1L\sum\mathbf{s}\mathbf{s}^H`:

.. math::
    \mathrm{CRB}_{det}(\boldsymbol\theta) = \frac{\sigma^2}{2L}
    \left\{\mathrm{Re}\left[(\mathbf{D}^H\mathbf{P}_A^\perp\mathbf{D})\odot\hat{\mathbf{P}}^T\right]\right\}^{-1}

Stochastic (unconditional) model, :math:`\mathbf{R} = \mathbf{A}\mathbf{P}\mathbf{A}^H+\sigma^2\mathbf{I}`:

.. math::
    \mathrm{CRB}_{sto}(\boldsymbol\theta) = \frac{\sigma^2}{2L}
    \left\{\mathrm{Re}\left[(\mathbf{D}^H\mathbf{P}_A^\perp\mathbf{D})\odot
    (\mathbf{P}\mathbf{A}^H\mathbf{R}^{-1}\mathbf{A}\mathbf{P})^T\right]\right\}^{-1}

Bounds are on the variance in rad²; helpers return the RMSE bound in degrees.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray

from ..geometry import Array

__all__ = ["steering_derivative", "crb_det", "crb_sto", "crb_rmse_deg"]


def steering_derivative(arr: Array, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.complex128]:
    r""":math:`\partial\mathbf{a}/\partial\theta = jk\,(\mathbf{p}_n^T\partial\mathbf{u}/\partial\theta)\,a_n`
    per radian, with :math:`\partial\mathbf{u}/\partial\theta = (\cos\theta\cos\phi, \cos\theta\sin\phi, -\sin\theta)`."""
    th = np.deg2rad(np.atleast_1d(np.asarray(theta, float)))
    ph = np.deg2rad(np.broadcast_to(np.asarray(phi, float), th.shape))
    du = np.stack([np.cos(th) * np.cos(ph), np.cos(th) * np.sin(ph), -np.sin(th)])
    A = arr.manifold(np.rad2deg(th), np.rad2deg(ph))
    return 1j * arr.k * (arr.positions @ du) * A


def _source_cov(P: ArrayLike, K: int) -> NDArray[np.complex128]:
    P = np.asarray(P, complex)
    if P.ndim == 0:
        return P * np.eye(K)
    if P.ndim == 1:
        return np.diag(P)
    return P


def _core(arr: Array, theta: ArrayLike, phi: ArrayLike):
    th = np.atleast_1d(np.asarray(theta, float))
    A = arr.manifold(th, phi)
    D = steering_derivative(arr, th, phi)
    Pp = np.eye(arr.n) - A @ np.linalg.pinv(A)
    H = D.conj().T @ Pp @ D
    return A, H


def crb_det(arr: Array, theta: ArrayLike, snr_db: float | ArrayLike, L: int,
            phi: ArrayLike = 0.0, P: ArrayLike | None = None,
            noise_power: float = 1.0) -> NDArray[np.float64]:
    """Deterministic CRB matrix (rad²). Source powers default to ``10**(snr_db/10)``,
    uncorrelated; pass ``P`` (K x K) for a realized/correlated source covariance."""
    th = np.atleast_1d(np.asarray(theta, float))
    A, H = _core(arr, th, phi)
    if P is None:
        P = noise_power * 10 ** (np.broadcast_to(np.asarray(snr_db, float), th.shape) / 10)
    Pm = _source_cov(P, th.size)
    F = np.real(H * Pm.T)
    return noise_power / (2 * L) * np.linalg.inv(F)


def crb_sto(arr: Array, theta: ArrayLike, snr_db: float | ArrayLike, L: int,
            phi: ArrayLike = 0.0, P: ArrayLike | None = None,
            noise_power: float = 1.0) -> NDArray[np.float64]:
    """Stochastic CRB matrix (rad²); always >= the deterministic bound."""
    th = np.atleast_1d(np.asarray(theta, float))
    A, H = _core(arr, th, phi)
    if P is None:
        P = noise_power * 10 ** (np.broadcast_to(np.asarray(snr_db, float), th.shape) / 10)
    Pm = _source_cov(P, th.size)
    R = A @ Pm @ A.conj().T + noise_power * np.eye(arr.n)
    G = Pm @ A.conj().T @ np.linalg.solve(R, A) @ Pm
    F = np.real(H * G.T)
    return noise_power / (2 * L) * np.linalg.inv(F)


def crb_rmse_deg(crb: ArrayLike) -> NDArray[np.float64]:
    """Per-source RMSE bound in degrees from a CRB matrix in rad²."""
    return np.rad2deg(np.sqrt(np.diag(np.asarray(crb, float))))
