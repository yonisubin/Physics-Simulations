# Validation

ArrayLab is checked against results that do not depend on its own code: closed-form
array factors and beamwidths, the grating equation, SciPy's window implementations,
published taper tables, the Reed-Mallett-Brennan SINR result and the Cramér-Rao bound.

## Running it

From the project folder (with the package installed, for example `pip install -e ".[dev]"`):

```bash
python validation/run_all.py            # full run, 500 Monte Carlo trials (report quality, ~5 min)
python validation/run_all.py --quick    # 100 trials, for a fast smoke check
```

The script prints a pass/fail line for every acceptance gate and exits with a non-zero
status if any gate fails, so it can run in CI.

## What it produces

| Output | Contents |
|---|---|
| `report/figures/*.pdf`, `report/figures/*.png` | Every figure in the technical report: array-factor check, tapers, grating lobes, scan broadening, element patterns, null steering, uv patterns, MVDR patterns, SINR loss and signal cancellation, DOA spectra, RMSE versus SNR, snapshots and separation, MDL, coherent sources, error floors, quantization, failures, coupling, position errors, wideband squint. |
| `report/generated/results.tex` | One `\newcommand` per number quoted in the report, so the PDF never contains a hand-copied value. |
| `report/generated/*_table.tex` | The gate, taper, DOA and quantization tables included by the report. |
| `validation/results.json` | The same numbers in machine-readable form, the RMSE curves, and a `gates` list with the test, reference, threshold, measured value and pass flag of every gate. |

The Monte Carlo studies use fixed random seeds, so runs are reproducible.

## Acceptance gates

| Test | Reference | Threshold |
|---|---|---|
| ULA array factor, N = 16, d = λ/2, several scan angles | closed-form AF | < 0.01 dB |
| HPBW and first-null width, broadside | 0.886 λ/(N d) and 2 λ/(N d) | within 1 % |
| Grating-lobe onset, d = 0.7 λ | sin θ0 = λ/d − 1 | ± 0.5° |
| Dolph-Chebyshev, N = 10, −30 dB | equiripple level, `scipy.signal.windows.chebwin` | all sidelobes ± 0.1 dB |
| Taylor, n̄ = 5, −35 dB | `scipy.signal.windows.taylor` | weight error < 1e-6 |
| MVDR output SINR at L = 2N | Reed-Mallett-Brennan | within 0.5 dB |
| Root-MUSIC versus MUSIC | each other | agree within the 0.1° grid |
| MUSIC and ESPRIT RMSE, two sources | deterministic CRB | within 1 dB above the threshold SNR |
| MDL source count, 10 dB, L = 200 | known K = 2 | ≥ 95 % correct |
| Phase quantization, b = 3 to 7 bits | peak lobe ≈ −6b dB | within 2 dB |

The measured values for each gate are in `validation/results.json` (key `gates`) and in
the gate table of the <a href="../../report/arraylab_report.pdf">technical report</a>.

The unit tests (`pytest`) cover the same ground at smaller scale and also include
property-based tests; the long Monte Carlo checks are marked `slow`.
