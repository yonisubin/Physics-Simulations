r"""Conventional beamforming: delay-and-sum, null steering and pattern metrics (FR3).

Delay-and-sum (phase-shift) steering applies the conjugate of the phase a plane
wave from :math:`(\theta_0,\phi_0)` would pick up, so all phasors align there:

.. math:: \mathbf{w} = \frac{\mathbf{t}\odot\mathbf{a}(\theta_0,\phi_0)}{\sum_n t_n},\qquad
          \mathbf{w}^H\mathbf{a}(\theta_0,\phi_0) = 1
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Sequence

import numpy as np
from numpy.typing import ArrayLike, NDArray

from .geometry import ULA, URA, Array
from .pattern import pattern, to_db
from .taper import efficiency

__all__ = [
    "delay_and_sum", "null_steer", "projection_complement", "directivity",
    "directivity_numeric", "array_gain", "grating_lobe_angles", "grating_lobes",
    "max_scan_without_grating", "cut_metrics", "CutMetrics", "pattern_metrics",
]


def delay_and_sum(arr: Array, theta0: float = 0.0, phi0: float = 0.0,
                  taper: ArrayLike | None = None) -> NDArray[np.complex128]:
    r"""Delay-and-sum weights :math:`\mathbf{w} = \mathbf{t}\odot\mathbf{a}_0/\sum t_n` (unit gain at the look direction)."""
    t = np.ones(arr.n) if taper is None else np.asarray(taper, float)
    if t.shape != (arr.n,):
        raise ValueError(f"taper must have shape ({arr.n},)")
    return t * arr.steer(theta0, phi0) / t.sum()


def projection_complement(A: ArrayLike) -> NDArray[np.complex128]:
    r"""Orthogonal projector onto the complement of span(A):
    :math:`\mathbf{P}^\perp = \mathbf{I} - \mathbf{A}(\mathbf{A}^H\mathbf{A})^{-1}\mathbf{A}^H`."""
    A = np.asarray(A, complex)
    if A.ndim == 1:
        A = A[:, None]
    return np.eye(A.shape[0]) - A @ np.linalg.pinv(A)


def null_steer(arr: Array, w: ArrayLike, null_thetas: Sequence[float] | ArrayLike,
               null_phis: Sequence[float] | ArrayLike | float = 0.0,
               theta0: float | None = None, phi0: float = 0.0) -> NDArray[np.complex128]:
    r"""Place exact nulls by projecting the weights off the interference steering vectors.

    .. math:: \mathbf{w}' = \mathbf{P}^\perp_{\mathbf{A}_J}\mathbf{w},\qquad
              \mathbf{w}'^H\mathbf{a}(\theta_J) = 0

    Among all weight vectors with those nulls, :math:`\mathbf{w}'` is the closest to
    :math:`\mathbf{w}` in the least-squares sense, so the rest of the pattern changes as
    little as possible. If ``theta0`` is given, :math:`\mathbf{w}'` is rescaled to
    unit gain there.
    """
    AJ = arr.manifold(null_thetas, null_phis)
    wn = projection_complement(AJ) @ np.asarray(w, complex)
    if theta0 is not None:
        g = np.vdot(wn, arr.steer(theta0, phi0))
        if abs(g) < 1e-12:
            raise ValueError("look direction lies in the span of the nulls")
        wn = wn / np.conj(g)
    return wn


def array_gain(arr: Array, w: ArrayLike, theta0: float = 0.0, phi0: float = 0.0) -> float:
    r"""White-noise array gain :math:`G_a = |\mathbf{w}^H\mathbf{a}_0|^2/\mathbf{w}^H\mathbf{w}` (= N for uniform)."""
    w = np.asarray(w, complex)
    return float(np.abs(np.vdot(w, arr.steer(theta0, phi0))) ** 2 / np.vdot(w, w).real)


def directivity(arr: Array, w: ArrayLike, theta0: float = 0.0, phi0: float = 0.0) -> float:
    r"""Exact directivity of an array of **isotropic** elements (linear, not dB).

    .. math::
        D = \frac{4\pi|F(\theta_0,\phi_0)|^2}{\oint|F|^2 d\Omega}
          = \frac{|\mathbf{w}^H\mathbf{a}_0|^2}{\mathbf{w}^H\mathbf{B}\mathbf{w}},\qquad
        B_{mn} = \frac{\sin(k r_{mn})}{k r_{mn}}

    using :math:`\oint e^{jk\mathbf{r}\cdot\mathbf{u}}d\Omega = 4\pi\,\mathrm{sinc}(kr)`.
    """
    w = np.asarray(w, complex)
    p = arr.positions
    r = np.linalg.norm(p[:, None, :] - p[None, :, :], axis=-1)
    B = np.sinc(arr.k * r / np.pi)  # numpy sinc(x) = sin(pi x)/(pi x)
    num = np.abs(np.vdot(w, arr.steer(theta0, phi0))) ** 2
    return float(num / np.vdot(w, B @ w).real)


def directivity_numeric(arr: Array, w: ArrayLike, theta0: float = 0.0, phi0: float = 0.0,
                        n_theta: int = 361, n_phi: int = 720, element: bool = True) -> float:
    r"""Directivity by numerical integration over the sphere (includes the element pattern).

    .. math:: D = \frac{4\pi|F(\theta_0,\phi_0)|^2}{\int_0^{2\pi}\!\int_0^\pi |F|^2\sin\theta\,d\theta\,d\phi}

    Midpoint rule in both angles.
    """
    th = (np.arange(n_theta) + 0.5) * 180.0 / n_theta
    ph = (np.arange(n_phi) + 0.5) * 360.0 / n_phi
    T, P = np.meshgrid(th, ph, indexing="ij")
    F2 = np.abs(pattern(arr, w, T, P, element=element)) ** 2
    dth, dph = np.deg2rad(180.0 / n_theta), np.deg2rad(360.0 / n_phi)
    total = np.sum(F2 * np.sin(np.deg2rad(T))) * dth * dph
    f0 = np.abs(pattern(arr, w, theta0, phi0, element=element)) ** 2
    return float(4 * np.pi * f0 / total)


def grating_lobe_angles(d_wl: float, theta0: float = 0.0) -> list[float]:
    r"""Grating-lobe directions of a ULA (degrees, in the scan plane).

    Higher diffraction orders sit where :math:`\psi = 2\pi m`:
    :math:`\sin\theta_m = \sin\theta_0 + m\lambda/d`, kept when :math:`|\sin\theta_m|\le 1`.
    """
    if d_wl <= 0:
        return []
    s0 = np.sin(np.deg2rad(theta0))
    out = []
    mmax = int(np.ceil(2 * d_wl)) + 1
    for m in range(-mmax, mmax + 1):
        if m == 0:
            continue
        s = s0 + m / d_wl
        if abs(s) <= 1 + 1e-12:
            out.append(float(np.rad2deg(np.arcsin(np.clip(s, -1, 1)))))
    return sorted(out)


def max_scan_without_grating(d_wl: float) -> float:
    r"""Largest scan angle (deg) with no grating lobe in visible space: :math:`d < \lambda/(1+|\sin\theta_0|)`."""
    if d_wl <= 0.5:
        return 90.0
    if d_wl >= 1.0:
        return 0.0
    return float(np.rad2deg(np.arcsin(1 / d_wl - 1)))


def grating_lobes(arr: Array, theta0: float = 0.0, phi0: float = 0.0) -> list[tuple[float, float]]:
    r"""Grating-lobe directions ``(theta, phi)`` for periodic arrays (ULA, URA).

    For a URA the lobes are the lattice points
    :math:`(u_0 + p\lambda/d_x,\; v_0 + q\lambda/d_y)` inside the unit circle.
    Aperiodic geometries (UCA, arbitrary) have no exact grating lobes: returns ``[]``.
    """
    if isinstance(arr, ULA):
        # the ULA (along x) only sees u = sin(theta) cos(phi); lobes are cones about x
        s0 = np.sin(np.deg2rad(theta0)) * np.cos(np.deg2rad(phi0))
        t0 = float(np.rad2deg(np.arcsin(np.clip(s0, -1, 1))))
        return [(abs(t), 0.0 if t >= 0 else 180.0) for t in grating_lobe_angles(arr.d_wl, t0)]
    if isinstance(arr, URA):
        u0 = np.sin(np.deg2rad(theta0)) * np.cos(np.deg2rad(phi0))
        v0 = np.sin(np.deg2rad(theta0)) * np.sin(np.deg2rad(phi0))
        ax, ay = arr.wavelength / arr.dx, arr.wavelength / arr.dy
        out = []
        pmax = int(np.ceil(2 / ax)) + 1 if arr.nx > 1 else 0
        qmax = int(np.ceil(2 / ay)) + 1 if arr.ny > 1 else 0
        for p in range(-pmax, pmax + 1):
            for q in range(-qmax, qmax + 1):
                if p == 0 and q == 0:
                    continue
                u, v = u0 + p * ax, v0 + q * ay
                if u * u + v * v <= 1 + 1e-12:
                    s = min(1.0, float(np.hypot(u, v)))
                    out.append((float(np.rad2deg(np.arcsin(s))),
                                float(np.rad2deg(np.arctan2(v, u)))))
        return out
    return []


@dataclass
class CutMetrics:
    """Metrics of a 1D pattern cut (angles in degrees, levels in dB)."""

    peak_angle: float
    hpbw: float
    fnbw: float
    psll_db: float
    null_left: float
    null_right: float
    grating_lobe: bool
    extra: dict = field(default_factory=dict)

    def as_dict(self) -> dict:
        return asdict(self)


def _crossing(x: NDArray, y: NDArray, i: int, j: int, level: float) -> float:
    """Linear interpolation of the x where y crosses ``level`` between samples i and j."""
    if y[j] == y[i]:
        return float(x[i])
    return float(x[i] + (level - y[i]) * (x[j] - x[i]) / (y[j] - y[i]))


def cut_metrics(theta: ArrayLike, f: ArrayLike, grating_threshold_db: float = -1.0) -> CutMetrics:
    r"""HPBW, first-null beamwidth and peak sidelobe level of a sampled 1D cut.

    * HPBW: width between the -3.01 dB points around the global peak (linear interpolation
      in power).
    * FNBW: distance between the first local minima on each side of the peak.
    * PSLL: highest level outside the first nulls. A secondary lobe within
      ``grating_threshold_db`` of the peak flags a grating lobe.

    If the beam runs off the edge of the cut (e.g. near endfire), the width is one-sided;
    ``extra["hpbw_truncated"]`` / ``extra["fnbw_truncated"]`` flag this.
    """
    th = np.asarray(theta, float)
    p = np.abs(np.asarray(f)) ** 2
    if not np.any(p > 0):
        raise ValueError("pattern is identically zero")
    p = p / p.max()
    i0 = int(np.argmax(p))
    half = 0.5
    # HPBW
    il = i0
    while il > 0 and p[il] >= half:
        il -= 1
    ir = i0
    while ir < p.size - 1 and p[ir] >= half:
        ir += 1
    left = _crossing(th, p, il, il + 1, half) if p[il] < half else th[0]
    right = _crossing(th, p, ir - 1, ir, half) if p[ir] < half else th[-1]
    hpbw_trunc = bool(p[il] >= half or p[ir] >= half)
    # first nulls: walk downhill
    nl = i0
    while nl > 0 and p[nl - 1] <= p[nl]:
        nl -= 1
    nr = i0
    while nr < p.size - 1 and p[nr + 1] <= p[nr]:
        nr += 1
    # refine null positions: near a null |F| ~ s|x - x0| (V shape), so from the three samples
    # a(-h), a(0), a(h):  x0 = h (a(-h) - a(h)) / (a(-h) + a(h))  (unbiased, unlike a parabola)
    def refine(i: int) -> float:
        if 0 < i < p.size - 1:
            a = np.sqrt(p[i - 1 : i + 2])
            if a[0] + a[2] > 0:
                off = (a[0] - a[2]) / (a[0] + a[2])
                return float(th[i] + np.clip(off, -0.5, 0.5) * (th[i + 1] - th[i]))
        return float(th[i])
    tl, tr = refine(nl), refine(nr)
    side = np.concatenate([p[:nl], p[nr + 1 :]])
    psll = float(10 * np.log10(side.max())) if side.size and side.max() > 0 else -np.inf
    return CutMetrics(peak_angle=float(th[i0]), hpbw=float(right - left), fnbw=tr - tl,
                      psll_db=psll, null_left=tl, null_right=tr,
                      grating_lobe=bool(psll > grating_threshold_db),
                      extra={"hpbw_truncated": hpbw_trunc,
                             "fnbw_truncated": bool(nl == 0 or nr == p.size - 1)})


def pattern_metrics(arr: Array, w: ArrayLike, theta0: float = 0.0, phi0: float = 0.0,
                    n_points: int = 7201, directivity_grid: tuple[int, int] = (361, 720)) -> dict:
    """All FR3 metrics for weights ``w`` in one dictionary.

    Peak gain (directivity, dBi), white-noise array gain, HPBW and FNBW (deg),
    peak sidelobe level (dB), taper efficiency, and grating-lobe warnings. The 1D cut
    is taken in the plane containing the beam (``phi = phi0``), over -90..90 deg, with
    ``n_points`` samples. For non-isotropic elements the directivity is integrated on a
    ``directivity_grid = (n_theta, n_phi)`` grid; use a coarse grid for interactive use.
    """
    w = np.asarray(w, complex)
    th = np.linspace(-90, 90, n_points)
    f = pattern(arr, w, th, phi0)
    cm = cut_metrics(th, f)
    try:
        from .elements import Isotropic
        iso = isinstance(arr.element, Isotropic)
    except ImportError:  # pragma: no cover
        iso = True
    D = (directivity(arr, w, theta0, phi0) if iso else
         directivity_numeric(arr, w, theta0, phi0, *directivity_grid))
    gl = grating_lobes(arr, theta0, phi0)
    return {
        "directivity": D,
        "directivity_dbi": float(10 * np.log10(D)),
        "array_gain_db": float(10 * np.log10(array_gain(arr, w, theta0, phi0))),
        "hpbw_deg": cm.hpbw,
        "fnbw_deg": cm.fnbw,
        "psll_db": cm.psll_db,
        "taper_efficiency": efficiency(np.abs(w)),
        "grating_lobes": gl,
        "grating_lobe_warning": bool(gl) or cm.grating_lobe,
        "peak_angle_deg": cm.peak_angle,
        "pattern_db_max": float(to_db(f, normalize=False).max()),
    }
