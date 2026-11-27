"""Lambdify a Derivation into fast NumPy functions.

The energy functions are built from Cartesian positions and velocities
(T = sum 1/2 m v.v computed from each body's own velocity), not from the
equations of motion, so a bug in the EOM path cannot hide itself in the
energy check.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import sympy as sp

from .derive import Derivation


def _lam(args, expr):
    return sp.lambdify(args, expr, modules="numpy", cse=True)


def _vec_lam(args, exprs: list[sp.Expr]):
    """Lambdify scalars separately so constants broadcast over trajectories."""
    fns = [_lam(args, e) for e in exprs]

    def call(*a):
        vals = [np.asarray(fn(*a), dtype=float) for fn in fns]
        shape = np.broadcast_shapes(*[v.shape for v in vals]) if vals else ()
        return np.stack([np.broadcast_to(v, shape) for v in vals]) if vals else np.zeros((0,))

    return call


@dataclass
class CompiledModel:
    derivation: Derivation
    param_names: list[str]
    coord_names: list[str]
    point_names: list[str]
    _M: object
    _f: object
    _acc: object
    _positions: object
    _angles: object
    _T: object
    _V: object
    _h: object
    _power: object        # dh/dt = -dL/dt - sum qd dF/dqd
    _momenta: object
    _momenta0: object     # dL/dqd at qd = 0
    _dLdq: object
    _jac: object
    _vel: object = None   # Cartesian velocities of every named point, (npts*3,)

    @property
    def n(self) -> int:
        return len(self.coord_names)

    def param_vector(self, overrides: dict | None = None) -> np.ndarray:
        vals = dict(self.derivation.table.param_values)
        for k, v in (overrides or {}).items():
            if k not in vals:
                raise KeyError(f"unknown parameter {k!r}")
            vals[k] = float(v)
        return np.array([vals[k] for k in self.param_names], dtype=float)

    def initial_state(self, q0: dict | None = None, qd0: dict | None = None) -> np.ndarray:
        tab = self.derivation.table
        q = dict(tab.initial)
        v = dict(tab.initial_velocity)
        for k, x in (q0 or {}).items():
            if k not in q:
                raise KeyError(f"unknown coordinate {k!r}")
            q[k] = float(x)
        for k, x in (qd0 or {}).items():
            if k not in v:
                raise KeyError(f"unknown coordinate {k!r}")
            v[k] = float(x)
        return np.array([q[k] for k in self.coord_names] + [v[k] for k in self.coord_names])

    # --- dynamics -------------------------------------------------------
    def accel(self, t: float, y: np.ndarray, p: np.ndarray) -> np.ndarray:
        n = self.n
        args = (t, *y[:n], *y[n:2 * n], *p)
        if self._acc is not None:
            return np.asarray(self._acc(*args), dtype=float).reshape(n)
        M = np.asarray(self._M(*args), dtype=float).reshape(n, n)
        f = np.asarray(self._f(*args), dtype=float).reshape(n)
        return np.linalg.solve(M, f)

    def rhs(self, t: float, y: np.ndarray, p: np.ndarray) -> np.ndarray:
        n = self.n
        return np.concatenate([y[n:2 * n], self.accel(t, y, p)])

    def mass_matrix(self, t, y, p) -> np.ndarray:
        n = self.n
        return np.asarray(self._M(t, *y[:n], *y[n:2 * n], *p), dtype=float).reshape(n, n)

    def force(self, t, y, p) -> np.ndarray:
        n = self.n
        return np.asarray(self._f(t, *y[:n], *y[n:2 * n], *p), dtype=float).reshape(n)

    # --- observables (vectorized over time) ------------------------------
    def _split(self, t, Y):
        n = self.n
        Y = np.asarray(Y, dtype=float)
        return (t, *Y[:n], *Y[n:2 * n])

    def positions(self, t, Y, p) -> np.ndarray:
        """Array of shape (n_points, 3, N) for every named point."""
        out = self._positions(*self._split(t, Y), *p)
        npts = len(self.point_names)
        return out.reshape(npts, 3, *out.shape[1:])

    def angles(self, t, Y, p) -> np.ndarray:
        return self._angles(*self._split(t, Y), *p)

    def kinetic(self, t, Y, p):
        return self._T(*self._split(t, Y), *p)[0]

    def potential(self, t, Y, p):
        return self._V(*self._split(t, Y), *p)[0]

    def energy(self, t, Y, p):
        return self.kinetic(t, Y, p) + self.potential(t, Y, p)

    def jacobi(self, t, Y, p):
        return self._h(*self._split(t, Y), *p)[0]

    def power(self, t, Y, p):
        return self._power(*self._split(t, Y), *p)[0]

    def momenta(self, t, Y, p):
        return self._momenta(*self._split(t, Y), *p)

    def velocities(self, t, Y, p) -> np.ndarray:
        """Cartesian velocities, shape (n_points, 3, N), in the order of point_names."""
        out = self._vel(*self._split(t, Y), *p)
        return out.reshape(len(self.point_names), 3, *out.shape[1:])

    def position_jacobian(self, t, q, p) -> np.ndarray:
        n = self.n
        args = (t, *q, *np.zeros(n), *p)
        return np.asarray(self._jac(*args), dtype=float)

    # --- Hamiltonian form, used by the symplectic integrator --------------
    def qd_from_p(self, t, q, pm, p) -> np.ndarray:
        n = self.n
        args = (t, *q, *np.zeros(n), *p)
        M = np.asarray(self._M(*args), dtype=float).reshape(n, n)
        b0 = np.asarray(self._momenta0(*args), dtype=float).reshape(n)
        return np.linalg.solve(M, pm - b0)

    def dLdq(self, t, q, qd, p) -> np.ndarray:
        n = self.n
        return np.asarray(self._dLdq(t, *q, *qd, *p), dtype=float).reshape(n)


def compile_model(d: Derivation) -> CompiledModel:
    tab = d.table
    q, qd, t = tab.q, tab.qd, tab.t
    psyms = tab.p
    args = [t, *q, *qd, *psyms]

    point_names = list(d.positions)
    pos_exprs = [e for name in point_names for e in d.positions[name]]

    # Energy from Cartesian velocities, independently of M and f.
    T_cart = sp.Integer(0)
    for name, m in d.masses.items():
        v = d.velocities[name]
        T_cart += sp.Rational(1, 2) * m * (v.T * v)[0]
    for name, inertia in d.inertias.items():
        T_cart += sp.Rational(1, 2) * inertia * d.angular_velocities[name] ** 2
    V = sum((x.expr for x in d.V_terms), sp.Integer(0))

    F = d.rayleigh
    power = -d.dLdt - sum((v * sp.diff(F, v) for v in qd), sp.Integer(0))

    # Jacobian of every body position and rigid-body angle w.r.t. coordinates
    jac_rows = []
    for name in list(d.masses):
        r = d.positions[name][: d.ndim, :]
        jac_rows.extend(r.jacobian(q).tolist())
    for name, a in d.angles.items():
        jac_rows.append([sp.diff(a, qi) for qi in q])
    jac = sp.Matrix(jac_rows) if jac_rows else sp.zeros(1, len(q))

    zero_qd = {v: 0 for v in qd}
    momenta = [sp.diff(d.L, v) for v in qd]

    angle_names = list(d.angles)
    return CompiledModel(
        derivation=d,
        param_names=list(tab.params),
        coord_names=list(tab.coords),
        point_names=point_names,
        _M=_lam(args, d.M),
        _f=_lam(args, d.f),
        _acc=_lam(args, d.accelerations) if d.accelerations is not None else None,
        _positions=_vec_lam(args, pos_exprs),
        _angles=_vec_lam(args, [d.angles[n] for n in angle_names]),
        _T=_vec_lam(args, [T_cart]),
        _V=_vec_lam(args, [V]),
        _h=_vec_lam(args, [d.h]),
        _power=_vec_lam(args, [power]),
        _momenta=_vec_lam(args, momenta),
        _momenta0=_lam(args, sp.Matrix([m.subs(zero_qd) for m in momenta])),
        _dLdq=_lam(args, sp.Matrix([sp.diff(d.L, qi) + d.Q[i] for i, qi in enumerate(q)])),
        _jac=_lam(args, jac),
        _vel=_vec_lam(args, [e for name in point_names for e in d.velocities[name]]),
    )
