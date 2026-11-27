"""Safe parsing of scene expressions into SymPy.

Coordinates become plain symbols q (with matching velocity symbols q_dot);
time dependence is handled by the chain rule in gse.derive, which keeps the
derivation explicit. Parameters are positive real symbols. Only an
allow-list of functions is available, and unknown names are errors.
"""
from __future__ import annotations

import re
import tokenize
from dataclasses import dataclass, field
from io import StringIO

import sympy as sp
from sympy.parsing.sympy_parser import (
    auto_number,
    convert_xor,
    factorial_notation,
    parse_expr,
    repeated_decimals,
)

from .schema import Scene
from .units import Dim, LENGTH, ONE, TIME, parse_quantity, parse_unit

ALLOWED_FUNCTIONS = {
    "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "cot": sp.cot,
    "sec": sp.sec, "csc": sp.csc,
    "asin": sp.asin, "acos": sp.acos, "atan": sp.atan, "atan2": sp.atan2,
    "sinh": sp.sinh, "cosh": sp.cosh, "tanh": sp.tanh,
    "exp": sp.exp, "log": sp.log, "sqrt": sp.sqrt, "Abs": sp.Abs, "abs": sp.Abs,
    "sign": sp.sign,
}
CONSTANTS = {"pi": sp.pi}

_TRANSFORMS = (repeated_decimals, auto_number, factorial_notation, convert_xor)
_GLOBALS = {"Integer": sp.Integer, "Float": sp.Float, "Rational": sp.Rational,
            "__builtins__": {}}


class ExpressionError(ValueError):
    """An expression could not be parsed or uses unknown names."""


@dataclass
class SymbolTable:
    t: sp.Symbol
    params: dict[str, sp.Symbol]
    coords: dict[str, sp.Symbol]
    velocities: dict[str, sp.Symbol]
    param_values: dict[str, float]
    param_dims: dict[str, Dim]
    coord_dims: dict[str, Dim]
    initial: dict[str, float]
    initial_velocity: dict[str, float]
    names: dict[str, sp.Basic] = field(default_factory=dict)

    @property
    def q(self) -> list[sp.Symbol]:
        return list(self.coords.values())

    @property
    def qd(self) -> list[sp.Symbol]:
        return list(self.velocities.values())

    @property
    def p(self) -> list[sp.Symbol]:
        return list(self.params.values())

    def dims(self) -> dict[sp.Basic, Dim]:
        out: dict[sp.Basic, Dim] = {self.t: TIME}
        for n, s in self.params.items():
            out[s] = self.param_dims[n]
        for n, s in self.coords.items():
            out[s] = self.coord_dims[n]
            out[self.velocities[n]] = self.coord_dims[n] / TIME
        return out


def build_symbols(scene: Scene) -> SymbolTable:
    t = sp.Symbol("t", real=True)
    params, values, pdims = {}, {}, {}
    for name, q in scene.parameters.items():
        try:
            val, dim = parse_quantity(q)
        except ValueError as exc:
            raise ExpressionError(f"parameter {name}: {exc}") from exc
        params[name] = sp.Symbol(name, positive=True)
        values[name] = val
        pdims[name] = dim
    coords, vels, cdims, init, initv = {}, {}, {}, {}, {}
    for name, c in scene.coordinates.items():
        try:
            _, dim = parse_unit(c.unit)
            x0, d0 = parse_quantity(c.initial)
            v0, _ = parse_quantity(c.velocity)
        except ValueError as exc:
            raise ExpressionError(f"coordinate {name}: {exc}") from exc
        if not d0.dimensionless and d0 != dim:
            raise ExpressionError(f"coordinate {name}: initial value has dimension {d0}, expected {dim}")
        coords[name] = sp.Symbol(name, positive=True) if c.positive else sp.Symbol(name, real=True)
        vels[name] = sp.Symbol(name + "_dot", real=True)
        cdims[name] = dim
        init[name] = x0
        initv[name] = v0
    table = SymbolTable(t, params, coords, vels, values, pdims, cdims, init, initv)
    table.names = {"t": t, **params, **coords}
    return table


def _identifiers(text: str) -> set[str]:
    try:
        toks = tokenize.generate_tokens(StringIO(text).readline)
        return {tok.string for tok in toks if tok.type == tokenize.NAME}
    except (tokenize.TokenError, IndentationError) as exc:
        raise ExpressionError(f"cannot tokenize {text!r}: {exc}") from exc


def parse(text, table: SymbolTable, *, allow: set[str] | None = None,
          context: str = "") -> sp.Expr:
    """Parse one expression string. `allow` restricts which declared names may appear."""
    where = f" in {context}" if context else ""
    if isinstance(text, (int, float)):
        return sp.nsimplify(text) if float(text).is_integer() else sp.Float(text)
    if not isinstance(text, str) or not text.strip():
        raise ExpressionError(f"empty or non-string expression{where}: {text!r}")
    if "__" in text or re.search(r"[;\[\]{}'\"`\\@]|\blambda\b|\.\s*[A-Za-z_]", text):
        raise ExpressionError(f"disallowed syntax{where}: {text!r}")
    local = {**ALLOWED_FUNCTIONS, **CONSTANTS}
    names = _identifiers(text)
    for n in names:
        if n in local:
            continue
        if n not in table.names:
            raise ExpressionError(f"unknown symbol {n!r}{where}: {text!r}")
        if allow is not None and n not in allow:
            raise ExpressionError(f"symbol {n!r} is not allowed{where}: {text!r}")
        local[n] = table.names[n]
    try:
        expr = parse_expr(text, local_dict=local, global_dict=dict(_GLOBALS),
                          transformations=_TRANSFORMS, evaluate=True)
    except Exception as exc:  # noqa: BLE001 - surface any parser failure as a scene error
        raise ExpressionError(f"cannot parse{where}: {text!r} ({exc})") from exc
    if not isinstance(expr, sp.Expr):
        raise ExpressionError(f"not a scalar expression{where}: {text!r}")
    return expr


def parse_vector(items, table: SymbolTable, **kw) -> sp.Matrix:
    return sp.Matrix([parse(x, table, **kw) for x in items])


__all__ = ["ExpressionError", "SymbolTable", "build_symbols", "parse", "parse_vector",
           "LENGTH", "ONE"]
