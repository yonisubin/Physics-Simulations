"""Finite-difference eigenmode solvers (BACKGROUND.md §6).

A guided mode E = ψ(x, y) e^{iβz} satisfies

    (∂²/∂x² + ∂²/∂y² + k0² n²(x, y)) ψ = β² ψ.

On a uniform grid the second derivatives become the three-point stencil
(ψ_{i-1} − 2ψ_i + ψ_{i+1}) / h², with ψ = 0 just outside the window, so the
problem is a sparse matrix eigenproblem  A ψ = β² ψ  with
A = D2 + k0² diag(n²)  (requirement M-1). The guided modes are the eigenvalues
closest to (just below) k0² n_max², found by shift-invert Lanczos (M-2).
"""

from __future__ import annotations

import logging
import warnings
from dataclasses import dataclass

import numpy as np
import scipy.sparse as sp
import scipy.sparse.linalg as spla

from .analytic import fix_phase, k0_of
from .grid import Grid1D, Grid2D

log = logging.getLogger(__name__)

EDGE_TOL = 1e-4


@dataclass
class Mode:
    """A guided mode. ``field`` is normalised to ∫|ψ|² dA = 1 (sum·dx[·dy])."""

    neff: float | complex
    beta: float | complex
    field: np.ndarray
    grid: Grid1D | Grid2D
    wavelength: float
    label: str | None = None

    @property
    def intensity(self) -> np.ndarray:
        return np.abs(self.field) ** 2

    def __repr__(self) -> str:
        nf = f"{self.neff.real:.8f}" if np.iscomplexobj(self.neff) else f"{self.neff:.8f}"
        return f"Mode({self.label}, neff={nf})"


class ModeList(list):
    """List of :class:`Mode` (descending n_eff) that also records how many
    eigenvalues were discarded as unguided box/radiation modes (M-3)."""

    discarded: int = 0


def second_difference(n: int, h: float) -> sp.csr_matrix:
    """Sparse 1D Laplacian (Dirichlet) of size n×n with spacing h."""
    main = np.full(n, -2.0 / h ** 2)
    off = np.full(n - 1, 1.0 / h ** 2)
    return sp.diags([off, main, off], [-1, 0, 1], format="csr")


def operator_1d(n_profile: np.ndarray, grid: Grid1D, wavelength: float) -> sp.csr_matrix:
    """A = D2 + k0² diag(n²) on a 1D grid (M-1)."""
    k0 = k0_of(wavelength)
    return (second_difference(grid.n, grid.dx) + sp.diags(k0 ** 2 * n_profile ** 2)).tocsr()


def operator_2d(n_profile: np.ndarray, grid: Grid2D, wavelength: float) -> sp.csr_matrix:
    """A = Dxx + Dyy + k0² diag(n²) for fields of shape (ny, nx), raveled C-order."""
    k0 = k0_of(wavelength)
    ny, nx = grid.shape
    Dx = second_difference(nx, grid.dx)
    Dy = second_difference(ny, grid.dy)
    L = sp.kron(sp.identity(ny), Dx) + sp.kron(Dy, sp.identity(nx))
    return (L + sp.diags(k0 ** 2 * n_profile.ravel() ** 2)).tocsr()


def _eig_near(A: sp.spmatrix, k: int, sigma: float, complex_index: bool):
    k = min(k, A.shape[0] - 2)
    if complex_index:
        vals, vecs = spla.eigs(A.astype(complex), k=k, sigma=sigma, which="LM")
    else:
        vals, vecs = spla.eigsh(A, k=k, sigma=sigma, which="LM")
    return vals, vecs


def _edge_check(field: np.ndarray, label: str) -> None:
    f = np.abs(field)
    peak = f.max()
    if f.ndim == 1:
        edge = max(f[0], f[-1])
    else:
        edge = max(f[0, :].max(), f[-1, :].max(), f[:, 0].max(), f[:, -1].max())
    if edge > EDGE_TOL * peak:
        warnings.warn(
            f"mode {label}: field at the window edge is {edge / peak:.1e} of its peak "
            f"(> {EDGE_TOL:g}); the window is probably too small (M-6)",
            RuntimeWarning, stacklevel=3)


def _finish(vals, vecs, n_clad, k0, grid, wavelength, shape, dA, prefix, n_requested):
    neffs = np.sqrt(vals.astype(complex)) / k0
    order = np.argsort(-neffs.real)
    modes = ModeList()
    discarded = 0
    for i in order:
        ne = neffs[i]
        if ne.real <= n_clad:
            discarded += 1
            continue
        f = vecs[:, i].reshape(shape)
        f = f / np.sqrt(np.sum(np.abs(f) ** 2) * dA)
        f = fix_phase(f)
        complex_mode = abs(ne.imag) > 1e-14 * abs(ne.real)
        neff = complex(ne) if complex_mode else float(ne.real)
        if not complex_mode:
            f = np.real_if_close(f, tol=1e6)
        label = f"{prefix}{len(modes)}"
        _edge_check(f, label)
        modes.append(Mode(neff=neff, beta=k0 * neff, field=np.asarray(f),
                          grid=grid, wavelength=wavelength, label=label))
    modes.discarded = discarded
    log.info("kept %d guided modes, discarded %d unguided eigenvalues", len(modes), discarded)
    return modes


def solve_modes_1d(profile, grid: Grid1D, wavelength: float, num_modes: int = 4,
                   smoothing: bool = True, z: float = 0.0, n_clad: float | None = None) -> ModeList:
    """Guided TE modes of a 1D index profile.

    Parameters
    ----------
    profile : IndexProfile or array
        Index profile (or the index already sampled on ``grid``).
    grid : Grid1D
        Uniform grid; the window must be wide enough for the evanescent tails.
    wavelength : float
        Vacuum wavelength λ0 in µm.
    num_modes : int
        Number of eigenvalues requested near k0² n_max². Unguided ones are discarded,
        so fewer modes may be returned (see ``ModeList.discarded``).
    n_clad : float, optional
        Cutoff index for the guided-mode filter; defaults to ``profile.n_clad``
        (or the minimum of the sampled index).

    Returns
    -------
    ModeList of Mode, sorted by descending n_eff (M-4), labelled "TE0", "TE1", …
    """
    n = np.asarray(profile.n(grid, z, smoothing) if hasattr(profile, "n") else profile)
    if n_clad is None:
        n_clad = getattr(profile, "n_clad", float(np.min(n.real)))
    k0 = k0_of(wavelength)
    A = operator_1d(n, grid, wavelength)
    sigma = k0 ** 2 * float(np.max(n.real)) ** 2
    vals, vecs = _eig_near(A, num_modes, sigma, np.iscomplexobj(n))
    return _finish(vals, vecs, np.real(n_clad), k0, grid, wavelength, grid.shape, grid.dx, "TE", num_modes)


def solve_modes_2d(profile, grid: Grid2D, wavelength: float, num_modes: int = 4,
                   smoothing: bool = True, z: float = 0.0, n_clad: float | None = None) -> ModeList:
    """Guided scalar modes of a 2D cross-section (fields of shape ``(ny, nx)``).

    Same algorithm as :func:`solve_modes_1d` with the five-point Laplacian.
    Modes are labelled "M0", "M1", …; for fibers use :func:`label_lp_modes`.
    """
    n = np.asarray(profile.n(grid, z, smoothing) if hasattr(profile, "n") else profile)
    if n_clad is None:
        n_clad = getattr(profile, "n_clad", float(np.min(n.real)))
    k0 = k0_of(wavelength)
    A = operator_2d(n, grid, wavelength)
    sigma = k0 ** 2 * float(np.max(n.real)) ** 2
    vals, vecs = _eig_near(A, num_modes, sigma, np.iscomplexobj(n))
    return _finish(vals, vecs, np.real(n_clad), k0, grid, wavelength, grid.shape, grid.dA, "M", num_modes)


def azimuthal_order(mode: Mode, center=(0.0, 0.0), radius: float | None = None) -> int:
    """Estimate the azimuthal order l of a 2D mode by counting sign changes of
    the field on a circle (2l sign changes for cos(lφ))."""
    g = mode.grid
    f = np.real(mode.field)
    X, Y = g.meshgrid()
    if radius is None:
        r = np.hypot(X - center[0], Y - center[1])
        prof = np.abs(f)
        radius = float(np.sum(r * prof) / np.sum(prof))
    phi = np.linspace(0, 2 * np.pi, 720, endpoint=False)
    from scipy.ndimage import map_coordinates
    xs = center[0] + radius * np.cos(phi)
    ys = center[1] + radius * np.sin(phi)
    ix = (xs - g.x[0]) / g.dx
    iy = (ys - g.y[0]) / g.dy
    vals = map_coordinates(f, [iy, ix], order=1)
    vals = vals / np.max(np.abs(vals))
    s = np.sign(vals[np.abs(vals) > 0.05])
    changes = int(np.sum(s != np.roll(s, 1)))
    return changes // 2


def label_lp_modes(modes: ModeList, center=(0.0, 0.0)) -> ModeList:
    """Attach LP_lm labels to fiber modes (degenerate pairs get suffixes a/b)."""
    counts: dict[int, int] = {}
    prev = None
    for md in modes:
        l = azimuthal_order(md, center)
        if l > 0 and prev is not None and prev[0] == l and abs(prev[1] - np.real(md.neff)) < 1e-5 \
                and prev[2].label.endswith("a"):
            md.label = prev[2].label[:-1] + "b"
        else:
            counts[l] = counts.get(l, 0) + 1
            md.label = f"LP{l}{counts[l]}" + ("a" if l > 0 else "")
        prev = (l, np.real(md.neff), md)
    return modes


def align_degenerate_pair(m1: Mode, m2: Mode) -> tuple[np.ndarray, np.ndarray]:
    """Rotate a degenerate pair within its 2D subspace so the first field is
    even in y (x-lobed, 'cos φ') and the second odd in y ('sin φ')."""
    f1, f2 = np.real(m1.field), np.real(m2.field)
    # choose angle t that makes  c = cos t f1 + sin t f2  most symmetric under y→-y
    fl1, fl2 = f1[::-1, :], f2[::-1, :]
    best = None
    for t in np.linspace(0, np.pi, 721):
        c = np.cos(t) * f1 + np.sin(t) * f2
        cf = np.cos(t) * fl1 + np.sin(t) * fl2
        err = np.sum((c - cf) ** 2)
        if best is None or err < best[0]:
            best = (err, t)
    t = best[1]
    a = np.cos(t) * f1 + np.sin(t) * f2
    b = -np.sin(t) * f1 + np.cos(t) * f2
    return fix_phase(a), fix_phase(b)
