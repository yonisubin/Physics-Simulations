"""Shared helpers for DOA estimators: input normalization, peak search and refinement."""

from __future__ import annotations

from typing import Callable

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.optimize import minimize_scalar

from ..geometry import ULA, Array
from ..sim import covariance

DEFAULT_GRID = np.linspace(-90.0, 90.0, 1801)  # 0.1 deg


def get_covariance(x: ArrayLike | None, R: ArrayLike | None,
                   forward_backward: bool = False) -> NDArray[np.complex128]:
    """Sample covariance from data ``x`` (N x L, or Snapshots) or pass-through ``R``."""
    if R is not None:
        return np.asarray(R, complex)
    if x is None:
        raise ValueError("provide data x or covariance R")
    return covariance(np.asarray(x), forward_backward=forward_backward)


def eig_desc(R: NDArray) -> tuple[NDArray[np.float64], NDArray[np.complex128]]:
    """Eigen-decomposition of a Hermitian matrix with eigenvalues in descending order."""
    lam, V = np.linalg.eigh(0.5 * (R + R.conj().T))
    return lam[::-1], V[:, ::-1]


def subarray_ula(arr: Array, m: int) -> ULA:
    """An m-element ULA with the same spacing/frequency (for spatial smoothing)."""
    if not isinstance(arr, ULA):
        raise TypeError("this operation requires a ULA")
    return ULA(m, arr.d, freq=arr.freq, units="m")


def find_peaks_1d(grid: NDArray, spec: NDArray, k: int) -> NDArray[np.float64]:
    """Indices of the k largest local maxima of a 1D spectrum (edges count as maxima)."""
    s = np.asarray(spec, float)
    left = np.r_[-np.inf, s[:-1]]
    right = np.r_[s[1:], -np.inf]
    idx = np.flatnonzero((s > left) & (s >= right))
    idx = idx[np.argsort(s[idx])[::-1]][:k]
    return np.sort(idx)


def refine_peaks(cost: Callable[[float], float], grid: NDArray, idx: NDArray) -> NDArray:
    """Refine grid peaks of ``-cost`` by bounded scalar minimization within +-1 grid step."""
    out = []
    step = float(np.median(np.diff(grid))) if grid.size > 1 else 1.0
    for i in idx:
        t = float(grid[i])
        lo, hi = max(grid[0], t - step), min(grid[-1], t + step)
        if hi - lo <= 0:
            out.append(t)
            continue
        r = minimize_scalar(cost, bounds=(lo, hi), method="bounded",
                            options={"xatol": 1e-7})
        out.append(float(r.x) if r.fun <= cost(t) else t)
    return np.array(out)


def pad_estimates(est: NDArray, k: int) -> NDArray[np.float64]:
    """Return exactly k sorted estimates, padding misses with NaN."""
    est = np.sort(np.asarray(est, float))[:k]
    if est.size < k:
        est = np.concatenate([est, np.full(k - est.size, np.nan)])
    return est
