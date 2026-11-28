"""Closed-form benchmarks (BACKGROUND.md §4, §6, §8, §9).

Conventions: lengths in µm, ``wavelength`` is the vacuum wavelength λ0,
``k0 = 2π/λ0``. Slabs are symmetric with full thickness ``width`` (half-width
``a = width/2``); fibers have core ``radius``.
"""

from __future__ import annotations

import numpy as np
from scipy import optimize, special


def k0_of(wavelength: float) -> float:
    return 2 * np.pi / wavelength


# ----------------------------------------------------------------------------
# V-numbers
# ----------------------------------------------------------------------------

def v_number_slab(width, n_core, n_clad, wavelength) -> float:
    """V = k0 (d/2) sqrt(n_core² - n_clad²). Single-mode if V < π/2."""
    return float(k0_of(wavelength) * width / 2 * np.sqrt(n_core ** 2 - n_clad ** 2))


def v_number_fiber(radius, n_core, n_clad, wavelength) -> float:
    """V = k0 a NA. Single-mode (LP01 only) if V < 2.405."""
    return float(k0_of(wavelength) * radius * np.sqrt(n_core ** 2 - n_clad ** 2))


# ----------------------------------------------------------------------------
# symmetric slab, TE (scalar) modes
# ----------------------------------------------------------------------------
#
# Inside the core ψ ∝ cos(κx) (even) or sin(κx) (odd); outside ψ ∝ exp(-γ|x|).
# With u = κa, w = γa and u² + w² = V², matching ψ and ψ' at x = a gives
#     even (m = 0, 2, …):  w =  u tan u
#     odd  (m = 1, 3, …):  w = -u cot u
# Mode m has its root on the branch u ∈ (mπ/2, (m+1)π/2), which is how roots are
# bracketed (requirement A-1). Mode m exists iff V > mπ/2.

def _slab_u_roots(V: float) -> list[float]:
    roots = []
    m = 0
    while m * np.pi / 2 < V:
        lo = m * np.pi / 2
        hi = min((m + 1) * np.pi / 2, V)
        eps = 1e-14 * max(1.0, V)
        if m % 2 == 0:
            f = lambda u: u * np.tan(u) - np.sqrt(max(V * V - u * u, 0.0))  # noqa: E731
        else:
            f = lambda u: -u / np.tan(u) - np.sqrt(max(V * V - u * u, 0.0))  # noqa: E731
        a, b = lo + eps, hi - eps
        fa, fb = f(a), f(b)
        if fa < 0 < fb:
            roots.append(optimize.brentq(f, a, b, xtol=1e-15, rtol=4 * np.finfo(float).eps, maxiter=200))
        m += 1
    return roots


def slab_te_neff(width, n_core, n_clad, wavelength) -> list[float]:
    """Effective indices of all guided TE modes of a symmetric slab, descending."""
    a, k0 = width / 2, k0_of(wavelength)
    V = v_number_slab(width, n_core, n_clad, wavelength)
    return [float(np.sqrt(n_core ** 2 - (u / (a * k0)) ** 2)) for u in _slab_u_roots(V)]


def slab_b(V: float) -> list[float]:
    """Normalised propagation constants b = w²/V² of all modes at V (universal b–V curves)."""
    return [1 - (u / V) ** 2 for u in _slab_u_roots(V)]


def fix_phase(field: np.ndarray) -> np.ndarray:
    """Deterministic sign/phase convention (M-5).

    Scanning from the low-``x`` (first) sample, the first sample whose magnitude
    is at least half of the peak is made real and positive. Unlike "make the
    peak positive", this is robust for odd modes, whose two lobes have equal
    magnitude.
    """
    f = np.asarray(field)
    flat = f.ravel()
    mag = np.abs(flat)
    if mag.max() == 0:
        return f
    i = int(np.argmax(mag >= 0.5 * mag.max()))
    ph = flat[i] / mag[i]
    out = f / ph
    return out.real.copy() if np.isrealobj(f) else out


def slab_te_field(mode_index, width, n_core, n_clad, wavelength, x, center=0.0) -> np.ndarray:
    """Analytic TE field of mode ``mode_index`` sampled at ``x``, with
    ∫|ψ|² dx = 1 (exact continuous normalisation) and the sign convention of
    :func:`fix_phase`."""
    a, k0 = width / 2, k0_of(wavelength)
    V = v_number_slab(width, n_core, n_clad, wavelength)
    roots = _slab_u_roots(V)
    if mode_index >= len(roots):
        raise ValueError(f"mode {mode_index} is not guided (only {len(roots)} modes)")
    u = roots[mode_index]
    w = np.sqrt(V * V - u * u)
    kap, gam = u / a, w / a
    xs = np.asarray(x, dtype=float) - center
    inside = np.abs(xs) <= a
    if mode_index % 2 == 0:
        psi = np.where(inside, np.cos(kap * xs), np.cos(u) * np.exp(-gam * (np.abs(xs) - a)))
        norm2 = a + np.sin(2 * u) / (2 * kap) + np.cos(u) ** 2 / gam
    else:
        psi = np.where(inside, np.sin(kap * xs), np.sign(xs) * np.sin(u) * np.exp(-gam * (np.abs(xs) - a)))
        norm2 = a - np.sin(2 * u) / (2 * kap) + np.sin(u) ** 2 / gam
    psi = psi / np.sqrt(norm2)
    return fix_phase(psi)


# ----------------------------------------------------------------------------
# step-index fiber, LP modes (weak guidance)
# ----------------------------------------------------------------------------
#
# Characteristic equation: u J_{l+1}(u)/J_l(u) = w K_{l+1}(w)/K_l(w), u² + w² = V².
# We solve the pole-free form  h(u) = u J_{l+1}(u) − w [K_{l+1}/K_l](w) J_l(u)
# on brackets whose ends are consecutive zeros of J_l (requirement A-1); each
# such interval holds exactly one LP_lm root, provided the mode is above
# cutoff (cutoffs are the zeros of J_{l-1}, and h(V) = −V J_{l−1}(V)).

def _lp_h(u: float, V: float, l: int) -> float:
    w = np.sqrt(max(V * V - u * u, 0.0))
    if w == 0.0:
        ratio_term = 2.0 * l
    else:
        ratio_term = w * special.kve(l + 1, w) / special.kve(l, w)
    return u * special.jv(l + 1, u) - ratio_term * special.jv(l, u)


def fiber_lp_u(V: float, l: int) -> list[float]:
    """Core parameters u of all guided LP_lm modes (m = 1, 2, …) at V."""
    zeros = special.jn_zeros(l, max(4, int(V / np.pi) + 4))
    ends = [0.0] + [z for z in zeros if z < V] + [V]
    roots = []
    for lo, hi in zip(ends[:-1], ends[1:]):
        a = lo if lo > 0 else min(1e-6, V * 1e-6)
        b = hi if hi < V else V * (1 - 1e-13)
        if a >= b:
            continue
        fa, fb = _lp_h(a, V, l), _lp_h(b, V, l)
        if fa == 0 or fb == 0 or np.sign(fa) == np.sign(fb):
            continue
        roots.append(optimize.brentq(_lp_h, a, b, args=(V, l), xtol=1e-15, maxiter=200))
    return roots


def fiber_lp_neff(radius, n_core, n_clad, wavelength, l=0) -> list[float]:
    """Effective indices of guided LP_lm modes (m = 1, 2, …) for azimuthal order ``l``."""
    k0 = k0_of(wavelength)
    V = v_number_fiber(radius, n_core, n_clad, wavelength)
    return [float(np.sqrt(n_core ** 2 - (u / (radius * k0)) ** 2)) for u in fiber_lp_u(V, l)]


def fiber_lp_b(V: float, l: int = 0) -> list[float]:
    """Normalised propagation constants b = 1 − u²/V² of LP_lm modes at V."""
    return [1 - (u / V) ** 2 for u in fiber_lp_u(V, l)]


def fiber_lp_cutoff(l: int, m: int) -> float:
    """Cutoff V of LP_lm: the (m)-th zero of J_{l−1} (LP_0m: zeros of J_1, counting 0)."""
    if l == 0:
        return 0.0 if m == 1 else float(special.jn_zeros(1, m - 1)[-1])
    return float(special.jn_zeros(l - 1, m)[-1])


def b_rudolph_neumann(V: float) -> float:
    """Published LP01 approximation b ≈ (1.1428 − 0.9960/V)², accurate to ~0.2 %
    for 1.5 < V < 2.5 (Rudolph & Neumann 1976; quoted in Okamoto, *Fundamentals of
    Optical Waveguides*, and Saleh & Teich)."""
    return (1.1428 - 0.9960 / V) ** 2


# ----------------------------------------------------------------------------
# devices
# ----------------------------------------------------------------------------

def coupling_length(beta_even, beta_odd) -> float:
    """L_c = π / (β_even − β_odd): distance for complete transfer (BACKGROUND.md §8)."""
    return float(np.pi / abs(np.real(beta_even) - np.real(beta_odd)))


def mmi_effective_width(width, n_core, n_clad, wavelength, polarization="TE") -> float:
    """Effective MMI width including the Goos–Hänchen penetration:
    W_e = W + (λ0/π) (n_c/n_r)^{2σ} (n_r² − n_c²)^{-1/2}, σ = 0 (TE) or 1 (TM)."""
    sigma = 0 if polarization.upper() == "TE" else 1
    return float(width + wavelength / np.pi * (n_clad / n_core) ** (2 * sigma)
                 / np.sqrt(n_core ** 2 - n_clad ** 2))


def mmi_L_pi(width_eff, n_core, wavelength) -> float:
    """Beat length of the two lowest MMI modes, L_π = 4 n_r W_e² / (3 λ0).
    For a centre-fed (symmetric) 1×N MMI, N images form at 3 L_π / (4N)."""
    return float(4 * n_core * width_eff ** 2 / (3 * wavelength))
