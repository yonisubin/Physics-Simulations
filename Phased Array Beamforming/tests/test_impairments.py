"""Impairments and calibration (M5 gate)."""

import numpy as np
import pytest

import arraylab as al
from arraylab import doa
from arraylab import impairments as im
from arraylab.beamform import cut_metrics
from arraylab.pattern import to_db


def _quantized_pattern(bits, dither=False, n=256, per_lsb=8):
    """Scan so the phase advances one LSB every `per_lsb` elements (periodic sawtooth error)."""
    arr = al.ULA(n, 0.5)
    q = 2 * np.pi / 2**bits
    t0 = np.rad2deg(np.arcsin(q / per_lsb / np.pi))
    w = im.quantize_phase(al.taper.chebyshev(n, -90) * arr.steer(t0), bits, dither=dither, rng=0)
    u = np.linspace(-1, 1, 80001)
    th = np.rad2deg(np.arcsin(u))
    p = to_db(arr.array_factor(w, th), normalize=False) - to_db(arr.array_factor(w, t0), normalize=False)
    u0 = np.sin(np.deg2rad(t0))
    far = np.abs(u - u0) > 1 / per_lsb
    return u - u0, p, far


@pytest.mark.parametrize("bits", [3, 4, 5, 6])
def test_gate_quantization_lobe_level(bits):
    """Spec: peak quantization lobe ~ -6b dB, within 2 dB."""
    du, p, far = _quantized_pattern(bits)
    peak = p[far].max()
    assert peak == pytest.approx(-6.02 * bits, abs=2.0)
    # the lobe sits where the periodic error's first harmonic puts it: du = -lambda/(P d)
    assert du[far][np.argmax(p[far])] == pytest.approx(-0.25, abs=0.002)


def test_dither_removes_quantization_lobes():
    _, p, far = _quantized_pattern(3)
    _, pd, _ = _quantized_pattern(3, dither=True)
    assert pd[far].max() < p[far].max() - 6


def test_quantize_phase_properties():
    w = np.exp(1j * np.linspace(-3, 3, 50))
    for b in (1, 2, 5):
        wq = im.quantize_phase(w, b)
        q = 2 * np.pi / 2**b
        steps = np.angle(wq) / q
        np.testing.assert_allclose(steps, np.round(steps), atol=1e-9)
        assert np.max(np.abs(np.angle(wq / w))) <= q / 2 + 1e-12
        np.testing.assert_allclose(np.abs(wq), 1)
    with pytest.raises(ValueError):
        im.quantize_phase(w, 0)


def test_random_error_floor_matches_theory():
    arr = al.ULA(32, 0.5)
    w = al.taper.taylor(32, 5, -40) * arr.steer(0)
    u = np.linspace(-1, 1, 2001)
    th = np.rad2deg(np.arcsin(u))
    far = np.abs(u) > 0.2
    rng = np.random.default_rng(0)
    ideal = np.abs(arr.array_factor(w, th[far])) ** 2
    acc = []
    for _ in range(200):
        we = im.apply_errors(w, im.random_gain_phase(32, 0.5, 5.0, rng))
        f = np.abs(arr.array_factor(we, th[far])) ** 2
        acc.append(np.mean(f - ideal) / np.abs(arr.array_factor(we, 0.0)) ** 2)
    assert 10 * np.log10(np.mean(acc)) == pytest.approx(im.expected_error_floor_db(w, 0.5, 5.0), abs=0.5)
    # errors fill in nulls
    jam_w = al.beamform.null_steer(arr, w, [30.0], theta0=0)
    g = im.random_gain_phase(32, 0.5, 5.0, 1)
    assert abs(arr.array_factor(im.apply_errors(jam_w, g), 30.0)) > 1e3 * abs(arr.array_factor(jam_w, 30.0))


def test_failed_elements_degrade_pattern():
    n = 32
    arr = al.ULA(n, 0.5)
    t = al.taper.taylor(n, 5, -35)
    th = np.linspace(-90, 90, 7201)
    base = cut_metrics(th, arr.array_factor(t, th)).psll_db
    m = im.failed_mask(n, 0.1, rng=3)
    assert m.sum() == n - 3
    broken = cut_metrics(th, arr.array_factor(t * m, th)).psll_db
    assert broken > base + 3
    assert im.failed_mask(4, [0, 3]).tolist() == [0, 1, 1, 0]
    assert im.failed_mask(4, 2, rng=0).sum() == 2


def test_calibration_recovers_gains_and_fixes_doa():
    arr = al.ULA(10, 0.5)
    g = im.random_gain_phase(10, 1.0, 20.0, rng=4)
    Xc = al.sim.snapshots(arr, [30.0], snr_db=20, L=500, gains=g, rng=1)
    gh = im.calibrate(Xc, arr, 30.0)
    gt = g * np.exp(-1j * np.angle(g[0]))
    gt /= np.mean(np.abs(gt))
    assert np.max(np.abs(gh - gt)) < 0.03
    X = al.sim.snapshots(arr, [-10.0, 12.0], snr_db=10, L=500, gains=g, rng=2)
    err_raw = np.abs(doa.music(X, arr, 2) - [-10, 12]).max()
    err_cal = np.abs(doa.music(im.apply_calibration(X, gh), arr, 2) - [-10, 12]).max()
    assert err_cal < err_raw


def test_mutual_coupling_bias_and_recovery():
    arr = al.ULA(10, 0.5)
    C = im.coupling_matrix(10, [0.3 * np.exp(0.8j), 0.1])
    assert C.shape == (10, 10) and C[0, 1] == C[1, 0] and C[0, 3] == 0
    X = al.sim.snapshots(arr, [-10.0, 12.0], snr_db=20, L=1000, coupling=C, rng=3)
    biased = np.abs(doa.music(X, arr, 2) - [-10, 12]).max()
    fixed = np.abs(doa.music(im.decouple(X, C), arr, 2) - [-10, 12]).max()
    assert biased > 0.3 and fixed < 0.1
    np.testing.assert_allclose(im.coupling_matrix(3, 0.2), [[1, .2, 0], [.2, 1, .2], [0, .2, 1]])


def test_position_errors():
    arr = al.URA(4, 4, 0.5)
    e = im.position_errors(arr, 0.05, planar=True, rng=0)
    assert e.shape == (16, 3) and np.all(e[:, 2] == 0)
    assert np.std(e[:, :2]) / arr.wavelength == pytest.approx(0.05, rel=0.3)
    ula = al.ULA(16, 0.5)
    X = al.sim.snapshots(ula, [5.0], snr_db=30, L=200, rng=1,
                         positions_error=im.position_errors(ula, 0.05, rng=2))
    assert abs(doa.music(X, ula, 1)[0] - 5.0) < 1.0
