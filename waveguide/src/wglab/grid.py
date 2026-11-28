"""Uniform computational grids (lengths in micrometres)."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


def _check_uniform(a: np.ndarray, name: str) -> None:
    if a.ndim != 1 or a.size < 3:
        raise ValueError(f"{name} must be a 1D array with at least 3 points")
    d = np.diff(a)
    if np.any(d <= 0):
        raise ValueError(f"{name} must be strictly ascending")
    if not np.allclose(d, d[0], rtol=1e-9, atol=0):
        raise ValueError(f"{name} must be uniformly spaced")


@dataclass(frozen=True, eq=False)
class Grid1D:
    """A uniform 1D grid of sample points ``x`` (µm)."""

    x: np.ndarray

    def __post_init__(self):
        x = np.asarray(self.x, dtype=float)
        _check_uniform(x, "x")
        object.__setattr__(self, "x", x)

    @classmethod
    def from_extent(cls, xmin: float, xmax: float, n: int) -> "Grid1D":
        """``n`` points spanning ``[xmin, xmax]`` inclusive."""
        return cls(np.linspace(xmin, xmax, int(n)))

    @classmethod
    def from_spacing(cls, xmin: float, xmax: float, dx: float) -> "Grid1D":
        """Grid with spacing as close as possible to ``dx`` spanning ``[xmin, xmax]``."""
        n = int(round((xmax - xmin) / dx)) + 1
        return cls.from_extent(xmin, xmax, n)

    @property
    def dx(self) -> float:
        return float(self.x[1] - self.x[0])

    @property
    def n(self) -> int:
        return self.x.size

    @property
    def shape(self) -> tuple[int]:
        return (self.x.size,)

    @property
    def extent(self) -> tuple[float, float]:
        return float(self.x[0]), float(self.x[-1])

    def params(self) -> dict:
        return {"type": "Grid1D", "xmin": self.extent[0], "xmax": self.extent[1], "n": self.n}


@dataclass(frozen=True, eq=False)
class Grid2D:
    """A uniform 2D cross-section grid. Arrays on it have shape ``(ny, nx)``."""

    x: np.ndarray
    y: np.ndarray

    def __post_init__(self):
        x = np.asarray(self.x, dtype=float)
        y = np.asarray(self.y, dtype=float)
        _check_uniform(x, "x")
        _check_uniform(y, "y")
        object.__setattr__(self, "x", x)
        object.__setattr__(self, "y", y)

    @classmethod
    def from_extent(cls, xmin, xmax, nx, ymin=None, ymax=None, ny=None) -> "Grid2D":
        ymin = xmin if ymin is None else ymin
        ymax = xmax if ymax is None else ymax
        ny = nx if ny is None else ny
        return cls(np.linspace(xmin, xmax, int(nx)), np.linspace(ymin, ymax, int(ny)))

    @property
    def dx(self) -> float:
        return float(self.x[1] - self.x[0])

    @property
    def dy(self) -> float:
        return float(self.y[1] - self.y[0])

    @property
    def dA(self) -> float:
        return self.dx * self.dy

    @property
    def shape(self) -> tuple[int, int]:
        return (self.y.size, self.x.size)

    def meshgrid(self) -> tuple[np.ndarray, np.ndarray]:
        """``X, Y`` arrays of shape ``(ny, nx)``."""
        return np.meshgrid(self.x, self.y)

    def params(self) -> dict:
        return {
            "type": "Grid2D",
            "xmin": float(self.x[0]), "xmax": float(self.x[-1]), "nx": self.x.size,
            "ymin": float(self.y[0]), "ymax": float(self.y[-1]), "ny": self.y.size,
        }
