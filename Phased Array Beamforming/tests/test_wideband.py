import numpy as np
import pytest

import arraylab as al
from arraylab import wideband as wb


def test_phase_shifter_squint_matches_prediction():
    arr = al.ULA(32, 0.5)
    f0 = arr.freq
    freqs = f0 * np.linspace(0.9, 1.1, 9)  # 20% band
    for t0 in (0.0, 30.0, 60.0):
        got = wb.beam_squint(arr, t0, freqs, "phase")
        np.testing.assert_allclose(got, wb.predicted_squint(t0, f0, freqs), atol=1e-4)
    # small-signal form: d(sin theta) = -(df/f0) sin theta0
    s = np.sin(np.deg2rad(wb.beam_squint(arr, 30.0, [f0 * 1.01])))[0]
    assert s - 0.5 == pytest.approx(-0.01 * 0.5, rel=0.02)


def test_true_time_delay_has_no_squint():
    arr = al.ULA(32, 0.5)
    freqs = arr.freq * np.array([0.9, 1.0, 1.1])
    np.testing.assert_allclose(wb.beam_squint(arr, 45.0, freqs, "ttd"), 45.0, atol=1e-4)
    np.testing.assert_allclose(wb.gain_at_target(arr, 45.0, freqs, "ttd"), 0.0, atol=1e-9)
    loss = wb.gain_at_target(arr, 45.0, freqs, "phase")
    assert loss[1] == pytest.approx(0) and loss[0] < -3 and loss[2] < -3
    tau = wb.time_delays(arr, 30.0)
    assert tau[1] - tau[0] == pytest.approx(arr.d * 0.5 / al.C0)


def test_wideband_misc():
    arr = al.ULA(8, 0.5)
    P = wb.pattern_vs_frequency(arr, 20.0, [arr.freq], taper=al.taper.hann(8))
    assert abs(P[0]).max() == pytest.approx(1.0, abs=1e-3)
    with pytest.raises(ValueError):
        wb.steering_weights(arr, 0.0, arr.freq, mode="magic")
    assert np.isnan(wb.predicted_squint(80.0, 2.4e9, 2.0e9))
    assert isinstance(wb.predicted_squint(10.0, 2.4e9, 2.4e9), float)
