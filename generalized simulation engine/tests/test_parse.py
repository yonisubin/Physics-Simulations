import pytest
import sympy as sp

from gse.parse import ExpressionError, build_symbols, parse
from gse.schema import Scene


@pytest.fixture
def table(scene):
    return build_symbols(Scene.model_validate(scene("simple_pendulum")))


def test_parse_basic(table):
    e = parse("L*sin(theta)", table)
    assert e == table.params["L"] * sp.sin(table.coords["theta"])


def test_caret_is_power(table):
    assert parse("L^2", table) == table.params["L"] ** 2


@pytest.mark.parametrize("bad", ["foo*L", "__import__('os')", "L.__class__", "lambda: 1",
                                 "[1, 2]", "L; theta", "open('x')", ""])
def test_rejects(table, bad):
    with pytest.raises(ExpressionError):
        parse(bad, table)


def test_allow_list(table):
    with pytest.raises(ExpressionError, match="not allowed"):
        parse("theta", table, allow={"L"})


def test_initial_with_units(scene):
    tab = build_symbols(Scene.model_validate(scene("simple_pendulum")))
    assert tab.initial["theta"] == pytest.approx(0.5235987756)


def test_schema_rejects_unknown_spring_end(scene):
    s = scene("spring_pendulum")
    s["potentials"][1]["a"] = "nowhere"
    with pytest.raises(ValueError, match="spring end"):
        Scene.model_validate(s)


def test_schema_rejects_extra_fields(scene):
    s = scene("simple_pendulum")
    s["lagrangian"] = "T - V"
    with pytest.raises(ValueError):
        Scene.model_validate(s)


def test_schema_rejects_reserved_names(scene):
    s = scene("simple_pendulum")
    s["parameters"]["t"] = "1 s"
    with pytest.raises(ValueError):
        Scene.model_validate(s)
