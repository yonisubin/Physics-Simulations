"""Refractive-index profiles (BACKGROUND.md §3, §8–10).

Every 1D profile is described, at each propagation distance ``z``, by a list of
rectangular *segments* ``(xmin, xmax, n)`` sitting on a uniform cladding of index
``n_clad``. Rasterising segments onto a grid is done in one place
(:func:`rasterize_segments`), which also implements sub-pixel smoothing (G-1):
each grid cell receives the exact cell-average of ``n²``. For TE fields (electric
field parallel to the interfaces) the cell average of ``n²`` is the correct
effective permittivity, and it restores clean second-order convergence.

Overlapping segments are merged as a *union*: where segments overlap, the
largest index wins. This makes composite structures (a Y-branch whose arms start
on top of each other, two slabs that touch) behave sensibly.

All lengths are in µm.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol, Sequence, runtime_checkable

import numpy as np

from .grid import Grid1D, Grid2D

Segment = tuple[float, float, complex]


@runtime_checkable
class IndexProfile(Protocol):
    n_clad: float

    def n(self, grid, z: float = 0.0, smoothing: bool = True) -> np.ndarray: ...

    def params(self) -> dict: ...


# ----------------------------------------------------------------------------
# rasterisation
# ----------------------------------------------------------------------------

def rasterize_segments(segments: Sequence[Segment], n_bg, x: np.ndarray, smoothing: bool = True) -> np.ndarray:
    """Index on the points ``x`` of a set of segments on background ``n_bg``.

    With ``smoothing`` each sample gets ``sqrt(<n²>)`` averaged over its cell
    ``[x - dx/2, x + dx/2]``; this is computed exactly by integrating the
    piecewise-constant ``n²(x)``.
    """
    x = np.asarray(x, dtype=float)
    segs = [(float(a), float(b), n) for a, b, n in segments if b > a]
    is_complex = np.iscomplexobj(n_bg) or any(np.iscomplexobj(s[2]) for s in segs)
    dtype = complex if is_complex else float
    nb2 = np.asarray(n_bg, dtype=dtype) ** 2
    if not segs:
        return np.full(x.shape, np.sqrt(nb2), dtype=dtype)

    bps = np.unique(np.array([v for a, b, _ in segs for v in (a, b)]))
    mids = 0.5 * (bps[:-1] + bps[1:])
    # index on each elementary interval: union, largest index wins
    val = np.full(mids.shape, np.asarray(n_bg, dtype=dtype))
    for a, b, n in segs:
        inside = (mids > a) & (mids < b)
        repl = inside & (np.real(n) > np.real(val))
        val[repl] = n
    dn2 = val ** 2 - nb2  # contrast on each interval

    if not smoothing:
        idx = np.searchsorted(bps, x, side="right") - 1
        out = np.full(x.shape, nb2, dtype=dtype)
        ok = (idx >= 0) & (idx < dn2.size)
        out[ok] = nb2 + dn2[idx[ok]]
        return np.sqrt(out)

    # F(x) = ∫ (n² - n_bg²) dx  is piecewise linear with knots at bps
    F = np.concatenate([[0.0], np.cumsum(dn2 * np.diff(bps))]).astype(dtype)
    dx = x[1] - x[0] if x.size > 1 else 1.0
    lo, hi = x - dx / 2, x + dx / 2
    if is_complex:
        Fi = lambda t: np.interp(t, bps, F.real) + 1j * np.interp(t, bps, F.imag)  # noqa: E731
    else:
        Fi = lambda t: np.interp(t, bps, F)  # noqa: E731
    n2 = nb2 + (Fi(hi) - Fi(lo)) / dx
    return np.sqrt(n2)


def _as_x(grid) -> np.ndarray:
    if isinstance(grid, Grid1D):
        return grid.x
    if isinstance(grid, Grid2D):
        raise TypeError("this profile is 1D; use a Grid1D")
    return np.asarray(grid, dtype=float)


# ----------------------------------------------------------------------------
# 1D profiles
# ----------------------------------------------------------------------------

class Profile1D:
    """Base class: subclasses implement :meth:`segments` and :meth:`params`."""

    # subclasses provide n_clad, n_core (and optionally length / total_length)
    z_invariant = True

    def segments(self, z: float = 0.0) -> list[Segment]:
        raise NotImplementedError

    def n(self, grid, z: float = 0.0, smoothing: bool = True) -> np.ndarray:
        """Index sampled on ``grid`` at propagation distance ``z``."""
        return rasterize_segments(self.segments(z), self.n_clad, _as_x(grid), smoothing)

    def index_map(self, grid, z: np.ndarray, smoothing: bool = False) -> np.ndarray:
        """Real index on a ``(len(z), nx)`` map, e.g. for drawing outlines."""
        return np.array([np.real(self.n(grid, float(zz), smoothing)) for zz in np.atleast_1d(z)])

    def params(self) -> dict:
        raise NotImplementedError

    def __add__(self, other: "Profile1D") -> "Composite":
        return Composite([self, other])


@dataclass
class Uniform(Profile1D):
    """A uniform medium (no waveguide)."""

    n_clad: float = 1.45

    def __post_init__(self):
        self.n_core = self.n_clad

    def segments(self, z=0.0):
        return []

    def params(self):
        return {"type": "Uniform", "n_clad": self.n_clad}


@dataclass
class Slab(Profile1D):
    """Symmetric step-index slab of full thickness ``width`` centred at ``center``."""

    width: float
    n_core: float
    n_clad: float
    center: float = 0.0

    def segments(self, z=0.0):
        h = self.width / 2
        return [(self.center - h, self.center + h, self.n_core)]

    def params(self):
        return {"type": "Slab", "width": self.width, "n_core": self.n_core,
                "n_clad": self.n_clad, "center": self.center}


@dataclass
class Composite(Profile1D):
    """Union of several profiles sharing the same cladding (G-3)."""

    parts: list = field(default_factory=list)

    def __post_init__(self):
        if not self.parts:
            raise ValueError("Composite needs at least one part")
        ncl = {p.n_clad for p in self.parts}
        if len(ncl) != 1:
            raise ValueError("all parts of a Composite must share n_clad")
        self.n_clad = self.parts[0].n_clad
        self.n_core = max(np.real(p.n_core) for p in self.parts)
        self.z_invariant = all(p.z_invariant for p in self.parts)
        self.length = min(getattr(p, "length", np.inf) for p in self.parts)

    def segments(self, z=0.0):
        return [s for p in self.parts for s in p.segments(z)]

    def params(self):
        return {"type": "Composite", "parts": [p.params() for p in self.parts]}

    def __add__(self, other):
        return Composite(self.parts + [other])


def _raised_cosine(t: np.ndarray | float) -> np.ndarray | float:
    """Smooth 0→1 transition for t in [0, 1] (clipped outside)."""
    t = np.clip(t, 0.0, 1.0)
    return 0.5 * (1 - np.cos(np.pi * t))


@dataclass
class DirectionalCoupler(Profile1D):
    """Two identical slabs (``width``) separated by edge-to-edge ``gap``.

    Without ``s_bend`` the guides are parallel for all ``z`` (an ideal coupler of
    length ``length``). With ``s_bend={"length": Ls, "offset": d}`` each guide
    starts ``d`` further out, converges through a raised-cosine S-bend of length
    ``Ls``, runs parallel for ``length`` and diverges again — the device actually
    built on a chip. Total length is then ``2*Ls + length``.

    ``width2`` (optional) makes the second guide different, for the
    phase-mismatched coupler (BACKGROUND.md §8, "Extra observations").
    """

    width: float
    gap: float
    length: float
    n_core: float
    n_clad: float
    s_bend: dict | None = None
    width2: float | None = None

    def __post_init__(self):
        self.z_invariant = self.s_bend is None
        if self.s_bend is not None:
            self.total_length = 2 * self.s_bend["length"] + self.length
        else:
            self.total_length = self.length

    @property
    def w2(self) -> float:
        return self.width if self.width2 is None else self.width2

    def offset(self, z: float) -> float:
        """Extra outward displacement of each guide at ``z``."""
        if self.s_bend is None:
            return 0.0
        Ls, d = self.s_bend["length"], self.s_bend["offset"]
        if z < Ls:
            return d * (1 - _raised_cosine(z / Ls))
        if z < Ls + self.length:
            return 0.0
        return d * _raised_cosine((z - Ls - self.length) / Ls)

    def centers(self, z: float = 0.0) -> tuple[float, float]:
        o = self.offset(z)
        c1 = -(self.gap / 2 + self.width / 2) - o
        c2 = +(self.gap / 2 + self.w2 / 2) + o
        return c1, c2

    def segments(self, z=0.0):
        c1, c2 = self.centers(z)
        return [(c1 - self.width / 2, c1 + self.width / 2, self.n_core),
                (c2 - self.w2 / 2, c2 + self.w2 / 2, self.n_core)]

    def guide(self, which: int, z: float = 0.0) -> Slab:
        """The isolated slab ``which`` (0 = left, 1 = right) at ``z``."""
        c = self.centers(z)[which]
        return Slab(self.width if which == 0 else self.w2, self.n_core, self.n_clad, c)

    def params(self):
        return {"type": "DirectionalCoupler", "width": self.width, "gap": self.gap,
                "length": self.length, "n_core": self.n_core, "n_clad": self.n_clad,
                "s_bend": self.s_bend, "width2": self.width2}


@dataclass
class MMI(Profile1D):
    """Multimode-interference coupler (BACKGROUND.md §9).

    Layout along ``z``: access guides (width ``width_io``, centred at
    ``input_offsets``) for ``access_length``, the multimode section
    (``width_mmi`` × ``length_mmi``), then output guides at ``output_offsets``
    for another ``access_length``.
    """

    width_mmi: float
    length_mmi: float
    width_io: float
    input_offsets: Sequence[float]
    output_offsets: Sequence[float]
    n_core: float
    n_clad: float
    access_length: float = 50.0

    def __post_init__(self):
        self.z_invariant = False
        self.total_length = 2 * self.access_length + self.length_mmi
        self.length = self.total_length

    @property
    def z_start(self) -> float:
        return self.access_length

    @property
    def z_end(self) -> float:
        return self.access_length + self.length_mmi

    def segments(self, z=0.0):
        h = self.width_io / 2
        if z < self.z_start:
            return [(c - h, c + h, self.n_core) for c in self.input_offsets]
        if z < self.z_end:
            return [(-self.width_mmi / 2, self.width_mmi / 2, self.n_core)]
        return [(c - h, c + h, self.n_core) for c in self.output_offsets]

    def params(self):
        return {"type": "MMI", "width_mmi": self.width_mmi, "length_mmi": self.length_mmi,
                "width_io": self.width_io, "input_offsets": list(self.input_offsets),
                "output_offsets": list(self.output_offsets), "n_core": self.n_core,
                "n_clad": self.n_clad, "access_length": self.access_length}


@dataclass
class YBranch(Profile1D):
    """Symmetric Y-branch: one guide splitting into two straight arms.

    The input guide runs for ``input_length``; the two arms then diverge with
    ``half_angle`` (degrees) each over ``length``, and continue parallel for
    ``output_length``. Where the arms overlap near the split point the union
    simply forms a widening taper.
    """

    width: float
    half_angle: float
    length: float
    n_core: float
    n_clad: float
    input_length: float = 100.0
    output_length: float = 200.0

    def __post_init__(self):
        self.z_invariant = False
        self.total_length = self.input_length + self.length + self.output_length

    def arm_center(self, z: float) -> float:
        t = np.clip(z - self.input_length, 0.0, self.length)
        return float(t * np.tan(np.radians(self.half_angle)))

    @property
    def final_separation(self) -> float:
        return 2 * self.arm_center(self.input_length + self.length)

    def segments(self, z=0.0):
        c, h = self.arm_center(z), self.width / 2
        return [(-c - h, -c + h, self.n_core), (c - h, c + h, self.n_core)]

    def params(self):
        return {"type": "YBranch", "width": self.width, "half_angle": self.half_angle,
                "length": self.length, "n_core": self.n_core, "n_clad": self.n_clad,
                "input_length": self.input_length, "output_length": self.output_length}


@dataclass
class BendEquivalent(Profile1D):
    """Conformal-mapping equivalent of a bend of radius ``radius`` (BACKGROUND.md §10).

    A guide curving with radius ``R`` (positive: centre of curvature at
    ``x = -R``, so the outside of the bend is ``+x``) behaves like a straight guide
    with index ``n(x) (1 + x/R)``.
    """

    base: Profile1D
    radius: float

    def __post_init__(self):
        self.n_clad = self.base.n_clad
        self.n_core = self.base.n_core
        self.z_invariant = self.base.z_invariant
        self.length = getattr(self.base, "length", np.inf)

    def segments(self, z=0.0):
        return self.base.segments(z)

    def n(self, grid, z=0.0, smoothing=True):
        x = _as_x(grid)
        return self.base.n(grid, z, smoothing) * (1 + x / self.radius)

    def params(self):
        return {"type": "BendEquivalent", "base": self.base.params(), "radius": self.radius}


# ----------------------------------------------------------------------------
# 2D cross-sections
# ----------------------------------------------------------------------------

@dataclass
class StepFiber:
    """Step-index circular fiber of core ``radius`` (2D cross-section)."""

    radius: float
    n_core: float
    n_clad: float
    center: tuple[float, float] = (0.0, 0.0)
    supersample: int = 8
    z_invariant: bool = True

    @classmethod
    def from_na(cls, radius: float, n_clad: float, na: float, **kw) -> "StepFiber":
        """Build from the numerical aperture NA = sqrt(n_core² - n_clad²)."""
        return cls(radius, float(np.sqrt(n_clad ** 2 + na ** 2)), n_clad, **kw)

    @property
    def na(self) -> float:
        return float(np.sqrt(self.n_core ** 2 - self.n_clad ** 2))

    def n(self, grid: Grid2D, z: float = 0.0, smoothing: bool = True) -> np.ndarray:
        """Index on ``grid`` (shape ``(ny, nx)``); smoothing averages n² over
        ``supersample²`` sub-points per cell."""
        if not isinstance(grid, Grid2D):
            raise TypeError("StepFiber needs a Grid2D")
        x0, y0 = self.center
        if not smoothing:
            X, Y = grid.meshgrid()
            inside = (X - x0) ** 2 + (Y - y0) ** 2 <= self.radius ** 2
            return np.where(inside, self.n_core, self.n_clad).astype(float)
        s = self.supersample
        off = (np.arange(s) + 0.5) / s - 0.5
        frac = np.zeros(grid.shape)
        for oy in off:
            Y = grid.y[:, None] + oy * grid.dy - y0
            for ox in off:
                X = grid.x[None, :] + ox * grid.dx - x0
                frac += (X ** 2 + Y ** 2 <= self.radius ** 2)
        frac /= s * s
        n2 = self.n_clad ** 2 + frac * (self.n_core ** 2 - self.n_clad ** 2)
        return np.sqrt(n2)

    def params(self):
        return {"type": "StepFiber", "radius": self.radius, "n_core": self.n_core,
                "n_clad": self.n_clad, "center": list(self.center)}
