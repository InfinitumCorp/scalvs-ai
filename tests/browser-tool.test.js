// The agent's browser tool (api/_browser.js) against a fake page: public https only after every
// navigation, no typing or key presses into password/payment fields, and a timed-out step ends the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserTool } from '../api/_browser.js';

function fakeBrowser({ redirectTo, focused = { type: 'text', autocomplete: '' }, activeElement, hang = false } = {}) {
  const did = [];
  let url = 'about:blank';
  let closed = false;
  const page = {
    url: () => url,
    setViewport: async () => {},
    goto: async (u) => { did.push(`goto ${u}`); url = u === 'about:blank' ? u : redirectTo || u; },
    click: async (sel) => { did.push(`click ${sel}`); if (hang) await new Promise(() => {}); },
    type: async (sel, text) => { did.push(`type ${sel} ${text}`); },
    // A selector like "[autocomplete=billing cc-number]" names the field's autocomplete value.
    $eval: async (sel, fn) => fn({ type: sel.includes('pass') ? 'password' : 'text', getAttribute: (k) => (k === 'autocomplete' ? sel.match(/\[autocomplete=([^\]]*)\]/)?.[1] ?? (sel.includes('card') ? 'cc-number' : null) : null) }),
    keyboard: { press: async (k) => { did.push(`press ${k}`); } },
    waitForNetworkIdle: async () => {},
    // The press guard reads the focused element; snapshot() reads the page.
    evaluate: async (fn) => {
      if (!String(fn).includes('activeElement')) return { title: 'T', url, text: '', links: [], fields: [] };
      if (!activeElement) return [focused.type, focused.autocomplete];
      globalThis.document = { activeElement }; // run the real guard against a fake page
      try { return fn(); } finally { delete globalThis.document; }
    },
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

test('card and password autocomplete values are refused wherever they sit in the attribute', async () => {
  const f = fakeBrowser();
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  for (const value of ['billing cc-number', 'section-a shipping cc-csc', 'cc-exp-month', 'current-password', 'new-password']) {
    const out = await tool.run({ url: 'https://example.com/', steps: [{ action: 'type', selector: `[autocomplete=${value}]`, text: '1' }] });
    assert.match(out, /Refused/, value);
  }
  assert.ok(!f.did.some((d) => d.startsWith('type')), f.did.join(','));
});

const field = (type, autocomplete) => ({ tagName: 'INPUT', type, getAttribute: () => autocomplete });

test('key presses see a focused password or card field inside a shadow root', async () => {
  for (const inner of [field('password', null), field('text', 'billing cc-number')]) {
    const f = fakeBrowser({ activeElement: { tagName: 'PAY-FORM', shadowRoot: { activeElement: inner } } });
    const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
    const out = await tool.run({ url: 'https://example.com/', steps: [{ action: 'press', text: '4' }] });
    assert.match(out, /failed: press .*Refused/);
    assert.ok(!f.did.some((d) => d.startsWith('press')), f.did.join(','));
  }
});

test('with focus inside an iframe only navigation keys are pressed', async () => {
  const f = fakeBrowser({ activeElement: { tagName: 'IFRAME', getAttribute: () => null } });
  const { tool } = browserTool({ BROWSER: {} }, { launch: f.launch });
  for (const key of ['4', 'a', 'Digit4', 'Numpad4', 'KeyA', 'Space']) {
    const out = await tool.run({ url: 'https://example.com/', steps: [{ action: 'press', text: key }] });
    assert.match(out, /failed: press .*Refused/, key);
  }
  for (const key of ['Tab', 'Escape', 'ArrowDown']) await tool.run({ steps: [{ action: 'press', text: key }] });
  assert.deepEqual(f.did.filter((d) => d.startsWith('press')), ['press Tab', 'press Escape', 'press ArrowDown']);
});
