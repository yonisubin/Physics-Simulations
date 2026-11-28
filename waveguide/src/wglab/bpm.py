"""Paraxial beam propagation method (BACKGROUND.md §7).

The field is written E(x, z) = A(x, z) e^{i k̄ z} with k̄ = k0 n_ref, and the slowly
varying envelope obeys

    ∂A/∂z = i/(2k̄) [ ∂²A/∂x² + k0² (n² − n_ref²) A ]  ≡  (i/(2k̄)) H A.

Two integrators are provided:

* ``method="cn"`` — Crank–Nicolson,
  (1 − i dz/(4k̄) H) A^{n+1} = (1 + i dz/(4k̄) H) A^n, a tridiagonal solve per
  step (B-1), unconditionally stable and exactly norm-preserving for real n with
  Dirichlet walls (B-5). Boundaries: Hadley's transparent boundary condition
  ("tbc", B-3), "dirichlet", or the smooth "absorber".
* ``method="ssf"`` — symmetric (Strang) split-step Fourier (B-2): half a step of
  the index phase, a full diffraction step done exactly in k-space, another
  half index step. Boundary: the smooth "absorber" mask.

The index is evaluated at the mid-plane z + dz/2 of each step, re-evaluated
every ``index_update_every`` steps for z-varying structures (B-4). Only every
``sample_every``-th plane is stored (B-7).
"""

from __future__ import annotations

import time
import warnings
from dataclasses import dataclass, field

import numpy as np
from scipy.linalg import solve_banded

from .analytic import k0_of
from .grid import Grid1D

BOUNDARIES = ("tbc", "dirichlet", "absorber", "pml")


@dataclass
class PropagationResult:
    """Output of :func:`propagate`.

    Attributes
    ----------
    z : (nz,) sampled planes (µm)
    x : (nx_s,) transverse coordinates of the stored samples (µm)
    fields : (nz, nx_s) complex envelope A at the sampled planes
    index : (nz, nx_s) real index at the sampled planes
    core : (nz, nx_s) bool, True inside a waveguide core (for drawing outlines)
    final : (nx,) full-resolution final field
    power : (nz,) ∫|A|² dx at each sampled plane
    meta : dict of settings (wavelength, n_ref, dz, method, boundary, profile params, …)
    """

    z: np.ndarray
    x: np.ndarray
    fields: np.ndarray
    index: np.ndarray
    final: np.ndarray
    power: np.ndarray
    grid: Grid1D
    meta: dict = field(default_factory=dict)
    core: np.ndarray | None = None

    @property
    def intensity(self) -> np.ndarray:
        return np.abs(self.fields) ** 2

    def field_at(self, z: float) -> np.ndarray:
        """Stored field at the sampled plane closest to ``z``."""
        return self.fields[int(np.argmin(np.abs(self.z - z)))]


def absorber_profile(x: np.ndarray, width: float, strength: float) -> np.ndarray:
    """Absorption coefficient α(x) (1/µm), rising as ((d)/width)² over the
    outer ``width`` µm on each side and zero in the interior."""
    d_left = (x[0] + width) - x
    d_right = x - (x[-1] - width)
    d = np.clip(np.maximum(d_left, d_right), 0, None) / width
    return strength * d ** 2


def estimate_n_ref(profile, grid, wavelength, A0, z=0.0) -> float:
    """Default reference index: the power-weighted mean n_eff of the guided modes
    that the launch field excites (if they carry most of the power), else n_clad."""
    from .modesolver import solve_modes_1d

    n_clad = float(np.real(profile.n_clad))
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            modes = solve_modes_1d(profile, grid, wavelength, num_modes=8, z=z)
    except Exception:  # pragma: no cover - fall back gracefully
        return n_clad
    p0 = np.sum(np.abs(A0) ** 2)
    if p0 == 0 or not modes:
        return n_clad
    etas = np.array([np.abs(np.sum(A0 * np.conj(m.field))) ** 2 / (p0 * np.sum(np.abs(m.field) ** 2))
                     for m in modes])
    if etas.sum() < 0.5:
        return n_clad
    return float(np.sum(etas * np.real([m.neff for m in modes])) / etas.sum())


def _tbc_factor(a_edge: complex, a_next: complex, outward: int, dx: float) -> complex:
    """Hadley TBC (Opt. Lett. 16, 624 (1991)).

    Assume A ∝ exp(i kx x) near the edge. From the two outermost samples,
    kx = −i ln(a_edge/a_next)/(outward·dx). If the wave is incoming
    (Re(kx)·outward < 0) its real part is set to zero. Returns the factor η with
    A_ghost = η · A_edge.
    """
    if abs(a_edge) < 1e-300 or abs(a_next) < 1e-300:
        return 0.0
    kx = -1j * np.log(a_edge / a_next) / (outward * dx)
    if kx.real * outward < 0:
        kx = 1j * kx.imag
    return np.exp(1j * kx * outward * dx)


def propagate(profile, grid: Grid1D, wavelength: float, A0: np.ndarray, z_end: float, dz: float,
              n_ref: float | None = None, method: str = "cn", boundary: str | None = None,
              sample_every: int = 10, z_start: float = 0.0, index_update_every: int = 1,
              smoothing: bool = True, absorber_width: float | None = None,
              absorber_strength: float = 0.03, sample_x_every: int = 1,
              callback=None) -> PropagationResult:
    """Propagate the envelope ``A0`` from ``z_start`` to ``z_end``.

    Parameters
    ----------
    profile : IndexProfile
        1D index profile, evaluated as ``profile.n(grid, z)``.
    grid : Grid1D
    wavelength : float
        Vacuum wavelength (µm).
    A0 : (nx,) array
        Launch envelope at ``z_start``.
    z_end, dz : float
        End plane and step (µm). The step is adjusted slightly so an integer
        number of steps lands exactly on ``z_end``.
    n_ref : float, optional
        Reference index; default from :func:`estimate_n_ref`.
    method : "cn" | "ssf"
    boundary : "tbc" | "dirichlet" | "absorber" (default "tbc" for CN, "absorber" for SSF)
    sample_every : int
        Store every ``sample_every``-th plane (plus the first and last).
    index_update_every : int
        For z-varying profiles, re-evaluate n every this many steps.
    absorber_width, absorber_strength
        Absorbing layer thickness (µm, default 15 % of the window per side) and
        peak absorption coefficient (1/µm).
    sample_x_every : int
        Down-sample stored fields in x.
    callback : callable(step, z, A), optional

    Returns
    -------
    PropagationResult
    """
    method = method.lower()
    if method not in ("cn", "ssf"):
        raise ValueError("method must be 'cn' or 'ssf'")
    if boundary is None:
        boundary = "tbc" if method == "cn" else "absorber"
    boundary = boundary.lower()
    if boundary not in BOUNDARIES:
        raise ValueError(f"boundary must be one of {BOUNDARIES}")
    if boundary == "pml":
        raise NotImplementedError("PML is a stretch goal; use 'tbc' or 'absorber'")
    if method == "ssf" and boundary == "tbc":
        raise ValueError("the transparent boundary condition applies to CN; use 'absorber' with SSF")

    x = grid.x
    dx = grid.dx
    N = x.size
    k0 = k0_of(wavelength)
    A = np.asarray(A0, dtype=complex).copy()
    if A.shape != (N,):
        raise ValueError("A0 must have the grid's shape")
    if n_ref is None:
        n_ref = estimate_n_ref(profile, grid, wavelength, A, z_start)
    kbar = k0 * n_ref

    nsteps = max(1, int(round((z_end - z_start) / dz)))
    dz = (z_end - z_start) / nsteps
    z_invariant = getattr(profile, "z_invariant", True)

    # absorber
    # The absorber is an imaginary index: ∂A/∂z = −α A, folded into the
    # operators (implicitly in CN, inside the Strang half-steps in SSF) so both
    # schemes stay second order in dz.
    if boundary == "absorber":
        w = absorber_width if absorber_width is not None else 0.15 * (x[-1] - x[0])
        alpha = absorber_profile(x, w, absorber_strength)
    else:
        alpha = None

    # storage (B-7)
    sample_steps = list(range(0, nsteps + 1, sample_every))
    if sample_steps[-1] != nsteps:
        sample_steps.append(nsteps)
    sample_set = set(sample_steps)
    xs = slice(None, None, sample_x_every)
    nz = len(sample_steps)
    fields = np.empty((nz, x[xs].size), dtype=complex)
    index = np.empty((nz, x[xs].size), dtype=float)
    core = np.zeros((nz, x[xs].size), dtype=bool)
    has_segments = hasattr(profile, "segments")
    power = np.empty(nz)
    zs = np.empty(nz)

    def n_at(zz):
        return np.asarray(profile.n(grid, zz, smoothing))

    def store(k, step, zz, A):
        fields[k] = A[xs]
        index[k] = np.real(n_at(zz))[xs]
        if has_segments:
            for a_, b_, _ in profile.segments(zz):
                core[k] |= (x[xs] >= a_) & (x[xs] <= b_)
        power[k] = np.sum(np.abs(A) ** 2) * dx
        zs[k] = zz

    k_store = 0
    store(k_store, 0, z_start, A)
    k_store += 1

    t0 = time.perf_counter()
    if method == "cn":
        a = 1j * dz / (4 * kbar)
        off = 1.0 / dx ** 2
        ab = np.empty((3, N), dtype=complex)
        n2 = None
        for step in range(1, nsteps + 1):
            z0 = z_start + (step - 1) * dz
            if n2 is None or (not z_invariant and (step - 1) % index_update_every == 0):
                n2 = n_at(z0 + dz / 2) ** 2
                main = -2.0 / dx ** 2 + k0 ** 2 * (n2 - n_ref ** 2)
                if alpha is not None:
                    main = main + 2j * kbar * alpha
            if boundary == "tbc":
                eta_l = _tbc_factor(A[0], A[1], -1, dx)
                eta_r = _tbc_factor(A[-1], A[-2], +1, dx)
                m = main.astype(complex)
                m[0] += eta_l * off
                m[-1] += eta_r * off
            else:
                m = main
            # right-hand side (1 + aH) A
            rhs = (1 + a * m) * A
            rhs[1:] += a * off * A[:-1]
            rhs[:-1] += a * off * A[1:]
            # left-hand side (1 - aH), banded storage
            ab[0, 1:] = -a * off
            ab[0, 0] = 0
            ab[1] = 1 - a * m
            ab[2, :-1] = -a * off
            ab[2, -1] = 0
            A = solve_banded((1, 1), ab, rhs, overwrite_ab=True, overwrite_b=True, check_finite=False)
            if callback is not None:
                callback(step, z0 + dz, A)
            if step in sample_set:
                store(k_store, step, z0 + dz, A)
                k_store += 1
    else:  # split-step Fourier
        kx = 2 * np.pi * np.fft.fftfreq(N, d=dx)
        D = np.exp(-1j * kx ** 2 * dz / (2 * kbar))
        P = None
        for step in range(1, nsteps + 1):
            z0 = z_start + (step - 1) * dz
            if P is None or (not z_invariant and (step - 1) % index_update_every == 0):
                n2 = n_at(z0 + dz / 2) ** 2
                P = np.exp(1j * (dz / 2) * k0 ** 2 * (n2 - n_ref ** 2) / (2 * kbar))
                if alpha is not None:
                    P = P * np.exp(-alpha * dz / 2)
            A = P * A
            A = np.fft.ifft(D * np.fft.fft(A))
            A = P * A
            if callback is not None:
                callback(step, z0 + dz, A)
            if step in sample_set:
                store(k_store, step, z0 + dz, A)
                k_store += 1
    elapsed = time.perf_counter() - t0

    meta = {
        "wavelength": wavelength, "n_ref": float(n_ref), "dz": dz, "nsteps": nsteps,
        "z_start": z_start, "z_end": z_end, "method": method, "boundary": boundary,
        "sample_every": sample_every, "index_update_every": index_update_every,
        "smoothing": smoothing, "absorber_strength": absorber_strength if alpha is not None else None,
        "grid": grid.params(), "elapsed_s": elapsed,
        "profile": profile.params() if hasattr(profile, "params") else None,
    }
    return PropagationResult(z=zs, x=x[xs].copy(), fields=fields, index=index, final=A.copy(),
                             power=power, grid=grid, meta=meta,
                             core=core if has_segments else None)


def gaussian_beam(x: np.ndarray, x0: float = 0.0, w0: float = 2.0, angle_deg: float = 0.0,
                  wavelength: float = 1.55, n: float = 1.45) -> np.ndarray:
    """Gaussian envelope exp(−(x−x0)²/w0²) tilted by ``angle_deg`` in a medium of
    index ``n`` (transverse wavenumber k0 n sin θ), normalised to ∫|A|² dx = 1."""
    kx = k0_of(wavelength) * n * np.sin(np.radians(angle_deg))
    A = np.exp(-((x - x0) / w0) ** 2) * np.exp(1j * kx * x)
    return A / np.sqrt(np.sum(np.abs(A) ** 2) * (x[1] - x[0]))
