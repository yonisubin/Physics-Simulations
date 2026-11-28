"""Signal model and adaptive beamforming (M3 gate)."""

import numpy as np
import pytest

import arraylab as al
from arraylab import adaptive as ad
from arraylab import sim


def test_snapshots_power_and_shapes():
    arr = al.ULA(8, 0.5)
    d = sim.snapshots(arr, [10.0, -20.0], snr_db=[10, 0], L=20000, rng=0, full=True)
    assert d.X.shape == (8, 20000) and d.S.shape == (2, 20000) and d.A.shape == (8, 2)
    p = np.mean(np.abs(d.S) ** 2, axis=1)
    np.testing.assert_allclose(p, [10, 1], rtol=0.05)
    noise = d.X - d.A @ d.S
    assert np.mean(np.abs(noise) ** 2) == pytest.approx(1.0, rel=0.02)
    np.testing.assert_allclose(np.asarray(d), d.X)
    assert np.asarray(d, dtype=np.complex64).dtype == np.complex64
    np.testing.assert_allclose(d.R, sim.covariance(d.X))
    X = sim.snapshots(arr, 0.0, L=5, rng=np.random.default_rng(1))
    assert X.shape == (8, 5)


def test_coherent_and_correlated_sources():
    arr = al.ULA(6, 0.5)
    d = sim.snapshots(arr, [0, 20], L=500, coherent=True, rng=0, full=True)
    c = np.corrcoef(d.S)
    assert abs(c[0, 1]) == pytest.approx(1.0, abs=1e-9)
    d2 = sim.snapshots(arr, [0, 20, 40], L=500, coherent=[0, 0, 1], rng=0, full=True)
    c2 = np.abs(np.corrcoef(d2.S))
    assert c2[0, 1] == pytest.approx(1) and c2[0, 2] < 0.2
    rho = 0.9
    d3 = sim.snapshots(arr, [0, 20], L=20000, correlation=[[1, rho], [rho, 1]], rng=0, full=True)
    assert abs(np.corrcoef(d3.S)[0, 1]) == pytest.approx(rho, abs=0.02)


def test_distortions_enter_true_manifold():
    arr = al.ULA(4, 0.5)
    g = np.array([1, 1j, 0.5, 0])
    C = np.eye(4) + 0.1 * np.eye(4, k=1)
    d = sim.snapshots(arr, [15.0], L=3, gains=g, coupling=C, rng=0, full=True)
    np.testing.assert_allclose(d.A[:, 0], C @ (g * arr.steer(15)))
    err = np.zeros((4, 3)); err[0, 0] = 0.01
    d2 = sim.snapshots(arr, [15.0], L=3, positions_error=err, rng=0, full=True)
    assert not np.allclose(d2.A[:, 0], arr.steer(15))


def test_forward_backward_covariance_is_persymmetric():
    X = sim.snapshots(al.ULA(6, 0.5), [5, 30], L=50, rng=2)
    R = sim.covariance(X, forward_backward=True)
    J = np.eye(6)[::-1]
    np.testing.assert_allclose(J @ R.conj() @ J, R, atol=1e-12)


def test_mvdr_distortionless_and_nulls():
    arr = al.ULA(12, 0.5)
    R = ad.interference_covariance(arr, [-40.0, 25.0], jnr_db=40)
    a = arr.steer(5.0)
    w = ad.mvdr_weights(R, a)
    assert np.vdot(w, a) == pytest.approx(1.0)
    jam = np.abs(arr.array_factor(w, np.array([-40.0, 25.0])))
    assert np.all(20 * np.log10(jam) < -35)
    assert ad.sinr(w, a, 1.0, R) == pytest.approx(ad.optimum_sinr(a, 1.0, R))
    # loading -> tends towards delay-and-sum
    wl = ad.mvdr_weights(R, a, loading=1e9)
    np.testing.assert_allclose(wl, a / arr.n, atol=1e-6)
    assert ad.interference_covariance(arr, []).shape == (12, 12)


def test_lcmv_constraints():
    arr = al.ULA(10, 0.5)
    R = ad.interference_covariance(arr, [30.0], jnr_db=20)
    C = arr.manifold([0.0, -20.0, 30.0])
    f = [1, 0, 0]
    w = ad.lcmv_weights(R, C, f, loading=0.1)
    np.testing.assert_allclose(C.conj().T @ w, f, atol=1e-10)
    w1 = ad.lcmv_weights(R, arr.steer(0.0), 1.0)
    np.testing.assert_allclose(w1, ad.mvdr_weights(R, arr.steer(0.0)))


def test_gate_rmb_snapshot_loss():
    """Spec: 2N snapshots -> ~3 dB loss, within 0.5 dB averaged over 500 trials."""
    arr = al.ULA(16, 0.5)
    st = ad.sinr_vs_snapshots(arr, 0.0, [-30.0, 40.0], Ls=[2 * arr.n], trials=500, rng=1)
    assert st.mean_loss_db[0] == pytest.approx(-3.0, abs=0.5)
    assert st.mean_loss_db[0] == pytest.approx(st.theory_loss_db[0], abs=0.3)
    assert 10 * np.log10(ad.rmb_expected_loss(16, 32)) == pytest.approx(-2.63, abs=0.01)
    with pytest.raises(ValueError):
        ad.rmb_expected_loss(16, 8)


def test_signal_cancellation_and_loading_fix():
    arr = al.ULA(16, 0.5)
    kw = dict(target_theta=0.0, jammer_thetas=[-30.0, 40.0], Ls=[32], snr_db=10, trials=100)
    clean = ad.sinr_vs_snapshots(arr, **kw, rng=3)
    dirty = ad.sinr_vs_snapshots(arr, **kw, include_target=True, rng=3)
    fixed = ad.sinr_vs_snapshots(arr, **kw, include_target=True, loading=10.0, rng=3)
    assert dirty.mean_loss_db[0] < clean.mean_loss_db[0] - 10
    assert fixed.mean_loss_db[0] > dirty.mean_loss_db[0] + 5
    assert np.isnan(ad.sinr_vs_snapshots(arr, **{**kw, "Ls": [20], "trials": 2}).theory_loss_db).sum() == 0
