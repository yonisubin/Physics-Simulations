"""DOA estimation, model order, smoothing, CRB and Monte Carlo (M4 gates)."""

import numpy as np
import pytest

import arraylab as al
from arraylab import doa
from arraylab import montecarlo as mc
from arraylab.sim import covariance, snapshots

ARR = al.ULA(10, 0.5)
TRUE = np.array([-10.0, 12.0])


@pytest.fixture(scope="module")
def data():
    return snapshots(ARR, TRUE, snr_db=10, L=200, rng=0)


@pytest.mark.parametrize("fn", [doa.bartlett, doa.capon, doa.music, doa.root_music, doa.esprit])
def test_estimators_find_two_sources(fn, data):
    est = fn(data, ARR, 2)
    assert est.shape == (2,)
    assert np.all(np.abs(est - TRUE) < 1.0)


def test_spec_api_sketch():
    arr = al.ULA(n=16, d=0.5, freq=2.4e9)
    w = al.taper.chebyshev(arr.n, sll_db=-30) * arr.steer(theta0=20)
    pat = arr.pattern(w, theta=np.linspace(-90, 90, 3601))
    assert np.argmax(np.abs(pat)) == pytest.approx(np.searchsorted(np.linspace(-90, 90, 3601), 20), abs=2)
    x = al.sim.snapshots(arr, doas=[-10, 12], snr_db=5, L=200)
    doas = al.doa.music(x, arr, k=2)
    np.testing.assert_allclose(doas, [-10, 12], atol=0.5)


def test_music_order_estimation_and_spectra(data):
    est, spec = doa.music(data, ARR, return_spectrum=True)  # k from MDL
    assert est.size == 2 and spec.shape == (1801,)
    R = covariance(data)
    b = doa.bartlett_spectrum(R, ARR, [0.0, -10.0])
    assert b[1] > b[0]
    c = doa.capon_spectrum(R, ARR, np.array([-10.0, 0.0]), loading=0.1)
    assert c[0] > c[1]
    e, s = doa.capon(None, ARR, 2, R=R, return_spectrum=True)
    assert s.shape == (1801,)
    e, s = doa.bartlett(data, ARR, 2, refine=False, return_spectrum=True)
    assert np.all(np.isin(e, np.linspace(-90, 90, 1801)))
    with pytest.raises(ValueError):
        doa.music(None, ARR, None, R=R)
    with pytest.raises(ValueError):
        doa.music(None, ARR, 2)
    with pytest.raises(ValueError):
        doa.music(data, ARR, 10)
    with pytest.raises(ValueError):
        doa.music(data, ARR, 2, smoothing="sideways")


def test_root_music_agrees_with_music_within_grid():
    """Spec: Root-MUSIC vs MUSIC agree within grid resolution on the same data."""
    grid = np.linspace(-90, 90, 1801)
    step = grid[1] - grid[0]
    for seed in range(20):
        X = snapshots(ARR, TRUE, snr_db=5, L=200, rng=seed)
        m = doa.music(X, ARR, 2, theta=grid, refine=False)
        r = doa.root_music(X, ARR, 2)
        assert np.all(np.abs(m - r) <= step / 2 + 1e-9)
        # with refinement they agree far more tightly
        assert np.all(np.abs(doa.music(X, ARR, 2, theta=grid) - r) < 1e-3)


def test_resolution_beyond_rayleigh_limit():
    """MUSIC resolves sources well inside the Bartlett beamwidth (~10 deg at N=10)."""
    t = np.array([-2.0, 2.0])
    X = snapshots(ARR, t, snr_db=20, L=500, rng=7)
    assert np.all(np.abs(doa.music(X, ARR, 2) - t) < 0.5)
    b, spec = doa.bartlett(X, ARR, 2, return_spectrum=True)
    peaks = np.flatnonzero((spec[1:-1] > spec[:-2]) & (spec[1:-1] > spec[2:]))
    assert np.sum(spec[peaks + 1] > 0.5 * spec.max()) == 1  # one merged blob


def test_esprit_variants():
    X = snapshots(ARR, TRUE, snr_db=20, L=200, rng=3)
    for kw in ({"shift": 1}, {"shift": 2}, {"method": "ls"}, {"forward_backward": True}):
        np.testing.assert_allclose(doa.esprit(X, ARR, 2, **kw), TRUE, atol=0.3)
    with pytest.raises(TypeError):
        doa.esprit(X, al.UCA(10, 1.0), 2)
    with pytest.raises(TypeError):
        doa.root_music(X, al.UCA(10, 1.0), 2)


def test_2d_estimators_on_ura():
    ura = al.URA(5, 5, 0.5)
    th, ph = np.array([20.0, 40.0]), np.array([30.0, -60.0])
    X = snapshots(ura, th, phis=ph, snr_db=15, L=300, rng=0)
    e = doa.esprit_2d(X, ura, 2)
    np.testing.assert_allclose(e, np.column_stack([th, ph]), atol=0.5)
    m = doa.music_2d(X, ura, 2, theta=np.linspace(0, 90, 91), phi=np.linspace(-180, 180, 361))
    got = sorted(map(tuple, np.round(m)))
    assert got == [(20.0, 30.0), (40.0, -60.0)]
    _, spec = doa.music_2d(X, ura, 2, theta=np.linspace(0, 90, 31), phi=np.linspace(-180, 180, 61),
                           return_spectrum=True)
    assert spec.shape == (31, 61)
    with pytest.raises(TypeError):
        doa.esprit_2d(X, ARR, 2)


def test_gate_mdl_source_count():
    """Spec: MDL >= 95% correct at 10 dB, L = 200."""
    hits = sum(doa.mdl(covariance(snapshots(ARR, TRUE, snr_db=10, L=200, rng=100 + t)), 200) == 2
               for t in range(200))
    assert hits / 200 >= 0.95
    aic_hits = sum(doa.aic(covariance(snapshots(ARR, TRUE, snr_db=10, L=200, rng=t)), 200) >= 2
                   for t in range(50))
    assert aic_hits >= 48
    aic, m = doa.criteria(np.eye(4), 100)
    assert aic.shape == m.shape == (4,)


def test_gate_coherent_sources_need_smoothing():
    X = snapshots(ARR, TRUE, snr_db=10, L=200, coherent=True, rng=5)
    plain = doa.music(X, ARR, 2)
    assert np.max(np.abs(plain - TRUE)) > 1.0  # subspace collapse -> biased / wrong
    for mode in ("forward", "fb"):
        np.testing.assert_allclose(doa.music(X, ARR, 2, smoothing=mode), TRUE, atol=0.5)
        np.testing.assert_allclose(doa.root_music(X, ARR, 2, smoothing=mode), TRUE, atol=0.5)
    np.testing.assert_allclose(doa.esprit(X, ARR, 2, smoothing="fb"), TRUE, atol=0.5)
    np.testing.assert_allclose(doa.music(X, ARR, 2, smoothing="fb", subarray=6), TRUE, atol=0.5)


def test_smoothing_helpers():
    R = covariance(snapshots(ARR, TRUE, L=50, rng=1))
    Rs = doa.spatial_smoothing(R, 7, forward_backward=True)
    assert Rs.shape == (7, 7)
    np.testing.assert_allclose(Rs, Rs.conj().T, atol=1e-12)
    with pytest.raises(ValueError):
        doa.spatial_smoothing(R, 11)
    assert doa.default_subarray(10, 2) == 9
    assert doa.default_subarray(10, 4, forward_backward=True) == 9
    with pytest.raises(ValueError):
        doa.default_subarray(3, 3)
    with pytest.raises(TypeError):
        doa.music(np.zeros((8, 4)), al.UCA(8, 1.0), 2, smoothing="forward")


def test_crb_properties():
    c = doa.crb_det(ARR, TRUE, 10, 200)
    s = doa.crb_sto(ARR, TRUE, 10, 200)
    assert np.all(np.diag(s) >= np.diag(c) - 1e-15)
    # bound scales as 1/L and 1/SNR at high SNR
    assert doa.crb_det(ARR, TRUE, 10, 400)[0, 0] == pytest.approx(c[0, 0] / 2)
    assert doa.crb_det(ARR, TRUE, 20, 200)[0, 0] == pytest.approx(c[0, 0] / 10)
    # single source, ULA closed form: var = 6 / (L SNR k^2 d^2 cos^2 N(N^2-1))
    n, L, snr = 10, 100, 10 ** 1.0
    th = 20.0
    closed = 6 / (L * snr * (np.pi * np.cos(np.deg2rad(th))) ** 2 * n * (n**2 - 1))
    assert doa.crb_det(ARR, [th], 10, L)[0, 0] == pytest.approx(closed, rel=1e-9)
    # explicit P matches default
    np.testing.assert_allclose(doa.crb_det(ARR, TRUE, 10, 200, P=[10, 10]), c)
    np.testing.assert_allclose(doa.crb_det(ARR, TRUE, 10, 200, P=10 * np.eye(2)), c)
    np.testing.assert_allclose(doa.crb_sto(ARR, TRUE, 10, 200, P=10.0), s)
    np.testing.assert_allclose(doa.crb_rmse_deg(c), np.rad2deg(np.sqrt(np.diag(c))))
    # derivative check by finite differences
    h = 1e-6
    D = doa.steering_derivative(ARR, [12.0])[:, 0]
    fd = (ARR.steer(12 + h) - ARR.steer(12 - h)) / (2 * np.deg2rad(h))
    np.testing.assert_allclose(D, fd, rtol=1e-6)


def test_gate_rmse_tracks_crb():
    """Spec: MUSIC and ESPRIT RMSE within 1 dB of the deterministic CRB above threshold SNR."""
    snrs = [-5, 0, 10, 20]
    est = mc.default_estimators(ARR, include=["MUSIC", "Root-MUSIC", "ESPRIT"])
    r = mc.sweep(ARR, "snr_db", snrs, doas=TRUE, L=200, estimators=est, trials=300, rng=11)
    for name in est:
        excess = mc.rmse_db_over_crb(r.rmse_mean(name), r.crb_mean())
        assert np.all(excess[-2:] < 1.0), (name, excess)
        thr = mc.threshold_snr(r.values, r.rmse_mean(name), r.crb_mean())
        assert thr <= 10
    assert "MUSIC" in r.as_dict()["rmse"]
    assert np.all(r.crb_mean("sto") >= r.crb_mean() - 1e-12)


def test_monte_carlo_other_sweeps_and_helpers():
    est = mc.default_estimators(ARR, include=["MUSIC"])
    r = mc.sweep(ARR, "L", [20, 200], snr_db=10, estimators=est, trials=20, rng=0)
    assert r.rmse["MUSIC"].shape == (2, 2)
    s = mc.sweep(ARR, "separation", [2.0, 20.0], snr_db=10, estimators=est, trials=20, rng=0)
    assert s.doas[0].tolist() == [-1.0, 1.0]
    with pytest.raises(ValueError):
        mc.sweep(ARR, "frequency", [1.0])
    assert set(mc.default_estimators(al.UCA(8, 1.0))) == {"Bartlett", "Capon", "MUSIC"}
    errs = mc.run_trials(ARR, TRUE, 10, 50, {"miss": lambda X, a, k: np.array([0.0])}, trials=5, rng=0)
    assert errs["miss"].shape == (5, 2)
    assert mc.resolution_probability(np.zeros((4, 2)), 4.0) == 1.0
    assert np.isnan(mc.threshold_snr([0, 10], [10, 10], [1, 1]))
    assert mc.threshold_snr([0, 10, 20], [1, 1, 1], [1, 1, 1]) == 0.0
