"""Units: every term of T and V must reduce to joules.

Also checks the ingredients (positions are lengths, masses are masses,
spring constants are N/m, ...) so the error message points at the cause.
"""
from __future__ import annotations

import sympy as sp

from ..derive import Derivation
from ..parse import parse
from ..schema import Gravity, Spring
from ..units import ENERGY, LENGTH, MASS, ONE, POWER, TIME, Dim, DimensionError, dimension_of
from . import CheckResult


def check_units(d: Derivation) -> CheckResult:
    dims = d.table.dims()
    errors: list[str] = []
    checked = 0

    def expect(label: str, expr: sp.Expr, want: Dim):
        nonlocal checked
        checked += 1
        if expr == 0:
            return
        try:
            got = dimension_of(sp.sympify(expr), dims)
        except DimensionError as exc:
            errors.append(f"{label}: {exc}")
            return
        if got != want:
            errors.append(f"{label}: has dimension {got}, expected {want}")

    for name, kind in d.point_kind.items():
        if kind == "origin":
            continue
        for i, comp in enumerate(d.positions[name]):
            expect(f"position of {name} [{'xyz'[i]}]", comp, LENGTH)
    for name, m in d.masses.items():
        expect(f"mass of {name}", m, MASS)
    for name, inertia in d.inertias.items():
        expect(f"moment of inertia of {name}", inertia, MASS * LENGTH**2)
    for name, a in d.angles.items():
        expect(f"angle of {name}", a, ONE)
    table = d.table
    allow = set(table.params)
    for i, pot in enumerate(d.scene.potentials):
        if isinstance(pot, Gravity):
            expect(f"potentials[{i}].g", parse(pot.g, table, allow=allow), LENGTH / TIME**2)
        elif isinstance(pot, Spring):
            expect(f"potentials[{i}].k (spring {pot.a}-{pot.b})", parse(pot.k, table, allow=allow), MASS / TIME**2)
            expect(f"potentials[{i}].rest (spring {pot.a}-{pot.b})", parse(pot.rest, table, allow=allow), LENGTH)
    for term in d.T_terms:
        expect(f"T term '{term.label}'", term.expr, ENERGY)
    for term in d.V_terms:
        expect(f"V term '{term.label}'", term.expr, ENERGY)
    if d.rayleigh != 0:
        expect("Rayleigh dissipation function", d.rayleigh, POWER)

    if errors:
        return CheckResult("units", "fail", f"{len(errors)} dimensional error(s): {errors[0]}",
                           {"errors": errors, "checked": checked})
    return CheckResult("units", "pass", f"all {checked} quantities and every term of T and V are dimensionally consistent (T, V in joules)",
                       {"checked": checked})
