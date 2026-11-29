# ArrayLab — Phased-Array Beamforming & DOA Estimation

A from-scratch Python library, plus a no-install browser app, that simulates antenna arrays,
steers and shapes beams, cancels interference adaptively and estimates the directions of
incoming signals. Every algorithm is implemented by hand on NumPy and checked against an
independent reference: closed-form array factors, published taper weights, the
Reed–Mallett–Brennan law and the Cramér–Rao bound.

| Deliverable | Where |
|---|---|
| Library (`arraylab`) | [`src/arraylab/`](src/arraylab), API docs in [`docs/`](docs) (MkDocs) |
| Web app (Pyodide, runs in the browser) | [`web/`](web), deployed with GitHub Pages |
| Technical report (18 pages, written for physicists without an RF background) | [`report/arraylab_report.pdf`](report/arraylab_report.pdf) |
| Demo video script | [`docs/demo_script.md`](docs/demo_script.md) |

## What's inside

- **Geometry:** ULA, URA, UCA and arbitrary 3D positions (CSV). Steering vectors vectorized over full (θ, φ) grids.
- **Element patterns:** isotropic, short dipole, half-wave dipole, cosⁿ patch, tabulated (e.g. from a MoM solver).
- **Conventional beamforming:** delay-and-sum; uniform, Hamming, Hann, Taylor and Dolph–Chebyshev tapers; directivity, HPBW, FNBW, PSLL, taper efficiency and grating-lobe warnings; projection null steering; fast uv-space FFT patterns.
- **Adaptive beamforming:** MVDR with diagonal loading, LCMV, SINR vs snapshots against the optimum, and signal cancellation.
- **DOA:** Bartlett, Capon, MUSIC, Root-MUSIC, TLS-ESPRIT (ULA and 2D URA), MDL/AIC, forward and forward–backward spatial smoothing, deterministic and stochastic CRB, and a seeded Monte Carlo engine.
- **Impairments:** gain/phase errors with calibration, failed elements, b-bit phase quantization with dithering, mutual coupling, and position errors.
- **Wideband (stretch goal):** phase-shifter beam squint vs true-time delay.
- **Learned DOA (stretch goal):** a small CNN on covariance images, compared with MUSIC and the CRB (`validation/ml_study.py`, needs `pip install ".[ml]"`). It matches MUSIC at low SNR but floors at ~0.05° where MUSIC reaches the CRB.

## Quick start

```bash
pip install -e ".[dev]"          # from this folder
pytest --cov=arraylab            # 90 tests (Hypothesis adds hundreds of generated cases), 99 % coverage
python validation/run_all.py     # regenerate every figure and check every spec gate (~3 min)
```

```python
import numpy as np, arraylab
arr = arraylab.ULA(n=16, d=0.5, freq=2.4e9)       # d in wavelengths
w = arraylab.taper.chebyshev(arr.n, sll_db=-30) * arr.steer(theta0=20)
pat = arr.pattern(w, theta=np.linspace(-90, 90, 3601))
x = arraylab.sim.snapshots(arr, doas=[-10, 12], snr_db=5, L=200)
doas = arraylab.doa.music(x, arr, k=2)            # -> approx [-10, 12]
```

More examples are in [`examples/`](examples).

## Validation (measured by `validation/run_all.py`, 500 Monte Carlo trials)

| Test | Reference | Threshold | Measured |
|---|---|---|---|
| ULA array factor, N = 16, θ0 ∈ {0, 20, 45, 60}° | closed form | < 0.01 dB | 6.4 × 10⁻¹² dB |
| HPBW / first-null width, broadside | 0.886 λ/(Nd), 2 λ/(Nd) | within 1 % | 0.21 % / 0.26 % |
| Grating-lobe onset, d = 0.7 λ | sin θ0 = λ/d − 1 | ± 0.5° | −0.22° |
| Dolph–Chebyshev, N = 10, −30 dB | equal ripple; scipy; published weights | ± 0.1 dB | 6 × 10⁻⁷ dB |
| Taylor, n̄ = 5, −35 dB | `scipy.signal.windows.taylor` | < 10⁻⁶ | 1.1 × 10⁻¹⁶ |
| MVDR SINR, L = 2N | Reed–Mallett–Brennan | ~3 dB, ± 0.5 dB | −2.66 dB (theory −2.63) |
| MUSIC RMSE, 2 sources | deterministic CRB | within 1 dB above threshold | threshold −2.5 dB SNR, max 0.82 dB |
| ESPRIT RMSE, 2 sources | deterministic CRB | within 1 dB above threshold | threshold 0 dB SNR, max 0.92 dB |
| Root-MUSIC vs MUSIC | each other | within the 0.1° grid | max 0.050° |
| MDL source count, 10 dB, L = 200 | K = 2 | ≥ 95 % | 100 % |
| Phase quantization, b = 3–7 bits | −6.02 b dB | within 2 dB | max deviation 1.33 dB |
| Web app, 64-element pattern | — | < 50 ms | 15.7 ms (8×8 URA, median), 4.6 ms (64-element ULA) |

The full list, with figures and the limitations of each method, is in the
[report](report/arraylab_report.pdf). One finding worth highlighting: classic ESPRIT
(unit subarray shift) sits about 3.8 dB above the CRB at N = 10. ArrayLab uses an
≈N/3 displacement, with ambiguity resolution from the shift-1 estimate, which brings it
within 1 dB.

## Layout

```
src/arraylab/   library (geometry, elements, pattern, taper, beamform, adaptive, sim,
                doa/, montecarlo, impairments, wideband, plotting)
tests/          pytest + Hypothesis, including every spec validation gate
validation/     run_all.py -> report/figures, report/generated, results.json
report/         LaTeX technical report
docs/           MkDocs site (theory for wave physicists, user guide, API reference)
web/            Vite + React + Plotly + Pyodide app
examples/       short runnable scripts
```

## Publishing

- **Docs + web app + report:** `.github/workflows/arraylab-pages.yml` deploys on pushes to `main`
  once *Settings → Pages → Source* is set to "GitHub Actions".
- **PyPI:** `.github/workflows/arraylab-publish.yml` uses trusted publishing on tags
  `arraylab-v*`, once a pending publisher is added on pypi.org.

MIT License.
