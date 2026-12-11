// Share in the composer (src/grok.js shareRun): the link is copied, then shown in prompt(). The
// desktop app (Electron) has no prompt(), it throws; that must not turn a done share into an error.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const toasts = [];
const el = () => ({ classList: { add() {}, remove() {} }, setAttribute() {}, remove() {} });
globalThis.document = { querySelectorAll: () => [], createElement: el, body: { appendChild() {} } };
globalThis.requestAnimationFrame = () => 0;
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.location = { origin: 'https://scalvs.test', pathname: '/', hash: '#/command' };
globalThis.window = globalThis.window || {};
await import('../src/ui.js');
const { shareRun } = await import('../src/grok.js');
document.createElement = () => { const e = el(); Object.defineProperty(e, 'textContent', { set: (v) => toasts.push(v) }); return e; };

const run = { title: 't', task: 'do it', steps: [{ name: 'Agent', output: 'done' }] };
const copied = [];
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (t) => { copied.push(t); } } }, configurable: true });
const respond = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('no prompt() (desktop app): the link is copied and no error is shown', async () => {
  toasts.length = 0; copied.length = 0;
  globalThis.fetch = async () => respond({ id: 'abcdefghij12' });
  window.prompt = () => { throw new Error('prompt() is and will not be supported.'); };
  await shareRun(run);
  assert.deepEqual(copied, ['https://scalvs.test/#/shared?id=abcdefghij12']);
  assert.deepEqual(toasts, ['Share link copied']);
});

test('a reply with no id is a failed share, not a link to "undefined"', async () => {
  toasts.length = 0; copied.length = 0;
  globalThis.fetch = async () => respond({});
  window.prompt = () => null;
  await shareRun(run);
  assert.deepEqual(copied, []);
  assert.deepEqual(toasts, ['Share failed']);
});
