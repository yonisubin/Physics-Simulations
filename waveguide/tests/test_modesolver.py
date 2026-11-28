"""Mode solvers (milestones 2 and 7): V1–V5 and requirements M-1..M-6."""

import warnings

import numpy as np
import pytest
import scipy.sparse as sp

from wglab import validation as V
from wglab.geometry import Slab
from wglab.grid import Grid1D, Grid2D
from wglab.modesolver import (align_degenerate_pair, label_lp_modes, operator_1d, solve_modes_1d,
                              solve_modes_2d)
from wglab.reference import F2, S1, S2

LAM = 1.55


@pytest.mark.parametrize("check", [V.v1_slab_neff, V.v2_slab_field, V.v3_convergence_order,
                                   V.v4_fiber_neff, V.v5_lp11_degeneracy])
def test_validation(check):
    c = check()
    assert c.passed, c.row()


def test_operator_is_sparse_csr():
    g = Grid1D.from_extent(-10, 10, 201)
    A = operator_1d(S1.n(g), g, LAM)
    assert sp.isspmatrix_csr(A) and A.nnz == 3 * 201 - 2


def test_sorted_and_discard_count():
    g = Grid1D.from_spacing(-30, 30, 0.05)
    ms = solve_modes_1d(S2, g, LAM, num_modes=6)
    assert [m.label for m in ms] == ["TE0", "TE1", "TE2"]
    assert ms.discarded == 3
    ne = [m.neff for m in ms]
    assert ne == sorted(ne, reverse=True)
    assert all(1.45 < n < 1.46 for n in ne)


def test_normalisation_and_sign_convention_is_deterministic():
    g = Grid1D.from_spacing(-30, 30, 0.05)
    a = solve_modes_1d(S2, g, LAM, num_modes=4)
    b = solve_modes_1d(S2, g, LAM, num_modes=5)
    for ma, mb in zip(a, b):
        assert np.sum(np.abs(ma.field) ** 2) * g.dx == pytest.approx(1, abs=1e-12)
        np.testing.assert_allclose(ma.field, mb.field, atol=1e-8)
        big = np.abs(ma.field) >= 0.5 * np.abs(ma.field).max()
        assert ma.field[np.argmax(big)] > 0


def test_edge_warning_when_window_too_small():
    g = Grid1D.from_spacing(-4, 4, 0.05)
    with pytest.warns(RuntimeWarning, match="window"):
        solve_modes_1d(S1, g, LAM)


def test_no_warning_for_adequate_window():
    g = Grid1D.from_spacing(-25, 25, 0.05)
    with warnings.catch_warnings():
        warnings.simplefilter("error")
        solve_modes_1d(S1, g, LAM)


def test_accepts_sampled_index_and_complex_index():
    g = Grid1D.from_spacing(-25, 25, 0.1)
    n = S1.n(g)
    m_real = solve_modes_1d(n, g, LAM, n_clad=1.45)[0]
    m_lossy = solve_modes_1d(n + 1e-5j, g, LAM, n_clad=1.45)[0]
    assert np.real(m_lossy.neff) == pytest.approx(m_real.neff, abs=1e-8)
    assert np.imag(m_lossy.neff) == pytest.approx(1e-5, rel=0.05)


def test_fiber_modes_labelled_and_pair_aligned():
    g = Grid2D.from_extent(-20, 20, 160)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", RuntimeWarning)
        ms = label_lp_modes(solve_modes_2d(F2, g, LAM, num_modes=4))
    assert [m.label for m in ms[:3]] == ["LP01", "LP11a", "LP11b"]
    a, b = align_degenerate_pair(ms[1], ms[2])
    # a is even in y, b is odd in y
    assert np.allclose(a, a[::-1, :], atol=1e-3 * np.abs(a).max())
    assert np.allclose(b, -b[::-1, :], atol=1e-3 * np.abs(b).max())


def test_performance_1d():
    import time
    g = Grid1D.from_extent(-30, 30, 2000)
    t = time.perf_counter()
    solve_modes_1d(S2, g, LAM, num_modes=4)
    assert time.perf_counter() - t < 0.5
