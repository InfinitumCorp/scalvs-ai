// The app privacy policy DRAFT (docs/privacy-policy-app-DRAFT.md). It is for William's review and must
// not be published yet: not in the build, not linked from the app. It must also name every analytics
// provider the code actually loads, so the draft cannot quietly understate what runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const draftPath = join(root, 'docs/privacy-policy-app-DRAFT.md');
const draft = readFileSync(draftPath, 'utf8');
const build = readFileSync(join(root, 'scripts/build-assets.mjs'), 'utf8');
const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');

test('the draft exists and opens with a not-published notice', () => {
  assert.ok(existsSync(draftPath));
  assert.match(draft.split('\n')[0], /^# .*DRAFT/);
  assert.match(draft, /\*\*Not published\.\*\*/);
});

test('the build does not publish the draft (no copy of docs/ into dist/)', () => {
  assert.doesNotMatch(build, /docs\/privacy-policy|cpSync\('docs'/);
});

test('every analytics provider the web app loads is named in the draft', () => {
  // index.html loads Amplitude always; Mixpanel is loaded too (on when its token is set at build time).
  assert.match(indexHtml, /amplitude-boot\.js/);
  assert.match(indexHtml, /mixpanel-boot\.js/);
  assert.match(draft, /Amplitude/);
  assert.match(draft, /Mixpanel/);
});

test('the draft covers the data the Play data-safety doc declares (sign-in, voice, deletion)', () => {
  for (const topic of ['Cumulus ID', 'Voice input', 'Delete account data', 'AI model provider']) {
    assert.ok(draft.includes(topic), `draft is missing ${topic}`);
  }
  assert.match(draft, /\*\*DECISION \(William\):\*\*/);
});
