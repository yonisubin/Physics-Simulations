import { expect, test, type Page } from '@playwright/test';

const store = (page: Page) => page.evaluate(() => (window as any).semisim.store.getState());

async function converged(page: Page, timeout = 30_000) {
  await expect(page.getByTestId('convergence-badge')).toHaveAttribute('data-state', 'ok', { timeout });
}

async function setBias(page: Page, v: number) {
  await page.getByTestId('bias-slider').evaluate((el: HTMLInputElement, v: number) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(el, String(v));
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);
}

/** The canvas has drawn something (not a blank frame). */
async function painted(page: Page, testId: string) {
  return page.getByTestId(testId).locator('canvas').first().evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext('2d');
    if (!ctx) return true; // WebGL canvas: presence is enough
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4 * 97) if (d[i] > 0) n++;
    return n > 50;
  });
}

test('diode: loads, solves, plots and scrubs @tablet', async ({ page }) => {
  await page.goto('/');
  await converged(page);
  expect(await painted(page, 'band-diagram')).toBe(true);
  expect(await painted(page, 'curve-plot')).toBe(true);
  await setBias(page, 0.6);
  await expect(page.getByTestId('bias-value')).toContainText('0.60');
  const s = await store(page);
  expect(s.results.points.length).toBeGreaterThan(100);
  expect(s.results.points.every((p: any) => p.meta.converged)).toBe(true);
});

test('MOS capacitor: C–V curve with LF and HF branches', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('tab-moscap').click();
  await converged(page);
  expect(await painted(page, 'curve-plot')).toBe(true);
  const s = await store(page);
  const cox = s.results.info.analytic.cox;
  const last = s.results.points[s.results.points.length - 1].meta.scalars;
  expect(last.c_lf / cox).toBeGreaterThan(0.9); // LF recovers to C_ox in inversion
  expect(last.c_hf / cox).toBeLessThan(0.35); // HF stays at C_min
});

test('acceptance: MOSFET preset, sweep V_GS, the inversion channel forms', async ({ page }) => {
  await page.goto('/');
  await converged(page);
  await page.getByTestId('presets').click();
  await page.getByTestId('preset-mosfet').click();
  await converged(page, 150_000);
  await expect(page.getByTestId('heatmap')).toBeVisible();
  const s = await store(page);
  const pts = s.results.points;
  expect(pts.length).toBe(11);
  const off = pts[0].meta.scalars.mid_channel_sheet_n;
  const on = pts[pts.length - 1].meta.scalars.mid_channel_sheet_n;
  expect(on / off).toBeGreaterThan(1e6); // electrons appear under the gate
  expect(on).toBeGreaterThan(1e12); // cm^-2: a real inversion layer
  await setBias(page, 0.0);
  await expect(page.getByTestId('bias-value')).toContainText('0.00');
  await page.getByTestId('field2d').selectOption('psi');
  await page.getByTestId('cutline-preset').getByText('Source → drain').click();
  expect(await painted(page, 'cut-bands')).toBe(true);
});

test('lesson walkthrough and share link round-trip', async ({ page }) => {
  await page.goto('/');
  await converged(page);
  await page.getByTestId('lessons').click();
  await page.getByTestId('lesson-mos').click();
  await expect(page.getByTestId('lesson-panel')).toBeVisible();
  await converged(page);
  await page.getByTestId('lesson-next').click();
  await page.getByTestId('lesson-next').click();
  await expect(page.getByTestId('bias-value')).toContainText('1.5');
  await page.waitForTimeout(600);
  const url = page.url();
  expect(url).toContain('#s=');
  const p2 = await page.context().newPage();
  await p2.goto(url);
  await converged(p2);
  const s = await store(p2);
  expect(s.device).toBe('moscap');
  expect(s.bias.moscap).toBeCloseTo(1.5, 5);
});
