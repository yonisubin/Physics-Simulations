"""Regression tests for issues found in the independent correctness review."""

import numpy as np
import pytest

import arraylab as al
from arraylab import beamform as bf
from arraylab import doa
from arraylab import montecarlo as mc


def test_root_music_never_picks_a_source_twice():
    arr = al.ULA(11, 0.5)
    th = [-55.014, -24.850, -2.306, 9.335]
    A = arr.manifold(th)
    est = doa.root_music(None, arr, 4, R=A @ A.conj().T + 1e-3 * np.eye(11))
    np.testing.assert_allclose(est, th, atol=1e-4)
    rng = np.random.default_rng(0)
    for _ in range(200):
        t = np.sort(rng.uniform(-60, 60, 3))
        if np.min(np.diff(t)) < 3:
            continue
        A = arr.manifold(t)
        np.testing.assert_allclose(doa.root_music(None, arr, 3, R=A @ A.conj().T + 1e-4 * np.eye(11)), t, atol=1e-3)


def test_ula_grating_lobes_use_u_projection():
    assert bf.grating_lobes(al.ULA(8, 0.8), 30, 90) == []
    assert bf.grating_lobes(al.ULA(8, 0.8), 30, 360) == bf.grating_lobes(al.ULA(8, 0.8), 30, 0)
    assert bf.grating_lobes(al.ULA(8, 0.9), 30, 180) == [(t, 0.0) for t, _ in bf.grating_lobes(al.ULA(8, 0.9), 30, 0)]


def test_ura_grating_lobe_search_scales_with_spacing():
    assert len(bf.grating_lobes(al.URA(4, 4, 3.0), 30, 0)) == 25
    # a single row is not periodic in y: lobes only along x
    assert all(abs(p) in (0.0, 180.0) for _, p in bf.grating_lobes(al.URA(8, 1, 1.0), 30, 0))


def test_auto_order_with_smoothing_counts_coherent_sources():
    arr = al.ULA(10, 0.5)
    X = al.sim.snapshots(arr, [-10, 15], snr_db=10, L=500, coherent=True, rng=0)
    np.testing.assert_allclose(doa.music(X, arr, None, smoothing="fb"), [-10, 15], atol=0.3)


def test_cut_metrics_edges():
    arr = al.ULA(16, 0.4)
    th = np.linspace(-90, 90, 3601)
    cm = bf.cut_metrics(th, arr.array_factor(arr.steer(85), th))
    assert cm.extra["hpbw_truncated"] and cm.extra["fnbw_truncated"]
    with pytest.raises(ValueError):
        bf.cut_metrics(th, np.zeros_like(th))
    # unbiased null refinement on a coarse grid
    a = al.ULA(16, 0.5)
    th = np.linspace(-90, 90, 1801)
    assert bf.cut_metrics(th, a.array_factor(a.steer(0), th)).fnbw == pytest.approx(
        2 * np.rad2deg(np.arcsin(1 / 8)), abs=0.005)


def test_monte_carlo_estimator_sets_do_not_interact():
    arr = al.ULA(8, 0.5)
    good = {"MUSIC": lambda X, a, k: doa.music(X, a, k)}
    both = {**good, "miss": lambda X, a, k: np.array([0.0])}
    e1 = mc.run_trials(arr, [-10, 12], 5, 50, good, trials=10, rng=3)["MUSIC"]
    e2 = mc.run_trials(arr, [-10, 12], 5, 50, both, trials=10, rng=3)["MUSIC"]
    np.testing.assert_array_equal(e1, e2)
    with pytest.raises(ValueError):
        mc.threshold_snr([10, 0], [1, 1], [1, 1])


def test_rmb_theory_only_where_valid():
    arr = al.ULA(8, 0.5)
    st = al.adaptive.sinr_vs_snapshots(arr, 0, [30], [16], trials=2, include_target=True)
    assert np.isnan(st.theory_loss_db[0])
