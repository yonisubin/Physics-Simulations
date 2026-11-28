"""ArrayLab: phased-array beamforming and DOA estimation from scratch on NumPy.

Quick start::

    import numpy as np, arraylab
    arr = arraylab.ULA(n=16, d=0.5, freq=2.4e9)          # d in wavelengths
    w = arraylab.taper.chebyshev(arr.n, sll_db=-30) * arr.steer(theta0=20)
    pat = arr.pattern(w, theta=np.linspace(-90, 90, 3601))
    x = arraylab.sim.snapshots(arr, doas=[-10, 12], snr_db=5, L=200)
    doas = arraylab.doa.music(x, arr, k=2)
"""

from __future__ import annotations

from . import adaptive, beamform, doa, elements, impairments, montecarlo, pattern, sim, taper, wideband
from .constants import C0, DEFAULT_FREQ, wavelength
from .geometry import UCA, ULA, URA, Array, direction, from_csv
from .pattern import to_db

__version__ = "1.0.0"

__all__ = [
    "Array", "ULA", "URA", "UCA", "from_csv", "direction", "C0", "DEFAULT_FREQ",
    "wavelength", "to_db", "adaptive", "sim", "doa", "montecarlo", "impairments", "wideband", "beamform", "elements", "pattern", "taper", "__version__",
]
