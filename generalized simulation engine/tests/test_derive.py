"""Derived equations of motion against known textbook results."""
import numpy as np
import pytest
import sympy as sp

from gse import Scene, compile_model, derive, to_latex


def model_for(scene_dict):
    d = derive(Scene.model_validate(scene_dict))
    return d, compile_model(d)


def test_simple_pendulum_equation(scene):
    d, _ = model_for(scene("simple_pendulum"))
    m, L, g = (d.table.params[k] for k in ("m", "L", "g"))
    th = d.table.coords["theta"]
    thdd = d.qdd[0]
    lhs = d.equations[0].lhs - d.equations[0].rhs
    assert sp.simplify(lhs - (m * L**2 * thdd + m * g * L * sp.sin(th))) == 0


def test_double_pendulum_matches_textbook(scene):
    d, cm = model_for(scene("double_pendulum"))
    p = cm.param_vector({"m1": 1.3, "m2": 0.7, "L1": 1.1, "L2": 0.6})
    m1, m2, L1, L2, g = 1.3, 0.7, 1.1, 0.6, 9.81
    rng = np.random.default_rng(0)
    for _ in range(5):
        a1, a2, w1, w2 = rng.normal(0, 1.5, 4)
        acc = cm.accel(0.0, np.array([a1, a2, w1, w2]), p)
        # Standard closed form for the absolute-angle double pendulum
        den = 2 * m1 + m2 - m2 * np.cos(2 * a1 - 2 * a2)
        e1 = (-g * (2 * m1 + m2) * np.sin(a1) - m2 * g * np.sin(a1 - 2 * a2)
              - 2 * np.sin(a1 - a2) * m2 * (w2**2 * L2 + w1**2 * L1 * np.cos(a1 - a2))) / (L1 * den)
        e2 = (2 * np.sin(a1 - a2) * (w1**2 * L1 * (m1 + m2) + g * (m1 + m2) * np.cos(a1)
              + w2**2 * L2 * m2 * np.cos(a1 - a2))) / (L2 * den)
        assert acc == pytest.approx([e1, e2], rel=1e-10, abs=1e-10)


def test_pendulum_on_cart_matches_textbook(scene):
    d, cm = model_for(scene("pendulum_on_cart"))
    M, m, L, g = 2.0, 1.0, 0.8, 9.81
    p = cm.param_vector()
    for th, w in [(0.3, 0.5), (1.2, -2.0), (-2.5, 1.0)]:
        acc = cm.accel(0.0, np.array([0.1, th, 0.4, w]), p)
        s, c = np.sin(th), np.cos(th)
        thdd = -(M + m) * g * s / L - m * s * c * w**2
        thdd /= (M + m) - m * c**2
        xdd = (m * L * w**2 * s + m * g * s * c) / (M + m - m * c**2)
        assert acc == pytest.approx([xdd, thdd], rel=1e-10)


def test_cyclic_coordinate_detected(scene):
    d, _ = model_for(scene("cart_spring_pendulum"))
    assert set(d.cyclic) == {"x"}
    tex = to_latex(d)
    assert any(c["name"] == "p_{x}" for c in tex["conserved"])


def test_physical_pendulum_includes_rotation(scene):
    d, cm = model_for(scene("physical_pendulum"))
    # M = m l^2/4 + m l^2/12 = m l^2 / 3
    m, l = d.table.params["m"], d.table.params["l"]
    assert sp.simplify(d.M[0, 0] - m * l**2 / 3) == 0


def test_driven_flag(scene):
    d, _ = model_for(scene("oscillating_pivot"))
    assert d.driven
    d2, _ = model_for(scene("bead_on_rotating_hoop"))
    assert not d2.driven  # positions depend on t, but L does not


def test_numeric_solve_path_matches_symbolic(scene):
    d, cm = model_for(scene("cart_spring_pendulum"))
    y = np.array([0.1, 0.7, 0.4, 0.2, -0.3, 1.0])
    p = cm.param_vector()
    sym = cm.accel(0.0, y, p)
    cm._acc = None
    num = cm.accel(0.0, y, p)
    assert sym == pytest.approx(num, rel=1e-10)


def test_latex_output(scene):
    d, _ = model_for(scene("double_pendulum"))
    tex = to_latex(d)
    assert r"\ddot{\theta_{1}}" in tex["equations"][0]
    assert "cos" in tex["L"]
