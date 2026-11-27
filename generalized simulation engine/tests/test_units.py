import math

import pytest
import sympy as sp

from gse.units import ENERGY, LENGTH, MASS, ONE, TIME, DimensionError, dimension_of, parse_quantity, parse_unit


@pytest.mark.parametrize("text,value,dim", [
    ("9.81 m/s^2", 9.81, LENGTH / TIME**2),
    ("40 N/m", 40.0, MASS / TIME**2),
    ("2 kg", 2.0, MASS),
    ("50 cm", 0.5, LENGTH),
    ("30 deg", math.pi / 6, ONE),
    ("3 kg*m^2", 3.0, MASS * LENGTH**2),
    ("1 kg m^2/s^2", 1.0, ENERGY),
    ("0.4 kg/s", 0.4, MASS / TIME),
    ("6 rad/s", 6.0, TIME**-1),
    (1.5, 1.5, ONE),
    ("2", 2.0, ONE),
])
def test_parse_quantity(text, value, dim):
    v, d = parse_quantity(text)
    assert v == pytest.approx(value)
    assert d == dim


@pytest.mark.parametrize("bad", ["3 furlongs", "kg", "1 m;import os", "x m"])
def test_parse_quantity_rejects(bad):
    with pytest.raises(ValueError):
        parse_quantity(bad)


def test_parse_unit_scale():
    assert parse_unit("mm")[0] == pytest.approx(1e-3)


def test_dimension_of():
    m, L, g, th = sp.symbols("m L g theta")
    dims = {m: MASS, L: LENGTH, g: LENGTH / TIME**2, th: ONE}
    assert dimension_of(m * g * L * sp.cos(th), dims) == ENERGY
    with pytest.raises(DimensionError):
        dimension_of(m * g * L + m, dims)
    with pytest.raises(DimensionError):
        dimension_of(sp.sin(L), dims)
    assert dimension_of(sp.sqrt(g / L), dims) == TIME**-1
