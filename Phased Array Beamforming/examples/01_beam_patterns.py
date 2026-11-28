"""Steer a 16-element ULA with different tapers and print the pattern metrics."""

import numpy as np

import arraylab as al

arr = al.ULA(n=16, d=0.5)
for name in ("uniform", "hamming", "taylor", "chebyshev"):
    w = al.beamform.delay_and_sum(arr, theta0=20, taper=al.taper.get(name, arr.n))
    m = al.beamform.pattern_metrics(arr, w, theta0=20)
    print(f"{name:>10s}: D = {m['directivity_dbi']:5.2f} dBi, HPBW = {m['hpbw_deg']:5.2f} deg, "
          f"PSLL = {m['psll_db']:6.1f} dB, eta = {m['taper_efficiency']:.3f}")

wide = al.ULA(n=16, d=0.7)
print("max grating-lobe-free scan at d = 0.7 lambda:", round(al.beamform.max_scan_without_grating(0.7), 2), "deg")
print("grating lobes when steered to 40 deg:", al.beamform.grating_lobes(wide, 40))

th = np.linspace(-90, 90, 3601)
w = al.beamform.null_steer(arr, arr.steer(0) / arr.n, [-30.0, 45.0], theta0=0)
print("null depths (dB):", np.round(al.to_db(arr.array_factor(w, np.array([-30.0, 45.0])), normalize=False), 1))
