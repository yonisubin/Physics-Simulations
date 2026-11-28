"""Estimate two DOAs with every method, then compare MUSIC/ESPRIT RMSE with the CRB."""

import numpy as np

import arraylab as al
from arraylab import doa
from arraylab import montecarlo as mc

arr = al.ULA(10, 0.5)
X = al.sim.snapshots(arr, [-10, 12], snr_db=5, L=200, rng=0)
print("MDL source count:", doa.mdl(al.sim.covariance(X), 200))
for f in (doa.bartlett, doa.capon, doa.music, doa.root_music, doa.esprit):
    print(f"{f.__name__:>10s}:", np.round(f(X, arr, 2), 3))

# coherent sources (multipath) need spatial smoothing
Xc = al.sim.snapshots(arr, [-10, 12], snr_db=10, L=200, coherent=True, rng=1)
print("coherent, plain MUSIC:", np.round(doa.music(Xc, arr, 2), 2),
      " with FB smoothing:", np.round(doa.music(Xc, arr, 2, smoothing="fb"), 2))

est = mc.default_estimators(arr, include=["MUSIC", "ESPRIT"])
r = mc.sweep(arr, "snr_db", [0, 10, 20], doas=[-10, 12], estimators=est, trials=100, rng=2)
for name in est:
    print(name, "excess over CRB (dB):", np.round(mc.rmse_db_over_crb(r.rmse_mean(name), r.crb_mean()), 2))
