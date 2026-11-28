# Demo video script (2–3 minutes)

A shot list and narration for a short screen-recorded demo. Record the browser app at
1080p, using the screen recorder of your choice. Times are approximate.

| # | Time | Screen | Narration (spoken) |
|---|---|---|---|
| 1 | 0:00–0:15 | Web app header, Pattern tab, 16-element ULA at broadside | "This is ArrayLab, a phased-array simulator I wrote from scratch in NumPy. It runs entirely in the browser through WebAssembly, using the same tested Python code as the library." |
| 2 | 0:15–0:40 | Drag the steering slider from 0° to 60°. Point at the HPBW metric. | "A phased array is a diffraction grating you can reprogram. Steering is just a phase ramp across the elements. As I scan, the beam widens by one over cos θ, because the aperture looks foreshortened." |
| 3 | 0:40–1:00 | Set d/λ = 0.8 and scan past ~14°. The grating-lobe warning appears. | "Space the elements more than half a wavelength apart and the higher diffraction orders come into view as grating lobes. That's spatial aliasing: half-wavelength spacing is the Nyquist rate." |
| 4 | 1:00–1:20 | Switch tapers: uniform → Taylor −35 dB → Chebyshev −35 dB. Point at the PSLL and HPBW values. | "Tapering is apodization. Lower sidelobes cost beamwidth and efficiency. Every one of these patterns is validated against closed-form results to better than 0.01 dB." |
| 5 | 1:20–1:35 | Phase bits = 3, then toggle dither. | "Real phase shifters have a few bits. The periodic rounding error creates quantization lobes near −6 dB per bit, and random dithering spreads them into a floor." |
| 6 | 1:35–2:00 | Adaptive tab: drag a jammer, then toggle 'target in training data'. | "MVDR minimizes output power with unit gain on the target, so deep nulls form on the jammers automatically. If the target leaks into the training data, it gets cancelled too, and diagonal loading is the fix." |
| 7 | 2:00–2:30 | DOA tab: two sources 6° apart, SNR 10 dB. Show Bartlett vs MUSIC. Toggle coherent, then FB smoothing. | "For direction finding, a scanned beam can't separate sources closer than its width. MUSIC uses the noise subspace and resolves them. Coherent multipath breaks MUSIC, and spatial smoothing restores it." |
| 8 | 2:30–2:50 | Report PDF: the RMSE vs SNR figure. | "In Monte Carlo runs, MUSIC and ESPRIT track the Cramér–Rao bound to within 1 dB above threshold. Classic ESPRIT doesn't: it's almost 4 dB off at ten elements, so I use a larger subarray shift with ambiguity resolution." |
| 9 | 2:50–3:00 | GitHub README | "Code, tests, docs and the full report are on GitHub." |

Before recording:

- Use a fresh browser profile and wait for "Python ready", which takes about 7 s on a cold load.
- Use a light theme and zoom the browser to 110 % so the slider values are readable.
- Keep the cursor still while narrating numbers.
