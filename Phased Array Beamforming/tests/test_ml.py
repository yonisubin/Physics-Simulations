"""Learned-DOA stretch goal. Dataset tests need only NumPy; model tests skip without torch."""

import numpy as np
import pytest

import arraylab as al
from arraylab.ml import DOAGrid, decode_peaks, features, random_doas, simulate_covariances, soft_targets
from arraylab.sim import covariance, snapshots


def test_random_doas_respect_grid_and_separation():
    g = DOAGrid()
    th = random_doas(200, 3, g, min_sep=5.0, rng=0)
    assert th.shape == (200, 3)
    assert np.all(np.diff(th, axis=1) >= 5.0)
    assert th.min() >= g.lo and th.max() <= g.hi
    assert random_doas(3, 1, g, rng=1).shape == (3, 1)


def test_batched_covariances_match_signal_model():
    arr = al.ULA(6, 0.5)
    R = simulate_covariances(arr, np.tile([10.0, -20.0], (400, 1)), 10, L=500, rng=0)
    assert R.shape == (400, 6, 6)
    A = arr.manifold([10.0, -20.0])
    expected = 10 * A @ A.conj().T + np.eye(6)
    np.testing.assert_allclose(R.mean(axis=0), expected, atol=0.3)
    C = np.eye(6) * 2
    Rc = simulate_covariances(arr, [[0.0, 30.0]], 40, coupling=C, rng=0)
    assert np.real(np.trace(Rc[0])) > 3 * np.real(np.trace(simulate_covariances(arr, [[0.0, 30.0]], 40, rng=0)[0]))


def test_features_and_targets():
    R = covariance(snapshots(al.ULA(8, 0.5), [5.0], L=100, rng=0))
    F = features(R)
    assert F.shape == (1, 2, 8, 8) and F.dtype == np.float32
    assert np.mean(np.diag(F[0, 0])) == pytest.approx(1.0, rel=1e-5)
    g = DOAGrid(-10, 10, 1.0)
    y = soft_targets([[-3.0, 4.0]], g)
    assert y.shape == (1, 21) and y.max() == pytest.approx(1.0)
    assert g.angles[np.argmax(y[0])] in (-3.0, 4.0)


def test_decode_peaks_subgrid():
    g = DOAGrid(-20, 20, 1.0)
    y = soft_targets([[-7.3, 11.6]], g, sigma_deg=1.5)
    est = decode_peaks(y, 2, g)
    np.testing.assert_allclose(est[0], [-7.3, 11.6], atol=0.15)
    assert np.isnan(decode_peaks(np.zeros((1, g.size)) + np.linspace(0, 1, g.size), 2, g)[0, 1])


def test_cnn_trains_and_predicts():
    torch = pytest.importorskip("torch")
    from arraylab.ml import model as M
    arr = al.ULA(6, 0.5)
    g = DOAGrid(-30, 30, 2.0)
    cfg = M.TrainConfig(k=1, steps=150, batch=64, lr=3e-3, log_every=50, seed=1)
    net = M.train(arr, cfg, g, verbose=False)
    assert cfg.history[-1][1] < cfg.history[0][1]
    R = simulate_covariances(arr, np.full((40, 1), 10.0), 20, rng=2)
    est = M.predict(net, R, 1, g)
    assert est.shape == (40, 1)
    assert np.nanmedian(np.abs(est - 10.0)) < 4.0
    assert isinstance(net, torch.nn.Module)
