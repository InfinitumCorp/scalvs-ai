// In-app "Delete account data" control on the Earnings & account page (store rules section 2).
// The panel only appears for a signed-in Cumulus ID, asks before deleting, and calls the same
// POST /api/account/delete request as src/account-data.js. Nothing is sent until the person confirms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render, bind } from '../src/views/earnings.js';

// A minimal root that records listeners, so bind() can be driven without a browser.
function fakeRoot() {
  const listeners = {};
  return {
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    click(action) {
      const el = { dataset: { action } };
      const target = { closest: () => el };
      for (const fn of listeners.click || []) fn({ target });
    },
  };
}

const jsonRes = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function withCumulusId(token, fn) {
  const prev = globalThis.window;
  globalThis.window = { CumulusID: { token: () => token } };
  return Promise.resolve().then(fn).finally(() => {
    if (prev === undefined) delete globalThis.window; else globalThis.window = prev;
  });
}

// bind() also loads the plan catalog, so only the delete endpoint is counted here.
const deleteCalls = (calls) => calls.filter((c) => (c.url ?? c) === '/api/account/delete');

const tick = () => new Promise((r) => setTimeout(r, 0));

test('the privacy policy is linked inside the account page, signed in or out (store rules section 3)', () => {
  const prev = globalThis.window;
  delete globalThis.window;
  try {
    assert.match(render(), /<a href="privacy\.html"[^>]*id="privacy-policy-link"[^>]*>Privacy policy<\/a>/);
  } finally {
    if (prev !== undefined) globalThis.window = prev;
  }
});

test('signed out: no delete control is shown', () => {
  const prev = globalThis.window;
  delete globalThis.window;
  try {
    assert.doesNotMatch(render(), /id="delete-account"/);
  } finally {
    if (prev !== undefined) globalThis.window = prev;
  }
});

test('signed in: the control asks first and sends nothing until confirmed', () => withCumulusId('tok-xyz', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return jsonRes(200, { deleted: {} }); };
  try {
    const html = render();
    assert.match(html, /id="delete-account"/);
    assert.match(html, /data-action="delete-ask"/);

    const root = fakeRoot();
    bind(root);
    root.click('delete-ask');
    assert.match(render(), /data-action="delete-confirm"/, 'asking shows the confirm step');
    assert.equal(deleteCalls(calls).length, 0, 'asking alone sends no request');

    root.click('delete-cancel');
    assert.doesNotMatch(render(), /data-action="delete-confirm"/);
    assert.equal(deleteCalls(calls).length, 0, 'cancelling sends no request');
  } finally {
    globalThis.fetch = realFetch;
  }
}));

test('confirming sends one bearer-authenticated delete and shows the result', () => withCumulusId('tok-xyz', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return jsonRes(200, { deleted: { sync: true } }); };
  try {
    const root = fakeRoot();
    bind(root);
    root.click('delete-ask');
    root.click('delete-confirm');
    await tick();
    await tick();
    assert.equal(deleteCalls(calls).length, 1);
    assert.equal(calls.find((c) => c.url === '/api/account/delete').url, '/api/account/delete');
    const sent = calls.find((c) => c.url === '/api/account/delete').init;
    assert.equal(sent.method, 'POST');
    assert.equal(sent.headers.authorization, 'Bearer tok-xyz');
    assert.deepEqual(JSON.parse(sent.body), { confirm: 'DELETE' });
    assert.match(render(), /has been deleted/);
  } finally {
    globalThis.fetch = realFetch;
  }
}));

test('a refused deletion shows the error and keeps the confirm step', () => withCumulusId('tok-xyz', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonRes(503, { error: 'Try again later.' });
  try {
    const root = fakeRoot();
    bind(root);
    root.click('delete-ask');
    root.click('delete-confirm');
    await tick();
    await tick();
    const html = render();
    assert.match(html, /Try again later\./);
    assert.match(html, /data-action="delete-confirm"/);
    assert.doesNotMatch(html, /has been deleted/);
  } finally {
    globalThis.fetch = realFetch;
  }
}));

test('confirm without asking first does nothing', () => withCumulusId('tok-xyz', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => { calls.push(url); return jsonRes(200, { deleted: {} }); };
  try {
    const root = fakeRoot();
    bind(root);
    root.click('delete-cancel'); // start from the idle step, whatever earlier tests left behind
    root.click('delete-confirm');
    await tick();
    assert.equal(deleteCalls(calls).length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
}));
