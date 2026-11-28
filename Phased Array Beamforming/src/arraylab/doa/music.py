r"""MUSIC and Root-MUSIC (Schmidt 1986; Barabell 1983).

The eigenvectors of :math:`\mathbf{R} = \mathbf{A}\mathbf{P}\mathbf{A}^H + \sigma^2\mathbf{I}`
split into a K-dimensional signal subspace :math:`\mathbf{E}_s` (spanned by the true
steering vectors) and an (N−K)-dimensional noise subspace :math:`\mathbf{E}_n`.
True directions are exactly those whose steering vectors are orthogonal to
:math:`\mathbf{E}_n`:

.. math::
    P_{\text{MUSIC}}(\theta) = \frac{\mathbf{a}^H\mathbf{a}}{\mathbf{a}^H\mathbf{E}_n\mathbf{E}_n^H\mathbf{a}}

Root-MUSIC (ULA only) replaces the grid search by rooting the polynomial
:math:`D(z) = \sum_{l=-(N-1)}^{N-1} c_l z^{-l}`, :math:`c_l = \sum_{i-j=l}[\mathbf{E}_n\mathbf{E}_n^H]_{ij}`,
whose roots closest to the unit circle are :math:`z_k = e^{\,jkd\sin\theta_k}`.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.ndimage import maximum_filter

from ..geometry import ULA, Array
from ._common import (DEFAULT_GRID, eig_desc, find_peaks_1d, get_covariance, pad_estimates,
                      refine_peaks, subarray_ula)
from .order import mdl
from .smoothing import default_subarray, spatial_smoothing

__all__ = ["noise_subspace", "music_spectrum", "music", "root_music", "music_2d", "prepare"]


def prepare(x: ArrayLike | None, arr: Array, k: int | None, R: ArrayLike | None,
            smoothing: str | None = None, subarray: int | None = None,
            forward_backward: bool = False) -> tuple[NDArray, Array, int]:
    """Covariance, effective array and model order for subspace methods.

    ``smoothing`` in ``{None, "forward", "fb"}`` applies spatial smoothing (ULA only);
    ``forward_backward`` averages the full covariance (no aperture loss).
    ``k=None`` estimates the order with MDL (needs data ``x``).
    """
    Rh = get_covariance(x, R, forward_backward=forward_backward)
    if k is None:
        if x is None:
            raise ValueError("k=None needs data x for MDL order estimation")
        L = np.asarray(x).shape[1]
        if smoothing is not None and isinstance(arr, ULA):
            # coherent sources collapse the unsmoothed covariance; count on a smoothed one
            k = mdl(spatial_smoothing(Rh, arr.n // 2 + 1, forward_backward=True), L)
        else:
            k = mdl(Rh, L)
    if smoothing is not None:
        if smoothing not in ("forward", "fb"):
            raise ValueError("smoothing must be 'forward' or 'fb'")
        fb = smoothing == "fb"
        m = subarray or default_subarray(arr.n, k, fb)
        Rh = spatial_smoothing(Rh, m, forward_backward=fb)
        arr = subarray_ula(arr, m)
    if not 0 < k < arr.n:
        raise ValueError("need 0 < k < N")
    return Rh, arr, int(k)


def noise_subspace(R: ArrayLike, k: int) -> NDArray[np.complex128]:
    r"""Noise-subspace basis :math:`\mathbf{E}_n` (the N−k smallest eigenvectors)."""
    _, V = eig_desc(np.asarray(R, complex))
    return V[:, k:]


def music_spectrum(R: ArrayLike, arr: Array, k: int, theta: ArrayLike = DEFAULT_GRID,
                   phi: ArrayLike = 0.0, En: NDArray | None = None) -> NDArray[np.float64]:
    r"""MUSIC pseudo-spectrum :math:`\mathbf{a}^H\mathbf{a} / \|\mathbf{E}_n^H\mathbf{a}\|^2`."""
    En = noise_subspace(R, k) if En is None else En
    th = np.asarray(theta, float)
    shape = np.broadcast_shapes(th.shape, np.shape(phi))
    A = arr.steering(th, phi).reshape(arr.n, -1)
    den = np.sum(np.abs(En.conj().T @ A) ** 2, axis=0)
    num = np.sum(np.abs(A) ** 2, axis=0)
    return (num / np.maximum(den, 1e-300)).reshape(shape)


def music(x: ArrayLike | None, arr: Array, k: int | None = None,
          theta: ArrayLike = DEFAULT_GRID, R: ArrayLike | None = None,
          smoothing: str | None = None, subarray: int | None = None,
          forward_backward: bool = False, refine: bool = True,
          return_spectrum: bool = False):
    """MUSIC DOA estimates in degrees (1D cut, phi = 0), sorted ascending.

    Grid search over ``theta`` followed by bounded refinement of each peak, so the
    estimate is not limited by the grid step. Misses are returned as NaN.
    """
    Rh, a_eff, k = prepare(x, arr, k, R, smoothing, subarray, forward_backward)
    En = noise_subspace(Rh, k)
    grid = np.asarray(theta, float)
    spec = music_spectrum(Rh, a_eff, k, grid, En=En)
    idx = find_peaks_1d(grid, spec, k)
    est = grid[idx]
    if refine and idx.size:
        est = refine_peaks(lambda t: -float(music_spectrum(Rh, a_eff, k, np.array([t]), En=En)[0]),
                           grid, idx)
    est = pad_estimates(est, k)
    return (est, spec) if return_spectrum else est


def root_music(x: ArrayLike | None, arr: ULA, k: int | None = None, R: ArrayLike | None = None,
               smoothing: str | None = None, subarray: int | None = None,
               forward_backward: bool = False) -> NDArray[np.float64]:
    """Root-MUSIC DOA estimates (deg) for a ULA, sorted ascending (no grid)."""
    if not isinstance(arr, ULA):
        raise TypeError("Root-MUSIC requires a ULA")
    Rh, a_eff, k = prepare(x, arr, k, R, smoothing, subarray, forward_backward)
    En = noise_subspace(Rh, k)
    C = En @ En.conj().T
    n = a_eff.n
    # coefficients ordered from l = -(n-1) .. (n-1), i.e. highest power of z first
    coeffs = np.array([np.trace(C, offset=-l) for l in range(-(n - 1), n)])
    roots = np.roots(coeffs)
    # Roots come in conjugate-reciprocal pairs (z, 1/z*); a true source gives a pair on the
    # unit circle that numerically splits to |z| = 1 +- eps. Rank all roots by distance to the
    # circle and keep k with distinct angles so one source is never picked twice.
    order = np.argsort(np.abs(np.abs(roots) - 1.0))
    z: list[complex] = []
    for r in roots[order]:
        if all(abs(np.angle(r / q)) > 1e-6 for q in z):
            z.append(r)
        if len(z) == k:
            break
    kd = a_eff.k * a_eff.d
    s = np.angle(np.array(z)) / kd
    est = np.rad2deg(np.arcsin(np.clip(s, -1, 1)))
    return pad_estimates(est, k)


def music_2d(x: ArrayLike | None, arr: Array, k: int | None = None,
             theta: ArrayLike = np.linspace(0, 90, 181), phi: ArrayLike = np.linspace(-180, 180, 721),
             R: ArrayLike | None = None, return_spectrum: bool = False):
    """2D MUSIC over a (theta, phi) grid for planar/3D arrays.

    Returns a ``(k, 2)`` array of ``(theta, phi)`` peaks (deg), strongest first.
    """
    Rh, arr, k = prepare(x, arr, k, R)
    En = noise_subspace(Rh, k)
    T, P = np.meshgrid(np.asarray(theta, float), np.asarray(phi, float), indexing="ij")
    spec = music_spectrum(Rh, arr, k, T, P, En=En)
    loc = (spec == maximum_filter(spec, size=3, mode=("nearest", "wrap"))) & (spec > np.median(spec))
    ii, jj = np.nonzero(loc)
    vals = spec[ii, jj]
    pts = np.column_stack([T[ii, jj], P[ii, jj]])
    order = np.argsort(vals)[::-1]
    pts, vals = pts[order], vals[order]
    # merge duplicates (phi is ambiguous at theta = 0, and -180 == 180)
    keep: list[NDArray] = []
    for p in pts:
        if all(np.linalg.norm(_uv(p) - _uv(q)) > 1e-3 for q in keep):
            keep.append(p)
        if len(keep) == k:
            break
    out = np.array(keep) if keep else np.empty((0, 2))
    return (out, spec) if return_spectrum else out


def _uv(p: NDArray) -> NDArray:
    t, f = np.deg2rad(p)
    return np.array([np.sin(t) * np.cos(f), np.sin(t) * np.sin(f), np.cos(t)])
