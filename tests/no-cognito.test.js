// Store launch rule 0 (3 Dec 2026): no product offers Amazon Cognito sign-in. Shipped code, web
// assets, native projects and docs must not mention Cognito. Tests may (they prove it is rejected).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.wrangler', 'tests', 'intermediates', 'generated', 'outputs']);
const TEXT_EXT = /\.(m?js|cjs|ts|mts|html|json|jsonc|md|swift|java|kt|xml|gradle|plist|pro|yml|yaml|toml|txt|webmanifest|css|svg|xcprivacy|pbxproj|example|env)$|(^|\/)\.env/i;
const COGNITO = /cognito/i;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) yield* walk(full);
    else yield full;
  }
}

test('no shipped file mentions Amazon Cognito (sign-in is Cumulus ID only)', () => {
  const hits = [];
  for (const file of walk(root)) {
    const rel = relative(root, file).split(/[\\/]/).join('/');
    if (!TEXT_EXT.test(rel) || rel === 'package-lock.json' || rel.endsWith('package-lock.json')) continue;
    if (statSync(file).size > 5_000_000) continue;
    const text = readFileSync(file, 'utf8');
    if (COGNITO.test(text)) hits.push(rel);
  }
  assert.deepEqual(hits, []);
});

test('the sign-in provider list offers Cumulus ID and nothing named Cognito', () => {
  const account = readFileSync(join(root, 'src/account.js'), 'utf8');
  assert.doesNotMatch(account, COGNITO);
  assert.match(account, /Cumulus/);
});
