r"""Array geometries and steering vectors (FR1).

Coordinate convention
---------------------
Directions use the physics spherical convention, with angles in **degrees** at the
public API:

.. math::
    \mathbf{u}(\theta,\phi) = (\sin\theta\cos\phi,\; \sin\theta\sin\phi,\; \cos\theta)

``theta`` is measured from the +z axis (array broadside for planar arrays in the
xy-plane) and ``phi`` from the +x axis. A :class:`ULA` lies along x, so in the
``phi = 0`` cut ``theta`` is the familiar angle from broadside and the inter-element
phase is :math:`k d \sin\theta`. Negative ``theta`` with ``phi = 0`` is the same as
positive ``theta`` with ``phi = 180``; this makes 1D cuts over ``[-90, 90]`` natural.

Steering vector
---------------
.. math::
    \mathbf{a}(\theta,\phi) = \left[e^{\,j k \mathbf{p}_n^T \mathbf{u}(\theta,\phi)}\right]_{n=1}^{N},
    \qquad k = 2\pi/\lambda
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
from numpy.typing import ArrayLike, NDArray

from .constants import DEFAULT_FREQ, wavelength

if TYPE_CHECKING:
    from .elements import ElementPattern

__all__ = ["direction", "Array", "ULA", "URA", "UCA", "from_csv"]


def direction(theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.float64]:
    r"""Unit direction vectors pointing from the array toward (θ, φ), angles in degrees.

    A plane wave arriving from that direction propagates along :math:`-\mathbf{u}`.

    .. math:: \mathbf{u} = (\sin\theta\cos\phi, \sin\theta\sin\phi, \cos\theta)

    Returns an array of shape ``(3, *broadcast(theta, phi).shape)``.
    """
    th, ph = np.broadcast_arrays(np.deg2rad(np.asarray(theta, float)),
                                 np.deg2rad(np.asarray(phi, float)))
    st = np.sin(th)
    return np.stack([st * np.cos(ph), st * np.sin(ph), np.cos(th)])


class Array:
    """An array of identical elements at arbitrary 3D positions.

    Parameters
    ----------
    positions:
        Element positions, shape ``(N, 3)`` (or ``(N, 2)`` / ``(N,)`` which are padded
        with zeros), in meters unless ``units="wavelength"``.
    freq:
        Carrier frequency in Hz (default 2.4 GHz).
    units:
        ``"m"`` or ``"wavelength"``.
    element:
        Element pattern (default isotropic); see :mod:`arraylab.elements`.
    """

    kind: str = "arbitrary"

    def __init__(self, positions: ArrayLike, freq: float = DEFAULT_FREQ,
                 units: str = "m", element: ElementPattern | None = None) -> None:
        p = np.asarray(positions, dtype=float)
        if p.ndim == 1:
            p = p[:, None]
        if p.ndim != 2 or p.shape[1] > 3 or p.shape[0] < 1:
            raise ValueError("positions must have shape (N, 1..3)")
        if p.shape[1] < 3:
            p = np.hstack([p, np.zeros((p.shape[0], 3 - p.shape[1]))])
        self.freq = float(freq)
        self.wavelength = wavelength(self.freq)
        if units in ("wavelength", "wl", "lambda"):
            p = p * self.wavelength
        elif units != "m":
            raise ValueError("units must be 'm' or 'wavelength'")
        self.positions: NDArray[np.float64] = p
        if element is None:
            from .elements import Isotropic
            element = Isotropic()
        self.element = element

    # ------------------------------------------------------------------ basics
    @property
    def n(self) -> int:
        """Number of elements N."""
        return self.positions.shape[0]

    @property
    def k(self) -> float:
        r"""Wavenumber :math:`k = 2\pi/\lambda` (rad/m)."""
        return 2 * np.pi / self.wavelength

    @property
    def positions_wl(self) -> NDArray[np.float64]:
        """Element positions in wavelengths."""
        return self.positions / self.wavelength

    @property
    def aperture(self) -> float:
        """Largest element-to-element distance in meters."""
        p = self.positions
        return float(np.max(np.linalg.norm(p[:, None, :] - p[None, :, :], axis=-1)))

    def copy_with(self, positions: ArrayLike | None = None,
                  freq: float | None = None) -> "Array":
        """Return a generic :class:`Array` with new positions (m) and/or frequency."""
        return Array(self.positions if positions is None else positions,
                     freq=self.freq if freq is None else freq, element=self.element)

    def __repr__(self) -> str:
        return f"{type(self).__name__}(n={self.n}, freq={self.freq:.4g} Hz)"

    # -------------------------------------------------------------- steering
    def steering(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.complex128]:
        r"""Steering vectors over an angle grid.

        .. math:: a_n(\theta,\phi) = e^{\,j k\,\mathbf{p}_n^T \mathbf{u}(\theta,\phi)}

        Returns shape ``(N, *broadcast(theta, phi).shape)``; a scalar angle gives ``(N,)``.
        Fully vectorized: one matrix product over the flattened grid.
        """
        u = direction(theta, phi)
        grid_shape = u.shape[1:]
        phase = self.k * (self.positions @ u.reshape(3, -1))
        return np.exp(1j * phase).reshape((self.n, *grid_shape))

    def steer(self, theta0: float = 0.0, phi0: float = 0.0) -> NDArray[np.complex128]:
        r"""Steering vector :math:`\mathbf{a}(\theta_0,\phi_0)` for use as delay-and-sum weights.

        With :math:`\mathbf{w} = \mathbf{t}\odot\mathbf{a}(\theta_0,\phi_0)` the beam
        :math:`\mathbf{w}^H\mathbf{a}(\theta,\phi)` peaks at :math:`(\theta_0,\phi_0)`.
        """
        return self.steering(theta0, phi0)

    def manifold(self, theta: ArrayLike, phi: ArrayLike = 0.0) -> NDArray[np.complex128]:
        r"""Steering matrix :math:`\mathbf{A} = [\mathbf{a}(\theta_1),\dots,\mathbf{a}(\theta_K)]`
        of shape ``(N, K)`` for 1D lists of angles."""
        th = np.atleast_1d(np.asarray(theta, float))
        ph = np.broadcast_to(np.asarray(phi, float), th.shape)
        return self.steering(th, ph)

    # ---------------------------------------------------------------- pattern
    def array_factor(self, w: ArrayLike, theta: ArrayLike,
                     phi: ArrayLike = 0.0) -> NDArray[np.complex128]:
        r"""Array factor :math:`AF = \mathbf{w}^H \mathbf{a}(\theta,\phi)`."""
        from .pattern import array_factor
        return array_factor(self, w, theta, phi)

    def pattern(self, w: ArrayLike, theta: ArrayLike, phi: ArrayLike = 0.0,
                element: bool = True) -> NDArray[np.complex128]:
        r"""Far-field pattern :math:`F = E(\theta,\phi)\,\mathbf{w}^H\mathbf{a}(\theta,\phi)`."""
        from .pattern import pattern
        return pattern(self, w, theta, phi, element=element)


class ULA(Array):
    r"""Uniform linear array along the x axis, centered on the origin.

    Element n sits at :math:`x_n = (n - \tfrac{N-1}{2})\,d`.

    Parameters
    ----------
    n: number of elements.
    d: spacing, in wavelengths by default (``units="wavelength"``) or meters.
    """

    kind = "ula"

    def __init__(self, n: int, d: float = 0.5, freq: float = DEFAULT_FREQ,
                 units: str = "wavelength", element: ElementPattern | None = None) -> None:
        if n < 1:
            raise ValueError("n must be >= 1")
        x = (np.arange(n) - (n - 1) / 2) * d
        super().__init__(np.column_stack([x, np.zeros(n), np.zeros(n)]),
                         freq=freq, units=units, element=element)
        self.d = float(self.positions[1, 0] - self.positions[0, 0]) if n > 1 else 0.0

    @property
    def d_wl(self) -> float:
        """Spacing in wavelengths."""
        return self.d / self.wavelength


class URA(Array):
    r"""Uniform rectangular array in the xy-plane, centered on the origin.

    Element (m, n) sits at :math:`((m-\tfrac{N_x-1}{2})d_x,\,(n-\tfrac{N_y-1}{2})d_y,\,0)`,
    ordered with the x index varying fastest (``index = n * nx + m``).
    """

    kind = "ura"

    def __init__(self, nx: int, ny: int, dx: float = 0.5, dy: float | None = None,
                 freq: float = DEFAULT_FREQ, units: str = "wavelength",
                 element: ElementPattern | None = None) -> None:
        if nx < 1 or ny < 1:
            raise ValueError("nx, ny must be >= 1")
        dy = dx if dy is None else dy
        xs = (np.arange(nx) - (nx - 1) / 2) * dx
        ys = (np.arange(ny) - (ny - 1) / 2) * dy
        X, Y = np.meshgrid(xs, ys)  # shape (ny, nx): x fastest when raveled
        pos = np.column_stack([X.ravel(), Y.ravel(), np.zeros(nx * ny)])
        super().__init__(pos, freq=freq, units=units, element=element)
        self.nx, self.ny = nx, ny
        scale = self.wavelength if units in ("wavelength", "wl", "lambda") else 1.0
        self.dx, self.dy = dx * scale, dy * scale


class UCA(Array):
    r"""Uniform circular array of radius r in the xy-plane.

    Element n sits at :math:`r(\cos\gamma_n, \sin\gamma_n, 0)`, :math:`\gamma_n = 2\pi n/N`.
    """

    kind = "uca"

    def __init__(self, n: int, radius: float = 0.5, freq: float = DEFAULT_FREQ,
                 units: str = "wavelength", element: ElementPattern | None = None) -> None:
        if n < 1:
            raise ValueError("n must be >= 1")
        g = 2 * np.pi * np.arange(n) / n
        pos = radius * np.column_stack([np.cos(g), np.sin(g), np.zeros(n)])
        super().__init__(pos, freq=freq, units=units, element=element)
        scale = self.wavelength if units in ("wavelength", "wl", "lambda") else 1.0
        self.radius = radius * scale


def from_csv(path: str | Path, freq: float = DEFAULT_FREQ, units: str = "m",
             element: ElementPattern | None = None) -> Array:
    """Load arbitrary element positions from a CSV with columns ``x,y[,z]``.

    A header row is allowed (detected when the first row is not numeric).
    """
    text = Path(path).read_text().strip().splitlines()
    rows = []
    for i, line in enumerate(text):
        parts = [s.strip() for s in line.replace(";", ",").split(",") if s.strip()]
        try:
            rows.append([float(s) for s in parts])
        except ValueError:
            if i == 0:
                continue
            raise
    return Array(np.array(rows), freq=freq, units=units, element=element)
