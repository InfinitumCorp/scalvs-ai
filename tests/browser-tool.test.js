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
    focus: async (sel) => { did.push(`focus ${sel}`); },
    $eval: async (sel, fn) => fn({ type: sel.includes('pass') ? 'password' : 'text', getAttribute: (k) => (k === 'autocomplete' && sel.includes('card') ? 'cc-number' : null) }),
    keyboard: { press: async (k) => { did.push(`press ${k}`); }, type: async (text) => { did.push(`type ${text}`); } },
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
  assert.ok(!f.did.some((d) => d.startsWith('type') || d.startsWith('press')), f.did.join(','));
});

test('typing at a label or other element after clicking a password field is refused (keys go to the focused field)', async () => {
  const f = fakeBrowser({ focused: { type: 'password', autocomplete: '' } });
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  const out = await tool.run({ url: 'https://example.com/', steps: [{ action: 'click', selector: '#pw' }, { action: 'type', selector: 'label[for=pw]', text: 'hunter2' }] });
  assert.match(out, /failed: type label\[for=pw\]: Refused/);
  assert.ok(!f.did.some((d) => d.startsWith('type')), f.did.join(','));
});

test('typing into an ordinary field focuses it and types the text', async () => {
  const f = fakeBrowser();
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  const out = await tool.run({ url: 'https://example.com/', steps: [{ action: 'type', selector: '#q', text: 'weather' }] });
  assert.match(out, /ok: type #q/);
  assert.deepEqual(f.did.slice(-2), ['focus #q', 'type weather']);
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
