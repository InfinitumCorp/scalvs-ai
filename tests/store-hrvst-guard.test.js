// Store rules section 5: HRVST "always on" collection needs a consent gate before store review, and no new
// no-consent collection may be added. HRVST's collection code lives in its own repo (hrvst-ref), not here.
// This repo only names HRVST as a product label, token and listing. This test fails if HRVST appears in any
// new file, so that anyone adding HRVST code here goes through the consent review first.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'Pods', 'build', 'DerivedData']);
const HRVST = /hrvst/i;

// Files that already name HRVST, and why. Adding a file here needs the store consent review (PROGRESS.md).
const ALLOWED = new Set([
  'src/data.js', // product question on the data-licensing offer
  'src/exchange.js', // product listing
  'src/firm/firm-suite.js', // product wordmark and token label
]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

test('HRVST appears only in the known display files', () => {
  const hits = walk(root)
    .filter((f) => !f.endsWith(`${sep}PROGRESS.md`) && !f.includes(`${sep}tests${sep}`))
    .filter((f) => {
      const text = readFileSync(f, 'utf8');
      return HRVST.test(text);
    })
    .map((f) => relative(root, f).split(sep).join('/'));
  const unexpected = hits.filter((h) => !ALLOWED.has(h));
  assert.deepEqual(unexpected, [], 'new HRVST code needs a store consent gate (STORE-LAUNCH-RULES section 5) before it ships');
});

test('the allowed HRVST files still exist', () => {
  for (const f of ALLOWED) assert.doesNotThrow(() => statSync(join(root, f)), f);
});
