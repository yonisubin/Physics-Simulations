// Benchmark the in-browser compute path with Playwright + headless Chromium.
//
//   npm run build && npm run bench          (or: node scripts/bench.mjs [--runs 20] [--shots DIR])
//
// Serves dist/ with `vite preview`, waits for Pyodide, then calls the worker through
// window.__arraylab.call() for the two budget cases (8x8 URA uv pattern, 64-element
// ULA cut). Reports worker-side Python time (`ms`) and the main-thread round trip.
// With --shots DIR it also saves one screenshot per view (deviceScaleFactor 2).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const RUNS = Number(opt('--runs', 20));
const SHOTS = opt('--shots', null);
const PORT = Number(opt('--port', 4317));
const BUDGET_MS = 50;

if (!fs.existsSync(path.join(webDir, 'dist', 'index.html'))) {
  console.error('dist/ not found: run `npm run build` first');
  process.exit(1);
}

function startServer() {
  const vite = path.join(webDir, 'node_modules', '.bin', 'vite');
  const proc = spawn(vite, ['preview', '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], {
    cwd: webDir, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('vite preview did not start')), 20000);
    const onData = (buf) => {
      if (buf.toString().includes(String(PORT))) { clearTimeout(timer); resolve(proc); }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => reject(new Error(`vite preview exited (${code})`)));
  });
}

const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};

const CASES = [
  ['URA 8x8 uv pattern (FFT)', 'pattern', { geometry: 'ura', nx: 8, ny: 8, d: 0.5, theta0: 30, phi0: 45, taper: 'taylor', nbar: 5, sll: 30 }],
  ['ULA 64-element cut', 'pattern', { geometry: 'ula', n: 64, d: 0.5, theta0: 20, taper: 'chebyshev', sll: 30 }],
  // informational (not budgeted): other views and the non-isotropic paths
  ['  info: ULA 64, dipole, drag', 'pattern', { geometry: 'ula', n: 64, theta0: 20, element: 'halfwave_dipole', fast: true }, false],
  ['  info: ULA 64, dipole, settled', 'pattern', { geometry: 'ula', n: 64, theta0: 20, element: 'halfwave_dipole' }, false],
  ['  info: adaptive N=16, 2 jam', 'adaptive', { n: 16, target: 0, jammers: [{ theta: 32, jnr: 30 }, { theta: -45, jnr: 40 }], L: 64, loading_db: 0 }, false],
  ['  info: DOA N=10, 3 sources', 'doa', { n: 10, sources: [-12, 8, 40], snr: 5, L: 200, theta0: 0 }, false],
];

const server = await startServer();
const url = `http://127.0.0.1:${PORT}/`;
let browser;
let failed = false;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.error('[page error]', e.message));
  const t0 = Date.now();
  await page.goto(url);
  await page.waitForSelector('.app[data-ready="true"]', { timeout: 180000 });
  console.log(`Pyodide + arraylab ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  console.log(`\n${RUNS} runs per case (after 3 warm-up calls); times in ms`);
  console.log('case                          python median   p90 | round-trip median   p90');
  for (const [name, cmd, params, budgeted = true] of CASES) {
    const res = await page.evaluate(async ({ cmd, params, runs }) => {
      const { call } = window.__arraylab;
      for (let i = 0; i < 3; i++) await call(cmd, params);
      const ms = [];
      const rtt = [];
      for (let i = 0; i < runs; i++) {
        // vary the steering a little so nothing is trivially memoised
        const p = { ...params, theta0: params.theta0 + (i % 5) * 0.5 };
        const r = await call(cmd, p);
        ms.push(r.ms);
        rtt.push(r.rtt);
      }
      return { ms, rtt };
    }, { cmd, params, runs: RUNS });
    const med = quantile(res.ms, 0.5);
    const p90 = quantile(res.ms, 0.9);
    const rmed = quantile(res.rtt, 0.5);
    const rp90 = quantile(res.rtt, 0.9);
    if (budgeted && med > BUDGET_MS) failed = true;
    console.log(`${name.padEnd(30)}${med.toFixed(1).padStart(10)}${p90.toFixed(1).padStart(7)} |${rmed.toFixed(1).padStart(18)}${rp90.toFixed(1).padStart(7)}`);
  }
  console.log(failed ? `\nFAIL: a median exceeds the ${BUDGET_MS} ms budget` : `\nOK: both medians under the ${BUDGET_MS} ms budget`);

  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    const settle = async () => {
      await page.waitForFunction(() => !document.querySelector('.timing .busy') && document.querySelector('.plot .main-svg'));
      await page.waitForTimeout(800);
    };
    // Pattern: 8x8 URA steered to (30, 45)
    await page.click('.tabs button:has-text("Pattern")');
    await page.click('.segmented button:has-text("URA")');
    await settle();
    await page.screenshot({ path: path.join(SHOTS, 'web-pattern-ura.png'), fullPage: true });
    await page.click('.segmented button:has-text("ULA")');
    await settle();
    await page.screenshot({ path: path.join(SHOTS, 'web-pattern.png'), fullPage: true });
    await page.click('.tabs button:has-text("Adaptive")');
    await settle();
    await page.screenshot({ path: path.join(SHOTS, 'web-adaptive.png'), fullPage: true });
    await page.click('.tabs button:has-text("DOA")');
    await settle();
    await page.screenshot({ path: path.join(SHOTS, 'web-doa.png'), fullPage: true });
    // phone width
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('.tabs button:has-text("Pattern")');
    await settle();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`phone width (390 px) horizontal overflow: ${overflow} px`);
    await page.screenshot({ path: path.join(SHOTS, 'web-phone.png'), fullPage: false });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.click('.segmented button:has-text("URA")');
    await settle();
    await page.screenshot({ path: path.join(SHOTS, 'web-pattern-ura-dark.png'), fullPage: true });
    console.log(`screenshots written to ${SHOTS}`);
  }
} finally {
  if (browser) await browser.close();
  server.kill();
}
process.exit(failed ? 2 : 0);
