// The agent's browser tool (api/_browser.js) against a fake page: public https only after every
// navigation, no typing or key presses into password/payment fields, and a timed-out step ends the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserTool } from '../api/_browser.js';

function fakeBrowser({ redirectTo, focused = { type: 'text', autocomplete: '' }, hang = false } = {}) {
  const did = [];
  let url = 'about:blank';
  let closed = false;
  const page = {
    url: () => url,
    setViewport: async () => {},
    goto: async (u) => { did.push(`goto ${u}`); url = u === 'about:blank' ? u : redirectTo || u; },
    click: async (sel) => { did.push(`click ${sel}`); if (hang) await new Promise(() => {}); },
    type: async (sel, text) => { did.push(`type ${sel} ${text}`); },
    $eval: async (sel, fn) => fn({ type: sel.includes('pass') ? 'password' : 'text', getAttribute: (k) => (k !== 'autocomplete' ? null : sel.includes('card') ? 'billing cc-number' : sel.includes('shown') ? 'current-password' : sel.includes('otp') ? 'one-time-code' : null) }),
    keyboard: { press: async (k) => { did.push(`press ${k}`); } },
    waitForNetworkIdle: async () => {},
    // The press guard reads the focused element; snapshot() reads the page.
    evaluate: async (fn) => (String(fn).includes('activeElement') ? [focused.type, focused.autocomplete] : { title: 'T', url, text: '', links: [], fields: [] }),
    screenshot: async () => new Uint8Array([1, 2, 3]),
  };
  const browser = { newPage: async () => page, close: async () => { closed = true; } };
  return { did, launch: async () => browser, isClosed: () => closed };
}

test('a page that redirects to a private address is left before any step runs', async () => {
  const f = fakeBrowser({ redirectTo: 'http://10.0.0.5/admin' });
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  await assert.rejects(tool.run({ url: 'https://example.com/', steps: [{ action: 'click', selector: '#go' }] }), /https|public/);
  assert.deepEqual(f.did, ['goto https://example.com/', 'goto about:blank']);
});

test('no typing or key presses into password or payment fields', async () => {
  const f = fakeBrowser({ focused: { type: 'password', autocomplete: '' } });
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  const out = await tool.run({ url: 'https://example.com/', steps: [{ action: 'type', selector: '#pass', text: 'x' }] });
  assert.match(out, /failed: type #pass: Refused/);
  const out2 = await tool.run({ steps: [{ action: 'press', text: 's' }] });
  assert.match(out2, /failed: press .*Refused/);
  const out3 = await tool.run({ steps: [{ action: 'type', selector: '#card', text: '4111' }] });
  assert.match(out3, /Refused/);
  // A password made visible (type="text") and a one-time code are still refused.
  assert.match(await tool.run({ steps: [{ action: 'type', selector: '#shown', text: 'x' }] }), /Refused/);
  assert.match(await tool.run({ steps: [{ action: 'type', selector: '#otp', text: '123456' }] }), /Refused/);
  assert.ok(!f.did.some((d) => d.startsWith('type') || d.startsWith('press')), f.did.join(','));
  // An ordinary field is still typed into.
  assert.match(await tool.run({ steps: [{ action: 'type', selector: '#q', text: 'shoes' }] }), /ok: type #q/);
});

test('a null step is reported, not a crash', async () => {
  const f = fakeBrowser();
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  assert.match(await tool.run({ url: 'https://example.com/', steps: [null] }), /failed: .*object with an action/);
});

test('a step that times out closes the browser; later calls fail at once', async () => {
  const f = fakeBrowser({ hang: true });
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch, timeoutMs: 50 });
  await assert.rejects(tool.run({ url: 'https://example.com/', steps: [{ action: 'click', selector: '#x' }] }), /timed out/);
  assert.equal(f.isClosed(), true);
  await assert.rejects(tool.run({ url: 'https://example.com/' }), /unavailable/);
});

test('a browser whose tab fails to open is closed, and the next call starts a fresh one', async () => {
  const f = fakeBrowser();
  let launches = 0;
  let closedBroken = false;
  const broken = { newPage: async () => { throw new Error('Target closed'); }, close: async () => { closedBroken = true; } };
  const launch = async () => (++launches === 1 ? broken : f.launch());
  const { tool } = browserTool({ BROWSER: {} }, { launch });
  await assert.rejects(tool.run({ url: 'https://example.com/' }), /Target closed/);
  assert.ok(closedBroken, 'the browser without a tab was closed');
  const out = await tool.run({ url: 'https://example.com/' });
  assert.match(out, /Page: T/);
  assert.equal(launches, 2);
});
