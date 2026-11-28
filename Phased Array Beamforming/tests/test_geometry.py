import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

import arraylab as al
from arraylab.geometry import direction


def test_direction_unit_and_shape():
    u = direction(np.linspace(0, 180, 7)[:, None], np.linspace(0, 360, 5)[None, :])
    assert u.shape == (3, 7, 5)
    np.testing.assert_allclose(np.linalg.norm(u, axis=0), 1.0)
    np.testing.assert_allclose(direction(0, 0), [0, 0, 1], atol=1e-15)
    np.testing.assert_allclose(direction(90, 90), [0, 1, 0], atol=1e-15)


def test_ula_positions_and_spacing():
    arr = al.ULA(4, d=0.5)
    np.testing.assert_allclose(arr.positions_wl[:, 0], [-0.75, -0.25, 0.25, 0.75])
    assert arr.d_wl == pytest.approx(0.5)
    assert arr.n == 4
    assert arr.wavelength == pytest.approx(al.C0 / 2.4e9)
    m = al.ULA(4, d=0.0625, units="m")
    assert m.d == pytest.approx(0.0625)
    assert al.ULA(1).d == 0.0


def test_ura_uca_positions():
    ura = al.URA(3, 2, dx=0.5, dy=0.25)
    assert ura.n == 6
    pw = ura.positions_wl
    np.testing.assert_allclose(pw[:3, 0], [-0.5, 0, 0.5])  # x fastest
    np.testing.assert_allclose(pw[[0, 3], 1], [-0.125, 0.125])
    uca = al.UCA(8, radius=1.0)
    np.testing.assert_allclose(np.linalg.norm(uca.positions_wl, axis=1), 1.0)
    assert uca.aperture == pytest.approx(2 * uca.wavelength)


def test_steering_shapes_and_values():
    arr = al.ULA(5, 0.5)
    a = arr.steering(30.0)
    assert a.shape == (5,)
    phase_step = np.angle(a[1] / a[0])
    assert phase_step == pytest.approx(np.pi * np.sin(np.deg2rad(30)))
    grid = arr.steering(np.zeros((4, 6)), np.zeros((4, 6)))
    assert grid.shape == (5, 4, 6)
    A = arr.manifold([-10, 0, 10])
    assert A.shape == (5, 3)
    np.testing.assert_allclose(np.abs(A), 1.0)


def test_negative_theta_equals_phi_180():
    arr = al.URA(3, 3)
    np.testing.assert_allclose(arr.steering(-25, 0), arr.steering(25, 180), atol=1e-12)


def test_errors_and_misc(tmp_path):
    with pytest.raises(ValueError):
        al.Array(np.zeros((2, 4)))
    with pytest.raises(ValueError):
        al.Array([0, 1], units="feet")
    with pytest.raises(ValueError):
        al.ULA(0)
    with pytest.raises(ValueError):
        al.URA(0, 2)
    with pytest.raises(ValueError):
        al.UCA(0)
    with pytest.raises(ValueError):
        al.wavelength(-1)
    arr = al.Array([[0, 0], [0.1, 0]])
    assert arr.positions.shape == (2, 3)
    assert "Array(n=2" in repr(arr)
    c = arr.copy_with(freq=1e9)
    assert c.freq == 1e9 and c.n == 2


def test_from_csv(tmp_path):
    f = tmp_path / "pos.csv"
    f.write_text("x,y,z\n0,0,0\n0.0625,0,0\n0.125,0,0.01\n")
    arr = al.from_csv(f)
    assert arr.n == 3
    assert arr.positions[2, 2] == pytest.approx(0.01)
    g = tmp_path / "bad.csv"
    g.write_text("0,0\nfoo,bar\n")
    with pytest.raises(ValueError):
        al.from_csv(g)


@settings(max_examples=40, deadline=None)
@given(n=st.integers(2, 24), d=st.floats(0.1, 2.0), t0=st.floats(-80, 80),
       shift=st.floats(-3, 3))
def test_translation_invariance_of_power_pattern(n, d, t0, shift):
    """Moving the whole array only adds a common phase: |AF| unchanged."""
    a = al.ULA(n, d)
    b = a.copy_with(positions=a.positions + np.array([shift, 0.3 * shift, 0.0]) * a.wavelength)
    th = np.linspace(-90, 90, 181)
    wa = a.steer(t0)
    wb = b.steer(t0)
    np.testing.assert_allclose(np.abs(a.pattern(wa, th)), np.abs(b.pattern(wb, th)), atol=1e-9)
