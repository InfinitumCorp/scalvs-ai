// Built-in Google / Microsoft / Slack tools (api/_native.js): model-supplied arguments are tidied
// before they reach the provider APIs.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runNativeTool } from '../api/_native.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

test('a Gmail draft recipient cannot smuggle in extra headers such as Bcc', async () => {
  let sent;
  globalThis.fetch = async (url, init) => { sent = JSON.parse(init.body); return Response.json({ id: 'd1' }); };
  const out = await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_create_draft', {
    to: 'anna@example.com\r\nBcc: thief@evil.example', subject: 'Hi\r\nBcc: thief@evil.example', body: 'Hello\r\nBcc: is fine in the body',
  });
  assert.match(out.text, /Draft created/);
  const raw = fromB64url(sent.message.raw);
  const [head, body] = raw.split('\r\n\r\n');
  assert.ok(!/^bcc:/im.test(head), head);
  assert.equal(head.split('\r\n').length, 3);
  assert.match(head, /^To: anna@example\.com Bcc: thief@evil\.example$/m);
  assert.equal(body, 'Hello\r\nBcc: is fine in the body');
});

test('counts from the model are clamped to whole numbers in range', async () => {
  const urls = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return Response.json({ messages: [], items: [], files: [], value: [] }); };
  await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_search', { query: 'x', max: -5 });
  await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_search', { query: 'x', max: 'lots' });
  await runNativeTool({ provider: 'google', service: 'gdrive' }, 'tok', 'drive_search', { query: 'x', max: 99.7 });
  assert.match(urls[0], /maxResults=10\b/);
  assert.match(urls[1], /maxResults=10\b/);
  assert.match(urls[2], /pageSize=25\b/);
});
