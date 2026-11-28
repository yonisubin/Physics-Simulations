# Adaptive beamforming

Adaptive beamformers compute their weights from the data. ArrayLab provides MVDR (Capon),
LCMV, output-SINR helpers and a Monte Carlo study of SINR versus the number of training
snapshots. Run the snippets in order.

## MVDR against two jammers

```python
import numpy as np
import arraylab
from arraylab import adaptive as ad

arr = arraylab.ULA(16, 0.5)
a_s = arr.steer(0)                                     # target at broadside
R_in = ad.interference_covariance(arr, [-35, 22], jnr_db=40)   # jammers + unit noise

w = ad.mvdr_weights(R_in, a_s)
print(abs(np.vdot(w, a_s)))                            # 1.0: distortionless toward the target
print(arraylab.to_db(arr.pattern(w, [-35, 22]), ref=1.0))       # deep nulls on the jammers

snr = 10 ** (0 / 10)                                   # 0 dB target per element
print(10 * np.log10(ad.sinr(w, a_s, snr, R_in)),       # equals the optimum with the true R
      10 * np.log10(ad.optimum_sinr(a_s, snr, R_in)))
```

With an estimated covariance, add diagonal loading for robustness:
`ad.mvdr_weights(R_hat, a_s, loading=10.0)`.

## LCMV: several constraints at once

LCMV imposes \(\mathbf{C}^H\mathbf{w} = \mathbf{f}\). Here: unit gain at 0 deg, a hard null at
-35 deg, and half amplitude at 10 deg.

```python
C = arr.manifold([0, -35, 10])                         # N x 3, one column per constraint
f = np.array([1, 0, 0.5])
w_l = ad.lcmv_weights(R_in, C, f)
print(np.round(C.conj().T @ w_l, 6))                   # [1, 0, 0.5]
```

## SINR versus training snapshots

With sample-matrix inversion, MVDR loses SINR when the covariance is estimated from few
snapshots. The Reed-Mallett-Brennan result predicts a mean loss of
\((L+2-N)/(L+1)\), about 3 dB at \(L = 2N\):

```python
study = ad.sinr_vs_snapshots(arr, target_theta=0, jammer_thetas=[-35, 22],
                             Ls=[20, 32, 64, 128], trials=200, rng=0)
for L, mc, th in zip(study.L, study.mean_loss_db, study.theory_loss_db):
    print(f"L = {L:4d}   Monte Carlo {mc:6.2f} dB   RMB {th:6.2f} dB")
```

Set `include_target=True` to train with the target present. Then the beamformer partly
cancels the target (signal cancellation), and diagonal loading (`loading=...`) recovers
much of the loss.
