"""Physical constants and package-wide defaults."""

from __future__ import annotations

#: Speed of light in vacuum, m/s.
C0: float = 299_792_458.0

#: Default carrier frequency, Hz (2.4 GHz ISM band, lambda ~= 12.5 cm).
DEFAULT_FREQ: float = 2.4e9


def wavelength(freq: float) -> float:
    r"""Free-space wavelength :math:`\lambda = c / f` in meters."""
    if freq <= 0:
        raise ValueError("frequency must be positive")
    return C0 / freq
