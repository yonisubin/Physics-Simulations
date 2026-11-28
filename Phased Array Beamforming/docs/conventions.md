# Conventions

These conventions hold throughout the library. Most sign and normalization mistakes in
array processing come from mixing conventions, so they are collected here.

## Coordinates

Directions use the physics spherical convention. The unit vector pointing from the array
toward the direction \((\theta, \phi)\) is

$$
\mathbf{u}(\theta,\phi) = (\sin\theta\cos\phi,\ \sin\theta\sin\phi,\ \cos\theta).
$$

- \(\theta\) is measured from the \(+z\) axis, \(\phi\) from the \(+x\) axis in the
  \(xy\)-plane.
- Planar arrays (URA, UCA) lie in the \(xy\)-plane, so \(\theta = 0\) is broadside.
- A ULA lies along \(x\), centred on the origin. In the \(\phi = 0\) cut, \(\theta\) is the
  usual angle from broadside and the inter-element phase is \(kd\sin\theta\).
- Negative \(\theta\) is allowed: \((-\theta, \phi)\) is the same direction as
  \((\theta, \phi + 180^\circ)\). 1D cuts therefore run over \([-90^\circ, 90^\circ]\) with
  \(\phi = 0\).
- A plane wave arriving from \(\mathbf{u}\) propagates along \(-\mathbf{u}\).

## Units

- Angles are in **degrees** at the public API (arguments and return values). Radians are
  used internally, and the CRB matrices are in rad² (`crb_rmse_deg` converts).
- Element spacing and radius for `ULA`, `URA` and `UCA` are in **wavelengths** by default
  (`units="wavelength"`); pass `units="m"` for meters. `Array` and `from_csv` take meters
  by default. Positions are always stored in meters (`arr.positions`);
  `arr.positions_wl` and `ULA.d_wl` give them in wavelengths.
- Frequencies are in Hz. The default carrier is 2.4 GHz; \(c = 299\,792\,458\) m/s.
- Pattern levels in dB are field quantities: \(20\log_{10}|F|\), normalized to the peak by
  `arraylab.to_db` unless you pass `normalize=False` or `ref=...`.

## Steering vector and pattern

The steering vector uses a **positive** exponent:

$$
a_n(\theta,\phi) = e^{\,+jk\,\mathbf{p}_n^T\mathbf{u}(\theta,\phi)},\qquad k = 2\pi/\lambda.
$$

Weights are applied with a conjugate (inner product), so the array factor and the full
pattern are

$$
AF = \mathbf{w}^H\mathbf{a}(\theta,\phi),\qquad F = E(\theta,\phi)\,\mathbf{w}^H\mathbf{a}(\theta,\phi).
$$

A beamformer output is \(y(t) = \mathbf{w}^H\mathbf{x}(t)\). Steering to \((\theta_0,\phi_0)\)
therefore means \(\mathbf{w} \propto \mathbf{t}\odot\mathbf{a}(\theta_0,\phi_0)\), with
\(\mathbf{t}\) a real taper. `Array.steer(theta0)` returns \(\mathbf{a}(\theta_0)\)
unnormalized.

## Delay-and-sum normalization

`beamform.delay_and_sum` divides by the taper sum,

$$
\mathbf{w} = \frac{\mathbf{t}\odot\mathbf{a}(\theta_0,\phi_0)}{\sum_n t_n},
\qquad \mathbf{w}^H\mathbf{a}(\theta_0,\phi_0) = 1,
$$

so the gain toward the look direction is exactly 1 (0 dB) for any taper. MVDR and LCMV
weights satisfy the same distortionless constraint by construction.

## Signal model and SNR

`sim.snapshots` generates
\(\mathbf{x}(t) = \mathbf{A}\mathbf{s}(t) + \mathbf{n}(t)\) with

- noise: spatially white, circular complex Gaussian, power \(\sigma^2 = 1\) per element;
- sources: circular complex Gaussian, power \(10^{\mathrm{SNR}/10}\) each.

Because \(|a_n| = 1\), `snr_db` is the SNR **per source, per element**. The output SNR of a
uniformly weighted beam toward a source is \(N\) times larger (array gain). The same
definition is used by the CRB functions (`snr_db`, `noise_power=1`), the Monte Carlo engine
and the adaptive-beamforming helpers (`jnr_db` for jammers).

The sample covariance is \(\hat{\mathbf{R}} = \mathbf{X}\mathbf{X}^H/L\) for data
\(\mathbf{X}\) of shape `(N, L)`.

## URA element ordering

URA elements are ordered with the **x index varying fastest**: element \((m, n)\), with
\(m\) along \(x\) and \(n\) along \(y\), has flat index `n * nx + m`. Reshaping a weight
vector with `w.reshape(ny, nx)` gives rows of constant \(y\). `taper.separable(wx, wy)`
and `pattern.uv_pattern` use this order.

```python
import arraylab
ura = arraylab.URA(nx=3, ny=2, dx=0.5)
print(ura.positions_wl[:, :2])
# [[-0.5  -0.25]
#  [ 0.   -0.25]
#  [ 0.5  -0.25]
#  [-0.5   0.25]
#  [ 0.    0.25]
#  [ 0.5   0.25]]
```
