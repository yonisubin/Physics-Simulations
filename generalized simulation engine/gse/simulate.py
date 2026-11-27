"""Numerical integration of a compiled model.

Default: solve_ivp DOP853 with tight tolerances and dense output.
Stiff fallback: Radau, used when DOP853 burns through its evaluation budget.
Optional: symplectic implicit-midpoint integrator on the Hamiltonian
form (q, p), for long conservative runs.

The state is augmented with W(t) = integral of dh/dt (from the explicit time
dependence of L and from dissipation), so the energy check can compare
h(t) - h(0) with the work done by drivers and dampers.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy.integrate import solve_ivp

from .compile import CompiledModel


class SimulationError(RuntimeError):
    pass


class _Budget(Exception):
    pass


@dataclass
class Trajectory:
    t: np.ndarray
    y: np.ndarray                 # (2n, N): q then qdot
    work: np.ndarray              # integral of dh/dt, (N,)
    params: np.ndarray
    method: str
    nfev: int
    coord_names: list[str]
    info: dict = field(default_factory=dict)

    @property
    def n(self) -> int:
        return len(self.coord_names)

    @property
    def q(self) -> np.ndarray:
        return self.y[: self.n]

    @property
    def qd(self) -> np.ndarray:
        return self.y[self.n:]


def _run_ivp(model, y0, p, t_eval, method, rtol, atol, budget):
    n = model.n
    calls = {"n": 0}

    def f(t, z):
        calls["n"] += 1
        if budget and calls["n"] > budget:
            raise _Budget()
        y = z[: 2 * n]
        dy = model.rhs(t, y, p)
        dw = model._power(t, *y, *p)[0]
        return np.concatenate([dy, [dw]])

    z0 = np.concatenate([y0, [0.0]])
    sol = solve_ivp(f, (t_eval[0], t_eval[-1]), z0, method=method, t_eval=t_eval,
                    rtol=rtol, atol=atol, dense_output=False)
    if not sol.success:
        raise SimulationError(f"{method} failed: {sol.message}")
    return sol.y[: 2 * n], sol.y[2 * n], calls["n"]


def _symplectic(model: CompiledModel, y0, p, t_eval, substeps: int = 20):
    """Implicit midpoint rule in canonical variables (q, p); symplectic for any H."""
    n = model.n
    q = y0[:n].copy()
    qd = y0[n:].copy()
    pm = np.asarray(model.momenta(t_eval[0], np.concatenate([q, qd]), p), dtype=float).reshape(n)

    def flow(t, q_, pm_):
        qd_ = model.qd_from_p(t, q_, pm_, p)
        return qd_, model.dLdq(t, q_, qd_, p)

    out = np.zeros((2 * n, len(t_eval)))
    work = np.zeros(len(t_eval))
    out[:, 0] = y0
    nfev = 0
    w = 0.0
    for k in range(1, len(t_eval)):
        t0, t1 = t_eval[k - 1], t_eval[k]
        h = (t1 - t0) / substeps
        for s in range(substeps):
            tm = t0 + (s + 0.5) * h
            dq, dp = flow(tm, q, pm)
            q1, p1 = q + h * dq, pm + h * dp
            for _ in range(100):
                qm, pmid = 0.5 * (q + q1), 0.5 * (pm + p1)
                dq, dp = flow(tm, qm, pmid)
                nfev += 1
                q_new, p_new = q + h * dq, pm + h * dp
                err = np.max(np.abs(q_new - q1)) + np.max(np.abs(p_new - p1))
                q1, p1 = q_new, p_new
                if err < 1e-13 * (1 + np.max(np.abs(q1)) + np.max(np.abs(p1))):
                    break
            qm, pmid = 0.5 * (q + q1), 0.5 * (pm + p1)
            qdm = model.qd_from_p(tm, qm, pmid, p)
            w += h * model._power(tm, *qm, *qdm, *p)[0]
            q, pm = q1, p1
        out[:n, k] = q
        out[n:, k] = model.qd_from_p(t1, q, pm, p)
        work[k] = w
    return out, work, nfev


def simulate(model: CompiledModel, *, params: dict | None = None, q0: dict | None = None,
             qd0: dict | None = None, y0: np.ndarray | None = None, duration: float = 10.0,
             fps: float = 60.0, method: str = "auto", rtol: float = 1e-10,
             atol: float = 1e-12, budget: int = 400_000) -> Trajectory:
    if duration <= 0 or fps <= 0:
        raise SimulationError("duration and fps must be positive")
    p = model.param_vector(params)
    if y0 is None:
        y0 = model.initial_state(q0, qd0)
    y0 = np.asarray(y0, dtype=float)
    nframes = int(round(duration * fps)) + 1
    t_eval = np.linspace(0.0, duration, nframes)
    info = {}
    if method == "symplectic":
        y, w, nfev = _symplectic(model, y0, p, t_eval)
        used = "symplectic-midpoint"
    elif method in ("auto", "DOP853"):
        try:
            y, w, nfev = _run_ivp(model, y0, p, t_eval, "DOP853", rtol, atol,
                                  budget if method == "auto" else 0)
            used = "DOP853"
        except _Budget:
            info["fallback"] = f"DOP853 exceeded {budget} evaluations; switched to Radau (stiff)"
            y, w, nfev = _run_ivp(model, y0, p, t_eval, "Radau", max(rtol, 1e-8),
                                  max(atol, 1e-10), 0)
            used = "Radau"
    elif method == "Radau":
        y, w, nfev = _run_ivp(model, y0, p, t_eval, "Radau", rtol, atol, 0)
        used = "Radau"
    else:
        raise SimulationError(f"unknown method {method!r}")
    if not np.all(np.isfinite(y)):
        raise SimulationError("simulation produced non-finite values")
    return Trajectory(t=t_eval, y=y, work=w, params=p, method=used, nfev=nfev,
                      coord_names=model.coord_names, info=info)
