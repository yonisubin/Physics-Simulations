// End-to-end check of the glossary tooltips with Playwright + headless Chromium.
//
//   npm run build && npm run test:tooltips      (or: node scripts/tooltips.mjs [--shots DIR] [--port 4319])
//
// Serves dist/ with `vite preview`, waits until Python (Pyodide + arraylab) is ready, then checks
// desktop hover / focus / Esc behaviour, mobile tap behaviour, viewport fit, no horizontal scroll,
// and that every view has at least 8 glossary terms. Prints PASS/FAIL per check; exits 1 on failure.
// With --shots DIR it saves tip-desktop-light.png, tip-desktop-dark.png and tip-mobile.png.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '..');
const { glossary } = await import(pathToFileURL(path.join(webDir, 'src', 'glossary.js')).href);
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const PORT = Number(opt('--port', 4319));
const SHOTS = opt('--shots', null);
const MIN_TERMS = 8;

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

let failures = 0;
async function check(name, fn) {
  try {
    const detail = await fn();
    console.log(`PASS  ${name}${detail ? ` (${detail})` : ''}`);
  } catch (e) {
    failures += 1;
    console.log(`FAIL  ${name}: ${e.message.split('\n')[0]}`);
  }
}
const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
const norm = (s) => s.replace(/\s+/g, ' ').trim();

const TIP = '[role="tooltip"]';
async function ready(page) {
  await page.goto(url);
  await page.waitForSelector('.app[data-ready="true"]', { timeout: 180000 });
}
async function waitResults(page) {
  await page.waitForSelector('.metrics .metric', { timeout: 60000 });
}
async function tipGone(page) {
  await page.waitForSelector(TIP, { state: 'detached', timeout: 2000 });
}

const server = await startServer();
const url = `http://127.0.0.1:${PORT}/`;
let browser;
try {
  browser = await chromium.launch();

  // ------------------------------------------------------------------ desktop
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: scheme });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await ready(page);
    await waitResults(page);
    const hpbw = page.locator('.metric .term[data-term="hpbw"]');

    if (scheme === 'light') {
      await check('desktop: hover on HPBW metric shows glossary tooltip', async () => {
        await hpbw.hover();
        const tip = page.locator(TIP);
        await tip.waitFor({ state: 'visible', timeout: 2000 });
        const text = norm(await tip.innerText());
        assert(text.includes(norm(glossary.hpbw.text)), `tooltip text mismatch: "${text.slice(0, 80)}…"`);
        const described = await hpbw.getAttribute('aria-describedby');
        assert(described && described === (await tip.getAttribute('id')), 'aria-describedby does not point at the tooltip');
        return `${text.length} chars`;
      });
      await check('desktop: moving the pointer away closes it', async () => {
        await page.mouse.move(640, 790);
        await tipGone(page);
      });
      await check('desktop: keyboard focus opens it, Esc closes it', async () => {
        await hpbw.focus();
        await page.locator(TIP).waitFor({ state: 'visible', timeout: 2000 });
        await page.keyboard.press('Escape');
        await tipGone(page);
      });
      await check('desktop: only one popover open at a time', async () => {
        await page.locator('.metric .term[data-term="directivity"]').hover();
        await page.locator(TIP).waitFor({ state: 'visible', timeout: 2000 });
        await hpbw.hover();
        await page.waitForTimeout(300);
        const n = await page.locator(TIP).count();
        assert(n === 1, `${n} tooltips open`);
        await page.mouse.move(640, 790);
        await tipGone(page);
      });

      // every view has >= MIN_TERMS terms
      for (const [tab, label] of [['Pattern', 'Pattern'], ['Adaptive', 'Adaptive nulling'], ['DOA', 'DOA']]) {
        await check(`${label} view has at least ${MIN_TERMS} Terms`, async () => {
          await page.click(`.tabs button:has-text("${tab}")`);
          await waitResults(page);
          await page.waitForSelector('.legend-note .term');
          const n = await page.locator('main .term').count();
          assert(n >= MIN_TERMS, `only ${n}`);
          const keys = await page.locator('main .term').evaluateAll((els) => els.map((e) => e.dataset.term));
          const missing = keys.filter((k) => !glossary[k]);
          assert(!missing.length, `unknown keys ${missing.join(',')}`);
          return `${n} terms`;
        });
      }
      await check('clicking a Term inside a <label> does not toggle its checkbox', async () => {
        // Adaptive view: "Diagonal loading" toggle
        await page.click('.tabs button:has-text("Adaptive")');
        await waitResults(page);
        const lab = page.locator('label.toggle', { has: page.locator('.term[data-term="diagonal-loading"]') });
        const box = lab.locator('input[type="checkbox"]');
        const before = await box.isChecked();
        await lab.locator('.term').click();
        await page.waitForTimeout(200);
        assert((await box.isChecked()) === before, 'checkbox changed');
        await page.mouse.move(640, 790);
        await page.keyboard.press('Escape');
        await page.click('.tabs button:has-text("Pattern")');
        await waitResults(page);
      });
    }

    if (SHOTS) {
      fs.mkdirSync(SHOTS, { recursive: true });
      await page.waitForSelector('.plot .main-svg');
      await page.waitForTimeout(600);
      await hpbw.hover();
      await page.locator(TIP).waitFor({ state: 'visible' });
      await page.screenshot({ path: path.join(SHOTS, `tip-desktop-${scheme}.png`) });
    }
    await ctx.close();
  }

  // ------------------------------------------------------------------ mobile
  {
    const ctx = await browser.newContext({ ...devices['iPhone 13'] });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.error('[page error]', e.message));
    await ready(page);
    await waitResults(page);
    const term = page.locator('.term[data-term="phase-bits"]');

    await check('mobile: tapping "Phase-shifter bits" opens a popover inside the viewport', async () => {
      await term.scrollIntoViewIfNeeded();
      await term.tap();
      const tip = page.locator(TIP);
      await tip.waitFor({ state: 'visible', timeout: 2000 });
      await page.waitForTimeout(100);
      const box = await tip.boundingBox();
      const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.w && box.y + box.height <= vp.h,
        `box ${JSON.stringify(box)} outside ${vp.w}x${vp.h}`);
      const text = norm(await tip.innerText());
      assert(text.includes(norm(glossary['phase-bits'].text)), 'tooltip text mismatch');
      return `x ${box.x.toFixed(0)}–${(box.x + box.width).toFixed(0)} of ${vp.w}, y ${box.y.toFixed(0)}–${(box.y + box.height).toFixed(0)} of ${vp.h}`;
    });
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'tip-mobile.png') });
    await check('mobile: tapping elsewhere closes it', async () => {
      const tb = await term.boundingBox();
      // tap a non-interactive spot well away from the term and its popover
      const y = tb.y > 300 ? 40 : 600;
      await page.touchscreen.tap(195, y);
      await tipGone(page);
    });
    await check('mobile: tapping the term again toggles it closed', async () => {
      await term.tap();
      await page.locator(TIP).waitFor({ state: 'visible', timeout: 2000 });
      await term.tap();
      await tipGone(page);
    });
    await check('mobile: term touch target at least 24 px tall', async () => {
      const h = (await term.boundingBox()).height;
      assert(h >= 24, `${h} px`);
      return `${h} px`;
    });
    await check('mobile: no horizontal scroll', async () => {
      const r = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: window.innerWidth }));
      assert(r.sw <= r.w, `scrollWidth ${r.sw} > innerWidth ${r.w}`);
      return `scrollWidth ${r.sw} <= innerWidth ${r.w}`;
    });
    await ctx.close();
  }
} finally {
  if (browser) await browser.close();
  server.kill();
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
