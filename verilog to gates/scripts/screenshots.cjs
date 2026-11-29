// Captures README screenshots from a running preview server:
//   npm run build && npx vite preview --port 4173 &  node scripts/screenshots.cjs
const { chromium } = require('playwright');
const path = require('path');
const out = (n) => path.join(__dirname, '../docs/screenshots', n);
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
  await p.goto('http://localhost:4173/');
  await p.evaluate(() => localStorage.clear());
  await p.reload();
  await p.waitForTimeout(800);
  const pick = async (id) => {
    await p.selectOption('#example-select', id);
    await p.waitForTimeout(900);
  };
  // 1. Ripple adder, collapsed boxes, timing tab
  await pick('ripple4');
  await p.evaluate(() => window.__v2g.setInputs({ a: 7, b: 9, cin: 0 }));
  await p.click('.tabs button[data-tab=timing]');
  await p.waitForTimeout(700);
  await p.screenshot({ path: out('ripple4.png') });
  // 2. Hazard demo
  await pick('hazard');
  await p.evaluate(() => window.__v2g.setInputs({ a: 1, b: 1, c: 1 }));
  await p.waitForTimeout(400);
  await p.click('.tabs button[data-tab=hazards]');
  await p.click('#model-transport');
  await p.waitForTimeout(200);
  await p.evaluate(() => window.__v2g.setInputs({ a: 0 }));
  await p.waitForTimeout(700);
  await p.click('#btn-wave-fit');
  await p.waitForTimeout(300);
  await p.screenshot({ path: out('hazard.png') });
  await p.click('#model-inertial');
  // 3. Traffic FSM, dark theme, running a few clocks
  await pick('traffic');
  await p.evaluate(() => window.__v2g.setInputs({ rst_n: 0, car_waiting: 1 }));
  await p.waitForTimeout(300);
  await p.evaluate(() => window.__v2g.setInputs({ rst_n: 1 }));
  for (let i = 0; i < 9; i++) {
    await p.click('#btn-step');
    await p.waitForTimeout(150);
  }
  await p.click('#btn-wave-fit');
  await p.click('.tabs button[data-tab=timing]');
  await p.click('#btn-theme');
  await p.waitForTimeout(500);
  await p.screenshot({ path: out('traffic-dark.png') });
  await p.click('#btn-theme');
  // 4. Counter with source linking
  await pick('counter');
  await p.click('.cm-line >> nth=11');
  await p.waitForTimeout(400);
  await p.screenshot({ path: out('linking.png') });
  await b.close();
})();
