# Beamforming

This page covers conventional (data-independent) beamforming: steering a beam, shaping its
sidelobes with a taper, measuring the result, placing nulls, and 2D patterns for planar
arrays. Every snippet runs as-is. Run the snippets on a page in order, because later ones
reuse names defined earlier.

## Build an array and steer a beam

```python
import numpy as np
import arraylab
from arraylab import beamform as bf, taper, pattern as pt

arr = arraylab.ULA(n=16, d=0.5)          # 16 elements, half-wavelength spacing
theta = np.linspace(-90, 90, 3601)       # 0.05 deg grid, phi = 0 cut

w = bf.delay_and_sum(arr, theta0=20)     # t * a(theta0) / sum(t): unit gain at 20 deg
F = arr.pattern(w, theta)                # complex far-field pattern E * w^H a
F_db = arraylab.to_db(F)                 # 20 log10 |F|, normalized to the peak

print(theta[np.argmax(F_db)])            # 20.0
```

`delay_and_sum` normalizes the weights so that \(\mathbf{w}^H\mathbf{a}(\theta_0) = 1\).
If you only need the beam shape, `arr.steer(theta0)` (no normalization) is enough, and
`arraylab.to_db` normalizes to the peak anyway.

## Tapers and pattern metrics

A taper (window) lowers the sidelobes at the price of a wider main lobe and lower
efficiency. `beamform.pattern_metrics` reports everything at once:

```python
for name, t in [("uniform", taper.uniform(arr.n)),
                ("hamming", taper.hamming(arr.n)),
                ("taylor", taper.taylor(arr.n, nbar=5, sll_db=-35)),
                ("chebyshev", taper.chebyshev(arr.n, sll_db=-30))]:
    m = bf.pattern_metrics(arr, bf.delay_and_sum(arr, 0, taper=t))
    print(f"{name:9s}  HPBW {m['hpbw_deg']:5.2f} deg   PSLL {m['psll_db']:6.1f} dB   "
          f"efficiency {m['taper_efficiency']:.3f}   D {m['directivity_dbi']:.2f} dBi")
```

The dictionary also contains `fnbw_deg`, `array_gain_db`, `peak_angle_deg`,
`grating_lobes` (list of `(theta, phi)` directions) and a `grating_lobe_warning` flag.
For a pattern you computed yourself, `bf.cut_metrics(theta, F)` returns the same 1D
metrics as a `CutMetrics` dataclass.

Grating lobes appear once the spacing is too coarse for the scan angle:

```python
print(bf.max_scan_without_grating(0.7))          # ~25.4 deg for d = 0.7 lambda
print(bf.grating_lobe_angles(0.7, theta0=40))    # where the extra beams land
```

## Null steering

`null_steer` projects the weights off the steering vectors of the directions you want
silenced. The result is the closest weight vector (least squares) with exact nulls there,
so the rest of the pattern changes little:

```python
w0 = bf.delay_and_sum(arr, 0, taper=taper.taylor(arr.n))
wn = bf.null_steer(arr, w0, null_thetas=[-30, 41], theta0=0)

print(arraylab.to_db(arr.pattern(wn, [-30, 41]), ref=1.0))   # very deep: exact nulls
print(abs(np.vdot(wn, arr.steer(0))))                          # 1.0: look direction kept
```

## Element patterns and pattern multiplication

Give the array an element pattern and `pattern` multiplies it into the array factor
automatically. Pass `element=False` to get the array factor alone:

```python
from arraylab import elements

arr_patch = arraylab.ULA(16, 0.5, element=elements.CosineN(1.5))
w = arr_patch.steer(40)
total = arr_patch.pattern(w, theta)                  # E(theta) * AF(theta)
af = arr_patch.pattern(w, theta, element=False)      # AF only
print(theta[np.argmax(abs(total))], theta[np.argmax(abs(af))])  # element pulls the peak inward
```

## Planar arrays: the uv pattern

For a uniform rectangular array, `pattern.uv_pattern` evaluates the array factor on a
direction-cosine grid with one zero-padded 2D FFT. Weights use URA order (x index
fastest), and `taper.separable` builds a 2D taper in that order:

```python
ura = arraylab.URA(nx=8, ny=8, dx=0.5)
t2 = taper.separable(taper.taylor(8, sll_db=-30), taper.taylor(8, sll_db=-30))
w = t2 * ura.steer(theta0=30, phi0=45)

u, v, AF = pt.uv_pattern(ura, w, n_fft=256)          # NaN outside the unit circle
AF_db = arraylab.to_db(np.nan_to_num(AF))
iv, iu = np.unravel_index(np.argmax(AF_db), AF_db.shape)
print(u[iu], v[iv])                                   # ~ (0.35, 0.35) on the FFT grid
print(pt.uv_to_angles(u[iu], v[iv]))                  # back to (theta, phi), ~ (30, 45)
```

To plot, pass `u`, `v` and `AF_db` to `matplotlib.pyplot.pcolormesh`.
