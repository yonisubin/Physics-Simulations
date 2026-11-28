"""Conventional beamforming, tapers and the M1/M2 validation gates."""

import numpy as np
import pytest
import scipy.signal.windows as sw
from hypothesis import given, settings
from hypothesis import strategies as st

import arraylab as al
from arraylab import beamform as bf
from arraylab import elements as el
from arraylab import taper as tp
from arraylab.pattern import to_db, ula_af_closed_form, uv_pattern, uv_to_angles


# ----------------------------------------------------------------- M1 gates
@pytest.mark.parametrize("theta0", [0.0, 20.0, 45.0, 60.0])
def test_gate_ula_af_matches_closed_form(theta0):
    """Spec: N=16, d=lambda/2, error < 0.01 dB over main lobe + first 5 sidelobes."""
    n, d = 16, 0.5
    arr = al.ULA(n, d)
    th = np.linspace(-90, 90, 36001)
    w = bf.delay_and_sum(arr, theta0)
    sim = to_db(arr.pattern(w, th), normalize=False)
    ref = to_db(ula_af_closed_form(n, d, th, theta0), normalize=False)
    u = np.sin(np.deg2rad(th)) - np.sin(np.deg2rad(theta0))
    region = np.abs(u) <= 6 / (n * d)  # out to the 6th null = main lobe + 5 sidelobes
    # mask +-0.05 deg around the nulls, where dB error is ill-defined
    nulls_u = np.array([m / (n * d) for m in range(-6, 7) if m != 0])
    null_th = np.rad2deg(np.arcsin(np.clip(nulls_u + np.sin(np.deg2rad(theta0)), -1, 1)))
    near_null = np.min(np.abs(th[:, None] - null_th[None, :]), axis=1) < 0.05
    mask = region & ~near_null
    assert mask.sum() > 1000
    assert np.max(np.abs(sim[mask] - ref[mask])) < 0.01


def test_gate_hpbw_fnbw_broadside():
    """Spec: HPBW within 1% of 0.886 lambda/(N d); FNBW within 1% of 2 lambda/(N d)."""
    n, d = 16, 0.5
    arr = al.ULA(n, d)
    m = bf.pattern_metrics(arr, bf.delay_and_sum(arr, 0.0), n_points=36001)
    assert m["hpbw_deg"] == pytest.approx(np.rad2deg(0.886 / (n * d)), rel=0.01)
    assert m["fnbw_deg"] == pytest.approx(np.rad2deg(2 / (n * d)), rel=0.01)
    assert m["psll_db"] == pytest.approx(-13.15, abs=0.15)
    assert m["directivity"] == pytest.approx(n)
    assert not m["grating_lobe_warning"]


def test_scan_broadening_follows_one_over_cos():
    arr = al.ULA(32, 0.5)
    th = np.linspace(-90, 90, 36001)
    h0 = bf.cut_metrics(th, arr.pattern(arr.steer(0), th)).hpbw
    for t0 in (30.0, 45.0, 60.0):
        h = bf.cut_metrics(th, arr.pattern(arr.steer(t0), th)).hpbw
        assert h / h0 == pytest.approx(1 / np.cos(np.deg2rad(t0)), rel=0.03)


def test_gate_grating_lobe_onset():
    """Spec: grating lobe appears at the predicted scan angle d = lambda/(1+sin theta0), +-0.5 deg."""
    n, d = 32, 0.7
    arr = al.ULA(n, d)
    pred = bf.max_scan_without_grating(d)
    assert pred == pytest.approx(np.rad2deg(np.arcsin(1 / d - 1)))
    th = np.linspace(-90, 90, 18001)
    onset = None
    for t0 in np.arange(pred - 5, pred + 5, 0.05):
        f2 = np.abs(arr.array_factor(bf.delay_and_sum(arr, t0), th)) ** 2
        u = np.sin(np.deg2rad(th)) - np.sin(np.deg2rad(t0))
        outside = np.abs(u) > 2 / (n * d)
        if 10 * np.log10(f2[outside].max()) > -0.1:
            onset = t0
            break
    assert onset is not None
    assert abs(onset - pred) < 0.5
    # analytic helpers agree
    assert bf.grating_lobe_angles(d, pred - 1) == []
    gl = bf.grating_lobe_angles(d, pred + 2)
    assert len(gl) == 1 and gl[0] < -70
    m = bf.pattern_metrics(arr, bf.delay_and_sum(arr, pred + 5), pred + 5)
    assert m["grating_lobe_warning"]


def test_grating_lobe_helpers_edge_cases():
    assert bf.max_scan_without_grating(0.5) == 90.0
    assert bf.max_scan_without_grating(0.4) == 90.0
    assert bf.max_scan_without_grating(1.2) == 0.0
    assert bf.grating_lobe_angles(0.0) == []
    assert len(bf.grating_lobe_angles(2.0, 0.0)) == 4
    ura = al.URA(8, 8, 0.8)
    assert bf.grating_lobes(ura, 0, 0) == []
    assert len(bf.grating_lobes(ura, 40, 0)) >= 1
    assert bf.grating_lobes(al.UCA(8, 1.0), 0) == []
    assert bf.grating_lobes(al.ULA(8, 0.9), 30, 0)


@settings(max_examples=40, deadline=None)
@given(n=st.integers(2, 40), d=st.floats(0.2, 1.0), t0=st.floats(-75, 75),
       name=st.sampled_from(["uniform", "hamming", "hann", "taylor", "chebyshev"]))
def test_unit_gain_in_look_direction(n, d, t0, name):
    arr = al.ULA(n, d)
    w = bf.delay_and_sum(arr, t0, taper=tp.get(name, n))
    assert abs(arr.array_factor(w, t0)) == pytest.approx(1.0, rel=1e-9)
    assert abs(arr.array_factor(w, t0)) >= np.abs(arr.array_factor(w, np.linspace(-90, 90, 721))).max() - 1e-9


@settings(max_examples=40, deadline=None)
@given(n=st.integers(2, 40), d=st.floats(0.2, 1.5),
       name=st.sampled_from(["uniform", "hamming", "hann", "taylor", "chebyshev"]))
def test_pattern_symmetry_real_symmetric_weights(n, d, name):
    arr = al.ULA(n, d)
    w = tp.get(name, n)
    th = np.linspace(0, 90, 91)
    np.testing.assert_allclose(np.abs(arr.array_factor(w, th)), np.abs(arr.array_factor(w, -th)),
                               atol=1e-9)
    # centered array + real symmetric weights => real array factor
    assert np.max(np.abs(arr.array_factor(w, th).imag)) < 1e-9


# ------------------------------------------------------------------ M2 gates
def _sidelobe_peaks_db(arr, w, n_points=72001):
    th = np.linspace(-90, 90, n_points)
    p = to_db(arr.pattern(w, th))
    i0 = int(np.argmax(p))
    pk = [i for i in range(1, p.size - 1) if p[i] > p[i - 1] and p[i] >= p[i + 1] and i != i0]
    return p[pk]


def test_gate_chebyshev_equiripple():
    """Spec: N=10, -30 dB Dolph–Chebyshev; every sidelobe within +-0.1 dB of -30 dB."""
    n = 10
    arr = al.ULA(n, 0.5)
    w = tp.chebyshev(n, -30)
    np.testing.assert_allclose(w, sw.chebwin(n, 30), atol=1e-12)
    # published Dolph–Chebyshev weights (N=10, 30 dB), normalized to the centre element
    published = [0.2575, 0.4300, 0.6692, 0.8780, 1.0000]
    np.testing.assert_allclose(w[:5], published, atol=5e-4)
    lobes = _sidelobe_peaks_db(arr, w)
    assert lobes.size == 8
    assert np.all(np.abs(lobes + 30) < 0.1)


@pytest.mark.parametrize("n", [8, 11, 16, 33])
def test_chebyshev_general(n):
    w = tp.chebyshev(n, -40)
    np.testing.assert_allclose(w, sw.chebwin(n, 40), atol=1e-9)
    lobes = _sidelobe_peaks_db(al.ULA(n, 0.5), w, 36001)
    assert np.all(lobes < -39.9)
    assert tp.chebyshev(1, -30).tolist() == [1.0]


def test_gate_taylor_weights():
    """Spec: Taylor nbar=5, -35 dB; weight error < 1e-6 against scipy."""
    for n in (16, 17, 32, 64):
        np.testing.assert_allclose(tp.taylor(n, 5, -35), sw.taylor(n, 5, 35), atol=1e-6, rtol=0)
    lobes = _sidelobe_peaks_db(al.ULA(32, 0.5), tp.taylor(32, 5, -35))
    assert lobes.max() == pytest.approx(-35, abs=0.6)


def test_taper_tradeoffs_and_misc():
    n = 32
    arr = al.ULA(n, 0.5)
    res = {}
    for name in ("uniform", "hamming", "hann", "taylor", "chebyshev"):
        res[name] = bf.pattern_metrics(arr, bf.delay_and_sum(arr, 0, taper=tp.get(name, n)))
    assert res["uniform"]["taper_efficiency"] == pytest.approx(1.0)
    for name in ("hamming", "hann", "taylor", "chebyshev"):
        assert res[name]["psll_db"] < res["uniform"]["psll_db"] - 10
        assert res[name]["hpbw_deg"] > res["uniform"]["hpbw_deg"]
        assert res[name]["taper_efficiency"] < 1
        assert res[name]["directivity"] < res["uniform"]["directivity"]
    assert res["hamming"]["psll_db"] < -40
    assert tp.hann(5).min() > 0
    assert tp.hamming(1).tolist() == [1.0]
    with pytest.raises(ValueError):
        tp.get("kaiser", 4)
    with pytest.raises(ValueError):
        tp.uniform(0)
    with pytest.raises(ValueError):
        tp.taylor(8, 0)
    s = tp.separable(tp.hamming(4), tp.uniform(3))
    assert s.shape == (12,)
    np.testing.assert_allclose(s[:4], tp.hamming(4))


def test_null_steering_depth():
    arr = al.ULA(16, 0.5)
    w0 = bf.delay_and_sum(arr, 10, taper=tp.taylor(16, 5, -30))
    jam = [-35.0, 42.0]
    w = bf.null_steer(arr, w0, jam, theta0=10)
    assert abs(arr.array_factor(w, 10)) == pytest.approx(1.0)
    depth = to_db(arr.array_factor(w, np.array(jam)), normalize=False)
    assert np.all(depth < -100)
    # the projection changes the weights as little as possible
    assert np.linalg.norm(bf.null_steer(arr, w0, jam) - w0) < np.linalg.norm(w0)
    with pytest.raises(ValueError):
        bf.null_steer(arr, w0, [10.0], theta0=10)
    P = bf.projection_complement(arr.steer(5))
    np.testing.assert_allclose(P @ P, P, atol=1e-12)


def test_directivity_analytic_vs_numeric():
    for arr, t0 in [(al.ULA(8, 0.5), 0), (al.ULA(8, 0.7), 30), (al.URA(4, 4, 0.5), 20),
                    (al.UCA(10, 0.8), 0)]:
        w = arr.steer(t0)
        a = bf.directivity(arr, w, t0)
        n_ = bf.directivity_numeric(arr, w, t0, n_theta=721, n_phi=1440)
        assert 10 * np.log10(n_ / a) == pytest.approx(0, abs=0.02)
    assert bf.directivity(al.ULA(12, 0.5), al.ULA(12, 0.5).steer(0)) == pytest.approx(12)


@pytest.mark.parametrize("element, expected", [(el.ShortDipole("z"), 1.5),
                                               (el.HalfWaveDipole("z"), 1.6409),
                                               (el.CosineN(1), 6.0)])
def test_single_element_directivity(element, expected):
    arr = al.Array([[0, 0, 0]], element=element)
    t0 = 90.0 if not isinstance(element, el.CosineN) else 0.0
    d = bf.directivity_numeric(arr, np.ones(1), t0, n_theta=1441, n_phi=8)
    assert d == pytest.approx(expected, rel=2e-3)


def test_metrics_with_element_and_errors():
    arr = al.ULA(8, 0.5, element=el.CosineN(1))
    m = bf.pattern_metrics(arr, bf.delay_and_sum(arr, 0))
    assert m["directivity"] > 8
    with pytest.raises(ValueError):
        bf.delay_and_sum(arr, taper=np.ones(3))
    with pytest.raises(ValueError):
        arr.array_factor(np.ones(3), 0.0)
    assert bf.array_gain(arr, arr.steer(0)) == pytest.approx(8)
    cm = bf.cut_metrics([0, 1, 2], [1, 1, 1])
    assert cm.as_dict()["hpbw"] == 2


def test_uv_pattern_fft_matches_direct():
    ura = al.URA(8, 8, 0.5)
    w = tp.separable(tp.taylor(8, 4, -30), tp.taylor(8, 4, -30)) * ura.steer(25, 40)
    u, v, af = uv_pattern(ura, w, n_fft=128)
    U, V = np.meshgrid(u, v)
    vis = ~np.isnan(af)
    th, ph = uv_to_angles(U[vis], V[vis])
    direct = ura.array_factor(w, th, ph)
    np.testing.assert_allclose(af[vis], direct, atol=1e-9)
    # look direction is the maximum
    k = np.nanargmax(np.abs(af))
    t, p = uv_to_angles(U.ravel()[k], V.ravel()[k])
    assert t == pytest.approx(25, abs=1.5) and p == pytest.approx(40, abs=3)
    _, _, full = uv_pattern(ura, w, 64, visible_only=False)
    assert not np.isnan(full).any()
