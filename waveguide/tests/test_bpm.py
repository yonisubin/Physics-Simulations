"""Beam propagation (milestone 3): V6–V9, V11 and requirements B-1..B-7."""

import numpy as np
import pytest

from wglab import validation as V
from wglab.bpm import absorber_profile, estimate_n_ref, gaussian_beam, propagate
from wglab.grid import Grid1D
from wglab.modesolver import solve_modes_1d
from wglab.reference import S1, coupler

LAM = 1.55


@pytest.mark.parametrize("check", [V.v6_stationarity, V.v7_phase_rate, V.v8_power_conservation,
                                   V.v9_boundaries])
def test_validation(check):
    c = check()
    assert c.passed, c.row()


@pytest.mark.slow
def test_v11_dz_convergence():
    c = V.v11_dz_convergence()
    assert c.passed, c.row()


@pytest.fixture(scope="module")
def grid():
    return Grid1D.from_spacing(-25, 25, 0.1)


def test_sampling_and_memory(grid):
    A0 = gaussian_beam(grid.x)
    r = propagate(S1, grid, LAM, A0, 100.0, 1.0, sample_every=30, sample_x_every=2)
    assert list(r.z) == pytest.approx([0, 30, 60, 90, 100])
    assert r.fields.shape == (5, grid.n // 2 + 1)
    assert r.final.shape == (grid.n,)
    assert r.power.shape == (5,)
    assert r.core.shape == r.fields.shape and r.core.any()


def test_default_n_ref_is_launched_mode_neff(grid):
    m = solve_modes_1d(S1, grid, LAM)[0]
    assert estimate_n_ref(S1, grid, LAM, m.field) == pytest.approx(m.neff, abs=1e-9)
    # a beam far from the guide falls back to n_clad
    A0 = gaussian_beam(grid.x, 15.0, 1.0)
    assert estimate_n_ref(S1, grid, LAM, A0) == pytest.approx(1.45)


def test_coupler_n_ref_is_supermode_average():
    dc = coupler(3.0)
    g = Grid1D.from_spacing(-30, 30, 0.1)
    sm = solve_modes_1d(dc, g, LAM)
    launch = solve_modes_1d(dc.guide(0), g, LAM)[0]
    n_ref = estimate_n_ref(dc, g, LAM, launch.field)
    assert sm[1].neff < n_ref < sm[0].neff


def test_cn_and_ssf_agree_on_free_diffraction(grid):
    """Gaussian beam in a uniform medium: both match the analytic beam width."""
    from wglab.geometry import Uniform

    g = Grid1D.from_spacing(-100, 100, 0.1)
    w0, z = 5.0, 300.0
    A0 = gaussian_beam(g.x, 0.0, w0)
    k = 2 * np.pi / LAM * 1.45
    zr = k * w0 ** 2 / 2
    wz = w0 * np.sqrt(1 + (z / zr) ** 2)
    for method in ("cn", "ssf"):
        bc = "dirichlet" if method == "cn" else "absorber"
        r = propagate(Uniform(1.45), g, LAM, A0, z, 0.5, n_ref=1.45, method=method, boundary=bc)
        I = np.abs(r.final) ** 2
        w_meas = 2 * np.sqrt(np.sum(g.x ** 2 * I) / np.sum(I))
        assert w_meas == pytest.approx(wz, rel=1e-3)


def test_z_varying_profile_reevaluated():
    dc = coupler(3.0, length=200.0, s_bend={"length": 200.0, "offset": 8.0})
    g = Grid1D.from_spacing(-30, 30, 0.1)
    r = propagate(dc, g, LAM, gaussian_beam(g.x, -11.5, 2.0), dc.total_length, 1.0, sample_every=50)
    centers = [g.x[r.core[k] & (g.x[:: 1] < 0)].mean() for k in range(len(r.z))]
    assert centers[0] < centers[len(centers) // 2] - 5


def test_absorber_profile_shape():
    x = np.linspace(-10, 10, 201)
    a = absorber_profile(x, 2.0, 0.5)
    assert a[100] == 0 and a[0] == pytest.approx(0.5) and a[-1] == pytest.approx(0.5)
    assert np.all(a[(x > -8) & (x < 8)] == 0)


def test_bad_arguments(grid):
    A0 = gaussian_beam(grid.x)
    with pytest.raises(ValueError):
        propagate(S1, grid, LAM, A0, 10, 1, method="fdtd")
    with pytest.raises(ValueError):
        propagate(S1, grid, LAM, A0, 10, 1, method="ssf", boundary="tbc")
    with pytest.raises(NotImplementedError):
        propagate(S1, grid, LAM, A0, 10, 1, boundary="pml")
    with pytest.raises(ValueError):
        propagate(S1, grid, LAM, A0[:-1], 10, 1)


def test_performance_cn_and_ssf():
    import time

    g = Grid1D.from_extent(-30, 30, 2000)
    A0 = gaussian_beam(g.x)
    t = time.perf_counter()
    propagate(S1, g, LAM, A0, 5000.0, 0.5, n_ref=1.455, sample_every=100)
    assert time.perf_counter() - t < 5
    g = Grid1D.from_extent(-30, 30, 2048)
    A0 = gaussian_beam(g.x)
    t = time.perf_counter()
    propagate(S1, g, LAM, A0, 5000.0, 0.5, n_ref=1.455, method="ssf", sample_every=100)
    assert time.perf_counter() - t < 3
