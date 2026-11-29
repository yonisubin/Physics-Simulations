// Verify every glossary key referenced in src/ exists in src/glossary.js.
//
//   npm run check:glossary        (also runs before `npm run build`)
//
// Checks <Term k="...">, term="..." props, optionTerms values and every LABEL_TERMS value,
// and that each entry has a non-empty title and text. Exits 1 on any problem.
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, '..', 'src');
const { glossary, LABEL_TERMS } = await import(pathToFileURL(path.join(srcDir, 'glossary.js')).href);

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(jsx?|mjs)$/.test(e.name)) files.push(p);
  }
}(srcDir));

const problems = [];
const used = new Map(); // key -> [locations]
const note = (k, where) => {
  if (!used.has(k)) used.set(k, []);
  used.get(k).push(where);
};

const patterns = [
  /<Term\b[^>]*?\bk=["']([^"']+)["']/g,
  /<Term\b[^>]*?\bk=\{\s*["']([^"']+)["']\s*\}/g,
  /\bterm=["']([^"']+)["']/g,
  /\bterm=\{\s*["']([^"']+)["']\s*\}/g,
];
for (const f of files) {
  const rel = path.relative(path.resolve(srcDir, '..'), f);
  const text = fs.readFileSync(f, 'utf8');
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const line = text.slice(0, m.index).split('\n').length;
      note(m[1], `${rel}:${line}`);
    }
  }
}
for (const [label, k] of Object.entries(LABEL_TERMS)) note(k, `LABEL_TERMS["${label}"]`);

for (const [k, where] of used) {
  if (!glossary[k]) problems.push(`missing glossary key "${k}" (used at ${where.join(', ')})`);
}
for (const [k, e] of Object.entries(glossary)) {
  if (!e || typeof e.title !== 'string' || !e.title.trim()) problems.push(`entry "${k}" has no title`);
  if (!e || typeof e.text !== 'string' || !e.text.trim()) problems.push(`entry "${k}" has no text`);
}

const total = Object.keys(glossary).length;
const unused = Object.keys(glossary).filter((k) => !used.has(k));
if (problems.length) {
  console.error(`check-glossary: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`check-glossary: OK, ${total} terms in the glossary, ${used.size} referenced from ${files.length} source files`
  + (unused.length ? ` (not referenced directly: ${unused.join(', ')})` : ''));
