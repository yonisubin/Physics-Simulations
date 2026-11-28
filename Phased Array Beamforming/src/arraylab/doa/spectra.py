r"""Beamscan spatial spectra: Bartlett (delay-and-sum) and Capon (MVDR).

.. math::
    P_B(\theta) = \frac{\mathbf{a}^H\hat{\mathbf{R}}\mathbf{a}}{\mathbf{a}^H\mathbf{a}},\qquad
    P_C(\theta) = \frac{1}{\mathbf{a}^H\hat{\mathbf{R}}^{-1}\mathbf{a}}

Bartlett is diffraction-limited (resolution ~ λ/D); Capon adapts its nulls to the
data and resolves closer sources, at the cost of sensitivity to model errors.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray

from ..geometry import Array
from ._common import (DEFAULT_GRID, find_peaks_1d, get_covariance, pad_estimates,
                      refine_peaks)

__all__ = ["bartlett_spectrum", "capon_spectrum", "bartlett", "capon"]


def _quad(A: NDArray, M: NDArray) -> NDArray[np.float64]:
    """Column-wise a^H M a for A of shape (N, G)."""
    return np.real(np.einsum("ng,nm,mg->g", A.conj(), M, A))


def bartlett_spectrum(R: ArrayLike, arr: Array, theta: ArrayLike = DEFAULT_GRID,
                      phi: ArrayLike = 0.0) -> NDArray[np.float64]:
    r"""Bartlett spectrum :math:`\mathbf{a}^H\mathbf{R}\mathbf{a}/\mathbf{a}^H\mathbf{a}` over a grid."""
    th = np.asarray(theta, float)
    A = arr.steering(th, phi).reshape(arr.n, -1)
    out = _quad(A, np.asarray(R, complex)) / np.real(np.sum(np.abs(A) ** 2, axis=0))
    return out.reshape(np.broadcast_shapes(th.shape, np.shape(phi)))


def capon_spectrum(R: ArrayLike, arr: Array, theta: ArrayLike = DEFAULT_GRID,
                   phi: ArrayLike = 0.0, loading: float = 0.0) -> NDArray[np.float64]:
    r"""Capon spectrum :math:`1/\mathbf{a}^H(\mathbf{R}+\delta\mathbf{I})^{-1}\mathbf{a}` over a grid."""
    th = np.asarray(theta, float)
    R = np.asarray(R, complex) + loading * np.eye(arr.n)
    A = arr.steering(th, phi).reshape(arr.n, -1)
    out = 1.0 / _quad(A, np.linalg.inv(R))
    return out.reshape(np.broadcast_shapes(th.shape, np.shape(phi)))


def _estimate(spec_fn, x, arr, k, theta, R, refine, return_spectrum, **kw):
    Rh = get_covariance(x, R)
    grid = np.asarray(theta, float)
    spec = spec_fn(Rh, arr, grid, **kw)
    idx = find_peaks_1d(grid, spec, k)
    est = grid[idx]
    if refine and idx.size:
        est = refine_peaks(lambda t: -float(spec_fn(Rh, arr, np.array([t]), **kw)[0]), grid, idx)
    est = pad_estimates(est, k)
    return (est, spec) if return_spectrum else est


def bartlett(x: ArrayLike | None, arr: Array, k: int, theta: ArrayLike = DEFAULT_GRID,
             R: ArrayLike | None = None, refine: bool = True, return_spectrum: bool = False):
    """DOA estimates (deg) from the k highest Bartlett peaks (1D cut, phi = 0)."""
    return _estimate(bartlett_spectrum, x, arr, k, theta, R, refine, return_spectrum)


def capon(x: ArrayLike | None, arr: Array, k: int, theta: ArrayLike = DEFAULT_GRID,
          R: ArrayLike | None = None, refine: bool = True, return_spectrum: bool = False,
          loading: float = 0.0):
    """DOA estimates (deg) from the k highest Capon peaks (1D cut, phi = 0)."""
    return _estimate(capon_spectrum, x, arr, k, theta, R, refine, return_spectrum,
                     loading=loading)
