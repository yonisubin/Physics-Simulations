# Wideband steering

A phase shifter applies a phase designed at the centre frequency. Away from that
frequency the beam moves (squints). True-time delay (TTD) applies a delay instead, so the
phase scales with frequency and the beam stays put.

```python
import numpy as np
import arraylab
from arraylab import wideband as wb

arr = arraylab.ULA(32, 0.5, freq=10e9)              # designed at 10 GHz
freqs = np.array([9e9, 10e9, 11e9])                 # 20 % band

print(wb.beam_squint(arr, theta0=45, freqs=freqs, mode="phase"))   # moves with frequency
print(wb.predicted_squint(45, 10e9, freqs))                        # arcsin((f0/f) sin 45)
print(wb.beam_squint(arr, theta0=45, freqs=freqs, mode="ttd"))     # stays at 45
```

The squint costs gain toward the intended direction:

```python
print(wb.gain_at_target(arr, 45, freqs, mode="phase"))   # dB: the beam has moved off target at the edges
print(wb.gain_at_target(arr, 45, freqs, mode="ttd"))     # ~0 dB across the band
```

`wb.pattern_vs_frequency(arr, 45, freqs, mode=...)` returns the full normalized pattern
per frequency (rows), and `wb.time_delays(arr, 45)` gives the delays in seconds a TTD
network must provide.
