# ArrayLab web app

A static browser app that runs the real `arraylab` Python package in
[Pyodide](https://pyodide.org) (v0.26.4, loaded from jsDelivr) inside a Web Worker.
There is no backend: `npm run build` produces plain files in `dist/` that can be served from
any sub-path (for example GitHub Pages), because `vite.config.js` uses `base: './'`.

Three views:

- **Pattern**: ULA / URA / UCA, tapers, element patterns, phase quantization, gain and phase errors, failed elements. Shows a rectangular and polar cut (ULA) or a uv-space heatmap plus the φ₀ cut (URA, UCA), and the metrics with the Python compute time.
- **Adaptive nulling**: MVDR from simulated training data compared with delay-and-sum, plus SINR against the optimum.
- **DOA**: Bartlett, Capon and MUSIC spectra; MUSIC, Root-MUSIC and ESPRIT estimates; the MDL source count.

## Requirements

- Node 18 or later and npm
- Python 3.11 or later with `build` installed (`pip install build`), used to package the wheel

## Run it

```bash
npm install
npm run dev       # predev builds the wheel into public/wheels/, then starts Vite
npm run build     # prebuild builds the wheel, then writes the static site to dist/
npm run preview   # serves dist/ locally
```

`scripts/build-wheel.sh` runs `python -m build --wheel` in the project folder. It copies
`arraylab-*.whl` into `public/wheels/` and writes `public/wheels/manifest.json`. The worker reads the
manifest, fetches the wheel and unpacks it into Pyodide's site-packages. Set `PYTHON=...` to use a
different interpreter.

## Benchmark

```bash
npm run build
npm run bench                                  # 20 runs per case
node scripts/bench.mjs --runs 50 --shots /tmp/shots   # also save screenshots of each view
```

`scripts/bench.mjs` needs Playwright with Chromium available to `require('playwright')`.
It starts `vite preview`, waits for Pyodide, and calls the worker through `window.__arraylab.call`.
It prints median and p90 times for the worker-side Python time (`ms`) and for the round trip.
The budgeted cases are the 8×8 URA uv pattern and the 64-element ULA cut, each with a 50 ms budget.
The script exits with code 2 if either median is over budget.

## Glossary tooltips

Technical labels (controls, metrics, select options, plot legends) are glossary terms: a dotted
underline plus ⓘ. Hover or focus shows a short explanation on desktop; tap toggles it on touch
devices (tap outside or Esc closes). The text is written for a physics graduate who has not met
RF or signal-processing jargon.

- `src/glossary.js`: the entries (`{ title, text, short? }`) and `LABEL_TERMS`, a label-to-key map.
  The shared controls in `src/controls.jsx` take an optional `term` prop; without it the label text
  is looked up in `LABEL_TERMS` (case-insensitive, a trailing "(…)" ignored), and `term={false}`
  turns it off. Selects show a one-line help text for the selected option.
- `src/Term.jsx`: `<Term k="hpbw">HPBW</Term>`, a `<button>` with a `role="tooltip"` popover in a
  portal (fixed position, flips above/below, clamped to the viewport; one open at a time).
- `npm run check:glossary` (`scripts/check-glossary.mjs`, also run by `prebuild`) fails if any
  `<Term k>`, `term=` or `LABEL_TERMS` key is missing from the glossary, and prints the term count.
- `npm run test:tooltips` (`scripts/tooltips.mjs`, needs Playwright and a built `dist/`) checks
  desktop hover, focus and Esc, mobile tap (iPhone 13 emulation), viewport fit, no horizontal
  scroll and at least 8 terms per view. It prints PASS/FAIL per check and exits 1 on failure.
  `--shots DIR` saves `tip-desktop-light.png`, `tip-desktop-dark.png` and `tip-mobile.png`.

## Layout

```
index.html            entry page
vite.config.js        base './', ES-module worker
scripts/build-wheel.sh
scripts/bench.mjs
scripts/check-glossary.mjs, scripts/tooltips.mjs
src/main.jsx, App.jsx header, tabs, Pyodide boot state
src/worker.js         Pyodide worker: {id, cmd, params} -> {id, result, ms}
src/compute.js        worker client + useCompute hook (60 ms debounce, latest-wins)
src/Plot.jsx          thin Plotly wrapper with theme tokens
src/controls.jsx      slider / select / toggle / metric widgets (auto glossary terms)
src/glossary.js       glossary entries + label-to-key map
src/Term.jsx          inline glossary term with hover/tap popover
src/views/*.jsx       Pattern, Adaptive nulling, DOA
src/py/app.py         Python glue: one function per command, returns JSON-able data
src/styles.css        plain CSS with light/dark tokens (prefers-color-scheme)
```

## Notes

- With non-isotropic elements, directivity is integrated numerically on a 91×180 grid, which takes about 80 ms for 64 elements. That step is skipped while a slider is moving (`fast: true`) and runs once the controls have been still for 350 ms. Isotropic arrays use the closed form in `beamform.directivity`.
- The URA heatmap uses `arraylab.pattern.uv_pattern`. Its `n_fft` is chosen so that visible space gets about 129 samples per axis: 128 at d = λ/2.
