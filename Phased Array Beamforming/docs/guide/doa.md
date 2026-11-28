# Direction finding

All estimators share one calling convention: data `x` (N x L, or a `Snapshots` object)
or a covariance `R=...`, the array, and the number of sources `k`. They return the angles
in degrees, sorted ascending; a missed source comes back as NaN. Run the snippets in order.

## Simulate data

```python
import numpy as np
import arraylab
from arraylab import doa, sim

arr = arraylab.ULA(10, 0.5)
truth = [-10.0, 12.0]
x = sim.snapshots(arr, doas=truth, snr_db=5, L=200, rng=1)    # N x L complex
print(x.shape)                                                 # (10, 200)
```

Noise has unit power and each source has power \(10^{\mathrm{SNR}/10}\) per element (see
[Conventions](../conventions.md)). Pass `full=True` to also get the source signals and
the true steering matrix back.

## Five estimators

```python
print("Bartlett  ", doa.bartlett(x, arr, k=2))     # beamscan, diffraction limited
print("Capon     ", doa.capon(x, arr, k=2))        # MVDR spectrum
print("MUSIC     ", doa.music(x, arr, k=2))        # noise-subspace search, refined off-grid
print("Root-MUSIC", doa.root_music(x, arr, k=2))   # polynomial rooting, ULA only
print("ESPRIT    ", doa.esprit(x, arr, k=2))       # rotational invariance, ULA only
```

To plot a spectrum, ask for it alongside the estimates:

```python
grid = np.linspace(-90, 90, 1801)
est, P = doa.music(x, arr, k=2, theta=grid, return_spectrum=True)
P_db = 10 * np.log10(P / P.max())                  # plot P_db against grid
```

The spectrum functions (`bartlett_spectrum`, `capon_spectrum`, `music_spectrum`) take a
covariance directly, for example `doa.music_spectrum(sim.covariance(x), arr, k=2)`.

## How many sources? MDL and AIC

```python
R = sim.covariance(x)
print(doa.mdl(R, L=200), doa.aic(R, L=200))        # 2 2
print(doa.music(x, arr))                           # k=None: MUSIC picks k with MDL
```

## Coherent sources and spatial smoothing

Fully coherent sources (multipath) make the source covariance singular and break the
subspace methods. Forward-backward spatial smoothing restores the rank:

```python
xc = sim.snapshots(arr, doas=[-8, 9], snr_db=10, L=200, coherent=True, rng=2)
print(doa.music(xc, arr, k=2))                     # biased: coherent sources span one dimension
print(doa.music(xc, arr, k=2, smoothing="fb"))     # close to [-8, 9]
print(doa.esprit(xc, arr, k=2, smoothing="fb"))
```

`doa.spatial_smoothing(R, m, forward_backward=True)` exposes the smoothed M x M covariance
itself.

## The Cramér-Rao bound

`crb_det` and `crb_sto` return the bound matrices in rad²; `crb_rmse_deg` turns them into
per-source RMSE bounds in degrees:

```python
crb = doa.crb_det(arr, truth, snr_db=5, L=200)
print(doa.crb_rmse_deg(crb))                       # lower bound on RMSE, deg
print(doa.crb_rmse_deg(doa.crb_sto(arr, truth, snr_db=5, L=200)))   # stochastic, slightly larger
```

## Monte Carlo sweeps

`montecarlo.sweep` runs every estimator over a grid of SNR, snapshot count or source
separation and records the RMSE next to both bounds. A small run:

```python
from arraylab import montecarlo as mc

res = mc.sweep(arr, "snr_db", [-5, 0, 5, 10, 20], doas=truth, L=200, trials=50, rng=0)
for name in res.rmse:
    print(f"{name:10s}", np.round(res.rmse_mean(name), 3))
print(f"{'CRB (det)':10s}", np.round(res.crb_mean("det"), 3))

# lowest SNR from which MUSIC stays within 1 dB of the bound
print(mc.threshold_snr(res.values, res.rmse["MUSIC"], res.crb_det, tol_db=1.0))
```

`param="L"` and `param="separation"` work the same way. `res.as_dict()` gives a
JSON-serializable summary, and `mc.run_trials` returns the raw per-trial errors when you
want your own statistics (for example `mc.resolution_probability`).

## Planar arrays

For a URA, `doa.music_2d` searches a \((\theta, \phi)\) grid and `doa.esprit_2d` estimates
both angles in closed form with automatic pairing. Both return a `(k, 2)` array of
`(theta, phi)` rows:

```python
ura = arraylab.URA(6, 6, 0.5)
xu = sim.snapshots(ura, doas=[20, 40], phis=[30, -60], snr_db=10, L=200, rng=3)
print(doa.esprit_2d(xu, ura, k=2))
```
