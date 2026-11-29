// Plain-language glossary for the ArrayLab UI. Each `text` is 1–3 sentences: the physics
// picture first, then what the control or metric means in the app. `short` (optional) is a
// one-liner used under a <select> to explain the currently chosen option.
// Audience: physics graduates who know waves, Fourier optics, linear algebra and noise,
// but not RF / antenna / signal-processing jargon.
//
// Pure ES module (no JSX) so scripts/check-glossary.mjs and scripts/tooltips.mjs can import it.

export const glossary = {
  // ---------------------------------------------------------------- views
  'tab-pattern': {
    title: 'Pattern view',
    text: 'Shows how strongly the array transmits (or, equivalently, receives) in each direction: the far-field interference pattern of all elements added together. Change the layout, weights and imperfections on the left and watch the beam, its width and its sidelobes respond.',
  },
  'tab-adaptive': {
    title: 'Adaptive nulling',
    text: 'The array learns its weights from received data so that it keeps listening toward a wanted source while steering deep zeros (nulls) of its pattern onto strong interferers. This view compares that learned beam with the plain, fixed beam.',
  },
  'tab-doa': {
    title: 'DOA view',
    text: 'Direction finding: from noisy samples recorded at each element, estimate the directions several unknown plane waves arrive from. Several classic estimators are run on the same data so you can compare their resolution and accuracy.',
  },

  // ---------------------------------------------------------------- array & steering
  array: {
    title: 'Phased array',
    text: 'A set of small antennas whose signals are added with chosen amplitudes and phase delays, like a programmable diffraction grating. Changing the phases tilts the wavefront the array prefers, so the beam is steered electronically with nothing moving.',
  },
  geometry: {
    title: 'Array geometry',
    text: 'Where the elements sit in space: on a line (ULA), on a rectangular grid (URA) or on a ring (UCA). The pattern is set by the geometry together with the weights, because it is the interference of waves from those positions.',
  },
  ula: {
    title: 'ULA (uniform linear array)',
    short: 'N elements equally spaced along a line; steers in one angle and is symmetric around the line.',
    text: 'N elements equally spaced along a straight line, the radio version of a 1D diffraction grating. It can only tell angles apart along its own axis, so its pattern is the same on any cone around the line.',
  },
  ura: {
    title: 'URA (uniform rectangular array)',
    short: 'Nx × Ny elements on a rectangular grid; steers in both θ and φ.',
    text: 'Nx × Ny elements on a rectangular grid, like a 2D grating. It forms a pencil beam that can be steered in both elevation θ and azimuth φ.',
  },
  uca: {
    title: 'UCA (uniform circular array)',
    short: 'Elements equally spaced around a ring; the same beam shape at every azimuth.',
    text: 'Elements equally spaced around a ring. The geometry looks the same from every azimuth, so the beam keeps its shape when steered around in φ, but its sidelobes are higher than a filled aperture of the same size.',
  },
  'n-elements': {
    title: 'N elements',
    text: 'The number of antennas in the array. More elements make a longer aperture, so the beam gets narrower (width ∝ 1/N) and the peak gain grows roughly ∝ N.',
  },
  'nx-ny': {
    title: 'Nx, Ny',
    text: 'Number of elements along x and along y in the rectangular grid. The beam width along each axis scales as 1/(N·d) for that axis.',
  },
  element: {
    title: 'Element',
    text: 'One individual antenna in the array, the analogue of one slit in a grating. Its own directional response (the element pattern) multiplies the interference pattern of the whole array.',
  },
  'elements-working': {
    title: 'Elements (working / total)',
    text: 'How many elements are contributing to the pattern. Failed elements are switched off, which leaves holes in the aperture and raises the sidelobes.',
  },
  spacing: {
    title: 'Spacing d/λ',
    text: 'Distance between neighbouring elements in wavelengths. As with a grating, a larger spacing gives a longer aperture for a given N (narrower beam), but above about half a wavelength extra copies of the main beam, grating lobes, can appear in real space.',
  },
  'spacing-arc': {
    title: 'Spacing d/λ (arc)',
    text: 'For the ring array: the distance between neighbouring elements measured along the circle, in wavelengths. Together with N it sets the ring radius, and so the beam width.',
  },
  steering: {
    title: 'Steering',
    text: 'Pointing the beam by giving each element a phase delay that cancels the path difference for a plane wave from the chosen direction. All contributions then add in phase there, just like tilting the incident wave on a grating moves the zeroth order.',
  },
  theta0: {
    title: 'Steering angle θ₀',
    text: 'The direction the main beam is pointed at, measured from broadside (the array normal). The app applies a linear phase ramp of 2π(d/λ)·sinθ₀ per element so waves from θ₀ add in phase.',
  },
  phi0: {
    title: 'Azimuth φ₀',
    text: 'For 2D arrays: the azimuthal angle of the beam direction around the array normal, measured in the array plane from the x axis. Together with θ₀ it fixes the beam point in uv-space.',
  },
  broadside: {
    title: 'Broadside',
    text: 'The direction perpendicular to the array (θ = 0°), where waves reach every element at the same time. This is where the beam is narrowest and the gain highest.',
  },
  endfire: {
    title: 'Endfire',
    text: 'The direction along the array axis (θ = ±90° for a line array). A beam steered toward endfire gets much wider, because the aperture seen from that direction shrinks as cosθ.',
  },
  'steering-vector': {
    title: 'Steering vector a(θ)',
    text: 'The list of complex phase factors exp(i·2π·x_n·sinθ/λ) that a unit plane wave from direction θ produces across the elements. It is the basic building block of every beamformer and direction-finding method here.',
  },

  // ---------------------------------------------------------------- shaping
  taper: {
    title: 'Amplitude taper',
    short: 'Weights that fade toward the array edges to trade beam width for lower sidelobes.',
    text: 'Weights that fade element amplitudes toward the edges of the array, exactly like apodization, softening the edges of a diffraction slit. Softer edges lower the sidelobes at the cost of a wider main beam and a little lost gain; on the rectangular array the same taper is applied along x and along y (separable).',
  },
  uniform: {
    title: 'Uniform',
    short: 'All elements equal: narrowest beam and highest gain, but the first sidelobe is only −13 dB.',
    text: 'Every element gets the same weight, the equivalent of a hard-edged slit. It gives the narrowest beam and the most gain, but the sinc-like pattern has a first sidelobe only 13.3 dB below the peak.',
  },
  hamming: {
    title: 'Hamming',
    short: 'Raised-cosine taper on a small pedestal: sidelobes near −43 dB, beam about 1.5× wider.',
    text: 'A raised-cosine taper sitting on a small pedestal (0.54 − 0.46·cos), tuned to cancel the first sidelobe. Sidelobes drop to about −43 dB while the beam widens by roughly 1.5×.',
  },
  hann: {
    title: 'Hann',
    short: 'Full cosine² taper to zero at the edges: sidelobes start near −31 dB and fall off quickly.',
    text: 'A cosine-squared taper that goes all the way to zero at the edges. The first sidelobe is about −31 dB and later ones fall off quickly, with a beam about 1.6× wider than uniform.',
  },
  taylor: {
    title: 'Taylor',
    short: 'Holds the first n̄ − 1 sidelobes near the chosen level, then lets the rest decay; a near-optimal trade.',
    text: 'A taper designed to hold the first few sidelobes near a chosen level and let the far ones decay, giving almost the narrowest beam possible for that sidelobe level. You set the target sidelobe level (SLL) and n̄.',
  },
  nbar: {
    title: 'n̄ (Taylor)',
    text: 'How many sidelobes on each side the Taylor taper keeps close to the chosen level before letting them decay. Larger n̄ gives a slightly narrower beam and higher efficiency; too large for a small array makes the weights rise at the edges.',
  },
  chebyshev: {
    title: 'Chebyshev (Dolph)',
    short: 'Every sidelobe exactly at the chosen level: the narrowest possible beam for that level.',
    text: 'The Dolph–Chebyshev taper puts every sidelobe at exactly the chosen level, which gives the narrowest main beam any taper can have for that sidelobe level. The price is that far sidelobes do not decay, so a lot of total power sits in them.',
  },
  sll: {
    title: 'Sidelobe level (SLL)',
    text: 'The design target for how far below the main-beam peak the sidelobes should sit, in dB. Asking for lower sidelobes always widens the main beam: it is the same trade as apodizing a slit.',
  },
  sidelobe: {
    title: 'Sidelobe',
    text: 'Any secondary maximum of the pattern outside the main beam, like the side fringes of single-slit diffraction. Sidelobes let in interference from unwanted directions, so designers try to keep them low.',
  },
  'element-pattern': {
    title: 'Element pattern',
    text: 'The directional response of a single antenna. The full pattern is the element pattern times the array factor (pattern multiplication), just as a grating pattern is the single-slit envelope times the multi-slit interference term.',
  },
  isotropic: {
    title: 'Isotropic',
    short: 'An idealised point radiator, equally strong in every direction: you see the pure array factor.',
    text: 'An idealised point radiator with the same strength in every direction. It does not exist physically, but it isolates the array factor, and it is the reference for dBi.',
  },
  'short-dipole': {
    title: 'Short dipole',
    short: 'A wire much shorter than λ: pattern ∝ sin of the angle from the wire, zero along the wire.',
    text: 'A wire much shorter than a wavelength carrying an oscillating current, like an oscillating electric dipole. Its field goes as the sine of the angle from the wire, so nothing is radiated along the wire axis (here the x axis).',
  },
  'halfwave-dipole': {
    title: 'Half-wave dipole',
    short: 'A λ/2 wire: like a short dipole but a slightly narrower doughnut; still zero along the wire.',
    text: 'A wire half a wavelength long, the most common simple antenna. Its pattern is a slightly narrower doughnut than the short dipole, cos(π/2·cosψ)/sinψ for angle ψ from the wire, and it is still zero along the wire (here the x axis).',
  },
  cosn: {
    title: 'cosⁿθ element (patch-like)',
    short: 'Element gain ∝ cosⁿθ: strongest at broadside, weaker toward endfire, like a patch over a ground plane.',
    text: 'A simple model for an element that radiates mostly forward, such as a flat patch above a metal ground plane: field ∝ cosⁿθ from broadside. Larger n means a more forward-looking element, so the steered beam loses more gain at large θ₀.',
  },

  // ---------------------------------------------------------------- impairments
  impairments: {
    title: 'Impairments',
    text: 'Real hardware does not apply exactly the weights you ask for. These controls add the common errors (coarse phase steps, random gain and phase errors, dead elements) so you can see how they fill in nulls and raise sidelobes.',
  },
  'phase-bits': {
    title: 'Phase-shifter bits',
    text: 'Each element can only apply phases in steps of 360°/2ᴮ, where B is the number of control bits. The rounding error repeats regularly across the array and creates quantization lobes, roughly 6 dB lower for each extra bit; "Off" uses exact phases.',
  },
  'quantization-lobe': {
    title: 'Quantization lobe',
    text: 'A spurious beam caused by phase rounding: the rounding error is a periodic sawtooth across the aperture, and like a grating it diffracts power into a definite direction. Its peak is roughly −6 dB per phase bit relative to the main beam.',
  },
  dither: {
    title: 'Dither',
    text: 'Add a random offset to each element’s phase before rounding, so the rounding errors become random instead of periodic. The concentrated quantization lobes are smeared into a lower, flat sidelobe floor.',
  },
  'gain-error': {
    title: 'Gain error σ',
    text: 'Random amplitude errors on each element, with standard deviation σ in dB. Like random roughness on a grating, they scatter a little power into all directions and raise the average sidelobe floor and fill in nulls.',
  },
  'phase-error': {
    title: 'Phase error σ',
    text: 'Random phase errors on each element, with standard deviation σ in degrees, for example from cable lengths or temperature. They behave like a random wavefront error (Ruze-type loss): the peak drops and the sidelobe floor rises.',
  },
  'failed-elements': {
    title: 'Failed elements',
    text: 'The fraction of elements switched off at random. Holes in the aperture lower the gain and raise the sidelobes, but the beam still points in the same place.',
  },

  // ---------------------------------------------------------------- pattern & metrics
  'array-factor': {
    title: 'Array factor',
    text: 'The interference sum Σ wₙ·exp(i k·rₙ) over the elements, for point-like elements: the multi-slit interference term. For a line array with equal spacing it is the discrete Fourier transform of the weights.',
  },
  pattern: {
    title: 'Pattern (normalized, dB)',
    text: 'Radiated power versus direction, divided by its peak so the main beam sits at 0 dB. By reciprocity the same curve describes how sensitive the array is to waves arriving from each direction.',
  },
  db: {
    title: 'Decibel (dB)',
    text: 'A logarithmic power ratio: 10·log10(P/P_ref). So −3 dB is about half the power, −10 dB is 10 %, −20 dB is 1 % and −30 dB is 0.1 %; amplitude ratios use 20·log10.',
  },
  dbi: {
    title: 'dBi',
    text: 'Decibels relative to an isotropic radiator, a source that spreads power equally in all directions. 20 dBi means the beam peak is 100 times more intense than if the same power were spread evenly.',
  },
  directivity: {
    title: 'Directivity',
    text: 'Peak radiated intensity divided by the intensity averaged over all directions: a measure of how much the array concentrates power into its beam. For a line array at half-wavelength spacing it is close to N, and it is reduced by tapering, errors and failed elements.',
  },
  hpbw: {
    title: 'HPBW (half-power beamwidth)',
    text: 'Width of the main beam between the two points where power falls to half the peak (−3 dB). For a uniform line array it is about 0.886·λ/(N·d) radians at broadside and widens as 1/cosθ₀ when the beam is steered.',
  },
  fnbw: {
    title: 'FNBW (first-null beamwidth)',
    text: 'Width of the main beam between the first zeros on either side, like the width of the central diffraction maximum. For a uniform line array at broadside it is 2·λ/(N·d) radians; tapering widens it.',
  },
  psll: {
    title: 'Peak sidelobe level',
    text: 'The highest point of the pattern outside the main beam, in dB relative to the peak. About −13 dB for uniform weights; it turns red above −10 dB, for example when a grating lobe appears.',
  },
  'taper-efficiency': {
    title: 'Taper efficiency',
    text: 'The gain a taper keeps compared with uniform weights: |Σw|² / (N·Σ|w|²). It is 100 % for uniform weights and drops as the taper gets stronger, which is the cost of lower sidelobes.',
  },
  'grating-lobe': {
    title: 'Grating lobe',
    text: 'A full-strength copy of the main beam, the array’s higher diffraction order. For a line array one appears in real space when d > λ/(1 + |sinθ₀|), so half-wavelength spacing is always safe and wider spacing limits how far you can steer.',
  },
  'visible-space': {
    title: 'Visible region',
    text: 'The set of directions that correspond to real propagating waves: the unit disc u² + v² ≤ 1 in uv-space. Pattern features outside it are evanescent and do not radiate, so a grating lobe only matters once it moves inside.',
  },
  'uv-plane': {
    title: 'uv-plane (direction cosines)',
    text: 'Directions plotted as u = sinθ·cosφ and v = sinθ·sinφ, the transverse components of the unit propagation vector. In these coordinates a planar array’s pattern is the 2D Fourier transform of its aperture weights, so steering simply shifts the pattern without changing its shape.',
  },
  'pattern-cut': {
    title: 'Pattern cut',
    text: 'A 1D slice of the 3D pattern along one plane, here at fixed azimuth φ through the beam. Negative θ on the axis means the opposite azimuth, φ + 180°.',
  },
  'polar-cut': {
    title: 'Polar plot',
    text: 'The same pattern cut drawn with angle as the polar angle and dB as the radius, so you can see the beam and sidelobes pointing in their actual directions. 0° (broadside) is at the top.',
  },

  // ---------------------------------------------------------------- adaptive
  target: {
    title: 'Target',
    text: 'The wanted signal, arriving as a plane wave from a known direction. The adaptive beamformer is constrained to keep unit gain toward it.',
  },
  jammer: {
    title: 'Jammer (interference)',
    text: 'An unwanted source, usually much stronger than the target, arriving from another direction. Adaptive beamforming steers pattern nulls onto it; up to N − 1 jammers can be nulled independently.',
  },
  'jammer-angle': {
    title: 'Jammer angle',
    text: 'Direction the interference arrives from, measured from broadside. A jammer close to the target (inside the main beam) cannot be nulled without also hurting the target.',
  },
  jnr: {
    title: 'JNR (jammer-to-noise ratio)',
    text: 'Power of the jammer compared with the receiver noise power, per element, in dB. A 40 dB jammer is 10 000 times stronger than the noise, so even a −30 dB sidelobe lets a lot of it through.',
  },
  snr: {
    title: 'SNR (signal-to-noise ratio)',
    text: 'Signal power divided by noise power, in dB, here measured at a single element before any combining. Combining N elements coherently improves it by up to a factor N (10·log10 N dB).',
  },
  noise: {
    title: 'Noise',
    text: 'Random thermal fluctuations added independently at each element, modelled as white complex Gaussian noise of power σ². It sets the floor that all signals are compared against.',
  },
  snapshots: {
    title: 'Snapshots L',
    text: 'The number of time samples recorded at all elements at once, each a vector of N complex amplitudes. More snapshots give a more accurate estimate of the covariance matrix, like averaging more frames of a noisy measurement.',
  },
  'training-data': {
    title: 'Training data',
    text: 'The recorded snapshots the adaptive beamformer learns its weights from. Ideally they contain only the interference and noise, so the algorithm learns what to suppress without seeing the target.',
  },
  covariance: {
    title: 'Covariance matrix R',
    text: 'The N × N matrix of correlations E[x xᴴ] between element signals, estimated by averaging x xᴴ over the snapshots. Its eigenvectors and eigenvalues reveal how many plane waves are present and from where.',
  },
  mvdr: {
    title: 'MVDR (minimum-variance distortionless response)',
    text: 'Chooses weights that minimize the total output power while keeping exactly unit gain toward the target: w = R⁻¹a / (aᴴR⁻¹a). Since the target cannot be reduced, the only way to lower the output is to put deep nulls on the interferers.',
  },
  quiescent: {
    title: 'Quiescent / delay-and-sum',
    text: 'The fixed, non-adaptive beam: delay each element to line up the target’s wavefront and add them all equally. It ignores the interference, so jammers leak in through its ordinary sidelobes.',
  },
  'diagonal-loading': {
    title: 'Diagonal loading',
    text: 'Add a small constant δ to the diagonal of the estimated covariance (R + δI), as if extra white noise were present. This regularizes the matrix inverse, stabilizes the weights when snapshots are few, and limits target self-cancellation; too much loading turns MVDR back into delay-and-sum.',
  },
  'loading-level': {
    title: 'Loading δ / σ²',
    text: 'The diagonal-loading level relative to the noise power per element, in dB. Around 0–10 dB is typical: enough to tame noisy small eigenvalues, small compared with strong jammers so they are still nulled.',
  },
  'self-cancellation': {
    title: 'Target in training data (self-cancellation)',
    text: 'If the target is also present in the training data, MVDR sees it as just another source to suppress. Any small mismatch between assumed and true direction, plus finite-sample error, then lets MVDR partly null the very signal it should keep; diagonal loading reduces this.',
  },
  sinr: {
    title: 'SINR',
    text: 'Signal-to-interference-plus-noise ratio at the beamformer output: target power divided by everything else that gets through, in dB. It is the figure of merit for a beamformer facing jammers.',
  },
  'mvdr-sinr': {
    title: 'MVDR SINR',
    text: 'Output SINR achieved by the MVDR weights learned from the finite training data in this run. Compare it with the optimum to see what finite data costs.',
  },
  'sinr-opt': {
    title: 'Optimum SINR',
    text: 'The best possible output SINR, reached with MVDR weights computed from the true (infinitely averaged) interference-plus-noise covariance: σₛ²·aᴴR⁻¹a. No linear beamformer can do better.',
  },
  'sinr-loss': {
    title: 'Loss vs optimum',
    text: 'How many dB the learned MVDR SINR falls short of the optimum. It comes from estimating the covariance from only L snapshots, and is turned red when worse than −3 dB.',
  },
  'quiescent-sinr': {
    title: 'Quiescent SINR',
    text: 'Output SINR of the plain delay-and-sum beam. The gap to MVDR SINR shows how much adaptive nulling gains against these jammers.',
  },
  rmb: {
    title: 'RMB expected loss',
    text: 'The Reed–Mallett–Brennan result: with target-free training and no loading, the average SINR loss is (L + 2 − N)/(L + 1). About L ≈ 2N snapshots are needed to be within 3 dB of optimum.',
  },
  'null-depth': {
    title: 'Null depth at a jammer',
    text: 'The adapted pattern level in the jammer’s direction, relative to the target response. More negative is better; the hover hint gives the fixed beam’s level there for comparison.',
  },
  response: {
    title: 'Response re. target',
    text: 'Beam pattern in dB relative to the gain toward the target, so 0 dB at the target. Values far below 0 dB at a jammer angle are nulls.',
  },

  // ---------------------------------------------------------------- DOA
  doa: {
    title: 'DOA (direction of arrival)',
    text: 'The angle a plane wave comes from. DOA estimation infers these angles from the relative phases the waves produce across the elements, much as a grating spectrometer infers wavelengths from fringe positions.',
  },
  sources: {
    title: 'Sources',
    text: 'The independent plane waves hitting the array, each from its own direction. A line array of N elements can resolve at most N − 1 of them with the subspace methods.',
  },
  source: {
    title: 'Source direction',
    text: 'True direction of this plane wave, measured from broadside. Move two sources closer than about one beamwidth to see which methods can still separate them.',
  },
  'true-doa': {
    title: 'True directions',
    text: 'The directions the simulated sources really come from, shown as dotted green lines on the plot. The estimates below are compared with these.',
  },
  'spatial-spectrum': {
    title: 'Spatial spectrum',
    text: 'A function of angle whose peaks mark where waves come from: the angular analogue of a power spectrum. Each method builds it differently from the covariance matrix, and its peaks give the DOA estimates.',
  },
  bartlett: {
    title: 'Bartlett',
    text: 'Steer an ordinary delay-and-sum beam to each angle and record the output power, aᴴRa. Simple and robust, but two sources closer than about one beamwidth (the diffraction limit) merge into one peak.',
  },
  capon: {
    title: 'Capon',
    text: 'At each angle, use the MVDR beam that passes that direction while suppressing everything else, and record its output power 1/(aᴴR⁻¹a). Its peaks are sharper than Bartlett because other sources are nulled rather than leaking in through sidelobes.',
  },
  music: {
    title: 'MUSIC',
    text: 'Splits the covariance eigenvectors into a signal subspace (largest eigenvalues) and a noise subspace; true source steering vectors are orthogonal to the noise subspace, so 1/‖Eₙᴴa‖² peaks sharply there. It resolves sources well inside the diffraction limit but needs the right source count and an accurate array model, and its peak heights are not powers.',
  },
  'root-music': {
    title: 'Root-MUSIC',
    text: 'The same orthogonality idea as MUSIC, but for a uniform line array it is written as a polynomial whose roots near the unit circle give the angles directly. No angle grid is searched, so the estimates are not limited by grid spacing.',
  },
  esprit: {
    title: 'ESPRIT',
    text: 'Uses the fact that a uniform line array contains two identical sub-arrays shifted by one spacing, so each wave picks up a fixed phase factor between them. Solving a small eigenvalue problem on the signal subspace gives those phase factors, and hence the angles, in closed form. ArrayLab uses sub-arrays shifted by about N/3 elements (a longer baseline, like a wider interferometer), which brings it close to the Cramér–Rao bound.',
  },
  mdl: {
    title: 'MDL (counting sources)',
    text: 'Minimum Description Length: an information-theoretic test that decides how many covariance eigenvalues stand significantly above the equal noise eigenvalues, i.e. how many sources there are (the model order). It is consistent as L grows; the hover hint also shows AIC, which tends to over-count.',
  },
  aic: {
    title: 'AIC',
    text: 'Akaike Information Criterion: another penalized-likelihood rule for the number of sources. It penalizes extra sources less than MDL, so it tends to over-estimate the count.',
  },
  subspace: {
    title: 'Signal and noise subspaces',
    text: 'With K sources, the covariance matrix has K large eigenvalues whose eigenvectors span the same space as the sources’ steering vectors; the remaining N − K eigenvectors only contain noise. Subspace methods (MUSIC, Root-MUSIC, ESPRIT) exploit this split.',
  },
  coherent: {
    title: 'Coherent sources (multipath)',
    text: 'Fully correlated waves, such as a signal and its echo off a wall, which differ only by a fixed complex factor. They act like one source in the covariance (its source part loses rank), so subspace methods fail unless spatial smoothing is used.',
  },
  'spatial-smoothing': {
    title: 'Spatial smoothing',
    short: 'Average covariances of overlapping sub-arrays to decorrelate coherent sources.',
    text: 'Average the covariance matrices of several overlapping, identical sub-arrays. Each sub-array sees the coherent waves with different relative phases, so the average restores the rank, at the cost of a smaller effective aperture.',
  },
  'no-smoothing': {
    title: 'No smoothing',
    short: 'Use the full-array sample covariance as is: best resolution, but fails on coherent sources.',
    text: 'Use the full-array sample covariance unchanged. This keeps the full aperture but fails for coherent sources.',
  },
  'forward-smoothing': {
    title: 'Forward smoothing',
    short: 'Average over sliding sub-arrays; restores rank for coherent sources but shrinks the aperture.',
    text: 'Spatial smoothing with sub-arrays slid forward along the array. To separate K coherent sources it needs at least K sub-arrays.',
  },
  'forward-backward': {
    title: 'Forward–backward averaging',
    short: 'Also averages the reversed, conjugated array: twice the averaging, smaller aperture loss.',
    text: 'Also average with the array read backwards and complex-conjugated, which a uniform line array allows because it is symmetric. This doubles the effective number of averages, so fewer sub-arrays are needed and less aperture is lost.',
  },
  crb: {
    title: 'Cramér–Rao bound',
    text: 'The smallest variance any unbiased estimator can achieve, equal to the inverse of the Fisher information in the data. It shrinks with more snapshots, higher SNR and a longer aperture, and good DOA methods approach it at high SNR.',
  },
};

// Label text (as it appears in the UI) -> glossary key. Matching is case-insensitive and
// whitespace-normalized; a trailing "(…)" is stripped as a fallback.
export const LABEL_TERMS = {
  // groups
  geometry: 'geometry',
  steering: 'steering',
  taper: 'taper',
  'element pattern': 'element-pattern',
  impairments: 'impairments',
  'array (ula)': 'ula',
  target: 'target',
  jammers: 'jammer',
  'training data': 'training-data',
  sources: 'sources',
  // pattern controls
  'array geometry': 'geometry',
  nx: 'nx-ny',
  ny: 'nx-ny',
  'n elements': 'n-elements',
  'spacing d/λ': 'spacing',
  'spacing d/λ (arc)': 'spacing-arc',
  'θ₀': 'theta0',
  'φ₀': 'phi0',
  'amplitude taper': 'taper',
  'n̄': 'nbar',
  'sidelobe level': 'sll',
  element: 'element',
  'phase-shifter bits': 'phase-bits',
  'dither the quantization': 'dither',
  'gain error σ': 'gain-error',
  'phase error σ': 'phase-error',
  'failed elements': 'failed-elements',
  // pattern metrics
  directivity: 'directivity',
  hpbw: 'hpbw',
  fnbw: 'fnbw',
  'peak sidelobe': 'psll',
  'taper efficiency': 'taper-efficiency',
  elements: 'elements-working',
  // option texts
  ula: 'ula',
  ura: 'ura',
  uca: 'uca',
  uniform: 'uniform',
  hamming: 'hamming',
  hann: 'hann',
  taylor: 'taylor',
  chebyshev: 'chebyshev',
  isotropic: 'isotropic',
  'short dipole': 'short-dipole',
  'half-wave dipole': 'halfwave-dipole',
  'cosⁿθ': 'cosn',
  none: 'no-smoothing',
  forward: 'forward-smoothing',
  'forward–backward': 'forward-backward',
  // adaptive
  'target angle': 'target',
  'target snr': 'snr',
  jnr: 'jnr',
  'snapshots l': 'snapshots',
  'diagonal loading': 'diagonal-loading',
  'loading δ / σ²': 'loading-level',
  'target present in training data': 'self-cancellation',
  'mvdr sinr': 'mvdr-sinr',
  'optimum sinr': 'sinr-opt',
  'loss vs optimum': 'sinr-loss',
  'quiescent sinr': 'quiescent-sinr',
  'rmb expected loss': 'rmb',
  // doa
  'number of sources': 'sources',
  snr: 'snr',
  'coherent sources': 'coherent',
  'spatial smoothing': 'spatial-smoothing',
  'mdl source count': 'mdl',
  true: 'true-doa',
  music: 'music',
  'root-music': 'root-music',
  esprit: 'esprit',
};

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/** Glossary key for a UI label, or null. */
export function termFor(label) {
  if (typeof label !== 'string') return null;
  const n = norm(label);
  if (LABEL_TERMS[n]) return LABEL_TERMS[n];
  const stripped = n.replace(/\s*\([^)]*\)\s*$/, '');
  return LABEL_TERMS[stripped] || null;
}

/** One-line description for help text under a select: `short`, else the first sentence. */
export function shortText(key) {
  const e = glossary[key];
  if (!e) return '';
  if (e.short) return e.short;
  const m = e.text.match(/^.*?[.!?](\s|$)/);
  return m ? m[0].trim() : e.text;
}
