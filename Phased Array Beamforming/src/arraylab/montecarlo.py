r"""Monte Carlo engine for DOA performance versus SNR, snapshots and separation (FR5).

For each configuration, ``trials`` independent data sets are simulated with
:func:`arraylab.sim.snapshots`; each estimator's sorted output is paired with the
sorted true angles, and

.. math:: \mathrm{RMSE}_k = \sqrt{\frac1T\sum_{t=1}^{T}(\hat\theta_k^{(t)}-\theta_k)^2}

is compared with the deterministic and stochastic CRB. A miss (estimator returned
fewer than K angles) is scored as a uniformly random guess in [-90, 90] deg, so failures
show up in the RMSE the way they do in practice. All randomness flows from one seed.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Mapping, Sequence

import numpy as np
from numpy.typing import ArrayLike, NDArray

from . import doa
from .geometry import ULA, Array
from .sim import as_rng, snapshots

__all__ = ["Estimator", "default_estimators", "run_trials", "MCResult", "sweep",
           "threshold_snr", "rmse_db_over_crb", "resolution_probability"]

Estimator = Callable[[NDArray[np.complex128], Array, int], NDArray[np.float64]]


def default_estimators(arr: Array, include: Sequence[str] | None = None) -> dict[str, Estimator]:
    """Bartlett, Capon, MUSIC, and (ULA only) Root-MUSIC and TLS-ESPRIT, with known K."""
    est: dict[str, Estimator] = {
        "Bartlett": lambda X, a, k: doa.bartlett(X, a, k),
        "Capon": lambda X, a, k: doa.capon(X, a, k),
        "MUSIC": lambda X, a, k: doa.music(X, a, k),
    }
    if isinstance(arr, ULA):
        est["Root-MUSIC"] = lambda X, a, k: doa.root_music(X, a, k)
        est["ESPRIT"] = lambda X, a, k: doa.esprit(X, a, k)
    if include is not None:
        est = {k: v for k, v in est.items() if k in include}
    return est


def run_trials(arr: Array, doas: ArrayLike, snr_db: float, L: int,
               estimators: Mapping[str, Estimator], trials: int = 200,
               rng: int | np.random.Generator | None = 0, **sim_kw) -> dict[str, NDArray]:
    """Signed errors ``(trials, K)`` in degrees for each estimator at one operating point."""
    rng = as_rng(rng)
    # misses draw from an independent stream so one estimator's failures never change the
    # data the others see
    miss_rng = np.random.default_rng(rng.integers(2**63))
    truth = np.sort(np.atleast_1d(np.asarray(doas, float)))
    K = truth.size
    out = {name: np.empty((trials, K)) for name in estimators}
    for t in range(trials):
        X = snapshots(arr, truth, snr_db=snr_db, L=L, rng=rng, **sim_kw)
        for name, f in estimators.items():
            est = np.asarray(f(X, arr, K), float)
            est = np.sort(est.ravel())[:K]
            if est.size < K:
                est = np.concatenate([est, np.full(K - est.size, np.nan)])
            miss = np.isnan(est)
            if miss.any():
                est[miss] = miss_rng.uniform(-90, 90, miss.sum())
                est = np.sort(est)
            out[name][t] = est - truth
    return out


@dataclass
class MCResult:
    """RMSE (deg) per estimator and source for a parameter sweep, with CRBs."""

    param: str
    values: NDArray[np.float64]
    doas: list[NDArray[np.float64]]
    rmse: dict[str, NDArray[np.float64]]          #: name -> (V, K)
    bias: dict[str, NDArray[np.float64]]          #: name -> (V, K)
    crb_det: NDArray[np.float64]                  #: (V, K) RMSE bound, deg
    crb_sto: NDArray[np.float64]                  #: (V, K)
    trials: int
    meta: dict = field(default_factory=dict)

    def rmse_mean(self, name: str) -> NDArray[np.float64]:
        """RMSE pooled over sources, sqrt(mean of MSE)."""
        return np.sqrt(np.mean(self.rmse[name] ** 2, axis=1))

    def crb_mean(self, kind: str = "det") -> NDArray[np.float64]:
        c = self.crb_det if kind == "det" else self.crb_sto
        return np.sqrt(np.mean(c**2, axis=1))

    def as_dict(self) -> dict:
        return {
            "param": self.param, "values": self.values.tolist(), "trials": self.trials,
            "rmse": {k: v.tolist() for k, v in self.rmse.items()},
            "bias": {k: v.tolist() for k, v in self.bias.items()},
            "crb_det": self.crb_det.tolist(), "crb_sto": self.crb_sto.tolist(), **self.meta,
        }


def sweep(arr: Array, param: str, values: Sequence[float], doas: ArrayLike = (-10.0, 12.0),
          snr_db: float = 10.0, L: int = 200, estimators: Mapping[str, Estimator] | None = None,
          trials: int = 200, rng: int | np.random.Generator | None = 0,
          center: float = 0.0, **sim_kw) -> MCResult:
    """RMSE versus ``param`` in ``{"snr_db", "L", "separation"}``.

    For ``"separation"``, two sources at ``center -+ sep/2`` are used and ``doas`` is ignored.
    The CRBs assume uncorrelated sources (they ignore ``coherent``/``correlation`` in ``sim_kw``).
    """
    if param not in ("snr_db", "L", "separation"):
        raise ValueError("param must be 'snr_db', 'L' or 'separation'")
    rng = as_rng(rng)
    est = default_estimators(arr) if estimators is None else dict(estimators)
    vals = np.asarray(values, float)
    rm = {k: [] for k in est}
    bi = {k: [] for k in est}
    cd, cs, dl = [], [], []
    from .doa.crb import crb_det, crb_rmse_deg, crb_sto
    for v in vals:
        s, l_, d = snr_db, L, np.sort(np.atleast_1d(np.asarray(doas, float)))
        if param == "snr_db":
            s = float(v)
        elif param == "L":
            l_ = int(v)
        else:
            d = np.array([center - v / 2, center + v / 2])
        errs = run_trials(arr, d, s, l_, est, trials, rng, **sim_kw)
        for k, e in errs.items():
            rm[k].append(np.sqrt(np.mean(e**2, axis=0)))
            bi[k].append(np.mean(e, axis=0))
        cd.append(crb_rmse_deg(crb_det(arr, d, s, l_)))
        cs.append(crb_rmse_deg(crb_sto(arr, d, s, l_)))
        dl.append(d)
    return MCResult(param=param, values=vals, doas=dl,
                    rmse={k: np.array(v) for k, v in rm.items()},
                    bias={k: np.array(v) for k, v in bi.items()},
                    crb_det=np.array(cd), crb_sto=np.array(cs), trials=trials,
                    meta={"snr_db": snr_db, "L": L, "n": arr.n})


def rmse_db_over_crb(rmse: ArrayLike, crb: ArrayLike) -> NDArray[np.float64]:
    r"""Excess error in dB; ``crb`` is the RMSE bound in degrees (square root of the CRB), :math:`10\log_{10}(\mathrm{MSE}/\mathrm{CRB}) = 20\log_{10}(\mathrm{RMSE}/\sqrt{\mathrm{CRB}})`."""
    return 20 * np.log10(np.asarray(rmse, float) / np.asarray(crb, float))


def threshold_snr(snrs: ArrayLike, rmse: ArrayLike, crb: ArrayLike, tol_db: float = 1.0) -> float:
    """Lowest SNR from which the RMSE stays within ``tol_db`` of the CRB at all higher SNRs.

    Returns NaN if the estimator never reaches the bound in the swept range.
    """
    s = np.asarray(snrs, float)
    if np.any(np.diff(s) <= 0):
        raise ValueError("snrs must be strictly increasing")
    ok = rmse_db_over_crb(rmse, crb) <= tol_db
    if ok.ndim > 1:
        ok = ok.all(axis=1)
    if not ok[-1]:
        return float("nan")
    i = s.size - 1
    while i > 0 and ok[i - 1]:
        i -= 1
    return float(s[i])


def resolution_probability(errors: ArrayLike, separation: float) -> float:
    """Fraction of trials where every source estimate is within half the separation."""
    e = np.abs(np.asarray(errors, float))
    return float(np.mean(np.all(e < separation / 2, axis=1)))
