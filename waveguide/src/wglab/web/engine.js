/* Waveguide Lab — in-browser physics engine.
 *
 * A JavaScript port of the core of the Python package, small enough to run live
 * while you drag a slider:
 *   - index profiles built from rectangles, with the same sub-pixel smoothing
 *   - a mode solver (inverse iteration on the tridiagonal matrix D2 + k0² n²)
 *   - a Crank–Nicolson beam propagator with Hadley's transparent boundary
 *     condition or an absorbing layer
 * Units: micrometres. Works in the browser (window.WG) and in Node (require).
 */
(function (root) {
  "use strict";

  // ------------------------------------------------------------------ grid & index
  function makeGrid(xmin, xmax, dx) {
    const n = Math.round((xmax - xmin) / dx) + 1;
    const x = new Float64Array(n);
    const h = (xmax - xmin) / (n - 1);
    for (let i = 0; i < n; i++) x[i] = xmin + i * h;
    return { x, dx: h, n };
  }

  /* n² on the grid for segments [[xmin, xmax, n], ...] on background nBg.
   * Each cell gets the exact average of n² over [x - dx/2, x + dx/2]; where
   * segments overlap the larger index wins (a union). */
  function rasterize(segs, nBg, grid) {
    const { x, dx, n } = grid;
    const nb2 = nBg * nBg;
    const out = new Float64Array(n).fill(nb2);
    const S = segs.filter(s => s[1] > s[0]);
    if (!S.length) return out;
    const bps = Array.from(new Set(S.flatMap(s => [s[0], s[1]]))).sort((a, b) => a - b);
    const m = bps.length - 1;
    const dn2 = new Float64Array(m);
    for (let j = 0; j < m; j++) {
      const mid = 0.5 * (bps[j] + bps[j + 1]);
      let best = nBg;
      for (const s of S) if (mid > s[0] && mid < s[1] && s[2] > best) best = s[2];
      dn2[j] = best * best - nb2;
    }
    const F = new Float64Array(m + 1);
    for (let j = 0; j < m; j++) F[j + 1] = F[j] + dn2[j] * (bps[j + 1] - bps[j]);
    const Fi = t => {
      if (t <= bps[0]) return 0;
      if (t >= bps[m]) return F[m];
      let lo = 0, hi = m;
      while (hi - lo > 1) { const md = (lo + hi) >> 1; if (bps[md] <= t) lo = md; else hi = md; }
      return F[lo] + (F[lo + 1] - F[lo]) * (t - bps[lo]) / (bps[lo + 1] - bps[lo]);
    };
    for (let i = 0; i < n; i++) out[i] = nb2 + (Fi(x[i] + dx / 2) - Fi(x[i] - dx / 2)) / dx;
    return out;
  }

  // ------------------------------------------------------------------ structures
  // Each structure: { nClad, segments(z), tilt (optional bend radius R), length }
  const raisedCos = t => 0.5 * (1 - Math.cos(Math.PI * Math.min(Math.max(t, 0), 1)));

  const structures = {
    straight: ({ width, nCore, nClad, center = 0 }) => ({
      nClad, nCore, segments: () => [[center - width / 2, center + width / 2, nCore]],
    }),
    coupler: ({ width, gap, nCore, nClad, width2 = width }) => {
      const c1 = -(gap / 2 + width / 2), c2 = gap / 2 + width2 / 2;
      return { nClad, nCore, c1, c2,
        segments: () => [[c1 - width / 2, c1 + width / 2, nCore], [c2 - width2 / 2, c2 + width2 / 2, nCore]] };
    },
    mmi: ({ widthMMI, lengthMMI, widthIO, nCore, nClad, access = 40, outOffset }) => ({
      nClad, nCore, zStart: access, zEnd: access + lengthMMI, length: 2 * access + lengthMMI,
      segments: z => z < access ? [[-widthIO / 2, widthIO / 2, nCore]]
        : z < access + lengthMMI ? [[-widthMMI / 2, widthMMI / 2, nCore]]
        : [[-outOffset - widthIO / 2, -outOffset + widthIO / 2, nCore], [outOffset - widthIO / 2, outOffset + widthIO / 2, nCore]],
    }),
    ybranch: ({ width, halfAngleDeg, nCore, nClad, inputLength = 100, separation = 20 }) => {
      const t = Math.tan(halfAngleDeg * Math.PI / 180), L = separation / 2 / t;
      return { nClad, nCore, length: inputLength + L, armLength: L, inputLength,
        center: z => Math.min(Math.max(z - inputLength, 0), L) * t,
        segments(z) { const c = this.center(z), h = width / 2; return [[-c - h, -c + h, nCore], [c - h, c + h, nCore]]; } };
    },
    bend: ({ width, nCore, nClad, radius }) => ({
      nClad, nCore, radius, segments: () => [[-width / 2, width / 2, nCore]],
    }),
    uniform: ({ nClad }) => ({ nClad, nCore: nClad, segments: () => [] }),
  };

  /* n² at plane z, including the bend's conformal tilt n(x)(1 + x/R). */
  function indexAt(st, grid, z) {
    const n2 = rasterize(st.segments(z), st.nClad, grid);
    if (st.radius) for (let i = 0; i < grid.n; i++) { const f = 1 + grid.x[i] / st.radius; n2[i] *= f * f; }
    return n2;
  }

  // ------------------------------------------------------------------ mode solver
  /* Thomas solve of a real tridiagonal system with constant off-diagonal e. */
  function thomasReal(diag, e, rhs, out, cp) {
    const n = diag.length;
    let denom = diag[0];
    cp[0] = e / denom; out[0] = rhs[0] / denom;
    for (let i = 1; i < n; i++) {
      denom = diag[i] - e * cp[i - 1];
      cp[i] = e / denom;
      out[i] = (rhs[i] - e * out[i - 1]) / denom;
    }
    for (let i = n - 2; i >= 0; i--) out[i] -= cp[i] * out[i + 1];
  }

  /* Guided modes of n² on grid: eigenvectors of A = D2 + k0² n² with eigenvalue
   * β² closest to (below) k0² max(n²), by inverse iteration with deflation.
   * symmetry: 0 none, +1 keep even, −1 keep odd (grid must be symmetric). */
  function solveModes(n2, grid, k0, nClad, count = 1, opts = {}) {
    const { n, dx } = grid;
    const off = 1 / (dx * dx);
    let nmax2 = 0; for (let i = 0; i < n; i++) if (n2[i] > nmax2) nmax2 = n2[i];
    const sigma = k0 * k0 * nmax2 * (1 + 1e-9);
    const diag = new Float64Array(n);
    for (let i = 0; i < n; i++) diag[i] = -2 * off + k0 * k0 * n2[i] - sigma;
    const modes = [];
    const v = new Float64Array(n), y = new Float64Array(n), cp = new Float64Array(n);
    const project = vec => {
      if (opts.symmetry) for (let i = 0; i < n / 2; i++) {
        const j = n - 1 - i, a = 0.5 * (vec[i] + opts.symmetry * vec[j]);
        vec[i] = a; vec[j] = opts.symmetry * a;
      }
      for (const m of modes) { let d = 0; for (let i = 0; i < n; i++) d += vec[i] * m.u[i]; for (let i = 0; i < n; i++) vec[i] -= d * m.u[i]; }
    };
    for (let k = 0; k < count; k++) {
      for (let i = 0; i < n; i++) v[i] = Math.exp(-((grid.x[i] - 0.37 * k) ** 2) / 50) * (1 + 0.3 * Math.sin(1.7 * i + k));
      let mu = 0, muOld = Infinity;
      for (let it = 0; it < 4000; it++) {
        project(v);
        let nv = 0; for (let i = 0; i < n; i++) nv += v[i] * v[i]; nv = Math.sqrt(nv);
        for (let i = 0; i < n; i++) v[i] /= nv;
        thomasReal(diag, off, v, y, cp);
        let num = 0, den = 0; for (let i = 0; i < n; i++) { num += v[i] * y[i]; den += y[i] * y[i]; }
        mu = num / den;           // Rayleigh-type estimate of 1/(λ − σ) inverted below
        for (let i = 0; i < n; i++) v[i] = y[i];
        if (Math.abs(mu - muOld) < 1e-14 * Math.abs(mu) && it > 20) break;
        muOld = mu;
      }
      project(v);
      // Rayleigh quotient with the true operator for the eigenvalue
      let nv = 0; for (let i = 0; i < n; i++) nv += v[i] * v[i]; nv = Math.sqrt(nv);
      for (let i = 0; i < n; i++) v[i] /= nv;
      let rq = 0;
      for (let i = 0; i < n; i++) {
        const Av = (diag[i] + sigma) * v[i] + off * ((i > 0 ? v[i - 1] : 0) + (i < n - 1 ? v[i + 1] : 0));
        rq += v[i] * Av;
      }
      const neff = Math.sqrt(Math.max(rq, 0)) / k0;
      if (!(neff > nClad)) break;
      const u = Float64Array.from(v);
      const f = Float64Array.from(v);
      // sign convention: first sample with |f| ≥ half the peak is positive; ∫|f|² dx = 1
      let pk = 0; for (let i = 0; i < n; i++) pk = Math.max(pk, Math.abs(f[i]));
      let s = 1; for (let i = 0; i < n; i++) if (Math.abs(f[i]) >= 0.5 * pk) { s = Math.sign(f[i]); break; }
      const norm = s / Math.sqrt(dx);
      for (let i = 0; i < n; i++) f[i] *= norm;
      modes.push({ neff, beta: k0 * neff, f, u });
    }
    return modes;
  }

  /* Exact fundamental (or m-th) TE mode of a symmetric slab, sampled on x. */
  function slabModesExact(d, nCore, nClad, lam) {
    const k0 = 2 * Math.PI / lam, a = d / 2, V = k0 * a * Math.sqrt(nCore * nCore - nClad * nClad), out = [];
    for (let m = 0; m * Math.PI / 2 < V; m++) {
      const f = u => (m % 2 === 0 ? u * Math.tan(u) : -u / Math.tan(u)) - Math.sqrt(Math.max(V * V - u * u, 0));
      let lo = m * Math.PI / 2 + 1e-12, hi = Math.min((m + 1) * Math.PI / 2, V) - 1e-12;
      if (!(f(lo) < 0 && f(hi) > 0)) continue;
      for (let i = 0; i < 100; i++) { const mid = 0.5 * (lo + hi); if (f(mid) > 0) hi = mid; else lo = mid; }
      const u = 0.5 * (lo + hi), w = Math.sqrt(V * V - u * u);
      out.push({ m, u, w, kappa: u / a, gamma: w / a, neff: Math.sqrt(nCore * nCore - (u / (a * k0)) ** 2) });
    }
    return { V, a, modes: out };
  }

  // ------------------------------------------------------------------ BPM
  /* Crank–Nicolson propagator for ∂A/∂z = i/(2k̄) [∂²A/∂x² + k0²(n² − n_ref²)] A.
   * Call .run(steps) repeatedly (e.g. a few hundred per animation frame). */
  class Propagator {
    constructor({ structure, grid, lam, A0re, A0im, nRef, dz, boundary = "tbc", absorberWidth, absorberStrength = 0.03 }) {
      this.st = structure; this.g = grid; this.k0 = 2 * Math.PI / lam; this.nRef = nRef;
      this.kbar = this.k0 * nRef; this.dz = dz; this.boundary = boundary; this.z = 0;
      const n = grid.n;
      this.re = Float64Array.from(A0re); this.im = A0im ? Float64Array.from(A0im) : new Float64Array(n);
      this.mr = new Float64Array(n); this.mi = new Float64Array(n);
      this.cpr = new Float64Array(n); this.cpi = new Float64Array(n);
      this.dpr = new Float64Array(n); this.dpi = new Float64Array(n);
      this.rr = new Float64Array(n); this.ri = new Float64Array(n);
      this.alpha = new Float64Array(n);
      if (boundary === "absorber") {
        const w = absorberWidth ?? 0.15 * (grid.x[n - 1] - grid.x[0]);
        for (let i = 0; i < n; i++) {
          const d = Math.max(grid.x[0] + w - grid.x[i], grid.x[i] - (grid.x[n - 1] - w), 0) / w;
          this.alpha[i] = absorberStrength * d * d;
        }
      }
      this.static = !this.st.length && !this.st.zStart && !this.st.armLength;
      this._buildMain(dz / 2);
    }
    _buildMain(zmid) {
      const { k0, nRef, kbar } = this, n2 = indexAt(this.st, this.g, zmid), off = 1 / (this.g.dx ** 2);
      for (let i = 0; i < this.g.n; i++) {
        this.mr[i] = -2 * off + k0 * k0 * (n2[i] - nRef * nRef);
        this.mi[i] = 2 * kbar * this.alpha[i];
      }
      this.n2 = n2;
    }
    power() { let p = 0; for (let i = 0; i < this.g.n; i++) p += this.re[i] ** 2 + this.im[i] ** 2; return p * this.g.dx; }
    run(steps) {
      const n = this.g.n, off = 1 / (this.g.dx ** 2), s = this.dz / (4 * this.kbar);
      const { re, im, mr, mi, cpr, cpi, dpr, dpi, rr, ri } = this;
      const eI = -s * off;                       // off-diagonal of LHS: −a·off = −i s off  (purely imaginary)
      for (let k = 0; k < steps; k++) {
        if (!this.static) this._buildMain(this.z + this.dz / 2);
        // Hadley TBC: ghost = η·edge, η = r if the wave is outgoing (arg r ≥ 0) else |r|
        let elr = 0, eli = 0, err = 0, eri = 0;
        if (this.boundary === "tbc") {
          const tbc = (ar, ai, br, bi) => {
            const d = br * br + bi * bi; if (d < 1e-300 || ar * ar + ai * ai < 1e-300) return [0, 0];
            const rr_ = (ar * br + ai * bi) / d, ri_ = (ai * br - ar * bi) / d;
            return Math.atan2(ri_, rr_) >= 0 ? [rr_, ri_] : [Math.hypot(rr_, ri_), 0];
          };
          [elr, eli] = tbc(re[0], im[0], re[1], im[1]);
          [err, eri] = tbc(re[n - 1], im[n - 1], re[n - 2], im[n - 2]);
        }
        // RHS = (1 + a m) A + a·off (A[i−1] + A[i+1]),  a = i s
        for (let i = 0; i < n; i++) {
          let m_r = mr[i], m_i = mi[i];
          if (i === 0) { m_r += elr * off; m_i += eli * off; }
          if (i === n - 1) { m_r += err * off; m_i += eri * off; }
          const cr = 1 - s * m_i, ci = s * m_r;     // 1 + a m
          let xr = cr * re[i] - ci * im[i], xi = cr * im[i] + ci * re[i];
          const sr = (i > 0 ? re[i - 1] : 0) + (i < n - 1 ? re[i + 1] : 0);
          const si = (i > 0 ? im[i - 1] : 0) + (i < n - 1 ? im[i + 1] : 0);
          xr += -s * off * si; xi += s * off * sr;  // (i s off)(sr + i si)
          rr[i] = xr; ri[i] = xi;
        }
        // LHS diag = 1 − a m = (1 + s m_i) − i s m_r ; off = i·eI  → Thomas (complex)
        for (let i = 0; i < n; i++) {
          let m_r = mr[i], m_i = mi[i];
          if (i === 0) { m_r += elr * off; m_i += eli * off; }
          if (i === n - 1) { m_r += err * off; m_i += eri * off; }
          let br = 1 + s * m_i, bi = -s * m_r;
          let rhr = rr[i], rhi = ri[i];
          if (i > 0) {                               // b −= e·cp[i−1], rhs −= e·dp[i−1], e = i eI
            br -= -eI * cpi[i - 1]; bi -= eI * cpr[i - 1];
            rhr -= -eI * dpi[i - 1]; rhi -= eI * dpr[i - 1];
          }
          const d = br * br + bi * bi;
          // cp = e / b
          cpr[i] = (eI * bi) / d; cpi[i] = (eI * br) / d;
          dpr[i] = (rhr * br + rhi * bi) / d; dpi[i] = (rhi * br - rhr * bi) / d;
        }
        re[n - 1] = dpr[n - 1]; im[n - 1] = dpi[n - 1];
        for (let i = n - 2; i >= 0; i--) {
          const xr = re[i + 1], xi = im[i + 1];
          re[i] = dpr[i] - (cpr[i] * xr - cpi[i] * xi);
          im[i] = dpi[i] - (cpr[i] * xi + cpi[i] * xr);
        }
        this.z += this.dz;
      }
    }
  }

  // ------------------------------------------------------------------ analysis
  const intensity = (re, im) => { const o = new Float64Array(re.length); for (let i = 0; i < re.length; i++) o[i] = re[i] * re[i] + im[i] * im[i]; return o; };
  /* power carried by real mode field f in complex field (re, im), both on one grid */
  function coupledPower(re, im, f, dx) {
    let cr = 0, ci = 0, ff = 0;
    for (let i = 0; i < f.length; i++) { cr += re[i] * f[i]; ci += im[i] * f[i]; ff += f[i] * f[i]; }
    return (cr * cr + ci * ci) * dx / ff;
  }
  /* first maximum of a sampled curve, refined with a parabola */
  function firstPeak(z, y) {
    for (let i = 1; i < y.length - 1; i++) if (y[i] >= y[i - 1] && y[i] > y[i + 1]) {
      const a = y[i - 1], b = y[i], c = y[i + 1], den = a - 2 * b + c;
      const off = den !== 0 ? 0.5 * (a - c) / den : 0;
      return z[i] + off * (z[i + 1] - z[i]);
    }
    return NaN;
  }

  root.WG = { makeGrid, rasterize, structures, indexAt, solveModes, slabModesExact, Propagator, intensity,
    coupledPower, firstPeak, raisedCos };
  if (typeof module !== "undefined" && module.exports) module.exports = root.WG;
})(typeof window !== "undefined" ? window : globalThis);
