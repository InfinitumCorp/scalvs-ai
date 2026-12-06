import test from 'node:test';
import assert from 'node:assert/strict';
import { browserTool } from '../api/_browser.js';

const SNAP = { title: 'Example', url: 'https://example.com/', text: 'Hello page', links: ['Home -> https://example.com/'], fields: ['#q (text) Search'] };

function fakePage(over = {}) {
  const calls = [];
  let url = 'about:blank';
  const page = {
    calls,
    url: () => url,
    setViewport: async (v) => calls.push(['viewport', v]),
    goto: async (u) => { calls.push(['goto', u]); url = over.redirect || u; },
    evaluate: async (fn, arg) => { calls.push(['evaluate', arg]); return arg === undefined ? { ...SNAP, url } : (over.textClick ?? true); },
    click: async (s) => { calls.push(['click', s]); },
    $eval: async () => over.fieldType ?? 'text',
    type: async (s, t) => calls.push(['type', s, t]),
    keyboard: { press: async (k) => calls.push(['press', k]) },
    waitForNetworkIdle: async () => { throw new Error('idle'); },
    screenshot: async () => new Uint8Array([1, 2, 3]),
  };
  return page;
}
const launcherFor = (page, opts = {}) => ({
  launches: 0,
  async launch() { this.launches++; if (opts.fail) throw new Error(opts.fail); return { newPage: async () => page, close: async () => { page.closed = true; } }; },
});

test('browser tool: opens a page, returns text/links/fields and records a screenshot', async () => {
  const page = fakePage(); const l = launcherFor(page);
  const { tool, shots, close } = browserTool({ BROWSER: {} }, l);
  const out = await tool.run({ url: 'https://example.com/' });
  assert.match(out, /Page: Example \(https:\/\/example.com\/\)/);
  assert.match(out, /Visible text:\nHello page/);
  assert.match(out, /Links:\nHome -> /);
  assert.match(out, /Fields and buttons:\n#q/);
  assert.equal(shots.length, 1);
  assert.equal(shots[0].image, `data:image/jpeg;base64,${Buffer.from([1, 2, 3]).toString('base64')}`);
  await tool.run({ url: 'https://example.com/b' });
  assert.equal(l.launches, 1, 'browser is reused');
  await close();
  assert.equal(page.closed, true);
});

test('browser tool: runs steps in order, reports failures and stops at the first one', async () => {
  const page = fakePage();
  const { tool } = browserTool({ BROWSER: {} }, launcherFor(page));
  const out = await tool.run({ url: 'https://example.com/', steps: [
    { action: 'click', selector: '#go' },
    { action: 'type', selector: '#q', text: 'hi' },
    { action: 'press', text: 'Enter' },
    { action: 'scroll' },
  ] });
  assert.match(out, /ok: click #go\nok: type #q\nok: press Enter\nok: scroll /);
  const none = fakePage({ textClick: false });
  const r = await browserTool({ BROWSER: {} }, launcherFor(none)).tool.run({ url: 'https://example.com/', steps: [
    { action: 'click', selector: 'text=Missing' }, { action: 'scroll' }] });
  assert.match(r, /failed: click text=Missing: No clickable element with text "Missing"/);
  assert.doesNotMatch(r, /ok: scroll/);
});

test('browser tool: refuses to type into password fields', async () => {
  const page = fakePage({ fieldType: 'password' });
  const out = await browserTool({ BROWSER: {} }, launcherFor(page)).tool.run({ url: 'https://example.com/', steps: [{ action: 'type', selector: '#pw', text: 'secret' }] });
  assert.match(out, /failed: type #pw: Refused: the agent never types into password fields/);
  assert.ok(!page.calls.some((c) => c[0] === 'type'));
});

test('browser tool: private URLs and redirects to private addresses are rejected', async () => {
  const { tool } = browserTool({ BROWSER: {} }, launcherFor(fakePage()));
  await assert.rejects(tool.run({ url: 'http://example.com/' }), /https/);
  await assert.rejects(tool.run({ url: 'https://10.0.0.1/' }), /not a public server/);
  const { tool: t2 } = browserTool({ BROWSER: {} }, launcherFor(fakePage({ redirect: 'https://192.168.1.1/' })));
  await assert.rejects(t2.run({ url: 'https://example.com/' }), /not a public server/);
});

test('browser tool: no url on a blank page asks to open one; launch failure sticks', async () => {
  const { tool } = browserTool({ BROWSER: {} }, launcherFor(fakePage()));
  await assert.rejects(tool.run({}), /Open a page first/);
  const l = launcherFor(fakePage(), { fail: 'no quota' });
  const { tool: t2 } = browserTool({ BROWSER: {} }, l);
  await assert.rejects(t2.run({ url: 'https://example.com/' }), /no quota/);
  await assert.rejects(t2.run({ url: 'https://example.com/' }), /browser is unavailable \(no quota\)\. Use web_search/);
  assert.equal(l.launches, 1);
});
