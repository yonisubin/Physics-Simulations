"""Compare two scenes by their Cartesian trajectories, not their equations.

Two valid coordinate choices give different-looking but equivalent equations,
so the comparison works in physical space:

1. Pick a random state of the reference and map it to Cartesian positions and
   velocities of every body (and the angle of every rigid body).
2. Solve for the candidate's coordinates and velocities that reproduce that
   state (nonlinear least squares for q, linear least squares for qdot).
3. Simulate both over a short horizon and compare body positions.
4. Pass if the maximum position error stays below a tolerance relative to the
   system's size. Repeat over several random states, since a wrong system can
   match at one state by accident.

Bodies are matched by kind and mass; when several bodies share a mass, every
assignment is tried and the one that reproduces the state best is kept.
"""
from __future__ import annotations

import itertools
from dataclasses import dataclass, field

import numpy as np
from scipy.optimize import least_squares

from gse.pipeline import Model
from gse.simulate import SimulationError, simulate


@dataclass
class Comparison:
    passed: bool
    max_rel_error: float
    states: list = field(default_factory=list)
    reason: str = ""

    def to_dict(self) -> dict:
        return {"passed": self.passed, "max_rel_error": self.max_rel_error,
                "reason": self.reason, "states": self.states}


def _bodies(model: Model):
    d = model.derivation
    p = model.compiled.param_vector()
    vals = dict(zip(model.compiled.param_names, p))
    out = []
    for name, m in d.masses.items():
        mass = float(m.subs({d.table.params[k]: v for k, v in vals.items()}))
        out.append((name, d.point_kind[name], mass))
    return out


def _matchings(ref: Model, cand: Model):
    rb, cb = _bodies(ref), _bodies(cand)
    if len(rb) != len(cb):
        return []
    options = []
    for perm in itertools.permutations(range(len(cb))):
        ok = all(rb[i][1] == cb[j][1] and abs(rb[i][2] - cb[j][2]) <= 1e-9 * max(1.0, abs(rb[i][2]))
                 for i, j in enumerate(perm))
        if ok:
            options.append([(rb[i][0], cb[j][0]) for i, j in enumerate(perm)])
        if len(options) > 24:
            break
    return options


def _point_index(model: Model, name: str) -> int:
    return model.compiled.point_names.index(name)


def _state_arrays(model: Model, t: float, y: np.ndarray, names: list[str]):
    cm = model.compiled
    p = cm.param_vector()
    Y = y.reshape(-1, 1)
    pos = cm.positions(t, Y, p)[:, :, 0]
    vel = cm.velocities(t, Y, p)[:, :, 0]
    idx = [_point_index(model, n) for n in names]
    rig = [n for n in names if n in model.derivation.angles]
    angles = {}
    if rig:
        all_angles = cm.angles(t, Y, p)
        order = list(model.derivation.angles)
        for n in rig:
            angles[n] = float(np.asarray(all_angles[order.index(n)]).reshape(-1)[0])
    return pos[idx], vel[idx], angles


def map_state(ref: Model, cand: Model, y_ref: np.ndarray, matching, size: float, rng):
    """Find the candidate state reproducing the reference state. Returns (y_cand, residual)."""
    rnames = [a for a, _ in matching]
    cnames = [b for _, b in matching]
    R, Vr, Ar = _state_arrays(ref, 0.0, y_ref, rnames)
    cm = cand.compiled
    n = cm.n
    p = cm.param_vector()

    def resid(q):
        Y = np.concatenate([q, np.zeros(n)]).reshape(-1, 1)
        pos = cm.positions(0.0, Y, p)[:, :, 0]
        res = [(pos[[_point_index(cand, c) for c in cnames]] - R).ravel() / size]
        if Ar:
            _, _, Ac = _state_arrays(cand, 0.0, np.concatenate([q, np.zeros(n)]), cnames)
            for rn, cn in matching:
                if rn in Ar:
                    res.append([np.cos(Ar[rn]) - np.cos(Ac[cn]), np.sin(Ar[rn]) - np.sin(Ac[cn])])
        return np.concatenate([np.ravel(r) for r in res])

    y0 = cm.initial_state()
    best = None
    guesses = [y0[:n], np.zeros(n)] + [y0[:n] + rng.normal(0, 1.0, n) for _ in range(8)]
    for g in guesses:
        try:
            sol = least_squares(resid, g, xtol=1e-14, ftol=1e-14, gtol=1e-14, max_nfev=2000)
        except (ValueError, FloatingPointError):
            continue
        err = float(np.max(np.abs(sol.fun))) if sol.fun.size else 0.0
        if best is None or err < best[1]:
            best = (sol.x, err)
        if err < 1e-9:
            break
    if best is None:
        return None, np.inf
    q = best[0]

    # Velocities: J qd + dr/dt = V  (linear in qd)
    def cart_vel(qd):
        Y = np.concatenate([q, qd])
        _, V, _ = _state_arrays(cand, 0.0, Y, cnames)
        return V.ravel()

    base = cart_vel(np.zeros(n))
    J = np.column_stack([cart_vel(np.eye(n)[k]) - base for k in range(n)])
    target = Vr.ravel() - base
    rows_J, rows_t = [J], [target]
    if Ar:
        # angular velocity of rigid bodies via finite differences of the angle along qd
        h = 1e-6
        for rn, cn in matching:
            if rn in Ar:
                y_ref_plus = y_ref.copy()
                nr = ref.compiled.n
                y_ref_plus[:nr] += h * y_ref[nr:]
                _, _, Ap = _state_arrays(ref, h, y_ref_plus, rnames)
                w_ref = (Ap[rn] - Ar[rn]) / h
                row = []
                _, _, A0 = _state_arrays(cand, 0.0, np.concatenate([q, np.zeros(n)]), cnames)
                for k in range(n):
                    qk = q.copy()
                    qk[k] += h
                    _, _, Ak = _state_arrays(cand, 0.0, np.concatenate([qk, np.zeros(n)]), cnames)
                    row.append((Ak[cn] - A0[cn]) / h)
                _, _, At = _state_arrays(cand, h, np.concatenate([q, np.zeros(n)]), cnames)
                rows_J.append(np.array([row]))
                rows_t.append(np.array([w_ref - (At[cn] - A0[cn]) / h]))
    Jall = np.vstack(rows_J)
    tall = np.concatenate(rows_t)
    qd, *_ = np.linalg.lstsq(Jall, tall, rcond=None)
    vres = float(np.max(np.abs(Jall @ qd - tall))) if tall.size else 0.0
    vscale = max(1.0, float(np.max(np.abs(Vr))))
    return np.concatenate([q, qd]), max(best[1], vres / vscale)


def random_state(model: Model, rng, spread: float = 0.35) -> np.ndarray:
    cm = model.compiled
    n = cm.n
    y0 = cm.initial_state()
    q = y0[:n].copy()
    qd = y0[n:].copy()
    for i, name in enumerate(cm.coord_names):
        unit = model.scene.coordinates[name].unit
        if unit == "rad":
            q[i] += rng.uniform(-spread, spread)
            qd[i] += rng.uniform(-1.0, 1.0)
        else:
            s = max(0.05, 0.1 * abs(q[i]))
            q[i] += rng.uniform(-s, s)
            qd[i] += rng.uniform(-0.3, 0.3)
    return np.concatenate([q, qd])


def compare(ref: Model, cand: Model, *, n_states: int = 4, horizon: float = 3.0, fps: float = 100.0,
            tol: float = 1e-3, seed: int = 0) -> Comparison:
    matchings = _matchings(ref, cand)
    if not matchings:
        rb = [(n, k, round(m, 6)) for n, k, m in _bodies(ref)]
        cb = [(n, k, round(m, 6)) for n, k, m in _bodies(cand)]
        return Comparison(False, np.inf, reason=f"bodies do not correspond: reference {rb}, candidate {cb}")
    rng = np.random.default_rng(seed)
    worst = 0.0
    states = []
    for s in range(n_states):
        y_ref = random_state(ref, rng)
        try:
            tr_ref = simulate(ref.compiled, y0=y_ref, duration=horizon, fps=fps)
        except SimulationError as exc:
            return Comparison(False, np.inf, states, f"reference simulation failed: {exc}")
        rnames_all = [a for a, _ in matchings[0]]
        ref_pos = ref.compiled.positions(tr_ref.t, tr_ref.y, tr_ref.params)
        ridx = [_point_index(ref, n) for n in rnames_all]
        size = float(max(np.ptp(ref_pos[ridx], axis=(0, 2)).max(),
                         np.max(np.linalg.norm(ref_pos[ridx], axis=1)), 1e-3))
        best = None
        for matching in matchings:
            y_c, res = map_state(ref, cand, y_ref, matching, size, rng)
            if y_c is None:
                continue
            if best is None or res < best[2]:
                best = (matching, y_c, res)
            if res < 1e-7:
                break
        if best is None or best[2] > 1e-5:
            return Comparison(False, np.inf, states,
                              f"state {s}: candidate cannot reproduce the reference configuration "
                              f"(residual {best[2] if best else np.inf:.2e})")
        matching, y_c, res = best
        try:
            tr_c = simulate(cand.compiled, y0=y_c, duration=horizon, fps=fps)
        except SimulationError as exc:
            return Comparison(False, np.inf, states, f"candidate simulation failed: {exc}")
        cpos = cand.compiled.positions(tr_c.t, tr_c.y, tr_c.params)
        rp = ref_pos[[_point_index(ref, a) for a, _ in matching]]
        cp = cpos[[_point_index(cand, b) for _, b in matching]]
        err = float(np.max(np.linalg.norm(rp - cp, axis=1)) / size)
        worst = max(worst, err)
        states.append({"state": s, "map_residual": res, "max_rel_error": err,
                       "matching": dict(matching)})
        if err > tol:
            return Comparison(False, worst, states, f"state {s}: trajectories diverge "
                              f"(max error {err:.2e} of system size)")
    return Comparison(True, worst, states)
