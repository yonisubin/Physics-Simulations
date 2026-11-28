r"""TLS-ESPRIT (Roy & Kailath 1989) for ULAs and URAs.

Two identical subarrays displaced by :math:`\boldsymbol{\Delta}` see each source rotated
by :math:`e^{\,jk\boldsymbol{\Delta}\cdot\mathbf{u}_k}`. With selection matrices
:math:`\mathbf{J}_1, \mathbf{J}_2`, the signal subspace satisfies
:math:`\mathbf{J}_2\mathbf{E}_s = \mathbf{J}_1\mathbf{E}_s\boldsymbol{\Psi}`, and the
eigenvalues of :math:`\boldsymbol{\Psi}` are the rotation factors. The total-least-squares
solution takes the eigenvectors :math:`\mathbf{V}` of
:math:`[\mathbf{E}_1\ \mathbf{E}_2]^H[\mathbf{E}_1\ \mathbf{E}_2]` (descending) and

.. math:: \boldsymbol{\Psi} = -\mathbf{V}_{12}\mathbf{V}_{22}^{-1},\qquad
          \sin\theta_k = \frac{\arg\psi_k}{k\Delta}

No angle search is needed.
"""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray

from ..geometry import ULA, URA
from ._common import eig_desc, pad_estimates
from .music import prepare

__all__ = ["tls_rotation", "ls_rotation", "auto_shift", "esprit", "esprit_2d"]


def tls_rotation(E1: NDArray, E2: NDArray) -> NDArray[np.complex128]:
    r"""TLS solution of :math:`\mathbf{E}_2 \approx \mathbf{E}_1\boldsymbol{\Psi}`."""
    k = E1.shape[1]
    E = np.hstack([E1, E2])
    _, V = eig_desc(E.conj().T @ E)
    V12 = V[:k, k:]
    V22 = V[k:, k:]
    return -V12 @ np.linalg.inv(V22)


def ls_rotation(E1: NDArray, E2: NDArray) -> NDArray[np.complex128]:
    r"""Least-squares solution :math:`\boldsymbol{\Psi} = \mathbf{E}_1^{+}\mathbf{E}_2`."""
    return np.linalg.lstsq(E1, E2, rcond=None)[0]


def auto_shift(n: int) -> int:
    """Subarray displacement ~N/3, which minimizes ESPRIT variance for a ULA in practice."""
    return max(1, int(round(n / 3)))


def esprit(x: ArrayLike | None, arr: ULA, k: int | None = None, R: ArrayLike | None = None,
           shift: int | str = "auto", method: str = "tls", smoothing: str | None = None,
           subarray: int | None = None, forward_backward: bool = False) -> NDArray[np.float64]:
    r"""ESPRIT DOA estimates (deg) for a ULA.

    ``shift=1`` is classic ESPRIT with maximally overlapping subarrays (displacement d).
    Its variance grows relative to the CRB as N increases (≈3 dB above it at N = 10),
    because only adjacent-element phase differences are used. A larger displacement
    :math:`m d` (``shift="auto"`` uses m ≈ N/3) measures a phase m times larger,
    giving near-CRB accuracy. The :math:`2\pi` ambiguity of :math:`\arg\psi_m = mkd\sin\theta + 2\pi q`
    is resolved with the unambiguous shift-1 estimate, and both rotations are diagonalized
    by the same eigenvectors, so sources stay paired.
    """
    if not isinstance(arr, ULA):
        raise TypeError("1D ESPRIT requires a ULA; use esprit_2d for a URA")
    Rh, a_eff, k = prepare(x, arr, k, R, smoothing, subarray, forward_backward)
    _, V = eig_desc(Rh)
    Es = V[:, :k]
    rot = tls_rotation if method == "tls" else ls_rotation
    m = auto_shift(a_eff.n) if shift == "auto" else int(shift)
    m = min(m, a_eff.n - k)  # subarrays need at least k rows
    kd = a_eff.k * a_eff.d
    P1 = rot(Es[:-1], Es[1:])
    lam1, T = np.linalg.eig(P1)
    s = np.angle(lam1) / kd
    if m > 1:
        Pm = rot(Es[:-m], Es[m:])
        lm = np.diag(np.linalg.solve(T, Pm @ T))
        base = np.angle(lm)
        q = np.round((m * kd * s - base) / (2 * np.pi))
        s = (base + 2 * np.pi * q) / (m * kd)
    return pad_estimates(np.rad2deg(np.arcsin(np.clip(s, -1, 1))), k)


def esprit_2d(x: ArrayLike | None, arr: URA, k: int, R: ArrayLike | None = None,
              rng: int | None = 0) -> NDArray[np.float64]:
    r"""2D TLS-ESPRIT for a URA: returns a ``(k, 2)`` array of ``(theta, phi)`` (deg).

    Rotations along x and y, :math:`\boldsymbol\Psi_x` and :math:`\boldsymbol\Psi_y`, share
    eigenvectors. Automatic pairing: diagonalize the random combination
    :math:`\boldsymbol\Psi_x + \gamma\boldsymbol\Psi_y`, then read both rotation factors
    off :math:`\mathbf{T}^{-1}\boldsymbol\Psi\mathbf{T}`. Then
    :math:`u = \arg\psi_x/(kd_x)`, :math:`v = \arg\psi_y/(kd_y)`.
    """
    if not isinstance(arr, URA):
        raise TypeError("esprit_2d requires a URA")
    Rh, _, k = prepare(x, arr, k, R)
    _, V = eig_desc(Rh)
    Es = V[:, :k]
    nx, ny = arr.nx, arr.ny
    idx = np.arange(arr.n).reshape(ny, nx)  # x fastest
    jx1, jx2 = idx[:, :-1].ravel(), idx[:, 1:].ravel()
    jy1, jy2 = idx[:-1, :].ravel(), idx[1:, :].ravel()
    Px = tls_rotation(Es[jx1], Es[jx2])
    Py = tls_rotation(Es[jy1], Es[jy2])
    gamma = np.random.default_rng(rng).uniform(0.5, 2.0)
    _, T = np.linalg.eig(Px + gamma * Py)
    Ti = np.linalg.inv(T)
    lx = np.diag(Ti @ Px @ T)
    ly = np.diag(Ti @ Py @ T)
    u = np.angle(lx) / (arr.k * arr.dx)
    v = np.angle(ly) / (arr.k * arr.dy)
    s = np.clip(np.hypot(u, v), 0, 1)
    th = np.rad2deg(np.arcsin(s))
    ph = np.rad2deg(np.arctan2(v, u))
    out = np.column_stack([th, ph])
    return out[np.argsort(out[:, 0])]
