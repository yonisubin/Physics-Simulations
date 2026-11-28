r"""Narrowband far-field signal model and sample covariance.

.. math::
    \mathbf{x}(t) = \mathbf{A}\mathbf{s}(t) + \mathbf{n}(t),\qquad
    \hat{\mathbf{R}} = \frac1L\sum_{t=1}^{L}\mathbf{x}(t)\mathbf{x}^H(t)

Noise is spatially white circular complex Gaussian with unit power
(:math:`\sigma^2 = 1`); each source is circular complex Gaussian with power
:math:`10^{\mathrm{SNR}/10}`, so ``SNR`` is per source, per element. The true array response can be distorted
by per-element complex gains :math:`\mathbf{g}` and a mutual-coupling matrix
:math:`\mathbf{C}`: :math:`\mathbf{A}_{\text{true}} = \mathbf{C}\,\mathrm{diag}(\mathbf{g})\,\mathbf{A}`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Sequence

import numpy as np
from numpy.typing import ArrayLike, NDArray

if TYPE_CHECKING:
    from .geometry import Array

__all__ = ["Snapshots", "snapshots", "covariance", "crandn", "as_rng"]


def as_rng(rng: int | np.random.Generator | None) -> np.random.Generator:
    """Return a NumPy Generator from a seed, Generator or None."""
    return rng if isinstance(rng, np.random.Generator) else np.random.default_rng(rng)


def crandn(rng: np.random.Generator, *shape: int) -> NDArray[np.complex128]:
    r"""Unit-power circular complex Gaussian samples, :math:`\mathcal{CN}(0, 1)`."""
    return (rng.standard_normal(shape) + 1j * rng.standard_normal(shape)) / np.sqrt(2)


@dataclass
class Snapshots:
    """Simulated data plus the ground truth needed for evaluation."""

    X: NDArray[np.complex128]        #: data, shape (N, L)
    S: NDArray[np.complex128]        #: source signals, shape (K, L)
    A: NDArray[np.complex128]        #: true (possibly distorted) steering matrix, (N, K)
    doas: NDArray[np.float64]        #: true theta (deg)
    phis: NDArray[np.float64]        #: true phi (deg)
    noise_power: float               #: sigma^2

    @property
    def R(self) -> NDArray[np.complex128]:
        """Sample covariance of ``X``."""
        return covariance(self.X)

    def __array__(self, dtype=None, copy=None):  # lets doa.* accept Snapshots directly
        return self.X if dtype is None else self.X.astype(dtype)


def snapshots(arr: Array, doas: ArrayLike, snr_db: float | Sequence[float] = 10.0, L: int = 200,
              phis: ArrayLike | float = 0.0, coherent: bool | Sequence[int] = False,
              correlation: ArrayLike | None = None, rng: int | np.random.Generator | None = None,
              gains: ArrayLike | None = None, coupling: ArrayLike | None = None,
              positions_error: ArrayLike | None = None, full: bool = False,
              ) -> NDArray[np.complex128] | Snapshots:
    r"""Simulate L snapshots of K plane waves on ``arr``.

    Parameters
    ----------
    doas, phis: source directions in degrees.
    snr_db: per-source SNR (scalar or one per source), per element.
    coherent: ``True`` makes all sources fully coherent (copies of source 0 with random
        phases, e.g. multipath); a list of group labels makes sources with equal label coherent.
    correlation: optional K x K source correlation matrix (overrides ``coherent``).
    gains: per-element complex gains (calibration errors / failures).
    coupling: N x N mutual-coupling matrix C.
    positions_error: (N, 3) position perturbation in meters (true positions = nominal + error).
    full: return a :class:`Snapshots` with ground truth instead of just ``X``.
    """
    rng = as_rng(rng)
    th = np.atleast_1d(np.asarray(doas, float))
    K = th.size
    ph = np.broadcast_to(np.asarray(phis, float), th.shape).astype(float)
    snr = np.broadcast_to(np.asarray(snr_db, float), th.shape)
    true_arr = arr if positions_error is None else arr.copy_with(
        positions=arr.positions + np.asarray(positions_error, float))
    A = true_arr.manifold(th, ph)
    if gains is not None:
        A = np.asarray(gains, complex)[:, None] * A
    if coupling is not None:
        A = np.asarray(coupling, complex) @ A
    # source signals with unit power, then scaled relative to noise
    if correlation is not None:
        Rs = np.asarray(correlation, complex)
        Lc = np.linalg.cholesky(Rs + 1e-12 * np.eye(K))
        S = Lc @ crandn(rng, K, L)
    elif coherent is not False:
        groups = np.zeros(K, int) if coherent is True else np.asarray(coherent)
        S = np.empty((K, L), complex)
        base = {g: crandn(rng, 1, L) for g in np.unique(groups)}
        for i in range(K):
            S[i] = base[groups[i]][0] * np.exp(1j * rng.uniform(0, 2 * np.pi))
    else:
        S = crandn(rng, K, L)
    noise_power = 1.0
    amp = np.sqrt(10 ** (snr / 10) * noise_power)
    S = amp[:, None] * S
    X = A @ S + np.sqrt(noise_power) * crandn(rng, arr.n, L)
    if full:
        return Snapshots(X=X, S=S, A=A, doas=th, phis=ph, noise_power=noise_power)
    return X


def covariance(X: ArrayLike, forward_backward: bool = False) -> NDArray[np.complex128]:
    r"""Sample covariance :math:`\hat{\mathbf{R}} = \mathbf{X}\mathbf{X}^H/L`.

    With ``forward_backward``,
    :math:`\hat{\mathbf{R}}_{fb} = \tfrac12(\hat{\mathbf{R}} + \mathbf{J}\hat{\mathbf{R}}^*\mathbf{J})`,
    valid for centro-symmetric arrays.
    """
    X = np.asarray(X, complex)
    R = X @ X.conj().T / X.shape[1]
    if forward_backward:
        J = np.eye(R.shape[0])[::-1]
        R = 0.5 * (R + J @ R.conj() @ J)
    return R
