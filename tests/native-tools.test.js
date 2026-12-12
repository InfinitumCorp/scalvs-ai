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

test('a huge Drive or OneDrive file is read only up to the byte limit', async () => {
  let pulled = 0;
  const huge = () => new Response(new ReadableStream({
    pull(c) { pulled++; if (pulled > 5000) { c.close(); return; } c.enqueue(new Uint8Array(64 * 1024).fill(97)); },
  }));
  globalThis.fetch = async (url) => (/alt=media|\/content$/.test(String(url)) ? huge()
    : Response.json({ name: 'big.txt', mimeType: 'text/plain', file: { mimeType: 'text/plain' } }));
  const g = await runNativeTool({ provider: 'google', service: 'gdrive' }, 'tok', 'drive_read', { id: 'f1' });
  assert.match(g.text, /^# big\.txt/);
  assert.ok(pulled < 10, `Drive: pulled ${pulled} chunks`);
  pulled = 0;
  await runNativeTool({ provider: 'microsoft', service: 'm365' }, 'tok', 'onedrive_read', { id: 'f1' });
  assert.ok(pulled < 10, `OneDrive: pulled ${pulled} chunks`);
});

test('calendar ranges the model words loosely are refused with a usable message; missing ones default', async () => {
  const urls = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return Response.json({ items: [], value: [] }); };
  for (const [service, name] of [['gcal', 'calendar_list_events'], ['m365', 'outlook_calendar_events']]) {
    const provider = service === 'gcal' ? 'google' : 'microsoft';
    await assert.rejects(runNativeTool({ provider, service }, 'tok', name, { from: 'next week' }), /from must be an ISO date/);
    await assert.rejects(runNativeTool({ provider, service }, 'tok', name, { to: { when: 'soon' } }), /to must be an ISO date/);
    assert.match((await runNativeTool({ provider, service }, 'tok', name, {})).text, /No events/);
  }
  assert.equal(urls.length, 2);
});

test('a Slack message without a readable timestamp is listed, not a RangeError', async () => {
  globalThis.fetch = async () => Response.json({ ok: true, messages: [{ ts: '1712345678.000100', user: 'U1', text: 'b' }, { user: 'U2', text: 'a' }] });
  const out = await runNativeTool({ provider: 'slack', service: 'slack' }, 'tok', 'slack_read_channel', { channel: 'C1' });
  assert.equal(out.text, '[?] U2: a\n[2024-04-05T19:34:38.000Z] U1: b');
});

test('a Gmail draft without a body is empty, not the text "undefined"', async () => {
  let sent;
  globalThis.fetch = async (url, init) => { sent = JSON.parse(init.body); return Response.json({ id: 'd2' }); };
  await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_create_draft', { to: 'a@b.co', subject: 'Hi' });
  const raw = Buffer.from(sent.message.raw, 'base64url').toString('utf8');
  assert.doesNotMatch(raw, /undefined/);
  assert.match(raw, /\r\n\r\n$/);
});

test('odd provider answers read as empty lists, not TypeErrors', async () => {
  globalThis.fetch = async () => Response.json({ ok: true });
  assert.equal((await runNativeTool({ provider: 'slack', service: 'slack' }, 'tok', 'slack_list_channels', {})).text, 'No channels.');
  assert.equal((await runNativeTool({ provider: 'slack', service: 'slack' }, 'tok', 'slack_read_channel', { channel: 'C1' })).text, 'No messages.');
  globalThis.fetch = async () => Response.json({ files: [{ id: 'f1', name: 'x', modifiedTime: 't', webViewLink: 'l' }] });
  assert.match((await runNativeTool({ provider: 'google', service: 'gdrive' }, 'tok', 'drive_search', { query: 'q' })).text, /x \(file, modified t\)/);
  globalThis.fetch = async () => Response.json({ id: 'm1', payload: { headers: [{ value: 'nameless' }, { name: 'Subject', value: 'Hi' }], mimeType: 'text/plain', body: {} } });
  assert.match((await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_read', { id: 'm1' })).text, /subject: Hi/);
});
