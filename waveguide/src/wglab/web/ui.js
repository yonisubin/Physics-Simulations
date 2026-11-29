/* Waveguide Lab — interactive page logic. Uses the WG engine (engine.js). */
"use strict";
const $ = id => document.getElementById(id);
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const LUT = DATA.lut, DIV = DATA.lut_div;
const redraws = [];                  // functions to call when the theme changes
const NCLAD = 1.45, NCORE = 1.46;
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const debounce = (fn, ms = 120) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function slider(id, fmt, onInput) {
  const el = $(id), v = $(id + "_v");
  const upd = () => { if (v) v.textContent = fmt(+el.value); };
  el.addEventListener("input", () => { upd(); onInput && onInput(+el.value); });
  upd();
  return el;
}

// ------------------------------------------------------------------ drawing helpers
class MapView {
  /* Intensity map with z horizontal, x vertical (up), drawn into a <canvas class="map">. */
  constructor(canvas, { cols = 420, rows = 200, log = false, floor = 1e-5, skip = 0 } = {}) {
    Object.assign(this, { canvas, cols, rows, log, floor, skip, maxCols: cols });
    canvas.width = cols; canvas.height = rows;
    this.ctx = canvas.getContext("2d");
  }
  begin(grid, xlo, xhi, nCols) {
    this.grid = grid; this.xlo = xlo; this.xhi = xhi;
    this.cols = Math.max(2, Math.min(nCols, this.maxCols)); this.nCols = this.cols; this.canvas.width = this.cols;
    this.idx = new Int32Array(this.rows);
    for (let r = 0; r < this.rows; r++) {
      const x = xhi - (r + 0.5) / this.rows * (xhi - xlo);
      this.idx[r] = Math.max(0, Math.min(grid.n - 1, Math.round((x - grid.x[0]) / grid.dx)));
    }
    this.data = new Float32Array(this.cols * this.rows); this.core = new Uint8Array(this.cols * this.rows);
    this.col = 0; this.max = 0; this.marks = [];
  }
  push(I, n2, nThresh) {
    if (this.col >= this.nCols) return;
    const c = this.col++;
    for (let r = 0; r < this.rows; r++) {
      const i = this.idx[r], v = I[i];
      this.data[r * this.cols + c] = v;
      this.core[r * this.cols + c] = n2 && n2[i] > nThresh ? 1 : 0;
      if (c >= this.skip * this.nCols && v > this.max) this.max = v;
    }
  }
  xToRow(x) { return (this.xhi - x) / (this.xhi - this.xlo) * this.rows; }
  render() {
    const { cols, rows, data, core, ctx } = this, img = ctx.createImageData(cols, rows), d = img.data;
    const mx = this.max || 1, lf = Math.log10(this.floor);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const k = r * cols + c, p = k * 4;
      if (c >= this.col) { d[p] = d[p + 1] = d[p + 2] = 8; d[p + 3] = 255; continue; }
      let v = data[k] / mx;
      v = this.log ? (Math.log10(Math.max(v, this.floor)) - lf) / -lf : Math.min(v, 1);
      const q = Math.max(0, Math.min(255, Math.round(v * 255))) * 3;
      d[p] = LUT[q]; d[p + 1] = LUT[q + 1]; d[p + 2] = LUT[q + 2]; d[p + 3] = 255;
      const edge = (r > 0 && core[k] !== core[k - cols]);
      if (edge) { d[p] = 127; d[p + 1] = 219; d[p + 2] = 255; }
    }
    ctx.putImageData(img, 0, 0);
    for (const m of this.marks) {
      ctx.strokeStyle = m.color; ctx.lineWidth = 1; ctx.setLineDash(m.dash || []);
      ctx.beginPath(); ctx.moveTo(m.col + 0.5, 0); ctx.lineTo(m.col + 0.5, rows); ctx.stroke();
      if (m.label) { ctx.setLineDash([]); ctx.fillStyle = m.color; ctx.font = "10px 'IBM Plex Sans', system-ui, sans-serif"; ctx.fillText(m.label, m.col + 3, m.y || 11); }
    }
    ctx.setLineDash([]);
  }
}

function plot(cv, series, opt = {}) {
  const W = cv.width, H = cv.height, c = cv.getContext("2d"); c.clearRect(0, 0, W, H);
  const L = 92, R = 18, T = 16, B = 52, ink = css("--ink"), mut = css("--muted"), line = css("--line");
  const xs = series.flatMap(s => Array.from(s.x)), ys = series.flatMap(s => Array.from(s.y)).filter(Number.isFinite);
  if (!xs.length || !ys.length) return;
  let x0 = opt.xmin ?? Math.min(...xs), x1 = opt.xmax ?? Math.max(...xs);
  if (x1 === x0) { x0 -= 1; x1 += 1; }
  let y0 = opt.ymin ?? Math.min(...ys), y1 = opt.ymax ?? Math.max(...ys);
  const lg = !!opt.logy; if (lg) { y0 = Math.log10(y0); y1 = Math.log10(y1); }
  if (y1 === y0) { y0 -= 1; y1 += 1; }
  const fy = v => lg ? Math.log10(v) : v;
  const X = v => L + (v - x0) / (x1 - x0) * (W - L - R), Y = v => H - B - (fy(v) - y0) / (y1 - y0) * (H - T - B);
  if (opt.bands) for (const b of opt.bands) { c.fillStyle = b.color; c.fillRect(X(b.x0), T, X(b.x1) - X(b.x0), H - T - B); }
  c.strokeStyle = line; c.lineWidth = 1; c.strokeRect(L, T, W - L - R, H - T - B);
  c.fillStyle = mut; c.font = "20px 'IBM Plex Sans', system-ui, sans-serif"; c.textAlign = "center";
  const tick = (v, span) => Math.abs(v) < 1e-9 * span ? 0 : +v.toPrecision(3);
  for (let i = 0; i <= 4; i++) { const v = x0 + (x1 - x0) * i / 4; c.fillText(tick(v, x1 - x0), X(v), H - B + 24); }
  c.textAlign = "right";
  for (let i = 0; i <= 4; i++) { const t = y0 + (y1 - y0) * i / 4, v = lg ? 10 ** t : t; c.fillText(lg ? v.toExponential(0) : tick(v, y1 - y0), L - 8, Y(v) + 6); }
  c.textAlign = "center"; c.fillText(opt.xlabel || "", L + (W - L - R) / 2, H - 6);
  c.save(); c.translate(16, T + (H - T - B) / 2); c.rotate(-Math.PI / 2); c.fillText(opt.ylabel || "", 0, 0); c.restore();
  c.save(); c.beginPath(); c.rect(L, T, W - L - R, H - T - B); c.clip();
  for (const s of series) {
    c.strokeStyle = s.color || ink; c.fillStyle = s.color || ink; c.lineWidth = s.width || 3; c.setLineDash(s.dash || []);
    if (s.dots) { for (let i = 0; i < s.x.length; i++) { c.beginPath(); c.arc(X(s.x[i]), Y(s.y[i]), s.r || 6, 0, 7); s.fill ? c.fill() : c.stroke(); } }
    else { c.beginPath(); let started = false; for (let i = 0; i < s.x.length; i++) { const yv = s.y[i]; if (!Number.isFinite(yv) || (lg && yv <= 0)) continue; started ? c.lineTo(X(s.x[i]), Y(yv)) : c.moveTo(X(s.x[i]), Y(yv)); started = true; } c.stroke(); }
  }
  c.setLineDash([]); c.restore();
  if (opt.vlines) for (const v of opt.vlines) {
    c.strokeStyle = v.color; c.setLineDash(v.dash || [6, 6]); c.lineWidth = 2; c.beginPath(); c.moveTo(X(v.x), T); c.lineTo(X(v.x), H - B); c.stroke();
    c.setLineDash([]); if (v.label) { c.fillStyle = v.color; c.textAlign = "left"; c.font = "18px 'IBM Plex Sans', system-ui, sans-serif"; c.fillText(v.label, X(v.x) + 6, T + 20); }
  }
  if (opt.hlines) for (const h of opt.hlines) { c.strokeStyle = h.color; c.setLineDash(h.dash || [6, 6]); c.lineWidth = 2; c.beginPath(); c.moveTo(L, Y(h.y)); c.lineTo(W - R, Y(h.y)); c.stroke(); c.setLineDash([]); }
  return { X, Y };
}

/* Run a Propagator in chunks over animation frames; cancels any earlier run with the same key. */
const runs = {};
function runChunked(key, prop, totalSteps, sampleEvery, onSample, onDone, budgetMs = 14) {
  const token = {}; runs[key] = token;
  let step = 0;
  onSample(0);
  const frame = () => {
    if (runs[key] !== token) return;
    const t0 = performance.now();
    while (step < totalSteps && performance.now() - t0 < budgetMs) {
      const k = Math.min(sampleEvery, totalSteps - step);
      prop.run(k); step += k; onSample(step);
    }
    if (step < totalSteps) requestAnimationFrame(frame); else onDone && onDone();
  };
  requestAnimationFrame(frame);
  return token;
}

const k0Of = lam => 2 * Math.PI / lam;
const fmtUm = v => v >= 1000 ? (v / 1000).toFixed(2) + " mm" : v.toFixed(0) + " µm";

// ================================================================== 1. TIR
(function tir() {
  const cv = $("tir_c"), c = cv.getContext("2d");
  function draw() {
    const a = +$("tir_a").value, n1 = +$("tir_n1").value, n2 = +$("tir_n2").value;
    const W = cv.width, H = cv.height, yt = 175, yb = 245, ink = css("--ink");
    c.clearRect(0, 0, W, H);
    c.fillStyle = css("--panel2"); c.fillRect(0, 0, W, H);
    c.fillStyle = css("--core"); c.fillRect(0, yt, W, yb - yt);
    c.fillStyle = css("--muted"); c.font = "16px 'IBM Plex Sans', system-ui, sans-serif";
    c.fillText(`cladding, n = ${n2.toFixed(2)}`, 12, 24); c.fillText(`core, n = ${n1.toFixed(2)}`, 12, yt + 20); c.fillText(`cladding, n = ${n2.toFixed(2)}`, 12, H - 12);
    const crit = n2 < n1 ? Math.asin(n2 / n1) * 180 / Math.PI : NaN;
    $("tir_crit").textContent = Number.isFinite(crit) ? crit.toFixed(1) + "°" : "none";
    $("tir_max").textContent = Number.isFinite(crit) ? (90 - crit).toFixed(1) + "°" : "none";
    const trapped = Number.isFinite(crit) && (90 - a) > crit;
    $("tir_state").textContent = trapped ? "trapped ✓" : "leaking";
    $("tir_state").style.color = trapped ? css("--green") : css("--red");
    // trace the ray
    let x = 0, y = (yt + yb) / 2, dir = -1, amp = 1, first = true;
    const ar = a * Math.PI / 180, slope = Math.tan(ar);
    c.lineCap = "round";
    if (a < 0.01) { c.strokeStyle = css("--accent"); c.lineWidth = 4; c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); return; }
    for (let bounce = 0; bounce < 60 && x < W && amp > 0.02; bounce++) {
      const yWall = dir < 0 ? yt : yb, dx = Math.abs(yWall - y) / slope, x2 = x + dx;
      c.strokeStyle = css("--accent"); c.globalAlpha = Math.max(amp, 0.08); c.lineWidth = 4;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x2, yWall); c.stroke(); c.globalAlpha = 1;
      if (x2 > W) break;
      const ti = (90 - a) * Math.PI / 180, st = n1 / n2 * Math.sin(ti);
      if (first) {    // draw the normal and the angle of incidence
        c.strokeStyle = css("--muted"); c.setLineDash([5, 5]); c.lineWidth = 1.5;
        c.beginPath(); c.moveTo(x2, yWall - 60 * dir); c.lineTo(x2, yWall + 60 * dir); c.stroke(); c.setLineDash([]);
        c.fillStyle = ink; c.font = "15px 'IBM Plex Sans', system-ui, sans-serif"; c.fillText(`θ = ${(90 - a).toFixed(1)}°`, x2 + 8, yWall - 70 * dir + (dir < 0 ? 10 : 0));
        first = false;
      }
      if (st < 1) {      // partial escape: Fresnel (s-polarised)
        const tt = Math.asin(st), r = (n1 * Math.cos(ti) - n2 * Math.cos(tt)) / (n1 * Math.cos(ti) + n2 * Math.cos(tt)), R = r * r;
        const out = amp * (1 - R), L = 400;
        c.strokeStyle = css("--blue"); c.globalAlpha = Math.max(out, 0.1); c.lineWidth = 3;
        c.beginPath(); c.moveTo(x2, yWall); c.lineTo(x2 + L * Math.sin(tt), yWall + dir * L * Math.cos(tt)); c.stroke(); c.globalAlpha = 1;
        amp *= R;
      }
      x = x2; y = yWall; dir = -dir;
    }
  }
  ["tir_a", "tir_n1", "tir_n2"].forEach(id => slider(id, v => id === "tir_a" ? v.toFixed(1) + "°" : v.toFixed(2), draw));
  redraws.push(draw); draw();
})();

// ================================================================== 2. modes
const modesPanel = (function () {
  let sel = 0, state = null;
  const cols = ["#4ea1ff", "#ff5d5d", "#3ccf6e", "#b78cff", "#ffb000", "#2ad4e6", "#ff8fc8", "#c2a37a"];
  function field(md, a, x) {
    const ax = Math.abs(x);
    if (md.m % 2 === 0) return ax <= a ? Math.cos(md.kappa * x) : Math.cos(md.u) * Math.exp(-md.gamma * (ax - a));
    return ax <= a ? Math.sin(md.kappa * x) : Math.sign(x) * Math.sin(md.u) * Math.exp(-md.gamma * (ax - a));
  }
  function draw() {
    const d = +$("sw").value, dn = +$("sd").value, lam = +$("sl").value, ncl = NCLAD, nco = ncl + dn;
    const S = WG.slabModesExact(d, nco, ncl, lam), { V, modes, a } = S;
    $("s_V").textContent = V.toFixed(2); $("s_N").textContent = modes.length;
    $("s_n0").textContent = modes.length ? modes[0].neff.toFixed(5) : "–";
    if (sel >= modes.length) sel = 0;
    const btns = $("mode_btns"); btns.innerHTML = "";
    modes.forEach((m, i) => { const b = document.createElement("button"); b.textContent = "show mode " + i + " travelling"; if (i === sel) b.className = "on";
      b.onclick = () => { sel = i; draw(); }; btns.appendChild(b); });
    const cv = $("slabc"), c = cv.getContext("2d"), W = cv.width, H = cv.height; c.clearRect(0, 0, W, H);
    const xr = Math.max(14, d * 0.9), X = x => (x + xr) / (2 * xr) * W, ylo = ncl - 0.08 * dn, yhi = nco + 0.12 * dn, Y = n => H - (n - ylo) / (yhi - ylo) * H;
    c.fillStyle = css("--core"); c.fillRect(X(-a), Y(nco), X(a) - X(-a), Y(ylo) - Y(nco)); c.fillRect(0, Y(ncl), W, Y(ylo) - Y(ncl));
    modes.forEach((md, i) => {
      const col = cols[i % 8];
      c.strokeStyle = col; c.globalAlpha = .5; c.setLineDash([4, 6]); c.lineWidth = 1;
      c.beginPath(); c.moveTo(0, Y(md.neff)); c.lineTo(W, Y(md.neff)); c.stroke(); c.globalAlpha = 1; c.setLineDash([]);
      c.lineWidth = i === sel ? 4.5 : 2.5; c.beginPath();
      for (let px = 0; px <= W; px += 2) { const x = px / W * 2 * xr - xr, y = Y(md.neff + 0.4 * dn / Math.max(modes.length, 1.5) * field(md, a, x)); px ? c.lineTo(px, y) : c.moveTo(px, y); }
      c.stroke(); c.fillStyle = col; c.font = "bold 20px 'IBM Plex Sans', system-ui, sans-serif"; c.fillText("mode " + i, 8, Y(md.neff) - 6);
    });
    c.fillStyle = css("--muted"); c.font = "18px 'IBM Plex Sans', system-ui, sans-serif";
    c.fillText("n_core = " + nco.toFixed(3), W - 170, Y(nco) - 6); c.fillText("n_clad = " + ncl.toFixed(3) + "  (below this: not trapped)", W - 390, Y(ncl) - 6);
    state = modes.length ? { md: modes[sel], a, xr, lam } : null;
  }
  // travelling-wave animation of the selected mode
  const wc = $("wavec"), wctx = wc.getContext("2d"), WW = 450, WH = 150; wc.width = WW; wc.height = WH;
  const img = wctx.createImageData(WW, WH);
  let visible = true;
  new IntersectionObserver(e => { visible = e[0].isIntersecting; }).observe(wc);
  function anim(t) {
    if (visible && state) {
      const { md, a, xr, lam } = state, beta = 2 * Math.PI / lam * md.neff, zmax = 12, ph = REDUCED ? 0 : t / 1000 * 2 * Math.PI * 0.6;
      const psi = new Float64Array(WH); let pk = 0;
      for (let r = 0; r < WH; r++) { psi[r] = field(md, a, xr - (r + 0.5) / WH * 2 * xr); pk = Math.max(pk, Math.abs(psi[r])); }
      const cz = new Float64Array(WW);
      for (let q = 0; q < WW; q++) cz[q] = Math.cos(beta * q / WW * zmax - ph);
      for (let r = 0; r < WH; r++) for (let q = 0; q < WW; q++) {
        const v = Math.round((psi[r] / pk * cz[q] * 0.5 + 0.5) * 255) * 3, p = (r * WW + q) * 4;
        img.data[p] = DIV[v]; img.data[p + 1] = DIV[v + 1]; img.data[p + 2] = DIV[v + 2]; img.data[p + 3] = 255;
      }
      wctx.putImageData(img, 0, 0);
      wctx.strokeStyle = "rgba(0,0,0,.55)"; wctx.setLineDash([4, 4]);
      for (const xe of [a, -a]) { const y = (xr - xe) / (2 * xr) * WH; wctx.beginPath(); wctx.moveTo(0, y); wctx.lineTo(WW, y); wctx.stroke(); }
      wctx.setLineDash([]); wctx.fillStyle = "rgba(0,0,0,.65)"; wctx.font = "10px 'IBM Plex Sans', system-ui, sans-serif"; wctx.fillText("12 µm of guide  →  direction of travel", 6, WH - 6);
    }
    requestAnimationFrame(anim);
  }
  ["sw", "sd", "sl"].forEach(id => slider(id, v => id === "sw" ? v.toFixed(1) + " µm" : id === "sd" ? v.toFixed(4) : v.toFixed(2) + " µm", draw));
  redraws.push(draw); draw(); requestAnimationFrame(anim);
  return { draw };
})();

// ================================================================== 3. BPM playground
(function bpm() {
  const map = new MapView($("bpm_map"), { skip: 0.04 });
  const lam = 1.55, k0 = k0Of(lam);
  const run = debounce(() => {
    const sk = $("bpm_struct").value, launch = $("bpm_launch").value;
    const w = +$("bpm_w").value, x0 = +$("bpm_x").value, tilt = +$("bpm_t").value, Lz = +$("bpm_L").value;
    const grid = WG.makeGrid(-30, 30, 0.1);
    const st = sk === "free" ? WG.structures.uniform({ nClad: NCLAD })
      : WG.structures.straight({ width: sk === "single" ? 4 : 12, nCore: NCORE, nClad: NCLAD });
    const n2 = WG.indexAt(st, grid, 0);
    let re = new Float64Array(grid.n), im = new Float64Array(grid.n), nRef = 1.455, modeUsed = false;
    if (launch === "mode" && sk !== "free") {
      const m = WG.solveModes(n2, grid, k0, NCLAD, 1)[0];
      re = Float64Array.from(m.f); nRef = m.neff; modeUsed = true;
    } else {
      const kx = k0 * NCORE * Math.sin(tilt * Math.PI / 180);
      for (let i = 0; i < grid.n; i++) { const e = Math.exp(-(((grid.x[i] - x0) / w) ** 2)); re[i] = e * Math.cos(kx * grid.x[i]); im[i] = e * Math.sin(kx * grid.x[i]); }
    }
    const A0r = Float64Array.from(re), A0i = Float64Array.from(im);
    const prop = new WG.Propagator({ structure: st, grid, lam, A0re: re, A0im: im, nRef, dz: 1 });
    const p0 = prop.power(), steps = Math.round(Lz), every = Math.max(1, Math.ceil(steps / map.maxCols));
    const xv = sk === "free" ? 30 : 16;
    map.begin(grid, -xv, xv, Math.ceil(steps / every) + 1);
    $("bpm_status").textContent = modeUsed ? "Launched the guide's own mode: watch it stay the same." : "Simulating…";
    const nth = (NCLAD * NCLAD + NCORE * NCORE) / 2;
    runChunked("bpm", prop, steps, every, s => {
      map.push(WG.intensity(prop.re, prop.im), n2, nth);
      if (s % (every * 20) === 0 || s === steps) map.render();
    }, () => {
      map.render();
      let cr = 0, ci = 0, a2 = 0, b2 = 0;
      for (let i = 0; i < grid.n; i++) { cr += prop.re[i] * A0r[i] + prop.im[i] * A0i[i]; ci += prop.im[i] * A0r[i] - prop.re[i] * A0i[i]; a2 += prop.re[i] ** 2 + prop.im[i] ** 2; b2 += A0r[i] ** 2 + A0i[i] ** 2; }
      $("bpm_eta").textContent = ((cr * cr + ci * ci) / (a2 * b2)).toFixed(4);
      $("bpm_p").textContent = (100 * prop.power() / p0).toFixed(1) + " %";
      const I = WG.intensity(prop.re, prop.im), I0 = WG.intensity(A0r, A0i);
      const sel = []; for (let i = 0; i < grid.n; i++) if (Math.abs(grid.x[i]) <= xv) sel.push(i);
      const xs = sel.map(i => grid.x[i]), mx = Math.max(...sel.map(i => Math.max(I[i], I0[i])));
      const half = sk === "free" ? null : (sk === "single" ? 2 : 6);
      plot($("bpm_cut"), [{ x: xs, y: sel.map(i => I0[i] / mx), color: css("--muted"), dash: [6, 6], width: 2 }, { x: xs, y: sel.map(i => I[i] / mx), color: css("--red") }],
        { ymin: 0, ymax: 1.05, xlabel: "x (µm) — across the guide", ylabel: "intensity", bands: half ? [{ x0: -half, x1: half, color: css("--core") }] : [] });
      $("bpm_status").textContent = `Dashed: launched beam. Red: after ${fmtUm(Lz)}.` + (modeUsed ? " Identical, because a mode keeps its shape." : "");
    });
  }, 80);
  slider("bpm_w", v => v.toFixed(1) + " µm", run); slider("bpm_x", v => v.toFixed(1) + " µm", run);
  slider("bpm_t", v => v.toFixed(1) + "°", run); slider("bpm_L", v => fmtUm(v), run);
  $("bpm_struct").onchange = run; $("bpm_launch").onchange = run;
  redraws.push(run); run();
})();

// ================================================================== 4. coupler
const coupler = (function () {
  const map = new MapView($("c_map"));
  let last = null;
  const run = debounce(() => {
    const gap = +$("c_gap").value, lam = +$("c_lam").value, w2 = +$("c_w2").value, k0 = k0Of(lam);
    const half = gap / 2 + Math.max(4, w2) + 26;
    const grid = WG.makeGrid(-half, half, 0.05);
    const dc = WG.structures.coupler({ width: 4, gap, nCore: NCORE, nClad: NCLAD, width2: w2 });
    const n2 = WG.indexAt(dc, grid, 0);
    const same = Math.abs(w2 - 4) < 1e-9;
    let sm;
    if (same) sm = [WG.solveModes(n2, grid, k0, NCLAD, 1, { symmetry: 1 })[0], WG.solveModes(n2, grid, k0, NCLAD, 1, { symmetry: -1 })[0]];
    else sm = WG.solveModes(n2, grid, k0, NCLAD, 2);
    if (sm.length < 2 || !sm[1]) { $("c_status").textContent = "Only one supermode is guided here; try a smaller gap or longer wavelength."; return; }
    const Lc = Math.PI / (sm[0].beta - sm[1].beta);
    const iso = WG.structures.straight({ width: 4, nCore: NCORE, nClad: NCLAD, center: dc.c1 });
    const lm = WG.solveModes(WG.indexAt(iso, grid, 0), grid, k0, NCLAD, 1)[0];
    const xmid = 0.5 * ((dc.c1 + 2) + (dc.c2 - w2 / 2));
    // two-mode prediction of P2(z)
    const ce = sm.map(m => { let s = 0; for (let i = 0; i < grid.n; i++) s += lm.f[i] * m.f[i]; return s * grid.dx; });
    const P2pred = z => { let p = 0; const ph = (sm[1].beta - sm[0].beta) * z, cr = Math.cos(ph), ci = Math.sin(ph);
      for (let i = 0; i < grid.n; i++) if (grid.x[i] > xmid) { const ar = ce[0] * sm[0].f[i] + ce[1] * sm[1].f[i] * cr, ai = ce[1] * sm[1].f[i] * ci; p += ar * ar + ai * ai; } return p * grid.dx; };
    const zEnd = 2.2 * Lc, steps = 880, dz = zEnd / steps, every = 2;
    const prop = new WG.Propagator({ structure: dc, grid, lam, A0re: lm.f, nRef: 0.5 * (sm[0].neff + sm[1].neff), dz });
    const p0 = prop.power(), xv = gap / 2 + Math.max(4, w2) + 5;
    map.begin(grid, -xv, xv, steps / every + 1);
    map.marks = [{ col: Math.round(Lc / zEnd * (steps / every)), color: "#ffffff", dash: [3, 3], label: "predicted Lc" }];
    const zs = [], P1 = [], P2 = [], nth = (NCLAD ** 2 + NCORE ** 2) / 2;
    $("c_pred").textContent = fmtUm(Lc); $("c_meas").textContent = "…"; $("c_diff").textContent = "…";
    $("c_status").textContent = "Simulating…";
    const drawPlot = () => {
      const zz = Array.from({ length: 200 }, (_, k) => k / 199 * zEnd);
      plot($("c_plot"), [{ x: zz, y: zz.map(P2pred), color: css("--muted"), dash: [6, 6], width: 2 }, { x: zs, y: P1, color: css("--blue") }, { x: zs, y: P2, color: css("--red") }],
        { xmin: 0, xmax: zEnd, ymin: 0, ymax: 1.05, xlabel: "distance along the coupler z (µm)", ylabel: "fraction of power", vlines: [{ x: Lc, color: css("--accent"), label: "predicted L_c" }] });
    };
    runChunked("coupler", prop, steps, every, s => {
      const I = WG.intensity(prop.re, prop.im);
      let a = 0, b = 0; for (let i = 0; i < grid.n; i++) (grid.x[i] > xmid ? (b += I[i]) : (a += I[i]));
      zs.push(prop.z); P1.push(a * grid.dx / p0); P2.push(b * grid.dx / p0);
      map.push(I, n2, nth);
      if (s % 80 === 0 || s === steps) { map.render(); drawPlot(); }
    }, () => {
      map.render(); drawPlot();
      const Lm = WG.firstPeak(zs, P2);
      $("c_meas").textContent = Number.isFinite(Lm) ? fmtUm(Lm) : "–";
      $("c_diff").textContent = Number.isFinite(Lm) ? (100 * (Lm / Lc - 1)).toFixed(2) + " %" : "–";
      $("c_max").textContent = (100 * Math.max(...P2)).toFixed(0) + " %";
      $("c_status").textContent = same ? "Identical guides: (nearly) all the light crosses over." : "Guides differ: they're out of tune, so only part of the light crosses.";
    });
    last = { sm, Lc, grid, n2, dc, w2 };
    beat.draw();
  }, 120);
  slider("c_gap", v => v.toFixed(1) + " µm", run); slider("c_lam", v => v.toFixed(2) + " µm", run); slider("c_w2", v => v.toFixed(2) + " µm", run);
  redraws.push(run);
  return { run, get last() { return last; } };
})();

// beats explainer
const beat = (function () {
  const cv = $("beat_c"), c = cv.getContext("2d");
  let playing = false;
  function draw() {
    const L = coupler.last; if (!L) return;
    const t = +$("beat_z").value, { sm, Lc, grid } = L;
    $("beat_z_v").textContent = t.toFixed(2) + " L_c = " + fmtUm(t * Lc);
    const ph = Math.PI * t, cr = Math.cos(ph), ci = -Math.sin(ph);
    const sel = []; const xv = L.dc.c2 + 9; for (let i = 0; i < grid.n; i += 2) if (Math.abs(grid.x[i]) <= xv) sel.push(i);
    const xs = sel.map(i => grid.x[i]), e = sm[0].f, o = sm[1].f, s2 = Math.SQRT1_2;
    const W = cv.width, H = cv.height; c.clearRect(0, 0, W, H);
    const top = { getContext: () => c, width: W, height: H };
    // draw two stacked plots using offscreen canvases
    const a = document.createElement("canvas"); a.width = W; a.height = H / 2;
    const b = document.createElement("canvas"); b.width = W; b.height = H / 2;
    const bands = [{ x0: L.dc.c1 - 2, x1: L.dc.c1 + 2, color: css("--core") }, { x0: L.dc.c2 - L.w2 / 2, x1: L.dc.c2 + L.w2 / 2, color: css("--core") }];
    const mx = Math.max(...sel.map(i => Math.abs(e[i]))) * s2 * 1.15;
    plot(a, [{ x: xs, y: sel.map(i => e[i] * s2), color: css("--blue") }, { x: xs, y: sel.map(i => o[i] * cr * s2), color: css("--red") }], { ymin: -mx, ymax: mx, ylabel: "field", bands, hlines: [{ y: 0, color: css("--line"), dash: [] }] });
    const I = sel.map(i => (e[i] * s2 + o[i] * cr * s2) ** 2 + (o[i] * ci * s2) ** 2), Imax = Math.max(...sel.map(i => (e[i] * s2 + o[i] * s2) ** 2)) * 1.1;
    plot(b, [{ x: xs, y: I, color: css("--ink") }], { ymin: 0, ymax: Imax, xlabel: "x (µm)", ylabel: "|sum|²", bands });
    c.drawImage(a, 0, 0); c.drawImage(b, 0, H / 2);
    void top;
  }
  slider("beat_z", () => "", draw);
  $("beat_play").onclick = () => { playing = !playing; $("beat_play").textContent = playing ? "pause" : "play"; if (playing) tick(); };
  function tick() { if (!playing) return; const el = $("beat_z"); el.value = ((+el.value + 0.006) % 2).toFixed(3); draw(); requestAnimationFrame(tick); }
  redraws.push(draw);
  return { draw };
})();
coupler.run();

// ================================================================== 5. MMI
(function mmi() {
  const map = new MapView($("m_map"));
  const rowsLabel = () => map.rows - 6;
  let res = null;
  const lam = 1.55, k0 = k0Of(lam);
  function show() {
    if (!res) return;
    const { zs, e1, e2, L0, total, acc, zmax } = res;
    const Lcut = +$("m_L").value; $("m_L_v").textContent = Lcut.toFixed(0) + " µm";
    let k = 0; while (k < zs.length - 1 && zs[k] - acc < Lcut) k++;
    map.marks = [{ col: Math.round((acc + L0) / zmax * (map.nCols - 1)), color: "#7fdbff", dash: [3, 3], label: "3Lπ/8", y: rowsLabel() },
      { col: Math.round((acc + Lcut) / zmax * (map.nCols - 1)), color: "#ffffff", label: "cut" }];
    map.render();
    const tot = e1.map((v, i) => v + e2[i]);
    plot($("m_plot"), [{ x: zs.map(z => z - acc), y: tot, color: css("--red") }], { xmin: 0, xmax: zmax - acc, ymin: 0, ymax: 1.05, xlabel: "length of the wide section (µm)", ylabel: "light into outputs",
      vlines: [{ x: L0, color: css("--blue"), label: "3Lπ/8" }, { x: Lcut, color: css("--accent"), dash: [], label: "" }] });
    const c = $("m_bar").getContext("2d"), W = 500, H = 260; c.clearRect(0, 0, W, H);
    [[e1[k], "output 1", css("--blue")], [e2[k], "output 2", css("--red")]].forEach(([v, lab, col], j) => {
      const x = 90 + j * 200, h = v * (H - 70);
      c.fillStyle = col; c.fillRect(x, H - 40 - h, 120, h); c.fillStyle = css("--ink"); c.font = "22px 'IBM Plex Sans', system-ui, sans-serif"; c.textAlign = "center";
      c.fillText((100 * v).toFixed(1) + " %", x + 60, H - 48 - h); c.fillStyle = css("--muted"); c.fillText(lab, x + 60, H - 12);
    });
    c.strokeStyle = css("--muted"); c.setLineDash([6, 6]); c.beginPath(); c.moveTo(60, H - 40 - 0.5 * (H - 70)); c.lineTo(W - 20, H - 40 - 0.5 * (H - 70)); c.stroke(); c.setLineDash([]);
    c.fillStyle = css("--muted"); c.font = "14px 'IBM Plex Sans', system-ui, sans-serif"; c.textAlign = "left"; c.fillText("50 %", 8, H - 44 - 0.5 * (H - 70));
    $("m_loss").textContent = (-10 * Math.log10(tot[k])).toFixed(2) + " dB";
    void total;
  }
  const run = debounce(() => {
    const Wm = +$("m_w").value;
    const We = Wm + lam / Math.PI / Math.sqrt(NCORE ** 2 - NCLAD ** 2), Lpi = 4 * NCORE * We * We / (3 * lam), L0 = 3 * Lpi / 8, xo = We / 4;
    const acc = 30, Lmmi = 1.7 * L0, zmax = acc + Lmmi;
    const grid = WG.makeGrid(-(Wm / 2 + 20), Wm / 2 + 20, 0.1);
    const st = WG.structures.mmi({ widthMMI: Wm, lengthMMI: Lmmi, widthIO: 4, nCore: NCORE, nClad: NCLAD, access: acc, outOffset: xo });
    const mode = c => WG.solveModes(WG.indexAt(WG.structures.straight({ width: 4, nCore: NCORE, nClad: NCLAD, center: c }), grid, 0), grid, k0, NCLAD, 1)[0];
    const inp = mode(0), o1 = mode(-xo), o2 = mode(xo);
    const prop = new WG.Propagator({ structure: st, grid, lam, A0re: inp.f, nRef: inp.neff, dz: 1 });
    const steps = Math.round(zmax), every = 2, p0 = prop.power();
    map.begin(grid, -(Wm / 2 + 4), Wm / 2 + 4, Math.ceil(steps / every) + 1);
    const zs = [], e1 = [], e2 = [], nth = (NCLAD ** 2 + NCORE ** 2) / 2;
    $("m_pred").textContent = L0.toFixed(0) + " µm"; $("m_best").textContent = "…"; $("m_status").textContent = "Simulating…";
    $("m_L").max = Math.floor(Lmmi); $("m_L").value = Math.round(L0);
    res = null;
    runChunked("mmi", prop, steps, every, s => {
      zs.push(prop.z); e1.push(WG.coupledPower(prop.re, prop.im, o1.f, grid.dx) / p0); e2.push(WG.coupledPower(prop.re, prop.im, o2.f, grid.dx) / p0);
      map.push(WG.intensity(prop.re, prop.im), prop.n2, nth);
      if (s % 100 === 0) map.render();
    }, () => {
      res = { zs, e1, e2, L0, acc, zmax };
      let best = -1, bz = 0; zs.forEach((z, i) => { const L = z - acc; if (L > 0.6 * L0 && L < 1.5 * L0 && e1[i] + e2[i] > best) { best = e1[i] + e2[i]; bz = L; } });
      $("m_best").textContent = bz.toFixed(0) + " µm (" + (100 * (bz / L0 - 1) >= 0 ? "+" : "") + (100 * (bz / L0 - 1)).toFixed(1) + " %)";
      $("m_status").textContent = "Drag the cut: the bars show the split you'd get by ending the wide section there.";
      show();
    });
  }, 150);
  slider("m_w", v => v.toFixed(0) + " µm", run); slider("m_L", v => v.toFixed(0) + " µm", show);
  redraws.push(show); run();
})();

// ================================================================== 6. Y-branch
(function ybranch() {
  const map = new MapView($("y_map"), { log: true, floor: 1e-4 });
  const cache = new Map(), lam = 1.55, k0 = k0Of(lam);
  const drawPlot = () => {
    const pts = [...cache.entries()].sort((a, b) => a[0] - b[0]); if (!pts.length) return;
    const cur = +$("y_a").value;
    plot($("y_plot"), [{ x: pts.map(p => p[0]), y: pts.map(p => p[1]), color: css("--red"), width: 2 }, { x: pts.map(p => p[0]), y: pts.map(p => p[1]), color: css("--red"), dots: true, r: 5 },
      ...(cache.has(cur) ? [{ x: [cur], y: [cache.get(cur)], color: css("--accent"), dots: true, fill: true, r: 8 }] : [])],
      { xmin: 0, xmax: 5, ymin: 0, xlabel: "branch angle (°)", ylabel: "loss (dB)" });
  };
  const run = debounce(() => {
    const ang = +$("y_a").value;
    const grid = WG.makeGrid(-40, 40, 0.1);
    const st = WG.structures.ybranch({ width: 4, halfAngleDeg: ang, nCore: NCORE, nClad: NCLAD, inputLength: 100, separation: 20 });
    const s1 = WG.solveModes(WG.indexAt(WG.structures.straight({ width: 4, nCore: NCORE, nClad: NCLAD }), grid, 0), grid, k0, NCLAD, 1)[0];
    const prop = new WG.Propagator({ structure: st, grid, lam, A0re: s1.f, nRef: s1.neff, dz: 1 });
    const steps = Math.round(st.length), every = Math.max(1, Math.ceil(steps / map.maxCols)), p0 = prop.power();
    map.begin(grid, -20, 20, Math.ceil(steps / every) + 1);
    const nth = (NCLAD ** 2 + NCORE ** 2) / 2;
    $("y_status").textContent = "Simulating… (log scale, so the faint scattered light is visible)";
    runChunked("y", prop, steps, every, s => { map.push(WG.intensity(prop.re, prop.im), prop.n2, nth); if (s % (every * 40) === 0) map.render(); }, () => {
      map.render();
      // overlap with the two arm modes, tilted by ±angle (the arms are still diverging)
      const kx = k0 * s1.neff * Math.sin(ang * Math.PI / 180), c = 10, etas = [];
      for (const sg of [-1, 1]) {
        let cr = 0, ci = 0, ff = 0;
        for (let i = 0; i < grid.n; i++) {
          const xs = grid.x[i] - sg * c, j = (xs - grid.x[0]) / grid.dx, j0 = Math.floor(j);
          const f = j0 >= 0 && j0 < grid.n - 1 ? s1.f[j0] + (s1.f[j0 + 1] - s1.f[j0]) * (j - j0) : 0;
          const pr = Math.cos(sg * kx * grid.x[i]), pi = Math.sin(sg * kx * grid.x[i]);  // psi = f e^{i sg kx x}; overlap = Σ A conj(psi)
          cr += f * (prop.re[i] * pr + prop.im[i] * pi); ci += f * (prop.im[i] * pr - prop.re[i] * pi); ff += f * f;
        }
        etas.push((cr * cr + ci * ci) * grid.dx / ff / p0);
      }
      const loss = -10 * Math.log10(etas[0] + etas[1]);
      cache.set(ang, loss);
      $("y_loss").textContent = loss.toFixed(3) + " dB";
      $("y_split").textContent = (100 * etas[0] / (etas[0] + etas[1])).toFixed(1) + " / " + (100 * etas[1] / (etas[0] + etas[1])).toFixed(1);
      $("y_status").textContent = `Each arm leaves at ${ang.toFixed(1)}°. Loss measured where the arms are 20 µm apart.`;
      drawPlot();
    });
  }, 150);
  slider("y_a", v => v.toFixed(1) + "°", run);
  redraws.push(drawPlot);
  // seed the loss curve with a few angles, then show the default
  (async () => { for (const a of [0.5, 1, 2, 3, 4, 5, 1.5]) { $("y_a").value = a; $("y_a").dispatchEvent(new Event("input")); await new Promise(r => setTimeout(r, 700)); } })();
})();

// ================================================================== 7. bends
(function bend() {
  const map = new MapView($("b_map"), { log: true, floor: 1e-5 });
  const cache = new Map(), lam = 1.55, k0 = k0Of(lam);
  const grid = WG.makeGrid(-30, 60, 0.1);
  const straight = WG.structures.straight({ width: 4, nCore: NCORE, nClad: NCLAD });
  const s1 = WG.solveModes(WG.indexAt(straight, grid, 0), grid, k0, NCLAD, 1)[0];
  function drawIndex(R) {
    const st = WG.structures.bend({ width: 4, nCore: NCORE, nClad: NCLAD, radius: R });
    const xs = [], ns = []; for (let i = 0; i < grid.n; i += 3) { const x = grid.x[i]; xs.push(x); ns.push((Math.abs(x) <= 2 ? NCORE : NCLAD) * (1 + x / R)); }
    const xc = R * (s1.neff / NCLAD - 1);
    plot($("b_index"), [{ x: xs, y: ns, color: css("--blue") }, { x: [xc], y: [s1.neff], color: css("--accent"), dots: true, fill: true, r: 7 }],
      { xlabel: "x (µm) — outside of the bend →", ylabel: "equivalent index", hlines: [{ y: s1.neff, color: css("--muted") }], ymin: 1.44, ymax: 1.48 });
    void st;
  }
  const drawPlot = () => {
    const pts = [...cache.entries()].sort((a, b) => a[0] - b[0]); if (!pts.length) return;
    const cur = +$("b_R").value;
    plot($("b_plot"), [{ x: pts.map(p => p[0]), y: pts.map(p => p[1]), color: css("--red"), dots: true, r: 5 },
      ...(cache.has(cur) ? [{ x: [cur], y: [cache.get(cur)], color: css("--accent"), dots: true, fill: true, r: 8 }] : [])],
      { logy: true, xmin: 1.5, xmax: 6, ymin: Math.min(...pts.map(p => p[1])) / 2, ymax: Math.max(...pts.map(p => p[1])) * 2, xlabel: "bend radius (mm)", ylabel: "loss (dB/mm)" });
  };
  const run = debounce(() => {
    const Rmm = +$("b_R").value, R = Rmm * 1000;
    drawIndex(R);
    const st = WG.structures.bend({ width: 4, nCore: NCORE, nClad: NCLAD, radius: R });
    const prop = new WG.Propagator({ structure: st, grid, lam, A0re: s1.f, nRef: s1.neff, dz: 1 });
    const steps = 4000, every = 10, core = () => { let a = 0; for (let i = 0; i < grid.n; i++) if (grid.x[i] > -6 && grid.x[i] < 8) a += prop.re[i] ** 2 + prop.im[i] ** 2; return a; };
    map.begin(grid, -15, 60, steps / every + 1);
    let Pmid = 0;
    $("b_status").textContent = "Simulating 4 mm of bend…";
    runChunked("bend", prop, steps, every, s => { if (s === 2000) Pmid = core(); map.push(WG.intensity(prop.re, prop.im), prop.n2, (NCLAD ** 2 + NCORE ** 2) / 2 * 10); if (s % 400 === 0) map.render(); }, () => {
      map.render();
      const loss = 10 * Math.log10(Pmid / core()) / 2;
      cache.set(Rmm, loss);
      $("b_loss").textContent = loss < 0.01 ? loss.toExponential(2) : loss.toFixed(3);
      $("b_turn").textContent = (loss * Math.PI / 2 * Rmm).toPrecision(3);
      $("b_status").textContent = "Log-scale intensity, outside of the bend is up. Loss fitted over the last 2 mm.";
      drawPlot();
    });
  }, 150);
  slider("b_R", v => v.toFixed(1) + " mm", run);
  redraws.push(drawPlot, () => drawIndex(+$("b_R").value * 1000));
  (async () => { for (const r of [2, 3, 4, 5, 2.5]) { $("b_R").value = r; $("b_R").dispatchEvent(new Event("input")); await new Promise(res => setTimeout(res, 900)); } })();
})();

// ================================================================== 8. fibre modes + media
(function fiber() {
  const F = DATA.fiber, body = $("fiber_body");
  if (!F) { body.innerHTML = '<p class="legend">Run <code>python -m wglab demo</code> and rebuild this page to see the fibre modes.</p>'; return; }
  F.modes.forEach((m, k) => {
    const fig = document.createElement("figure");
    fig.innerHTML = `<canvas id="fm${k}" style="background:#fff"></canvas><figcaption><b>${m.label}</b> · n_eff = ${m.neff.toFixed(6)}</figcaption>`;
    body.appendChild(fig);
    const cv = $("fm" + k), u8 = Uint8Array.from(atob(m.data), ch => ch.charCodeAt(0)), n = F.n;
    cv.width = n; cv.height = n; const c = cv.getContext("2d"), im = c.createImageData(n, n);
    for (let iy = 0; iy < n; iy++) for (let ix = 0; ix < n; ix++) { const v = u8[iy * n + ix] * 3, p = ((n - 1 - iy) * n + ix) * 4; im.data[p] = DIV[v]; im.data[p + 1] = DIV[v + 1]; im.data[p + 2] = DIV[v + 2]; im.data[p + 3] = 255; }
    c.putImageData(im, 0, 0); c.strokeStyle = "#222"; c.setLineDash([3, 3]); c.beginPath(); c.arc(n / 2, n / 2, F.radius / F.lim * n / 2, 0, 7); c.stroke();
  });
})();
(function media() {
  if (!FIGS.length && !ANIMS.length) return;
  $("media").classList.remove("hidden");
  $("anims").innerHTML = ANIMS.map(f => `<figure><img loading="lazy" src="../animations/${f}" alt="${f}"><figcaption>${f}</figcaption></figure>`).join("");
  $("figs").innerHTML = FIGS.map(f => `<figure><a href="../figures/${f}"><img loading="lazy" src="../figures/${f}" alt="${f}"></a><figcaption>${f}</figcaption></figure>`).join("");
})();

// theme toggle
$("theme").addEventListener("click", () => {
  const r = document.documentElement, dark = r.dataset.theme ? r.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  r.dataset.theme = dark ? "light" : "dark";
  try { localStorage.setItem("wgtheme", r.dataset.theme); } catch (e) { /* storage unavailable */ }
  redraws.forEach(f => f());
});
try { const t = localStorage.getItem("wgtheme"); if (t) { document.documentElement.dataset.theme = t; redraws.forEach(f => f()); } } catch (e) { /* storage unavailable */ }
