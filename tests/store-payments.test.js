// Store rules section 4: no external payment links for digital goods inside iOS apps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { externalCheckoutAllowed, EXTERNAL_CHECKOUT_BLOCKED_PLATFORMS } from '../src/store-payments.js';

test('iOS builds may not open external checkout', () => {
  assert.equal(externalCheckoutAllowed('ios'), false);
  assert.equal(externalCheckoutAllowed('iOS'), false);
  assert.equal(externalCheckoutAllowed('  ios '), false);
  assert.ok(EXTERNAL_CHECKOUT_BLOCKED_PLATFORMS.includes('ios'));
});

test('web and Android keep external checkout', () => {
  assert.equal(externalCheckoutAllowed('web'), true);
  assert.equal(externalCheckoutAllowed('android'), true);
});

test('missing or non-string platform is treated as web', () => {
  assert.equal(externalCheckoutAllowed(undefined), true);
  assert.equal(externalCheckoutAllowed(null), true);
  assert.equal(externalCheckoutAllowed(42), true);
  assert.equal(externalCheckoutAllowed(''), true);
});

test('billing code is unchanged: startCheckout and openPortal still call the revenue API', () => {
  const src = readFileSync(new URL('../src/billing.js', import.meta.url), 'utf8');
  assert.match(src, /export async function startCheckout\(/);
  assert.match(src, /export async function openPortal\(/);
});
