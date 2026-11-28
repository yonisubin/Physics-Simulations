r"""Element field patterns E(θ, φ) (FR2).

The total pattern is the element pattern times the array factor (pattern
multiplication, the antenna analogue of the single-slit envelope multiplying
the multi-slit fringes):

.. math:: F(\theta,\phi) = E(\theta,\phi)\,\mathbf{w}^H\mathbf{a}(\theta,\phi)

All patterns return the **field amplitude**, normalized to a maximum of 1.
Dipoles are characterized by the angle :math:`\psi` between the propagation direction
and the dipole axis, :math:`\cos\psi = \mathbf{u}\cdot\hat{\mathbf{z}}'`.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.interpolate import RegularGridInterpolator

from .geometry import direction

__all__ = ["ElementPattern", "Isotropic", "ShortDipole", "HalfWaveDipole", "CosineN",
           "TabulatedPattern"]

_AXES = {"x": (1.0, 0.0, 0.0), "y": (0.0, 1.0, 0.0), "z": (0.0, 0.0, 1.0)}


class ElementPattern:
    """Base class: callable returning |E| on an angle grid (degrees)."""

    name = "element"

    def __call__(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
        raise NotImplementedError

    def __repr__(self) -> str:
        return f"{type(self).__name__}()"


class Isotropic(ElementPattern):
    r"""Isotropic radiator, :math:`E(\theta,\phi) = 1`."""

    name = "isotropic"

    def __call__(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
        th, ph = np.broadcast_arrays(np.asarray(theta, float), np.asarray(phi, float))
        return np.ones(th.shape)


class _Dipole(ElementPattern):
    def __init__(self, axis: str | ArrayLike = "x") -> None:
        a = np.asarray(_AXES[axis] if isinstance(axis, str) else axis, float)
        self.axis = a / np.linalg.norm(a)

    def _cos_psi(self, theta: ArrayLike, phi: ArrayLike) -> NDArray[np.float64]:
        u = direction(theta, phi)
        return np.clip(np.tensordot(self.axis, u, axes=(0, 0)), -1.0, 1.0)


class ShortDipole(_Dipole):
    r"""Hertzian (short) dipole along ``axis``: :math:`E = \sin\psi`."""

    name = "short dipole"

    def __call__(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
        c = self._cos_psi(theta, phi)
        return np.sqrt(np.maximum(0.0, 1.0 - c**2))


class HalfWaveDipole(_Dipole):
    r"""Half-wave dipole along ``axis``:

    .. math:: E = \frac{\cos(\tfrac{\pi}{2}\cos\psi)}{\sin\psi}
    """

    name = "half-wave dipole"

    def __call__(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
        c = self._cos_psi(theta, phi)
        s = np.sqrt(np.maximum(0.0, 1.0 - c**2))
        out = np.zeros_like(c)
        ok = s > 1e-12
        out[ok] = np.cos(0.5 * np.pi * c[ok]) / s[ok]
        return out


class CosineN(ElementPattern):
    r"""Patch-like :math:`\cos^n\theta` pattern facing +z, zero in the back hemisphere.

    .. math:: E(\theta) = \max(\cos\theta, 0)^{n}

    (``n`` applies to the field; the power pattern is :math:`\cos^{2n}\theta`.)
    """

    name = "cos^n"

    def __init__(self, n: float = 1.0) -> None:
        if n < 0:
            raise ValueError("n must be >= 0")
        self.n = float(n)

    def __call__(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
        th, _ = np.broadcast_arrays(np.asarray(theta, float), np.asarray(phi, float))
        return np.maximum(np.cos(np.deg2rad(th)), 0.0) ** self.n

    def __repr__(self) -> str:
        return f"CosineN(n={self.n:g})"


class TabulatedPattern(ElementPattern):
    r"""Measured or simulated element pattern on a regular (θ, φ) grid.

    Bilinear interpolation of the **field amplitude**; ``values`` may be given in
    dB (``db=True``, power dB, so :math:`|E| = 10^{G/20}`). Useful for importing a
    pattern from a method-of-moments solver.

    Parameters
    ----------
    theta, phi: 1D grid axes in degrees (theta in [0, 180], phi in [0, 360)).
    values: shape ``(len(theta), len(phi))``.
    """

    name = "tabulated"

    def __init__(self, theta: ArrayLike, phi: ArrayLike, values: ArrayLike,
                 db: bool = False) -> None:
        th = np.asarray(theta, float)
        ph = np.asarray(phi, float)
        v = np.asarray(values, float)
        if v.shape != (th.size, ph.size):
            raise ValueError("values must have shape (len(theta), len(phi))")
        amp = 10 ** (v / 20) if db else np.abs(v)
        amp = amp / amp.max()
        # wrap phi for periodic interpolation
        if ph.size > 1:
            ph = np.concatenate([ph, [ph[0] + 360.0]])
            amp = np.concatenate([amp, amp[:, :1]], axis=1)
            self._interp = RegularGridInterpolator((th, ph), amp, bounds_error=False,
                                                   fill_value=None)
        else:
            self._interp = None
            self._theta, self._amp = th, amp[:, 0]
        self._phi0 = float(ph[0])

    def __call__(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
        th, ph = np.broadcast_arrays(np.asarray(theta, float), np.asarray(phi, float))
        # map negative theta (1D-cut convention) to phi + 180
        neg = th < 0
        th = np.where(neg, -th, th)
        ph = np.where(neg, ph + 180.0, ph)
        if self._interp is None:
            return np.interp(th, self._theta, self._amp)
        ph = self._phi0 + np.mod(ph - self._phi0, 360.0)
        pts = np.stack([th.ravel(), ph.ravel()], axis=-1)
        return np.maximum(self._interp(pts), 0.0).reshape(th.shape)

    @classmethod
    def from_csv(cls, path: str | Path, db: bool = True) -> "TabulatedPattern":
        """Load a long-format CSV with columns ``theta,phi,value`` (header optional)."""
        data = []
        for i, line in enumerate(Path(path).read_text().strip().splitlines()):
            try:
                data.append([float(s) for s in line.split(",")[:3]])
            except ValueError:
                if i == 0:
                    continue
                raise
        arr = np.array(data)
        th = np.unique(arr[:, 0])
        ph = np.unique(arr[:, 1])
        grid = np.full((th.size, ph.size), np.nan)
        ti = np.searchsorted(th, arr[:, 0])
        pi = np.searchsorted(ph, arr[:, 1])
        grid[ti, pi] = arr[:, 2]
        if np.isnan(grid).any():
            raise ValueError("CSV does not cover a full regular grid")
        return cls(th, ph, grid, db=db)
