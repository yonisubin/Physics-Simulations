# Impairments

Real hardware never applies exactly the weights you computed. `arraylab.impairments`
models the common errors and two remedies (decoupling and calibration). Run the snippets
in order.

## Random gain and phase errors

Errors multiply the array manifold element by element, which is the same as using
effective weights \(\mathbf{g}^*\odot\mathbf{w}\). Averaged over many arrays, they lift the
sidelobes to a floor set by the error variance:

```python
import numpy as np
import arraylab
from arraylab import impairments as im, taper

arr = arraylab.ULA(32, 0.5)
theta = np.linspace(-90, 90, 3601)
w = taper.chebyshev(arr.n, sll_db=-40) * arr.steer(0)

g = im.random_gain_phase(arr.n, gain_std_db=0.5, phase_std_deg=5, rng=0)
F_err = arr.pattern(im.apply_errors(w, g), theta)
print(im.expected_error_floor_db(w, 0.5, 5))       # predicted average floor, dB re peak

far = np.abs(theta) > 20                           # well outside the main lobe
print(arraylab.to_db(F_err)[far].max())            # the -40 dB design no longer holds
```

## Failed elements

```python
mask = im.failed_mask(arr.n, [3, 17])              # or a count, or a fraction like 0.1
F_fail = arr.pattern(mask * w, theta)
print(arraylab.to_db(F_fail)[far].max())
```

## Phase quantization

b-bit phase shifters round each phase to a multiple of \(2\pi/2^b\). Without dither the
rounding error is periodic across the aperture and radiates quantization lobes near
\(-6b\) dB; dithering spreads that energy into a lower, flatter floor:

```python
w_scan = taper.chebyshev(arr.n, sll_db=-60) * arr.steer(12)   # low sidelobes expose the lobes
side = np.abs(theta - 12) > 10
for b in (3, 4, 5):
    plain = arraylab.to_db(arr.pattern(im.quantize_phase(w_scan, b), theta))
    dith = arraylab.to_db(arr.pattern(im.quantize_phase(w_scan, b, dither=True, rng=0), theta))
    print(f"{b} bits: peak lobe {plain[side].max():6.1f} dB, dithered {dith[side].max():6.1f} dB, "
          f"rule of thumb {-6.02 * b:6.1f} dB")
```

## Mutual coupling

Coupling mixes neighbouring element signals, \(\mathbf{a}\to\mathbf{C}\mathbf{a}\). If the
coupling matrix is known, `decouple` removes it from the data:

```python
from arraylab import doa, sim

arr10 = arraylab.ULA(10, 0.5)
C = im.coupling_matrix(arr10.n, [0.3 * np.exp(0.5j), 0.1])
x = sim.snapshots(arr10, doas=[-20, 25], snr_db=15, L=500, coupling=C, rng=0)
print(doa.music(x, arr10, k=2))                     # biased
print(doa.music(im.decouple(x, C), arr10, k=2))     # bias removed
```

## Calibration from a known source

With data dominated by one source at a known direction, `calibrate` estimates the
per-element gains (up to a common complex factor):

```python
g_true = im.random_gain_phase(arr10.n, 1.0, 15, rng=1)
x_cal = sim.snapshots(arr10, doas=[0], snr_db=20, L=1000, gains=g_true, rng=2)
g_hat = im.calibrate(x_cal, arr10, theta_cal=0)

x = sim.snapshots(arr10, doas=[-20, 25], snr_db=10, L=200, gains=g_true, rng=3)
print(doa.music(x, arr10, k=2))                                   # with errors
print(doa.music(im.apply_calibration(x, g_hat), arr10, k=2))      # after calibration
```

Element position errors are simulated with `im.position_errors(arr, sigma_wl)`, passed
to `sim.snapshots(..., positions_error=...)`.
