"""Scene -> Lagrangian -> equations of motion, with no LLM involvement.

Every step is explicit:
  1. positions r_i(q, t) parsed from the scene
  2. velocities by the chain rule: v_i = sum_k dr_i/dq_k qdot_k + dr_i/dt
  3. T = sum 1/2 m v.v + sum 1/2 I phidot^2
  4. V from gravity, springs and custom terms
  5. L = T - V and the Euler-Lagrange equations, written as M(q, t) qddot = f(q, qdot, t)
"""
from __future__ import annotations

from dataclasses import dataclass, field

import sympy as sp

from .parse import ExpressionError, SymbolTable, build_symbols, parse, parse_vector
from .schema import BodyDrag, CustomPotential, Gravity, LinearDamping, Scene, Spring


@dataclass
class Term:
    label: str
    expr: sp.Expr


@dataclass
class Derivation:
    scene: Scene
    table: SymbolTable
    ndim: int
    positions: dict[str, sp.Matrix]        # every named point, padded to 3D
    point_kind: dict[str, str]             # body | rigid | point | origin
    masses: dict[str, sp.Expr]
    inertias: dict[str, sp.Expr]
    angles: dict[str, sp.Expr]
    velocities: dict[str, sp.Matrix]
    angular_velocities: dict[str, sp.Expr]
    T_terms: list[Term]
    V_terms: list[Term]
    T: sp.Expr
    V: sp.Expr
    L: sp.Expr
    rayleigh: sp.Expr
    M: sp.Matrix
    f: sp.Matrix                           # M qdd = f (includes generalized dissipative forces)
    Q: sp.Matrix
    qdd: list[sp.Symbol]
    equations: list[sp.Eq]
    driven: bool
    dLdt: sp.Expr                          # explicit partial dL/dt
    h: sp.Expr                             # Jacobi integral sum qd dL/dqd - L
    momenta: list[sp.Expr]                 # dL/dqd
    cyclic: dict[str, sp.Expr] = field(default_factory=dict)
    accelerations: sp.Matrix | None = None  # symbolic solve for small systems

    @property
    def n(self) -> int:
        return len(self.table.q)

    @property
    def q(self):
        return self.table.q

    @property
    def qd(self):
        return self.table.qd


def _pad3(v: sp.Matrix) -> sp.Matrix:
    if v.shape[0] == 3:
        return v
    return sp.Matrix([v[0], v[1], 0])


def time_derivative(expr, table: SymbolTable):
    """Total time derivative by the chain rule over coordinates and explicit t."""
    if isinstance(expr, sp.MatrixBase):
        return expr.applyfunc(lambda e: time_derivative(e, table))
    out = sp.diff(expr, table.t)
    for q, qd in zip(table.q, table.qd):
        out += sp.diff(expr, q) * qd
    return out


def _simp_scalar(expr: sp.Expr) -> sp.Expr:
    expr = sp.expand(expr)
    if sp.count_ops(expr) > 600:
        return expr
    try:
        return sp.trigsimp(expr)
    except Exception:  # noqa: BLE001 - simplification is cosmetic
        return expr


def _tidy(expr: sp.Expr) -> sp.Expr:
    """Light simplification that keeps factored forms such as k/2 (r - L0)^2."""
    if sp.count_ops(expr) > 200:
        return expr
    try:
        out = sp.trigsimp(expr)
    except Exception:  # noqa: BLE001
        return expr
    return out if sp.count_ops(out) <= sp.count_ops(expr) else expr


def simplify_in(expr: sp.Expr, gens: list[sp.Symbol]) -> sp.Expr:
    """Simplify a polynomial in `gens` coefficient by coefficient."""
    expr = sp.expand(expr)
    if expr == 0:
        return sp.Integer(0)
    try:
        poly = sp.Poly(expr, *gens)
    except sp.PolynomialError:
        return _simp_scalar(expr)
    out = sp.Integer(0)
    for monom, coeff in poly.terms():
        mon = sp.Mul(*[g**e for g, e in zip(gens, monom)])
        out += _simp_scalar(coeff) * mon
    return out


def derive(scene: Scene) -> Derivation:
    table = build_symbols(scene)
    ndim = scene.ndim
    param_names = set(table.params)
    coord_names = set(table.coords)
    pos_allow = param_names | coord_names | {"t"}

    positions: dict[str, sp.Matrix] = {"origin": sp.zeros(3, 1)}
    kind: dict[str, str] = {"origin": "origin"}
    masses, inertias, angles = {}, {}, {}

    for name, b in scene.bodies.items():
        positions[name] = _pad3(parse_vector(b.pos, table, allow=pos_allow, context=f"bodies.{name}.pos"))
        masses[name] = parse(b.mass, table, allow=param_names, context=f"bodies.{name}.mass")
        kind[name] = "body"
    for name, b in scene.rigid_bodies.items():
        positions[name] = _pad3(parse_vector(b.pos, table, allow=pos_allow, context=f"rigid_bodies.{name}.pos"))
        masses[name] = parse(b.mass, table, allow=param_names, context=f"rigid_bodies.{name}.mass")
        inertias[name] = parse(b.inertia, table, allow=param_names, context=f"rigid_bodies.{name}.inertia")
        angles[name] = parse(b.angle, table, allow=pos_allow, context=f"rigid_bodies.{name}.angle")
        kind[name] = "rigid"
    for name, p in scene.points.items():
        positions[name] = _pad3(parse_vector(p.pos, table, allow=param_names | {"t"}, context=f"points.{name}.pos"))
        kind[name] = "point"
    for name, p in scene.drivers.items():
        pos = _pad3(parse_vector(p.pos, table, allow=param_names | {"t"}, context=f"drivers.{name}.pos"))
        if not pos.has(table.t):
            raise ExpressionError(f"driver {name!r} does not depend on t; put fixed anchors in 'points'")
        positions[name] = pos
        kind[name] = "point"

    velocities = {n: time_derivative(r, table) for n, r in positions.items()}
    omegas = {n: time_derivative(a, table) for n, a in angles.items()}

    # Kinetic energy
    T_terms: list[Term] = []
    for name, m in masses.items():
        v = velocities[name]
        T_terms.append(Term(f"translational KE of {name}", sp.Rational(1, 2) * m * (v.T * v)[0]))
    for name, inertia in inertias.items():
        T_terms.append(Term(f"rotational KE of {name}", sp.Rational(1, 2) * inertia * omegas[name] ** 2))

    # Potential energy
    V_terms: list[Term] = []
    for i, pot in enumerate(scene.potentials):
        ctx = f"potentials[{i}]"
        if isinstance(pot, Gravity):
            g = parse(pot.g, table, allow=param_names, context=ctx + ".g")
            d = sp.Matrix([sp.nsimplify(x) for x in pot.direction])
            norm = sp.sqrt((d.T * d)[0])
            if norm == 0:
                raise ExpressionError(f"{ctx}: gravity direction is zero")
            d = _pad3(d / norm)
            for name, m in masses.items():
                V_terms.append(Term(f"gravity on {name}", -m * g * (d.T * positions[name])[0]))
        elif isinstance(pot, Spring):
            k = parse(pot.k, table, allow=param_names, context=ctx + ".k")
            rest = parse(pot.rest, table, allow=param_names, context=ctx + ".rest")
            dvec = positions[pot.a] - positions[pot.b]
            d2 = (dvec.T * dvec)[0]
            if rest == 0:
                V_terms.append(Term(f"spring {pot.a}-{pot.b}", sp.Rational(1, 2) * k * d2))
            else:
                V_terms.append(Term(f"spring {pot.a}-{pot.b}",
                                    sp.Rational(1, 2) * k * (sp.sqrt(d2) - rest) ** 2))
        elif isinstance(pot, CustomPotential):
            expr = parse(pot.expr, table, allow=pos_allow, context=ctx + ".expr")
            V_terms.append(Term(pot.desc or "custom potential", expr))

    # Rayleigh dissipation function
    F = sp.Integer(0)
    for i, d in enumerate(scene.dissipation):
        b = parse(d.b, table, allow=param_names, context=f"dissipation[{i}].b")
        if isinstance(d, LinearDamping):
            F += sp.Rational(1, 2) * b * table.velocities[d.coordinate] ** 2
        elif isinstance(d, BodyDrag):
            v = velocities[d.body]
            F += sp.Rational(1, 2) * b * (v.T * v)[0]

    qd = table.qd
    q = table.q
    t = table.t
    T = simplify_in(sum((x.expr for x in T_terms), sp.Integer(0)), qd)
    V = sum((_tidy(x.expr) for x in V_terms), sp.Integer(0))
    L = T - V
    n = len(q)

    M = sp.Matrix(n, n, lambda i, j: _simp_scalar(sp.diff(T, qd[i], qd[j])))
    dL_dqd = [sp.diff(L, v) for v in qd]
    Qvec = sp.Matrix([-sp.diff(F, v) for v in qd])
    f_rows = []
    for i in range(n):
        row = sp.diff(L, q[i]) - sp.diff(dL_dqd[i], t)
        for j in range(n):
            row -= sp.diff(dL_dqd[i], q[j]) * qd[j]
        f_rows.append(simplify_in(row + Qvec[i], qd))
    f = sp.Matrix(f_rows)

    qdd = [sp.Symbol(s.name + "_ddot", real=True) for s in q]
    qdd_vec = sp.Matrix(qdd)
    equations = []
    for i in range(n):
        lhs = simplify_in((M.row(i) * qdd_vec)[0] - (f[i] - Qvec[i]), [*qdd, *qd])
        equations.append(sp.Eq(lhs, Qvec[i]))

    dLdt = sp.diff(L, t)
    driven = dLdt != 0
    h = simplify_in(sum((v * p for v, p in zip(qd, dL_dqd)), sp.Integer(0)) - L, qd)

    cyclic = {}
    for name, qi, p in zip(table.coords, q, dL_dqd):
        if sp.diff(L, qi) == 0 and sp.diff(F, table.velocities[name]) == 0:
            cyclic[name] = simplify_in(p, qd)

    acc = None
    if n <= 3:
        try:
            acc = M.LUsolve(f)
        except Exception:  # noqa: BLE001 - fall back to numeric solve
            acc = None

    return Derivation(
        scene=scene, table=table, ndim=ndim, positions=positions, point_kind=kind,
        masses=masses, inertias=inertias, angles=angles, velocities=velocities,
        angular_velocities=omegas, T_terms=T_terms, V_terms=V_terms, T=T, V=V, L=L,
        rayleigh=F, M=M, f=f, Q=Qvec, qdd=qdd, equations=equations, driven=driven,
        dLdt=dLdt, h=h, momenta=[simplify_in(p, qd) for p in dL_dqd], cyclic=cyclic,
        accelerations=acc,
    )


def latex_names(d: Derivation) -> dict[sp.Symbol, str]:
    names = {}
    for q, v, a in zip(d.q, d.qd, d.qdd):
        base = sp.latex(q)
        names[v] = r"\dot{" + base + "}"
        names[a] = r"\ddot{" + base + "}"
    return names


def to_latex(d: Derivation) -> dict:
    names = latex_names(d)

    def tex(e):
        return sp.latex(e, symbol_names=names)

    out = {
        "T": tex(d.T),
        "V": tex(d.V),
        "L": tex(d.L),
        "mass_matrix": tex(d.M),
        "equations": [tex(eq) for eq in d.equations],
        "conserved": [],
    }
    for name, p in d.cyclic.items():
        sym = sp.latex(d.table.coords[name])
        out["conserved"].append({"name": f"p_{{{sym}}}", "latex": f"p_{{{sym}}} = " + tex(p),
                                 "reason": f"{name} is cyclic"})
    if not d.driven and d.rayleigh == 0:
        out["conserved"].append({"name": "h", "latex": "h = " + tex(d.h),
                                 "reason": "L has no explicit time dependence"})
    if d.rayleigh != 0:
        out["rayleigh"] = tex(d.rayleigh)
    return out
