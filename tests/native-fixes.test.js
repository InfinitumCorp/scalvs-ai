import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as native from '../api/_native.js';
import { paymentRequirements } from '../api/_x402.js';

const SERVICES = {
  calendar: { provider: 'google', service: 'gcal' }, drive: { provider: 'google', service: 'gdrive' },
  gmail: { provider: 'google', service: 'gmail' }, slack: { provider: 'slack', service: 'slack' },
};
const tool = (name) => ({ run: async (token, args) => (await native.runNativeTool(SERVICES[name.split('_')[0]], token, name, args)).text });
const b64 = (s) => Buffer.from(s).toString('base64url');

async function withFetch(answer, fn) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init?.body });
    const a = answer(String(url));
    return typeof a === 'string' ? new Response(a) : Response.json(a);
  };
  try { return { out: await fn(), calls }; } finally { globalThis.fetch = real; }
}

test('a calendar time without an offset is in the calendar\'s time zone, not UTC', async () => {
  const { calls } = await withFetch((url) => (url.includes('fields=timeZone') ? { timeZone: 'Europe/Moscow' } : { htmlLink: 'x' }),
    () => tool('calendar_create_event').run('t', { summary: 's', start: '2026-12-15T15:00', end: '2026-12-15T16:00:00+05:00' }));
  const sent = JSON.parse(calls.at(-1).body);
  assert.deepEqual(sent.start, { dateTime: '2026-12-15T15:00:00', timeZone: 'Europe/Moscow' });
  assert.deepEqual(sent.end, { dateTime: '2026-12-15T11:00:00.000Z' });
});

test('listing from a far date ends a week after it', async () => {
  const { calls } = await withFetch(() => ({ items: [] }), () => tool('calendar_list_events').run('t', { from: '2027-03-01T00:00:00Z' }));
  assert.equal(new URL(calls[0].url).searchParams.get('timeMax'), '2027-03-08T00:00:00.000Z');
});

test('an Office file is not read as text; markdown and JSON are', async () => {
  const read = (mimeType) => withFetch((url) => (url.includes('fields=') ? { name: 'f', mimeType } : 'CONTENT'), () => tool('drive_read').run('t', { id: 'a' }));
  assert.match((await read('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).out, /only documents/);
  for (const type of ['text/markdown', 'application/json', 'application/ld+json', 'image/svg+xml']) assert.match((await read(type)).out, /CONTENT/, type);
});

test('an HTML-only email reads as its text, not its stylesheet', async () => {
  const html = `<html><head><style>${'.a{color:red}'.repeat(2000)}</style></head><body><!-- x --><p>Invoice due Friday</p></body></html>`;
  const { out } = await withFetch(() => ({ payload: { mimeType: 'text/html', headers: [], body: { data: b64(html) } } }), () => tool('gmail_read').run('t', { id: 'a' }));
  assert.match(out, /Invoice due Friday/);
  assert.doesNotMatch(out, /color:red/);
});

test('a busy Slack channel keeps the newest messages, oldest first', async () => {
  const messages = Array.from({ length: 30 }, (_, i) => ({ ts: String(1000 - i), user: 'u', text: `msg${30 - i} ${'x'.repeat(900)}` }));
  const { out } = await withFetch(() => ({ ok: true, messages }), () => tool('slack_read_channel').run('t', { channel: 'C' }));
  assert.ok(out.length <= 8000);
  assert.match(out, /msg30 /);
  assert.doesNotMatch(out, /msg1 /);
  assert.ok(out.indexOf('msg29 ') < out.indexOf('msg30 '));
});

test('an x402 authorization outlives a long run', () => {
  assert.ok(paymentRequirements({}, new Request('https://scalvs.app/api/run')).maxTimeoutSeconds >= 300);
});

test('an Outlook draft to several people, or to "Name <address>", names each recipient', async () => {
  const m365 = { provider: 'microsoft', service: 'm365' };
  const { calls } = await withFetch(() => ({ id: 'd' }), () => native.runNativeTool(m365, 't', 'outlook_create_draft',
    { to: 'anna@x.com, "Bob Lee" <bob@y.com>; ', subject: 's', body: 'b' }));
  assert.deepEqual(JSON.parse(calls[0].body).toRecipients, [
    { emailAddress: { address: 'anna@x.com' } },
    { emailAddress: { name: 'Bob Lee', address: 'bob@y.com' } },
  ]);
});

test('calendar attendees given as one string are still invited', async () => {
  const { calls } = await withFetch(() => ({ htmlLink: 'x' }),
    () => tool('calendar_create_event').run('t', { summary: 's', start: '2026-12-15T15:00:00Z', end: '2026-12-15T16:00:00Z', attendees: 'a@x.com, Bo <b@y.com>' }));
  assert.deepEqual(JSON.parse(calls.at(-1).body).attendees, [{ email: 'a@x.com' }, { email: 'b@y.com' }]);
});
