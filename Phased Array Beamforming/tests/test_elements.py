import numpy as np
import pytest

import arraylab as al
from arraylab import elements as el


def test_isotropic():
    assert np.all(el.Isotropic()(np.linspace(0, 180, 5), 10) == 1)


def test_short_dipole_null_on_axis():
    d = el.ShortDipole("z")
    assert d(0.0) == pytest.approx(0.0, abs=1e-12)
    assert d(90.0, 37.0) == pytest.approx(1.0)
    assert d(30.0) == pytest.approx(0.5)
    dx = el.ShortDipole("x")
    assert dx(90.0, 0.0) == pytest.approx(0.0, abs=1e-7)
    assert dx(0.0) == pytest.approx(1.0)


def test_half_wave_dipole():
    d = el.HalfWaveDipole("z")
    assert d(90.0) == pytest.approx(1.0)
    assert d(0.0) == pytest.approx(0.0)
    th = 60.0
    c = np.cos(np.deg2rad(th))
    assert d(th) == pytest.approx(np.cos(np.pi / 2 * c) / np.sin(np.deg2rad(th)))
    # half-wave dipole is slightly more directive than a short dipole
    assert d(45.0) < el.ShortDipole("z")(45.0)
    custom = el.HalfWaveDipole([0, 0, 2])
    assert custom(30.0) == pytest.approx(d(30.0))


def test_cosine_n():
    c = el.CosineN(2)
    assert c(0) == 1
    assert c(60) == pytest.approx(0.25)
    assert c(120) == 0
    assert "CosineN" in repr(c)
    with pytest.raises(ValueError):
        el.CosineN(-1)


def test_tabulated_roundtrip(tmp_path):
    th = np.arange(0, 181, 5.0)
    ph = np.arange(0, 360, 10.0)
    ref = el.CosineN(1.5)
    vals = ref(th[:, None], ph[None, :])
    tp = el.TabulatedPattern(th, ph, vals)
    tq = np.array([2.5, 33.0, 47.0, 80.0])
    np.testing.assert_allclose(tp(tq, 15.0), ref(tq), atol=0.01)
    # negative theta mapping and phi wrap
    np.testing.assert_allclose(tp(-30.0, 0.0), tp(30.0, 180.0))
    assert tp(30.0, 355.0) == pytest.approx(tp(30.0, -5.0))
    # CSV in dB
    lines = ["theta,phi,gain_db"]
    for i, t in enumerate(th):
        for j, p in enumerate(ph):
            v = 20 * np.log10(max(vals[i, j], 1e-6))
            lines.append(f"{t},{p},{v}")
    f = tmp_path / "pat.csv"
    f.write_text("\n".join(lines))
    tc = el.TabulatedPattern.from_csv(f)
    np.testing.assert_allclose(tc(tq, 15.0), tp(tq, 15.0), atol=1e-4)
    with pytest.raises(ValueError):
        el.TabulatedPattern(th, ph, vals[:-1])


def test_tabulated_single_phi_and_bad_csv(tmp_path):
    tp = el.TabulatedPattern([0, 90, 180], [0], [[0.0], [-3.0], [-20.0]], db=True)
    assert tp(90.0) == pytest.approx(10 ** (-3 / 20))
    f = tmp_path / "gap.csv"
    f.write_text("0,0,0\n0,10,0\n10,0,0\n")
    with pytest.raises(ValueError):
        el.TabulatedPattern.from_csv(f)
    g = tmp_path / "junk.csv"
    g.write_text("0,0,0\nx,y,z\n")
    with pytest.raises(ValueError):
        el.TabulatedPattern.from_csv(g)


def test_pattern_multiplication():
    arr = al.ULA(8, 0.5, element=el.CosineN(1))
    th = np.linspace(-90, 90, 181)
    w = arr.steer(0)
    np.testing.assert_allclose(arr.pattern(w, th), arr.array_factor(w, th) * np.cos(np.deg2rad(th)),
                               atol=1e-12)
    np.testing.assert_allclose(arr.pattern(w, th, element=False), arr.array_factor(w, th))
    assert "Isotropic" in repr(el.Isotropic())
    with pytest.raises(NotImplementedError):
        el.ElementPattern()(0.0)
