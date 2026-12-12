// The browser's JavaScript copy of inf512-v1 (src/vendor/) must match third_party/inf512-v1 exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { vendored } from '../scripts/vendor-inf512.mjs';

test('src/vendor/inf512-v1 is the type-stripped third_party/inf512-v1 (run node scripts/vendor-inf512.mjs)', () => {
  for (const f of vendored()) assert.equal(readFileSync(f.path, 'utf8'), f.text, f.path);
});

test('the browser copy seals envelopes the reference TypeScript opens', async () => {
  const js = await import('../src/vendor/inf512-v1/web.js');
  const ts = await import('../third_party/inf512-v1/web.ts');
  const master = crypto.getRandomValues(new Uint8Array(64));
  const sealed = await js.sealGcm(master, 'inf512-v1|scalvs|test|local', new TextEncoder().encode('hello'));
  assert.equal(new TextDecoder().decode(await ts.openGcm(master, 'inf512-v1|scalvs|test|local', sealed)), 'hello');
});
