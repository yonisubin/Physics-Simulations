"""Learned DOA estimation (stretch goal).

``arraylab.ml.dataset`` needs only NumPy; ``arraylab.ml.model`` needs PyTorch
(``pip install "arraylab[ml]"``) and is imported lazily so the core library never
depends on it.
"""

from .dataset import DOAGrid, decode_peaks, features, random_doas, simulate_covariances, soft_targets

__all__ = ["DOAGrid", "decode_peaks", "features", "random_doas", "simulate_covariances",
           "soft_targets", "model"]


def __getattr__(name: str):
    if name == "model":
        import importlib
        return importlib.import_module(f"{__name__}.model")
    raise AttributeError(name)
