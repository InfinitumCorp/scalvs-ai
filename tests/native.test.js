import test from 'node:test';
import assert from 'node:assert/strict';
import { APPS, PROVIDER_APP, nativeTools, runNativeTool } from '../api/_native.js';

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const b64 = (s) => Buffer.from(s).toString('base64url');

// Stub global fetch with a router; restores afterwards.
async function withFetch(router, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return router(String(url), init); };
  try { await fn(calls); } finally { globalThis.fetch = real; }
}

test('nativeTools lists MCP-shaped tools without run functions', () => {
  const tools = nativeTools({ provider: 'google', service: 'gmail' });
  assert.deepEqual(tools.map((t) => t.name), ['gmail_search', 'gmail_read', 'gmail_create_draft']);
  for (const t of tools) { assert.equal(t.run, undefined); assert.equal(t.inputSchema.type, 'object'); }
  assert.equal(tools.find((t) => t.name === 'gmail_create_draft').readOnly, false);
  assert.deepEqual(nativeTools({ provider: 'nope', service: 'x' }), []);
  assert.equal(PROVIDER_APP.slack, 'SLACK');
  assert.ok(APPS.SLACK.readToken({ authed_user: { access_token: 'u' }, access_token: 'bot' }).access_token === 'u');
});

test('runNativeTool rejects unknown tools', async () => {
  await assert.rejects(runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'nope'), /Unknown tool/);
});

test('gmail_search sends bearer token, caps max and formats results', async () => {
  await withFetch((url) => {
    if (url.includes('/messages?')) return json({ messages: [{ id: 'm1' }] });
    return json({ id: 'm1', snippet: 'hello', payload: { headers: [{ name: 'From', value: 'a@x.com' }, { name: 'subject', value: 'Hi' }, { name: 'Date', value: 'today' }] } });
  }, async (calls) => {
    const r = await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_search', { query: 'from:a', max: 99 });
    assert.equal(r.isError, false);
    assert.match(r.text, /id: m1\nfrom: a@x\.com\nsubject: Hi\ndate: today\nhello/);
    assert.match(calls[0].url, /maxResults=20/);
    assert.equal(calls[0].init.headers.authorization, 'Bearer tok');
  });
});

test('gmail_search with no hits says so', async () => {
  await withFetch(() => json({}), async () => {
    assert.equal((await runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_search', {})).text, 'No messages found.');
  });
});

test('gmail_read decodes plain text, falls back to stripped html', async () => {
  await withFetch(() => json({ payload: { headers: [], mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: b64('<p>Hi   <b>there</b></p>') } }] } }), async () => {
    const r = await runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_read', { id: 'a/b' });
    assert.match(r.text, /Hi there/);
    assert.ok(!r.text.includes('<p>'));
  });
  await withFetch(() => json({ payload: { headers: [], mimeType: 'text/plain', body: { data: b64('héllo ✓') } } }), async () => {
    assert.match((await runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_read', { id: 'x' })).text, /héllo ✓/);
  });
});

test('gmail_read truncates very long bodies', async () => {
  await withFetch(() => json({ payload: { headers: [], mimeType: 'text/plain', body: { data: b64('a'.repeat(30000)) } } }), async () => {
    const r = await runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_read', { id: 'x' });
    assert.match(r.text, /…\(truncated\)$/);
  });
});

test('gmail_create_draft posts a base64url raw message', async () => {
  await withFetch(() => json({ id: 'd1' }), async (calls) => {
    const r = await runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_create_draft', { to: 'b@x.com', subject: 'Zdravstvuyte ✓', body: 'Body' });
    assert.match(r.text, /Draft created \(id d1\)/);
    const raw = JSON.parse(calls[0].init.body).message.raw;
    assert.match(raw, /^[A-Za-z0-9_-]+$/);
    const mime = Buffer.from(raw, 'base64url').toString();
    assert.match(mime, /^To: b@x\.com/);
    assert.match(mime, /\r\n\r\nBody$/);
    assert.equal(calls[0].init.headers['content-type'], 'application/json');
  });
});

test('401 raises an auth error; other failures report host and status', async () => {
  await withFetch(() => new Response('', { status: 401 }), async () => {
    await assert.rejects(runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_search', {}), (e) => e.auth === true && /Sign-in expired/.test(e.message));
  });
  await withFetch(() => new Response('boom', { status: 500 }), async () => {
    await assert.rejects(runNativeTool({ provider: 'google', service: 'gmail' }, 't', 'gmail_search', {}), /gmail\.googleapis\.com answered 500: boom/);
  });
});

test('drive_search escapes quotes and backslashes in the query', async () => {
  await withFetch(() => json({ files: [] }), async (calls) => {
    const r = await runNativeTool({ provider: 'google', service: 'gdrive' }, 't', 'drive_search', { query: "it's a\\b" });
    assert.equal(r.text, 'No files found.');
    const q = new URL(calls[0].url).searchParams.get('q');
    assert.equal(q, "fullText contains 'it\\'s a\\\\b' and trashed = false");
  });
});

test('drive_read exports Google Docs as text and refuses binaries', async () => {
  await withFetch((url) => {
    if (url.includes('/export')) return new Response('doc text');
    return json({ name: 'Plan', mimeType: 'application/vnd.google-apps.document' });
  }, async (calls) => {
    const r = await runNativeTool({ provider: 'google', service: 'gdrive' }, 't', 'drive_read', { id: 'f1' });
    assert.equal(r.text, '# Plan\n\ndoc text');
    assert.match(calls[1].url, /export\?mimeType=text%2Fplain/);
  });
  await withFetch(() => json({ name: 'pic.png', mimeType: 'image/png' }), async () => {
    assert.match((await runNativeTool({ provider: 'google', service: 'gdrive' }, 't', 'drive_read', { id: 'f' })).text, /pic\.png is a image\/png file/);
  });
});

test('calendar_list_events defaults to a 7-day window; create sends no invites', async () => {
  await withFetch(() => json({ items: [{ summary: 'Standup', start: { dateTime: 'S' }, end: { dateTime: 'E' }, location: 'Room', attendees: [{ email: 'a@x.com' }] }] }), async (calls) => {
    const r = await runNativeTool({ provider: 'google', service: 'gcal' }, 't', 'calendar_list_events', { query: 'stand' });
    assert.match(r.text, /S → E {2}Standup @ Room\n {2}with a@x\.com/);
    const p = new URL(calls[0].url).searchParams;
    assert.equal(p.get('q'), 'stand');
    assert.ok(Math.abs(Date.parse(p.get('timeMax')) - Date.parse(p.get('timeMin')) - 7 * 864e5) < 1000);
  });
  await withFetch(() => json({ htmlLink: 'https://cal/x' }), async (calls) => {
    const r = await runNativeTool({ provider: 'google', service: 'gcal' }, 't', 'calendar_create_event', { summary: 'M', start: '2026-12-07T10:00:00Z', end: '2026-12-07T11:00:00Z', attendees: ['a@x.com'] });
    assert.equal(r.text, 'Event created: https://cal/x');
    assert.match(calls[0].url, /sendUpdates=none/);
    assert.deepEqual(JSON.parse(calls[0].init.body).attendees, [{ email: 'a@x.com' }]);
  });
});

test('outlook_search strips quotes from $search and uses recent list without a query', async () => {
  await withFetch(() => json({ value: [{ id: 'o1', from: { emailAddress: { address: 'z@x.com' } }, subject: 'S', receivedDateTime: 'D', bodyPreview: 'P' }] }), async (calls) => {
    const r = await runNativeTool({ provider: 'microsoft', service: 'm365' }, 't', 'outlook_search', { query: 'a"b' });
    assert.match(r.text, /id: o1\nfrom: z@x\.com/);
    assert.ok(calls[0].url.includes('$search=%22ab%22'));
    await runNativeTool({ provider: 'microsoft', service: 'm365' }, 't', 'outlook_search', {});
    assert.ok(calls[1].url.includes('$orderby=receivedDateTime desc'));
  });
});

test('onedrive_read only reads text files; search escapes single quotes', async () => {
  await withFetch(() => json({ name: 'a.bin', file: { mimeType: 'application/zip' } }), async () => {
    assert.match((await runNativeTool({ provider: 'microsoft', service: 'm365' }, 't', 'onedrive_read', { id: '1' })).text, /only text files/);
  });
  await withFetch(() => json({ value: [] }), async (calls) => {
    await runNativeTool({ provider: 'microsoft', service: 'm365' }, 't', 'onedrive_search', { query: "o'x" });
    assert.ok(calls[0].url.includes("search(q='o''x')") || calls[0].url.includes("o''x"));
  });
});

test('slack: lists channels, reverses history, flags auth errors', async () => {
  await withFetch(() => json({ ok: true, channels: [{ id: 'C1', name: 'gen' }, { id: 'C2', name: 'sec', is_private: true }] }), async () => {
    assert.equal((await runNativeTool({ provider: 'slack', service: 'slack' }, 't', 'slack_list_channels')).text, 'C1  #gen\nC2  #sec (private)');
  });
  await withFetch(() => json({ ok: true, messages: [{ ts: '2', user: 'U2', text: 'second' }, { ts: '1', user: 'U1', text: 'first' }] }), async (calls) => {
    const r = await runNativeTool({ provider: 'slack', service: 'slack' }, 't', 'slack_read_channel', { channel: 'C1', limit: 500 });
    assert.ok(r.text.indexOf('first') < r.text.indexOf('second'));
    assert.match(calls[0].url, /limit=100/);
  });
  await withFetch(() => json({ ok: false, error: 'token_revoked' }), async () => {
    await assert.rejects(runNativeTool({ provider: 'slack', service: 'slack' }, 't', 'slack_search', { query: 'x' }), (e) => e.auth === true && /Slack: token_revoked/.test(e.message));
  });
  await withFetch(() => json({ ok: false, error: 'channel_not_found' }), async () => {
    await assert.rejects(runNativeTool({ provider: 'slack', service: 'slack' }, 't', 'slack_post_message', { channel: 'x', text: 'y' }), (e) => !e.auth);
  });
});

test('slack_post_message posts JSON', async () => {
  await withFetch(() => json({ ok: true, channel: 'C1', ts: '9.1' }), async (calls) => {
    const r = await runNativeTool({ provider: 'slack', service: 'slack' }, 't', 'slack_post_message', { channel: 'C1', text: 'hi' });
    assert.equal(r.text, 'Posted to C1 at 9.1.');
    assert.equal(calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(calls[0].init.body), { channel: 'C1', text: 'hi' });
  });
});
