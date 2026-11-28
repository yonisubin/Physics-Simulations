"""Direction-of-arrival estimation (FR5).

Every estimator takes data ``x`` (N x L, or a :class:`~arraylab.sim.Snapshots`) or a
covariance ``R=...`` plus the array, and returns sorted angles in degrees.
"""

from .crb import crb_det, crb_rmse_deg, crb_sto, steering_derivative
from .esprit import esprit, esprit_2d
from .music import music, music_2d, music_spectrum, noise_subspace, root_music
from .order import aic, criteria, mdl
from .smoothing import default_subarray, spatial_smoothing
from .spectra import bartlett, bartlett_spectrum, capon, capon_spectrum

__all__ = [
    "bartlett", "bartlett_spectrum", "capon", "capon_spectrum", "music", "music_spectrum",
    "music_2d", "noise_subspace", "root_music", "esprit", "esprit_2d", "mdl", "aic", "criteria",
    "spatial_smoothing", "default_subarray", "crb_det", "crb_sto", "crb_rmse_deg",
    "steering_derivative",
]
