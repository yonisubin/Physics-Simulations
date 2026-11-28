"""Closed-form benchmarks and geometry (milestone 1; requirements A-1, A-2, G-1..G-3)."""

import numpy as np
import pytest
from scipy import integrate

from wglab import analytic as an
from wglab.geometry import Composite, DirectionalCoupler, MMI, Slab, StepFiber, YBranch, rasterize_segments
from wglab.grid import Grid1D, Grid2D

LAM = 1.55


def test_v_number_s1_single_mode():
    V = an.v_number_slab(4, 1.46, 1.45, LAM)
    assert V == pytest.approx(1.383, abs=1e-3)
    assert V < np.pi / 2
    assert len(an.slab_te_neff(4, 1.46, 1.45, LAM)) == 1


def test_mode_count_follows_v_number():
    for d in np.linspace(1, 30, 40):
        V = an.v_number_slab(d, 1.46, 1.45, LAM)
        assert len(an.slab_te_neff(d, 1.46, 1.45, LAM)) == int(np.ceil(V / (np.pi / 2)))


def test_slab_neff_bounded_and_descending():
    ne = an.slab_te_neff(12, 1.46, 1.45, LAM)
    assert len(ne) == 3
    assert all(1.45 < n < 1.46 for n in ne)
    assert ne == sorted(ne, reverse=True)


@pytest.mark.parametrize("m,u", [(0, np.pi / 4), (1, 3 * np.pi / 4)])
def test_slab_exact_checkpoint(m, u):
    """A-2 (slab). When u tan u = u (even) or -u cot u = u (odd), w = u, so
    V = u√2 and b = 1/2 exactly — a closed-form point on the universal b–V curve
    (Kogelnik & Ramaswamy, Appl. Opt. 13, 1857 (1974))."""
    V = u * np.sqrt(2)
    assert an.slab_b(V)[m] == pytest.approx(0.5, abs=1e-13)


def test_slab_cutoffs():
    eps = 1e-6
    for m in range(1, 5):
        assert len(an.slab_b(m * np.pi / 2 - eps)) == m
        assert len(an.slab_b(m * np.pi / 2 + eps)) == m + 1


def test_slab_field_satisfies_equation_and_norm():
    x = np.linspace(-30, 30, 60001)
    for m, ne in enumerate(an.slab_te_neff(12, 1.46, 1.45, LAM)):
        psi = an.slab_te_field(m, 12, 1.46, 1.45, LAM, x)
        assert integrate.trapezoid(psi ** 2, x) == pytest.approx(1, abs=1e-6)
        # number of zeros = mode order
        s = np.sign(psi[np.abs(psi) > 1e-6])
        assert np.sum(s[1:] != s[:-1]) == m
        # first lobe positive (sign convention)
        big = np.abs(psi) >= 0.5 * np.abs(psi).max()
        assert psi[np.argmax(big)] > 0


def test_fiber_lp01_vs_published_approximation():
    """A-2 (fiber). Rudolph–Neumann b ≈ (1.1428 − 0.996/V)² is accurate to ~0.2 %
    for 1.5 < V < 2.5."""
    for V in np.linspace(1.6, 2.4, 9):
        b = an.fiber_lp_b(V, 0)[0]
        assert b == pytest.approx(an.b_rudolph_neumann(V), rel=3e-3)


def test_fiber_cutoffs_are_bessel_zeros():
    assert an.fiber_lp_cutoff(1, 1) == pytest.approx(2.404826, abs=1e-6)
    assert len(an.fiber_lp_u(2.40, 1)) == 0
    assert len(an.fiber_lp_u(2.41, 1)) == 1
    assert len(an.fiber_lp_u(3.83, 0)) == 1  # LP02 cutoff at j_{1,1} = 3.8317
    # LP0m modes leave cutoff logarithmically slowly (b ~ exp(-c/(V-Vc))), so test a bit above
    assert len(an.fiber_lp_u(3.95, 0)) == 2


def test_f1_single_mode_f2_has_lp11():
    nco = np.sqrt(1.444 ** 2 + 0.14 ** 2)
    assert an.v_number_fiber(4.1, nco, 1.444, LAM) == pytest.approx(2.33, abs=0.01)
    assert len(an.fiber_lp_neff(4.1, nco, 1.444, LAM, 0)) == 1
    assert len(an.fiber_lp_neff(4.1, nco, 1.444, LAM, 1)) == 0
    assert len(an.fiber_lp_neff(7.0, nco, 1.444, LAM, 1)) == 1


def test_coupling_length_and_mmi():
    assert an.coupling_length(1.0 + np.pi / 100, 1.0) == pytest.approx(100)
    We = an.mmi_effective_width(20, 1.46, 1.45, LAM)
    assert 20 < We < 25
    assert an.mmi_L_pi(We, 1.46, LAM) == pytest.approx(4 * 1.46 * We ** 2 / (3 * LAM))


# ---------------------------------------------------------------- geometry

def test_smoothing_conserves_integrated_index():
    """G-1: the cell average of n² integrates exactly, wherever the edges fall."""
    g = Grid1D.from_extent(-10, 10, 401)
    s = Slab(4.0123, 1.46, 1.45, center=0.317)
    n = s.n(g, smoothing=True)
    excess = np.sum(n ** 2 - 1.45 ** 2) * g.dx
    assert excess == pytest.approx(4.0123 * (1.46 ** 2 - 1.45 ** 2), rel=1e-12)
    n_raw = s.n(g, smoothing=False)
    assert set(np.round(n_raw, 12)) <= {1.45, 1.46}


def test_union_of_overlapping_segments():
    x = np.linspace(-5, 5, 1001)
    n = rasterize_segments([(-2, 1, 1.46), (-1, 2, 1.46)], 1.45, x, smoothing=False)
    assert np.all(n[(x > -2) & (x < 2)] == 1.46)
    assert np.all(n[np.abs(x) > 2.001] == 1.45)


def test_composite_and_params():
    a, b = Slab(4, 1.46, 1.45, -4), Slab(4, 1.46, 1.45, 4)
    c = a + b
    assert isinstance(c, Composite)
    assert len(c.segments()) == 2
    p = c.params()
    assert p["type"] == "Composite" and p["parts"][0]["width"] == 4
    with pytest.raises(ValueError):
        Composite([a, Slab(4, 1.46, 1.44)])


def test_device_geometries():
    dc = DirectionalCoupler(4, 3, 1000, 1.46, 1.45)
    (a1, b1, _), (a2, b2, _) = dc.segments()
    assert a2 - b1 == pytest.approx(3)
    dcs = DirectionalCoupler(4, 3, 500, 1.46, 1.45, s_bend={"length": 300, "offset": 6})
    assert dcs.total_length == 1100
    assert dcs.offset(0) == pytest.approx(6) and dcs.offset(400) == 0 and dcs.offset(1100) == pytest.approx(6)
    mmi = MMI(20, 250, 4, [0], [-5, 5], 1.46, 1.45)
    assert len(mmi.segments(10)) == 1 and len(mmi.segments(100)) == 1 and len(mmi.segments(400)) == 2
    y = YBranch(4, 1.0, 1000, 1.46, 1.45)
    assert y.final_separation == pytest.approx(2 * 1000 * np.tan(np.radians(1)))
    for prof in (dc, dcs, mmi, y):
        assert "type" in prof.params()


def test_fiber_index_smoothing_area():
    g = Grid2D.from_extent(-8, 8, 161)
    f = StepFiber.from_na(4.1, 1.444, 0.14)
    n = f.n(g)
    area = np.sum((n ** 2 - 1.444 ** 2) / (f.n_core ** 2 - 1.444 ** 2)) * g.dA
    assert area == pytest.approx(np.pi * 4.1 ** 2, rel=2e-3)
