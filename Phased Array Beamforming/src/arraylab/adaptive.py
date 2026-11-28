r"""Adaptive beamforming: MVDR (Capon) and LCMV (FR4).

MVDR minimizes output power subject to unit gain toward the target:

.. math::
    \min_{\mathbf{w}} \mathbf{w}^H\mathbf{R}\mathbf{w}\ \ \text{s.t.}\ \ \mathbf{w}^H\mathbf{a}_s = 1
    \quad\Rightarrow\quad
    \mathbf{w}_{\text{MVDR}} = \frac{\mathbf{R}^{-1}\mathbf{a}_s}{\mathbf{a}_s^H\mathbf{R}^{-1}\mathbf{a}_s}

LCMV generalizes the single constraint to :math:`\mathbf{C}^H\mathbf{w} = \mathbf{f}`:

.. math:: \mathbf{w}_{\text{LCMV}} = \mathbf{R}^{-1}\mathbf{C}(\mathbf{C}^H\mathbf{R}^{-1}\mathbf{C})^{-1}\mathbf{f}

Output SINR for a target of power :math:`\sigma_s^2` against interference-plus-noise
covariance :math:`\mathbf{R}_{in}` is
:math:`\mathrm{SINR}(\mathbf{w}) = \sigma_s^2|\mathbf{w}^H\mathbf{a}_s|^2/\mathbf{w}^H\mathbf{R}_{in}\mathbf{w}`,
maximized at :math:`\mathrm{SINR}_{opt} = \sigma_s^2\mathbf{a}_s^H\mathbf{R}_{in}^{-1}\mathbf{a}_s`.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Sequence

import numpy as np
from numpy.typing import ArrayLike, NDArray

from .sim import as_rng, covariance, crandn

if TYPE_CHECKING:
    from .geometry import Array

__all__ = ["mvdr_weights", "lcmv_weights", "sinr", "optimum_sinr", "interference_covariance",
           "rmb_expected_loss", "SinrStudy", "sinr_vs_snapshots"]


def _loaded(R: NDArray, loading: float) -> NDArray:
    return R + loading * np.eye(R.shape[0]) if loading else R


def mvdr_weights(R: ArrayLike, a: ArrayLike, loading: float = 0.0) -> NDArray[np.complex128]:
    r"""MVDR / Capon weights with diagonal loading :math:`\mathbf{R}\to\mathbf{R}+\delta\mathbf{I}`.

    .. math:: \mathbf{w} = \frac{(\mathbf{R}+\delta\mathbf{I})^{-1}\mathbf{a}}
                              {\mathbf{a}^H(\mathbf{R}+\delta\mathbf{I})^{-1}\mathbf{a}}
    """
    R = _loaded(np.asarray(R, complex), loading)
    a = np.asarray(a, complex)
    Ria = np.linalg.solve(R, a)
    return Ria / np.vdot(a, Ria)


def lcmv_weights(R: ArrayLike, C: ArrayLike, f: ArrayLike,
                 loading: float = 0.0) -> NDArray[np.complex128]:
    r"""LCMV weights :math:`\mathbf{R}^{-1}\mathbf{C}(\mathbf{C}^H\mathbf{R}^{-1}\mathbf{C})^{-1}\mathbf{f}`.

    ``C`` is N x M (one column per constrained direction), ``f`` the M desired
    responses, e.g. ``f = [1, 0, 0]`` for unit gain on the target and nulls on two jammers.
    """
    R = _loaded(np.asarray(R, complex), loading)
    C = np.asarray(C, complex)
    if C.ndim == 1:
        C = C[:, None]
    f = np.atleast_1d(np.asarray(f, complex))
    RiC = np.linalg.solve(R, C)
    return RiC @ np.linalg.solve(C.conj().T @ RiC, f)


def sinr(w: ArrayLike, a_s: ArrayLike, sigma_s2: float, R_in: ArrayLike) -> float:
    r"""Output SINR :math:`\sigma_s^2|\mathbf{w}^H\mathbf{a}_s|^2 / \mathbf{w}^H\mathbf{R}_{in}\mathbf{w}` (linear)."""
    w = np.asarray(w, complex)
    return float(sigma_s2 * np.abs(np.vdot(w, a_s)) ** 2 / np.vdot(w, np.asarray(R_in) @ w).real)


def optimum_sinr(a_s: ArrayLike, sigma_s2: float, R_in: ArrayLike) -> float:
    r"""Optimum SINR :math:`\sigma_s^2\,\mathbf{a}_s^H\mathbf{R}_{in}^{-1}\mathbf{a}_s` (linear)."""
    a_s = np.asarray(a_s, complex)
    return float(sigma_s2 * np.vdot(a_s, np.linalg.solve(R_in, a_s)).real)


def interference_covariance(arr: Array, jammer_thetas: Sequence[float] | ArrayLike,
                            jnr_db: float | Sequence[float] = 30.0,
                            jammer_phis: Sequence[float] | ArrayLike | float = 0.0,
                            noise_power: float = 1.0) -> NDArray[np.complex128]:
    r"""Interference-plus-noise covariance
    :math:`\mathbf{R}_{in} = \sum_j \sigma_j^2\mathbf{a}_j\mathbf{a}_j^H + \sigma^2\mathbf{I}`."""
    th = np.atleast_1d(np.asarray(jammer_thetas, float))
    R = noise_power * np.eye(arr.n, dtype=complex)
    if th.size == 0:
        return R
    AJ = arr.manifold(th, jammer_phis)
    pj = noise_power * 10 ** (np.broadcast_to(np.asarray(jnr_db, float), th.shape) / 10)
    return R + (AJ * pj) @ AJ.conj().T


def rmb_expected_loss(n: int, L: int) -> float:
    r"""Reed–Mallett–Brennan mean SINR loss of sample-matrix-inversion MVDR (linear).

    .. math:: \mathbb{E}[\rho] = \frac{L + 2 - N}{L + 1}

    so :math:`L \approx 2N` snapshots cost about 3 dB.
    """
    if L < n:
        raise ValueError("need L >= N for an invertible sample covariance")
    return (L + 2 - n) / (L + 1)


@dataclass
class SinrStudy:
    """Result of :func:`sinr_vs_snapshots` (SINR values in dB)."""

    L: NDArray[np.int64]
    mean_loss_db: NDArray[np.float64]       #: 10 log10 of mean(SINR / SINR_opt)
    theory_loss_db: NDArray[np.float64]     #: RMB prediction
    mean_sinr_db: NDArray[np.float64]
    optimum_sinr_db: float


def sinr_vs_snapshots(arr: Array, target_theta: float, jammer_thetas: Sequence[float],
                      Ls: Sequence[int], snr_db: float = 0.0, jnr_db: float = 30.0,
                      trials: int = 500, include_target: bool = False, loading: float = 0.0,
                      rng: int | np.random.Generator | None = 0) -> SinrStudy:
    r"""Monte Carlo MVDR output SINR versus training snapshots L.

    Training data :math:`\mathbf{X} = \mathbf{R}^{1/2}\mathbf{Z}` with
    :math:`\mathbf{R} = \mathbf{R}_{in}` (target-free) or
    :math:`\mathbf{R}_{in} + \sigma_s^2\mathbf{a}_s\mathbf{a}_s^H` (``include_target``,
    which exposes signal cancellation). SINR is always evaluated against the true
    :math:`\mathbf{R}_{in}`.
    """
    rng = as_rng(rng)
    a_s = arr.steer(target_theta)
    s2 = 10 ** (snr_db / 10)
    R_in = interference_covariance(arr, jammer_thetas, jnr_db)
    R_train = R_in + (s2 * np.outer(a_s, a_s.conj()) if include_target else 0)
    Lh = np.linalg.cholesky(R_train)
    opt = optimum_sinr(a_s, s2, R_in)
    Ls_arr = np.asarray(Ls, int)
    loss = np.empty(Ls_arr.size)
    msinr = np.empty(Ls_arr.size)
    for i, L in enumerate(Ls_arr):
        vals = np.empty(trials)
        for t in range(trials):
            X = Lh @ crandn(rng, arr.n, int(L))
            w = mvdr_weights(covariance(X), a_s, loading)
            vals[t] = sinr(w, a_s, s2, R_in)
        loss[i] = 10 * np.log10(np.mean(vals) / opt)
        msinr[i] = 10 * np.log10(np.mean(vals))
    # RMB applies only to target-free training without loading
    rmb_ok = not include_target and loading == 0
    theory = np.array([10 * np.log10(rmb_expected_loss(arr.n, int(L))) if (L >= arr.n and rmb_ok)
                       else np.nan for L in Ls_arr])
    return SinrStudy(L=Ls_arr, mean_loss_db=loss, theory_loss_db=theory, mean_sinr_db=msinr,
                     optimum_sinr_db=float(10 * np.log10(opt)))
