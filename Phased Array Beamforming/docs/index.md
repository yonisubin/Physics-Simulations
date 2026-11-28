# ArrayLab

ArrayLab is a from-scratch Python library for phased-array beamforming and
direction-of-arrival (DOA) estimation, built only on NumPy and SciPy. It covers array
geometries (ULA, URA, UCA, arbitrary), element patterns, array factors and pattern
metrics, amplitude tapers, null steering, adaptive beamforming (MVDR, LCMV), DOA
estimation (Bartlett, Capon, MUSIC, Root-MUSIC, ESPRIT) with model-order selection,
spatial smoothing and Cramér-Rao bounds, Monte Carlo performance studies, hardware
impairments, and wideband squint. Every public function's docstring states the equation
it implements, and the results are checked against closed-form expressions and the
Cramér-Rao bound (see [Validation](#validation)).

## Install

```bash
pip install arraylab              # from PyPI
pip install -e ".[dev]"           # from a clone: editable install with test and docs tools
```

Matplotlib is optional (`pip install "arraylab[plot]"`).

## Quick start

```python
import numpy as np, arraylab
arr = arraylab.ULA(n=16, d=0.5, freq=2.4e9)       # d in wavelengths
w = arraylab.taper.chebyshev(arr.n, sll_db=-30) * arr.steer(theta0=20)
pat = arr.pattern(w, theta=np.linspace(-90, 90, 3601))
x = arraylab.sim.snapshots(arr, doas=[-10, 12], snr_db=5, L=200)
doas = arraylab.doa.music(x, arr, k=2)
```

This builds a 16-element half-wavelength array at 2.4 GHz, steers a -30 dB
Dolph-Chebyshev beam to 20°, evaluates its far-field pattern, simulates 200 snapshots of
two sources at -10° and 12°, and recovers their directions with MUSIC.

## Where to go next

- [Phased arrays for wave physicists](theory.md): the physics, from N-slit interference to
  MUSIC and the Cramér-Rao bound.
- [Conventions](conventions.md): coordinates, units, sign conventions and the SNR definition.
- User guide: [beamforming](guide/beamforming.md), [adaptive beamforming](guide/adaptive.md),
  [direction finding](guide/doa.md), [impairments](guide/impairments.md),
  [wideband steering](guide/wideband.md).
- [API reference](api/geometry.md), generated from the docstrings.
- <a href="../">Interactive web app</a>: the library running in the browser.
- <a href="../report/arraylab_report.pdf">Technical report (PDF)</a>: derivations, figures and
  the full validation study.

## Validation

`python validation/run_all.py` checks the library against independent references. The
acceptance thresholds are:

| Test | Reference | Threshold |
|---|---|---|
| ULA array factor | closed-form AF | < 0.01 dB |
| Half-power and first-null beamwidth | 0.886 λ/(N d), 2 λ/(N d) | within 1 % |
| Grating-lobe onset | sin θ0 = λ/d − 1 | ± 0.5° |
| Dolph-Chebyshev taper | equiripple sidelobes | ± 0.1 dB |
| Taylor taper | `scipy.signal.windows.taylor` | weight error < 1e-6 |
| MVDR output SINR at L = 2N | Reed-Mallett-Brennan loss | within 0.5 dB |
| MUSIC and ESPRIT RMSE | deterministic CRB | within 1 dB above threshold |
| Root-MUSIC | grid-search MUSIC | agree within the grid step |
| MDL source count | known K | ≥ 95 % correct |
| Phase quantization lobes | ≈ −6b dB | within 2 dB |

Each run writes the measured value and pass/fail for every gate to
`validation/results.json` and to the gate table in the technical report. See
[Validation](validation.md) for how to run it.
