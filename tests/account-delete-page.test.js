// The public account-deletion page (store rules: Google Play needs a web URL for deletion requests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const page = readFileSync(join(root, 'account-delete.html'), 'utf8');
const build = readFileSync(join(root, 'scripts/build-assets.mjs'), 'utf8');

test('the page is a complete HTML document with a title and language', () => {
  assert.match(page, /^<!doctype html>/i);
  assert.match(page, /<html lang="en">/);
  assert.match(page, /<title>[^<]*Delete[^<]*<\/title>/);
  assert.match(page, /<\/html>\s*$/);
});

test('the build copies the page to /account/delete/ (served as index.html)', () => {
  assert.match(build, /mkdirSync\('dist\/account\/delete'/);
  assert.match(build, /cpSync\('account-delete\.html', 'dist\/account\/delete\/index\.html'\)/);
});

test('the page gives a contact address for deletion requests', () => {
  assert.match(page, /mailto:info@theinfinitumcorporation\.ai\?subject=/);
});

test('the page lists what is deleted, and says what is not', () => {
  for (const item of ['Context Vault', 'automations', 'connected apps', 'audit trail']) {
    assert.ok(page.includes(item), `mentions ${item}`);
  }
  assert.match(page, /Cumulus ID account itself/);
  assert.match(page, /id\.cumuluscloud\.app/);
});

test('the page does not claim an in-app delete control exists', () => {
  assert.doesNotMatch(page, /Settings/i);
  assert.doesNotMatch(page, /Delete account<\/button>|class="[^"]*delete-account/);
});

test('the page loads no scripts or remote stylesheets', () => {
  assert.doesNotMatch(page, /<script/i);
  assert.doesNotMatch(page, /<link[^>]+rel="stylesheet"/i);
});
