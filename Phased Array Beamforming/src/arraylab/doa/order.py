r"""Source-count estimation with information-theoretic criteria (Wax & Kailath 1985).

With eigenvalues :math:`\lambda_1\ge\dots\ge\lambda_N` of :math:`\hat{\mathbf{R}}` and L
snapshots, the log-likelihood of k sources compares the geometric and arithmetic
means of the N−k smallest eigenvalues:

.. math::
    \Lambda(k) = -L(N-k)\log\frac{\left(\prod_{i=k+1}^{N}\lambda_i\right)^{1/(N-k)}}
                                   {\frac{1}{N-k}\sum_{i=k+1}^{N}\lambda_i}

.. math::
    \mathrm{AIC}(k) = 2\Lambda(k) + 2k(2N-k),\qquad
    \mathrm{MDL}(k) = \Lambda(k) + \tfrac12 k(2N-k)\log L

MDL is consistent (correct with probability → 1 as L → ∞); AIC tends to overestimate.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray

from ._common import eig_desc

__all__ = ["criteria", "mdl", "aic"]


def criteria(R: ArrayLike, L: int) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """AIC(k) and MDL(k) for k = 0..N-1."""
    lam, _ = eig_desc(np.asarray(R, complex))
    lam = np.maximum(lam, 1e-300)
    n = lam.size
    aic = np.empty(n)
    mdl_ = np.empty(n)
    for k in range(n):
        tail = lam[k:]
        g = np.exp(np.mean(np.log(tail)))
        a = np.mean(tail)
        ll = -L * (n - k) * np.log(g / a)
        p = k * (2 * n - k)
        aic[k] = 2 * ll + 2 * p
        mdl_[k] = ll + 0.5 * p * np.log(L)
    return aic, mdl_


def mdl(R: ArrayLike, L: int) -> int:
    """Number of sources minimizing the MDL criterion."""
    return int(np.argmin(criteria(R, L)[1]))


def aic(R: ArrayLike, L: int) -> int:
    """Number of sources minimizing the AIC criterion."""
    return int(np.argmin(criteria(R, L)[0]))
