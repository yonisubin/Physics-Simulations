# Phased arrays for wave physicists

If you have met Young's double slit, the diffraction grating and the Fraunhofer
diffraction limit, you already know most of phased-array theory. An antenna array is a set
of coherent point sources whose amplitudes and phases you control electronically. This
page builds the main ideas from that starting point, using the notation of the library
(see [Conventions](conventions.md)).

## Glossary: wave optics to RF

| Wave-physics term | Phased-array (RF) term |
|---|---|
| Coherent point sources | Array elements |
| Phase (and amplitude) of each source | Complex weight \(w_n\) |
| N-slit interference pattern | Array factor |
| Single-slit envelope × multi-slit fringes | Pattern multiplication \(F = E\cdot AF\) |
| Central bright fringe | Main lobe (main beam) |
| Subsidiary maxima | Sidelobes |
| Dark fringes | Nulls |
| Higher diffraction orders | Grating lobes |
| Diffraction limit \(\lambda/D\) | Beamwidth |
| Fraunhofer region | Far field |
| Apodization | Tapering (amplitude weighting) |
| Oblique illumination of a grating | Beam steering |
| Two-slit interferometer | Two-element direction finder |
| Spatial sampling \(d \le \lambda/2\) | Grating-lobe-free element spacing |

## The steering vector

Put element \(n\) at position \(\mathbf{p}_n\) and let a plane wave of wavelength
\(\lambda\) arrive from the direction \(\mathbf{u}(\theta,\phi)\). Relative to the
origin, element \(n\) sees the wave with a phase lead \(k\,\mathbf{p}_n^T\mathbf{u}\),
\(k = 2\pi/\lambda\). Collecting these phases gives the steering vector

$$
\mathbf{a}(\theta,\phi) = \left[e^{\,jk\,\mathbf{p}_n^T\mathbf{u}(\theta,\phi)}\right]_{n=1}^{N}.
$$

It is the array's complete description of a direction: everything else is linear algebra
on \(\mathbf{a}\). For a uniform linear array (ULA) along \(x\) with spacing \(d\), the
phase steps by \(kd\sin\theta\) from one element to the next, exactly the path
difference \(d\sin\theta\) between neighbouring slits of a grating.

## The array factor is an N-slit pattern

Weight each element by \(w_n^*\) and add. The response to a wave from \(\theta\) is the
array factor

$$
AF(\theta) = \mathbf{w}^H\mathbf{a}(\theta) = \sum_{n} w_n^*\,e^{\,jk\,\mathbf{p}_n^T\mathbf{u}}.
$$

By reciprocity this is also the transmit far-field pattern. With equal weights on a ULA
the sum is geometric, and

$$
|AF(\theta)| = \left|\frac{\sin(N\psi/2)}{N\sin(\psi/2)}\right|,\qquad
\psi = kd\,(\sin\theta - \sin\theta_0).
$$

Set \(\theta_0 = 0\) and square it, and this is the N-slit interference term
\(\sin^2(N\beta)/\sin^2\beta\) of grating optics: a tall principal maximum, \(N-2\)
subsidiary maxima (sidelobes) between principal maxima, and \(N-1\) zeros (nulls). The
first sidelobe of a uniform array sits at −13.26 dB for large N.

## Beam steering is oblique illumination

Choosing \(\mathbf{w} = \mathbf{a}(\theta_0)\) puts a linear phase ramp across the
aperture. Every term in the sum is then in phase for a wave from \(\theta_0\), so the
principal maximum moves there:

$$
\mathbf{w}^H\mathbf{a}(\theta_0) = \sum_n |a_n|^2 = N.
$$

A grating illuminated at oblique incidence does the same thing: the zeroth order leaves
along the incident direction. Phased arrays steer by changing phase shifts electronically,
with no moving parts. ArrayLab's `beamform.delay_and_sum` divides by \(\sum_n t_n\) so
the gain toward \(\theta_0\) is exactly 1.

## Grating lobes are higher diffraction orders

The array factor depends on \(\psi\) only through \(e^{\,j\psi}\), so it is periodic in
\(\psi\) with period \(2\pi\). Principal maxima occur wherever \(\psi = 2\pi m\):

$$
\sin\theta_m = \sin\theta_0 + m\,\frac{\lambda}{d},\qquad m = 0, \pm1, \pm2, \dots
$$

This is the grating equation. The \(m \ne 0\) orders are grating lobes: full-strength
copies of the main beam. They are only radiated when \(|\sin\theta_m| \le 1\) (visible
space). Keeping every order with \(m \ne 0\) out of visible space for a scan to
\(\theta_0\) requires

$$
d < \frac{\lambda}{1 + |\sin\theta_0|}.
$$

\(d \le \lambda/2\) therefore suppresses grating lobes at every scan angle. This is the
spatial Nyquist criterion: the aperture samples the incident field at least twice per
wavelength. `beamform.max_scan_without_grating(d)` returns the largest safe scan angle.

## Beamwidth is the diffraction limit

An aperture of length \(D = Nd\) cannot form a beam narrower than about \(\lambda/D\).
For a uniform ULA at broadside, the half-power beamwidth and the first-null beamwidth are

$$
\mathrm{HPBW} \approx 0.886\,\frac{\lambda}{Nd}\ \text{rad},\qquad
\mathrm{FNBW} = \frac{2\lambda}{Nd}\ \text{rad}.
$$

The width is constant in \(\sin\theta\). When the beam is steered to \(\theta_0\),
\(d(\sin\theta) = \cos\theta_0\,d\theta\), so the beam widens by about \(1/\cos\theta_0\):
the array sees a foreshortened aperture \(D\cos\theta_0\). At 60° the beam is twice as
wide as at broadside, and the approximation breaks down near endfire.

## Tapering is apodization

For a ULA, \(AF(\psi)\) is the discrete-time Fourier transform of the weight sequence. A
uniform weighting is a rectangular aperture, whose transform has the slowly decaying
sinc sidelobes. Smoothly tapering the weights toward the edges of the aperture lowers the
sidelobes, exactly as apodizing a telescope pupil suppresses the Airy rings. The cost,
by the Fourier uncertainty principle, is a wider main lobe and less effective aperture,
measured by the taper efficiency

$$
\eta_t = \frac{\left|\sum_n w_n\right|^2}{N\sum_n |w_n|^2} \le 1.
$$

ArrayLab implements Hamming, Hann, Taylor \(\bar n\) and Dolph-Chebyshev tapers.
Chebyshev gives equal-level sidelobes and the narrowest beam possible for a given
sidelobe level. Taylor holds the first few sidelobes near the design level and lets the
far ones decay.

## Pattern multiplication

Real elements are not isotropic. When all elements are identical and identically
oriented, the total pattern factors into the element pattern times the array factor:

$$
F(\theta,\phi) = E(\theta,\phi)\,\mathbf{w}^H\mathbf{a}(\theta,\phi).
$$

This is the single-slit diffraction envelope multiplying the multi-slit interference
fringes. The element pattern also limits how far the beam can usefully be scanned, and it
pulls a scanned beam slightly toward the element's own peak.

## Signal model and covariance

On receive, \(K\) narrowband far-field sources with complex envelopes \(\mathbf{s}(t)\)
and additive noise give the snapshot

$$
\mathbf{x}(t) = \mathbf{A}\mathbf{s}(t) + \mathbf{n}(t),\qquad
\mathbf{A} = [\mathbf{a}(\theta_1), \dots, \mathbf{a}(\theta_K)].
$$

With uncorrelated sources of covariance \(\mathbf{P}\) and white noise of power
\(\sigma^2\), the spatial covariance and its estimate from \(L\) snapshots are

$$
\mathbf{R} = \mathbf{A}\mathbf{P}\mathbf{A}^H + \sigma^2\mathbf{I},\qquad
\hat{\mathbf{R}} = \frac1L\sum_{t=1}^{L}\mathbf{x}(t)\mathbf{x}^H(t).
$$

\(\mathbf{R}\) is the array version of the mutual coherence function: its entries are the
field correlations between pairs of elements. Scanning a beam over angle and plotting the
output power gives the Bartlett spectrum
\(P_B(\theta) = \mathbf{a}^H\hat{\mathbf{R}}\mathbf{a}/\mathbf{a}^H\mathbf{a}\), which can
only resolve sources about one beamwidth apart.

## MUSIC: signal and noise subspaces

The eigenvectors of \(\mathbf{R}\) split cleanly. The \(K\) largest eigenvalues belong to
the signal subspace \(\mathbf{E}_s\), which is spanned by the true steering vectors. The
other \(N-K\) eigenvalues all equal \(\sigma^2\), and their eigenvectors
\(\mathbf{E}_n\) span the noise subspace, which is orthogonal to every true steering
vector:

$$
\mathbf{E}_n^H\mathbf{a}(\theta_k) = \mathbf{0},\qquad k = 1, \dots, K.
$$

MUSIC scans \(\theta\) and looks for steering vectors that are (nearly) orthogonal to the
estimated noise subspace:

$$
P_{\text{MUSIC}}(\theta) = \frac{\mathbf{a}^H\mathbf{a}}{\mathbf{a}^H\mathbf{E}_n\mathbf{E}_n^H\mathbf{a}}.
$$

Its peaks are not limited by the beamwidth, so MUSIC resolves sources much closer than
\(\lambda/D\) once the SNR and the number of snapshots are high enough. Root-MUSIC
replaces the scan for a ULA by finding the roots of a polynomial in
\(z = e^{\,jkd\sin\theta}\). The number of sources \(K\) is estimated from the eigenvalues
with the MDL or AIC criterion. When sources are coherent (multipath), \(\mathbf{P}\) is
singular and the signal subspace collapses; spatial smoothing averages the covariances of
shifted subarrays to restore its rank.

## ESPRIT: rotational invariance

Split a ULA into two identical, overlapping subarrays displaced by \(d\) (selection
matrices \(\mathbf{J}_1\), \(\mathbf{J}_2\)). The second subarray sees every source with
an extra phase factor:

$$
\mathbf{J}_2\mathbf{A} = \mathbf{J}_1\mathbf{A}\,\boldsymbol\Phi,\qquad
\boldsymbol\Phi = \mathrm{diag}\!\left(e^{\,jkd\sin\theta_1}, \dots, e^{\,jkd\sin\theta_K}\right).
$$

Because \(\mathbf{E}_s = \mathbf{A}\mathbf{T}\) for some invertible \(\mathbf{T}\), the
same relation holds for the signal subspace,
\(\mathbf{J}_2\mathbf{E}_s = \mathbf{J}_1\mathbf{E}_s\boldsymbol\Psi\) with
\(\boldsymbol\Psi = \mathbf{T}^{-1}\boldsymbol\Phi\mathbf{T}\). The eigenvalues of
\(\boldsymbol\Psi\) are the phase factors, so

$$
\sin\theta_k = \frac{\arg\psi_k}{kd},
$$

with no search at all. It is a two-element interferometer, generalized to \(K\) sources at
once. ArrayLab solves for \(\boldsymbol\Psi\) by total least squares and by default uses a
larger displacement (about \(N/3\) elements) to measure a larger phase, resolving the
\(2\pi\) ambiguity with the shift-1 estimate.

## The Cramér-Rao bound

No unbiased estimator can beat the Cramér-Rao bound (CRB). For the deterministic signal
model, with \(\mathbf{D} = [\partial\mathbf{a}(\theta_1)/\partial\theta_1, \dots]\) and
\(\mathbf{P}_A^\perp = \mathbf{I} - \mathbf{A}(\mathbf{A}^H\mathbf{A})^{-1}\mathbf{A}^H\),

$$
\mathrm{CRB}_{det}(\boldsymbol\theta) = \frac{\sigma^2}{2L}
\left\{\mathrm{Re}\left[(\mathbf{D}^H\mathbf{P}_A^\perp\mathbf{D})\odot\hat{\mathbf{P}}^T\right]\right\}^{-1}.
$$

For one source on a ULA this reduces to

$$
\mathrm{var}(\hat\theta) \ge \frac{6}{L\cdot\mathrm{SNR}\cdot N(N^2-1)\,(kd\cos\theta)^2},
$$

so the error falls as \(1/\sqrt{L\cdot\mathrm{SNR}}\), roughly as \(N^{-3/2}\) with
array size, and grows toward endfire. MUSIC and ESPRIT approach the bound above a
threshold SNR; below it, outliers make the error jump. ArrayLab also provides the
stochastic CRB, which is never smaller than the deterministic one.

## MVDR: adaptive nulling

The minimum-variance distortionless-response (MVDR, Capon) beamformer chooses the weights
that minimize the output power while keeping unit gain toward the target:

$$
\min_{\mathbf{w}}\ \mathbf{w}^H\mathbf{R}\mathbf{w}\ \ \text{s.t.}\ \ \mathbf{w}^H\mathbf{a}_s = 1
\quad\Rightarrow\quad
\mathbf{w}_{\text{MVDR}} = \frac{\mathbf{R}^{-1}\mathbf{a}_s}{\mathbf{a}_s^H\mathbf{R}^{-1}\mathbf{a}_s}.
$$

The only way to reduce output power without touching the target is to cancel everything
else, so the beamformer automatically places deep nulls on strong interferers. With
\(\mathbf{R}\) estimated from \(L\) snapshots, the mean SINR loss relative to the optimum
is \((L+2-N)/(L+1)\) (Reed, Mallett and Brennan), about 3 dB at \(L = 2N\). LCMV
generalizes the single constraint to several, \(\mathbf{C}^H\mathbf{w} = \mathbf{f}\).

## Impairments

Interference depends on phase, and real hardware gets the phase slightly wrong.

- **Random gain and phase errors** \(g_n = (1+\delta a_n)e^{\,j\delta\phi_n}\) act like a
  random phase screen on the aperture. They scatter a fraction of the power into an
  average sidelobe floor
  \(\overline{SL} \approx \sigma^2\sum|w_n|^2/|\sum w_n|^2\) with
  \(\sigma^2 = \sigma_a^2 + \sigma_\phi^2\), and they fill in nulls. Low-sidelobe designs
  hit this floor first.
- **Phase quantization.** A \(b\)-bit phase shifter rounds each phase to a multiple of
  \(2\pi/2^b\). On a steered beam the rounding error is a periodic sawtooth across the
  aperture, a weak grating of its own, and it radiates quantization lobes of peak level
  about \(2^{-2b}\), that is \(-6.02\,b\) dB. Randomizing the rounding (dither) breaks
  the periodicity and spreads that energy into a lower floor.
- **Mutual coupling.** Each element re-radiates part of what its neighbours receive, so
  the true manifold is \(\mathbf{C}\mathbf{a}\) with \(\mathbf{C}\) a banded Toeplitz
  matrix. Unknown coupling biases DOA estimates; known coupling can be inverted.
- **Element failures** set \(g_n = 0\): holes in the aperture that raise the sidelobes and
  cost gain, much like missing slits in a grating.

The [impairments guide](guide/impairments.md) shows each of these, and calibration from a
known source, in code.
