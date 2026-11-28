r"""Amplitude tapers (apodization windows) for sidelobe control (FR3).

All tapers are real and symmetric, normalized to a peak of 1 (Taylor: normalized to
the continuous aperture's centre value :math:`w(0)=1`, which for even N is not a sample,
so the largest weight is slightly below 1). Quoted sidelobe levels (e.g. Hamming ~ -43 dB)
are large-N values; short arrays deviate by a few dB because of discretization. Element n has
centered coordinate :math:`m_n = n - \tfrac{N-1}{2}`.

The trade-off they make is the Fourier uncertainty principle: a smoother aperture
has lower sidelobes but an effectively smaller aperture, so a wider beam and lower
taper efficiency :math:`\eta_t = |\sum w_n|^2 / (N\sum |w_n|^2)`.
"""

from __future__ import annotations

import numpy as np
from numpy.polynomial import chebyshev as _cheb
from numpy.typing import ArrayLike, NDArray

__all__ = ["uniform", "hamming", "hann", "taylor", "chebyshev", "separable", "efficiency",
           "get"]


def _check(n: int) -> None:
    if n < 1:
        raise ValueError("n must be >= 1")


def uniform(n: int) -> NDArray[np.float64]:
    """Uniform taper, :math:`w_n = 1` (first sidelobe -13.26 dB)."""
    _check(n)
    return np.ones(n)


def hamming(n: int) -> NDArray[np.float64]:
    r"""Hamming taper, :math:`w_n = 0.54 - 0.46\cos\!\left(\frac{2\pi n}{N-1}\right)` (~ -43 dB sidelobes for large N)."""
    _check(n)
    if n == 1:
        return np.ones(1)
    w = 0.54 - 0.46 * np.cos(2 * np.pi * np.arange(n) / (n - 1))
    return w / w.max()


def hann(n: int) -> NDArray[np.float64]:
    r"""Hann (raised-cosine) taper without zero end weights:

    .. math:: w_n = \tfrac12 - \tfrac12\cos\!\left(\frac{2\pi (n+1)}{N+1}\right)

    The usual DSP definition puts zeros on the two end elements, wasting them; the
    :math:`N+1` form samples the same cosine at N interior points.
    """
    _check(n)
    w = 0.5 - 0.5 * np.cos(2 * np.pi * (np.arange(n) + 1) / (n + 1))
    return w / w.max()


def taylor(n: int, nbar: int = 5, sll_db: float = -35.0) -> NDArray[np.float64]:
    r"""Taylor :math:`\bar{n}` taper (Taylor 1955, discretized per Balanis/Mailloux).

    With :math:`R = 10^{|SLL|/20}`, :math:`A = \cosh^{-1}(R)/\pi` and
    :math:`\sigma^2 = \bar n^2 / (A^2 + (\bar n - \tfrac12)^2)`:

    .. math::
        F_m = \frac{(-1)^{m+1}\prod_{i=1}^{\bar n-1}\left(1-\frac{m^2}{\sigma^2(A^2+(i-\frac12)^2)}\right)}
                   {2\prod_{i=1,i\ne m}^{\bar n-1}\left(1-\frac{m^2}{i^2}\right)},\qquad
        w(x) = 1 + 2\sum_{m=1}^{\bar n-1} F_m\cos(2\pi m x)

    sampled at :math:`x_n = (n - \tfrac{N-1}{2})/N`, then normalized so that
    :math:`w(0) = 1`. The first :math:`\bar n - 1` sidelobes sit near ``sll_db``.
    """
    _check(n)
    if nbar < 1:
        raise ValueError("nbar must be >= 1")
    R = 10 ** (abs(sll_db) / 20)
    A = np.arccosh(R) / np.pi
    s2 = nbar**2 / (A**2 + (nbar - 0.5) ** 2)
    ms = np.arange(1, nbar)
    Fm = np.empty(nbar - 1)
    for mi, m in enumerate(ms):
        num = np.prod(1 - m**2 / (s2 * (A**2 + (ms - 0.5) ** 2)))
        den = np.prod(1 - m**2 / ms[ms != m] ** 2)
        Fm[mi] = (-1) ** (m + 1) * num / (2 * den)
    x = (np.arange(n) - (n - 1) / 2) / n

    def W(xx: NDArray) -> NDArray:
        return 1 + 2 * np.cos(2 * np.pi * np.outer(xx, ms)) @ Fm

    return W(x) / W(np.zeros(1))[0]


def chebyshev(n: int, sll_db: float = -30.0) -> NDArray[np.float64]:
    r"""Dolph–Chebyshev taper: equal-ripple sidelobes at ``sll_db`` (narrowest beam for that level).

    The pattern in :math:`\psi = kd(\sin\theta-\sin\theta_0)` is the Chebyshev polynomial

    .. math::
        AF(\psi) = T_{N-1}\!\left(x_0\cos\frac{\psi}{2}\right),\qquad
        x_0 = \cosh\!\left(\frac{\cosh^{-1}R}{N-1}\right),\; R = 10^{|SLL|/20}.

    Since :math:`AF(\psi) = \sum_n w_n e^{j m_n\psi}`, the weights are an inverse DFT of
    N samples :math:`\psi_k = 2\pi k/N`:
    :math:`w_n = \frac1N\sum_k AF(\psi_k)e^{-j m_n\psi_k}`.
    """
    _check(n)
    if n == 1:
        return np.ones(1)
    R = 10 ** (abs(sll_db) / 20)
    x0 = np.cosh(np.arccosh(R) / (n - 1))
    psi = 2 * np.pi * np.arange(n) / n
    coeffs = np.zeros(n)
    coeffs[-1] = 1.0  # T_{N-1}
    af = _cheb.chebval(x0 * np.cos(psi / 2), coeffs)
    m = np.arange(n) - (n - 1) / 2
    w = (np.exp(-1j * np.outer(m, psi)) @ af).real / n
    return w / np.max(np.abs(w))


def separable(wx: ArrayLike, wy: ArrayLike) -> NDArray[np.float64]:
    r"""2D separable taper :math:`w_{mn} = w^x_m w^y_n` in :class:`~arraylab.geometry.URA` order (x fastest)."""
    return np.outer(np.asarray(wy, float), np.asarray(wx, float)).ravel()


def efficiency(w: ArrayLike) -> float:
    r"""Taper (aperture) efficiency :math:`\eta_t = |\sum w_n|^2 / (N\sum|w_n|^2)` (1 for uniform)."""
    w = np.asarray(w)
    return float(np.abs(w.sum()) ** 2 / (w.size * np.sum(np.abs(w) ** 2)))


def get(name: str, n: int, **kw: float) -> NDArray[np.float64]:
    """Look up a taper by name: ``uniform, hamming, hann, taylor, chebyshev``."""
    funcs = {"uniform": uniform, "hamming": hamming, "hann": hann, "taylor": taylor,
             "chebyshev": chebyshev}
    if name not in funcs:
        raise ValueError(f"unknown taper {name!r}; choose from {sorted(funcs)}")
    return funcs[name](n, **kw)  # type: ignore[operator]
