r"""Spatial smoothing for coherent sources (ULA).

Coherent sources (multipath) make the source covariance rank-deficient, so the
signal subspace collapses and MUSIC/ESPRIT fail. Averaging the covariance of
:math:`P = N - M + 1` overlapping M-element subarrays restores the rank, because each
shifted subarray sees the sources with a different relative phase:

.. math::
    \bar{\mathbf{R}}_f = \frac1P\sum_{p=0}^{P-1}\mathbf{R}_{p:p+M,\;p:p+M},\qquad
    \bar{\mathbf{R}}_{fb} = \tfrac12\left(\bar{\mathbf{R}}_f + \mathbf{J}\bar{\mathbf{R}}_f^*\mathbf{J}\right)

Forward smoothing decorrelates up to P coherent sources; forward–backward up to 2P.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray

__all__ = ["spatial_smoothing", "default_subarray"]


def spatial_smoothing(R: ArrayLike, m: int, forward_backward: bool = False) -> NDArray[np.complex128]:
    """Spatially smoothed M x M covariance (see module docstring)."""
    R = np.asarray(R, complex)
    n = R.shape[0]
    if not 1 <= m <= n:
        raise ValueError("subarray size must satisfy 1 <= m <= N")
    P = n - m + 1
    Rs = sum(R[p : p + m, p : p + m] for p in range(P)) / P
    if forward_backward:
        J = np.eye(m)[::-1]
        Rs = 0.5 * (Rs + J @ Rs.conj() @ J)
    return Rs


def default_subarray(n: int, k: int, forward_backward: bool = False) -> int:
    """Largest subarray size that still decorrelates k coherent sources."""
    P = int(np.ceil(k / 2)) if forward_backward else k
    m = n - P + 1
    if m < k + 1:
        raise ValueError("array too small to smooth this many coherent sources")
    return m
