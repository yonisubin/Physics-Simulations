"""Physical quantities and dimensional analysis.

Dimensions are tracked as exponent vectors over (M, L, T). Angles are
dimensionless (radians), which is the usual convention in mechanics.

Two jobs live here:
  * parse_quantity("9.81 m/s^2") -> (9.81, Dim(L=1, T=-2))
  * dimension_of(expr, dims)      -> Dim, raising DimensionError on any
    inconsistency (adding a length to a mass, sin of a length, ...).
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from fractions import Fraction

import sympy as sp


class DimensionError(ValueError):
    """An expression mixes incompatible dimensions."""


@dataclass(frozen=True)
class Dim:
    M: Fraction = Fraction(0)
    L: Fraction = Fraction(0)
    T: Fraction = Fraction(0)

    def __mul__(self, other: "Dim") -> "Dim":
        return Dim(self.M + other.M, self.L + other.L, self.T + other.T)

    def __truediv__(self, other: "Dim") -> "Dim":
        return Dim(self.M - other.M, self.L - other.L, self.T - other.T)

    def __pow__(self, k) -> "Dim":
        k = Fraction(k)
        return Dim(self.M * k, self.L * k, self.T * k)

    @property
    def dimensionless(self) -> bool:
        return self.M == 0 and self.L == 0 and self.T == 0

    def __str__(self) -> str:
        if self.dimensionless:
            return "[1]"
        parts = []
        for name in ("M", "L", "T"):
            e = getattr(self, name)
            if e == 0:
                continue
            parts.append(name if e == 1 else f"{name}^{e}")
        return "[" + " ".join(parts) + "]"


ONE = Dim()
MASS = Dim(M=Fraction(1))
LENGTH = Dim(L=Fraction(1))
TIME = Dim(T=Fraction(1))
ENERGY = MASS * LENGTH**2 / TIME**2
POWER = ENERGY / TIME

# unit name -> (scale to SI, dimension)
_UNITS: dict[str, tuple[float, Dim]] = {
    "1": (1.0, ONE),
    "kg": (1.0, MASS),
    "g": (1e-3, MASS),
    "m": (1.0, LENGTH),
    "cm": (1e-2, LENGTH),
    "mm": (1e-3, LENGTH),
    "km": (1e3, LENGTH),
    "s": (1.0, TIME),
    "ms": (1e-3, TIME),
    "min": (60.0, TIME),
    "Hz": (1.0, TIME**-1),
    "N": (1.0, MASS * LENGTH / TIME**2),
    "J": (1.0, ENERGY),
    "W": (1.0, POWER),
    "rad": (1.0, ONE),
    "deg": (math.pi / 180.0, ONE),
}

_NUMBER = re.compile(r"^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*(.*)$")


def parse_unit(unit: str) -> tuple[float, Dim]:
    """Parse a unit string such as 'm/s^2', 'kg*m^2', 'N/m', 'rad/s'."""
    unit = (unit or "").strip()
    if unit in ("", "1", "-", "dimensionless"):
        return 1.0, ONE
    if not re.fullmatch(r"[A-Za-z0-9_*/^().\s-]+", unit):
        raise ValueError(f"bad unit string {unit!r}")
    names = set(re.findall(r"[A-Za-z]+", unit))
    unknown = names - set(_UNITS)
    if unknown:
        raise ValueError(f"unknown unit(s) {sorted(unknown)} in {unit!r}; known: {sorted(_UNITS)}")
    # Evaluate the unit expression twice: once for scale, once per base dimension.
    expr_txt = re.sub(r"\s*([*/^])\s*", r"\1", unit).replace("^", "**")
    expr_txt = re.sub(r"\s+", "*", expr_txt)  # 'kg m' means kg*m
    syms = {n: sp.Symbol("u_" + n, positive=True) for n in names}
    try:
        expr = sp.sympify(expr_txt, locals=syms)
    except (sp.SympifyError, SyntaxError, TypeError) as exc:
        raise ValueError(f"cannot parse unit {unit!r}") from exc
    scale = float(expr.subs({syms[n]: _UNITS[n][0] for n in names}))
    dim = dimension_of(expr, {syms[n]: _UNITS[n][1] for n in names})
    return scale, dim


def parse_quantity(value) -> tuple[float, Dim]:
    """'9.81 m/s^2' -> (9.81, L T^-2). Plain numbers are dimensionless."""
    if isinstance(value, (int, float)):
        return float(value), ONE
    if not isinstance(value, str):
        raise ValueError(f"expected a number or 'value unit' string, got {value!r}")
    m = _NUMBER.match(value)
    if not m:
        raise ValueError(f"cannot parse quantity {value!r}; expected e.g. '9.81 m/s^2'")
    number, unit = float(m.group(1)), m.group(2)
    scale, dim = parse_unit(unit)
    return number * scale, dim


_DIMLESS_FUNCS = (
    sp.sin, sp.cos, sp.tan, sp.exp, sp.log, sp.sinh, sp.cosh, sp.tanh,
    sp.asin, sp.acos, sp.atan, sp.cot, sp.sec, sp.csc,
)


def dimension_of(expr: sp.Expr, dims: dict[sp.Basic, Dim]) -> Dim:
    """Dimension of a SymPy expression, given the dimension of each symbol.

    `dims` maps Symbols (and undefined functions applied to t, i.e. q(t))
    to their Dim. Derivatives w.r.t. t divide by TIME.
    """
    if expr in dims:
        return dims[expr]
    if expr.is_Number or expr in (sp.pi, sp.E) or expr.is_NumberSymbol:
        return ONE
    if isinstance(expr, sp.Symbol):
        raise DimensionError(f"symbol {expr} has no declared dimension")
    if isinstance(expr, sp.Derivative):
        base = dimension_of(expr.expr, dims)
        for var, count in expr.variable_count:
            base = base / dimension_of(var, dims) ** count
        return base
    if isinstance(expr, sp.Add):
        terms = expr.args
        first = dimension_of(terms[0], dims)
        for term in terms[1:]:
            d = dimension_of(term, dims)
            if d != first:
                raise DimensionError(
                    f"cannot add {first} ({terms[0]}) and {d} ({term})"
                )
        return first
    if isinstance(expr, sp.Mul):
        out = ONE
        for a in expr.args:
            out = out * dimension_of(a, dims)
        return out
    if isinstance(expr, sp.Pow):
        base, exp = expr.args
        exp_dim = dimension_of(exp, dims)
        if not exp_dim.dimensionless:
            raise DimensionError(f"exponent {exp} has dimension {exp_dim}")
        bd = dimension_of(base, dims)
        if bd.dimensionless:
            return ONE
        if not exp.is_Rational:
            raise DimensionError(f"non-rational power of dimensional quantity: {expr}")
        return bd ** Fraction(int(exp.p), int(exp.q))
    if isinstance(expr, sp.Abs):
        return dimension_of(expr.args[0], dims)
    if isinstance(expr, sp.sign):
        dimension_of(expr.args[0], dims)
        return ONE
    if isinstance(expr, _DIMLESS_FUNCS):
        for a in expr.args:
            d = dimension_of(a, dims)
            if not d.dimensionless:
                raise DimensionError(f"argument of {expr.func.__name__} has dimension {d}: {a}")
        return ONE
    if isinstance(expr, sp.atan2):
        a, b = (dimension_of(x, dims) for x in expr.args)
        if a != b:
            raise DimensionError(f"atan2 arguments differ in dimension: {a} vs {b}")
        return ONE
    if isinstance(expr, (sp.Max, sp.Min)):
        ds = {dimension_of(a, dims) for a in expr.args}
        if len(ds) != 1:
            raise DimensionError(f"{expr.func.__name__} arguments differ in dimension")
        return ds.pop()
    raise DimensionError(f"don't know the dimension of {expr} ({type(expr).__name__})")
