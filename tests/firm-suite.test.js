import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseWallet, loadWallet, connectUrl, newNonce, acceptConnect, esc, links } from '../src/firm/firm-suite.js';

const ADDR = '0x' + 'a'.repeat(40);
const reply = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => { if (body instanceof Error) throw body; return body; } });

test('normaliseWallet: rejects non-wallets and drops malformed asset symbols', () => {
  for (const bad of [null, undefined, 'x', 5, {}, { address: '' }, { address: 7 }]) assert.equal(normaliseWallet(bad), null);
  assert.deepEqual(normaliseWallet({ address: 'a1', balances: { USDC: 5, 'bad sym': 1, x: 1, FIRM: '2.5' } }), { address: 'a1', balances: { USDC: '5', FIRM: '2.5' } });
  assert.deepEqual(normaliseWallet({ address: 'a1' }), { address: 'a1', balances: {} });
});

test('normaliseWallet: a non-object balances map or a non-string/number amount is dropped', () => {
  for (const balances of ['USDC', ['USDC'], 7, true, null]) assert.deepEqual(normaliseWallet({ address: 'a1', balances }), { address: 'a1', balances: {} });
  assert.deepEqual(normaliseWallet({ address: 'a1', balances: { USDC: null, FIRM: {}, ETH: [1], BTC: NaN, DAI: true, OK: '3' } }), { address: 'a1', balances: { OK: '3' } });
});

test('loadWallet: maps status codes and bad bodies to signin/early, never throws', async () => {
  assert.deepEqual(await loadWallet('', reply(200, {})), { state: 'early' });
  assert.deepEqual(await loadWallet('/w', null), { state: 'early' });
  assert.deepEqual(await loadWallet('/w', reply(401, {})), { state: 'signin' });
  assert.deepEqual(await loadWallet('/w', reply(403, {})), { state: 'signin' });
  assert.deepEqual(await loadWallet('/w', reply(500, {})), { state: 'early' });
  assert.deepEqual(await loadWallet('/w', reply(200, null)), { state: 'early' });
  assert.deepEqual(await loadWallet('/w', reply(200, new SyntaxError('bad json'))), { state: 'early' });
  assert.deepEqual(await loadWallet('/w', async () => { throw new Error('offline'); }), { state: 'early' });
  assert.deepEqual(await loadWallet('/w', reply(200, { address: 'a1', balances: { USDC: 1 } })), { state: 'wallet', wallet: { address: 'a1', balances: { USDC: '1' } } });
});

test('connectUrl, links and esc encode their inputs', () => {
  assert.equal(connectUrl('https://w.app//', 'https://x.io', 'n1'), 'https://w.app/#/connect?origin=https%3A%2F%2Fx.io&nonce=n1');
  assert.match(links('a b').wallet, /\?ref=a%20b$/);
  assert.match(links('').network, /\?ref=app$/);
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  assert.equal(esc(null), '');
});

test('newNonce is 32 hex characters', () => {
  assert.match(newNonce(), /^[0-9a-f]{32}$/);
  assert.notEqual(newNonce(), newNonce());
});

test('acceptConnect: only the wallet origin, a valid address and our nonce pass', () => {
  const app = 'https://app.firmwallet.app/path';
  const data = { source: 'firm-wallet', type: 'connect', address: ADDR, message: 'Sign in\nNonce: abc12345\n', signature: '0xsig' };
  const ev = (over = {}, origin = 'https://app.firmwallet.app') => ({ origin, data: { ...data, ...over } });
  assert.deepEqual(acceptConnect(ev(), app, 'abc12345'), { address: ADDR, message: data.message, signature: '0xsig' });
  assert.equal(acceptConnect(ev({}, 'https://evil.example'), app, 'abc12345'), null);
  assert.equal(acceptConnect(ev(), app, 'other999'), null);
  assert.equal(acceptConnect(ev({ address: '0x12' }), app, 'abc12345'), null);
  assert.equal(acceptConnect(ev({ type: 'x' }), app, 'abc12345'), null);
  assert.equal(acceptConnect(ev({ signature: 5 }), app, 'abc12345'), null);
  assert.equal(acceptConnect(ev(), 'not a url', 'abc12345'), null);
  assert.equal(acceptConnect(null, app, 'abc12345'), null);
  assert.equal(acceptConnect({ origin: 'https://app.firmwallet.app', data: null }, app, 'abc12345'), null);
});
