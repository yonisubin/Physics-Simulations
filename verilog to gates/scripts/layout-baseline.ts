// Records crossing counts and wire lengths per test design into tests/layout-baseline.json.
// Run after an intentional layout improvement: npx vite-node scripts/layout-baseline.ts
import { writeFileSync } from 'fs';
import { join } from 'path';
import { layoutNetlist } from '../src/layout/layout';
import { layoutCases } from '../tests/helpers/layoutcases';

const out: Record<string, { crossings: number; wireLength: number }> = {};
for (const c of layoutCases()) {
  const l = layoutNetlist(c.nl, c.view);
  out[c.name] = { crossings: l.metrics.crossings, wireLength: l.metrics.wireLength };
  console.log(c.name.padEnd(24), l.metrics.crossings, l.metrics.wireLength);
}
writeFileSync(join(__dirname, '../tests/layout-baseline.json'), JSON.stringify(out, null, 2) + '\n');
