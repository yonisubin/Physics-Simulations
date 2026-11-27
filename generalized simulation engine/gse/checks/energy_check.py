"""Energy: conservation (or an exact energy balance) along a long simulation.

* No time-dependent constraints: E = T + V from Cartesian velocities must satisfy
  E(t) - E(0) = W(t), where W is the work done by dissipation (zero if none).
* Driven (positions depend on t): the Jacobi integral h = sum qdot dL/dqdot - L must
  satisfy h(t) - h(0) = integral of (-dL/dt - dissipated power), i.e. the change
  matches the work done by the driver.
"""
from __future__ import annotations

import numpy as np

from ..compile import CompiledModel
from ..simulate import SimulationError, Trajectory, simulate
from . import CheckResult

PASS_TOL = 1e-6
WARN_TOL = 1e-4


def _time_dependent(model: CompiledModel) -> bool:
    d = model.derivation
    t = d.table.t
    return any(r.has(t) for r in d.positions.values()) or any(a.has(t) for a in d.angles.values())


def energy_balance(model: CompiledModel, traj: Trajectory) -> CheckResult:
    d = model.derivation
    p = traj.params
    td = _time_dependent(model)
    T = model.kinetic(traj.t, traj.y, p)
    V = model.potential(traj.t, traj.y, p)
    if td:
        quantity = "Jacobi integral h"
        H = model.jacobi(traj.t, traj.y, p)
    else:
        quantity = "E = T + V"
        H = T + V
    residual = (H - H[0]) - traj.work
    scale = max(float(np.max(np.abs(T))), float(np.ptp(V)), float(abs(H[0])), 1e-12)
    drift = float(np.max(np.abs(residual)) / scale)
    has_work = bool(np.max(np.abs(traj.work)) > 1e-12 * scale)
    details = {"quantity": quantity, "relative_drift": drift, "duration": float(traj.t[-1]),
               "method": traj.method, "work_included": has_work,
               "driven": bool(d.driven), "dissipative": bool(d.rayleigh != 0)}
    what = "balance (change = work done)" if has_work else "conservation"
    if traj.method.startswith("symplectic"):
        tol_pass, tol_warn = 1e-4, 1e-2
    else:
        tol_pass, tol_warn = PASS_TOL, WARN_TOL
    if drift < tol_pass:
        return CheckResult("energy", "pass", f"{quantity} {what} holds to {drift:.1e} over {traj.t[-1]:.3g} s", details)
    if drift < tol_warn:
        return CheckResult("energy", "warn", f"{quantity} {what} drifts by {drift:.1e} over {traj.t[-1]:.3g} s", details)
    return CheckResult("energy", "fail", f"{quantity} {what} violated: relative error {drift:.1e} "
                       f"over {traj.t[-1]:.3g} s (wrong sign or potential, or an engine bug)", details)


def check_energy(model: CompiledModel, params: dict | None = None, duration: float | None = None,
                 frequencies: list[float] | None = None) -> CheckResult:
    if duration is None:
        positive = [2 * np.pi / f for f in (frequencies or []) if f and f > 0]
        duration = float(np.clip(30 * max(positive), 5.0, 40.0)) if positive else 20.0
    try:
        traj = simulate(model, params=params, duration=duration, fps=50)
    except SimulationError as exc:
        return CheckResult("energy", "fail", f"simulation failed: {exc}")
    return energy_balance(model, traj)
