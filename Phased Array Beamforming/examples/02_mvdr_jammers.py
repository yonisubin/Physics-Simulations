"""MVDR against two jammers: nulls, output SINR and the snapshot (RMB) loss."""

import numpy as np

import arraylab as al
from arraylab import adaptive as ad

arr = al.ULA(16, 0.5)
target, jammers = 0.0, [-30.0, 40.0]
X = al.sim.snapshots(arr, jammers, snr_db=30, L=200, rng=0)       # target-free training data
w = ad.mvdr_weights(al.sim.covariance(X), arr.steer(target), loading=1.0)
print("gain toward target:", abs(np.vdot(w, arr.steer(target))))
print("jammer response (dB):", np.round(al.to_db(arr.array_factor(w, np.array(jammers)), normalize=False), 1))

R_in = ad.interference_covariance(arr, jammers, jnr_db=30)
print(f"SINR {10*np.log10(ad.sinr(w, arr.steer(target), 1.0, R_in)):.2f} dB, "
      f"optimum {10*np.log10(ad.optimum_sinr(arr.steer(target), 1.0, R_in)):.2f} dB")

st = ad.sinr_vs_snapshots(arr, target, jammers, Ls=[20, 32, 64, 160], trials=200, rng=1)
for L, m, t in zip(st.L, st.mean_loss_db, st.theory_loss_db):
    print(f"L = {L:4d}: loss {m:6.2f} dB (RMB theory {t:6.2f} dB)")
