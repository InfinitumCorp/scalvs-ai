// Store rules section 1 (3 Dec 2026): the sign-in screen gets its social providers and its hint from the
// one shared module (src/sign-in-providers.js). It must not keep a second copy of the provider logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the sign-in screen loads providers through the shared module', () => {
  const earnings = read('src/views/earnings.js');
  assert.match(earnings, /from '\.\.\/sign-in-providers\.js'/);
  assert.match(earnings, /loadSignInProviders\(issuerOrigin\(\)\)/);
  assert.match(earnings, /signInHint\(bill\.social \|\| \[\], appPlatform\(\)\)/);
  assert.doesNotMatch(earnings, /socialProviders/);
});

test('account.js delegates provider fetching to the shared module', () => {
  const account = read('src/account.js');
  assert.match(account, /import \{ loadSignInProviders \} from '\.\/sign-in-providers\.js'/);
  assert.doesNotMatch(account, /api\/auth\/providers/);
});

test('no app file names Google or Apple as a hard-coded sign-in option', () => {
  for (const p of ['src/views/earnings.js', 'src/account.js']) {
    const text = read(p);
    assert.doesNotMatch(text, /Continue with Google|Sign in with Google|Sign in with Apple/, p);
  }
});
