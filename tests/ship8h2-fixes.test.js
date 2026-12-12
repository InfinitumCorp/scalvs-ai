// Fixes from the 2026-12-11 review: tool arguments of the wrong type, upstream answers that aren't
// what they claim, and work that kept going after the reader left.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runNativeTool } from '../api/_native.js';
import { PLUGINS } from '../api/plugins.js';
import { SECRET_FIELD } from '../api/_browser.js';
import { rankPassages, crawl } from '../api/_crawl.js';
import { relayWorkersAiStream } from '../api/_workers-ai.js';
import { relayOpenWeightsStream } from '../api/_open-weights.js';
import { advanceApiJob, createApiJob } from '../api/_conjure-api.js';
import { googleChat, resetGoogleAiState } from '../api/_google-ai.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const sseBody = (lines) => new ReadableStream({
  start(c) { const e = new TextEncoder(); for (const l of lines) c.enqueue(e.encode(l)); c.close(); },
});

test('a Gmail draft subject is a valid RFC 2047 encoded-word (padded base64)', async () => {
  let sent;
  globalThis.fetch = async (_u, init) => { sent = JSON.parse(init.body); return Response.json({ id: 'd1' }); };
  await runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_create_draft', { to: 'a@b.co', subject: 'Hi', body: 'x' });
  assert.match(fromB64url(sent.message.raw), /^Subject: =\?UTF-8\?B\?SGk=\?=$/m);
});

test('calendar_create_event takes attendees as a list, one string or {email} objects, and says what a bad date is', async () => {
  let sent;
  globalThis.fetch = async (_u, init) => { sent = JSON.parse(init.body); return Response.json({ htmlLink: 'https://cal/e1' }); };
  const run = (a) => runNativeTool({ provider: 'google', service: 'gcal' }, 'tok', 'calendar_create_event', { summary: 'Sync', start: '2026-12-12T10:00:00Z', end: '2026-12-12T11:00:00Z', ...a });
  await run({ attendees: 'a@b.co, c@d.co' });
  assert.deepEqual(sent.attendees, [{ email: 'a@b.co' }, { email: 'c@d.co' }]);
  await run({ attendees: [{ email: 'e@f.co' }, 7] });
  assert.deepEqual(sent.attendees, [{ email: 'e@f.co' }]);
  assert.equal('description' in sent, false);
  await assert.rejects(run({ start: 'next tuesday-ish' }), /start must be an ISO date/);
});

test('currency_convert converts the amount asked for, or refuses one that is not a number', async () => {
  const tool = PLUGINS.find((p) => p.id === 'currency').tool;
  let url;
  globalThis.fetch = async (u) => { url = String(u); return Response.json({ amount: 1000, base: 'USD', date: '2026-12-11', rates: { EUR: 900 } }); };
  assert.match(await tool.run({ amount: '1,000', from: 'usd', to: 'eur' }), /1000 USD = 900 EUR/);
  assert.match(url, /amount=1000&/);
  assert.match(await tool.run({ amount: 'lots', from: 'USD', to: 'EUR' }), /positive number/);
  assert.match(await tool.run({ amount: 0, from: 'USD', to: 'EUR' }), /positive number/);
});

test('the browser never types into password, one-time-code or sectioned card fields', () => {
  assert.equal(SECRET_FIELD('text', 'current-password'), true);
  assert.equal(SECRET_FIELD('text', 'new-password'), true);
  assert.equal(SECRET_FIELD('text', 'one-time-code'), true);
  assert.equal(SECRET_FIELD('text', 'section-pay cc-number'), true);
  assert.equal(SECRET_FIELD('text', 'email'), false);
});

test('passage ranking is a number for query words that name Object.prototype members', () => {
  const r = rankPassages(['A JavaScript constructor builds objects.', 'Unrelated text here.'], ['javascript', 'constructor']);
  assert.ok(Number.isFinite(r.score), String(r.score));
});

test('Workers AI and open-weights relays skip a data: null line instead of ending the answer', async () => {
  const lines = ['data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n', 'data: null\n\n', 'data: {"choices":[{"delta":{"content":" world"}}]}\n\n', 'data: [DONE]\n\n'];
  for (const relay of [(b) => relayWorkersAiStream(b, 'm'), (b) => relayOpenWeightsStream(b, 'm')]) {
    const out = relay(sseBody(lines));
    const text = await (out instanceof Response ? out : new Response(out)).text();
    assert.ok(!/"type":"error"/.test(text), text);
    assert.match(text, / world/);
  }
});

test('a CONJURE poll answered by a page without a status counts as a failed poll, not progress', async () => {
  const { job } = createApiJob({ question: 'How will buyers react to a price rise?', seed: 'Acme sells a $20 widget to small shops; a rival just cut prices by 10%.' });
  let next = { ...job, step: 'prepare_wait', ids: { prediction_id: 'p_1' } };
  const client = { get: async () => ({ error: '<html>Bad gateway</html>' }) };
  assert.ok(job, 'job created');
  for (let i = 0; i < 10 && next.status === 'running'; i++) next = await advanceApiJob(next, client);
  assert.equal(next.status, 'failed');
});

test('a Gemma 200 that is not JSON moves on to the next model', async () => {
  resetGoogleAiState();
  const tried = [];
  globalThis.fetch = async (_u, init) => {
    const { model } = JSON.parse(init.body);
    tried.push(model);
    return model.startsWith('gemma') ? new Response('<html>oops</html>', { status: 200 }) : Response.json({ choices: [{ message: { content: 'hi' } }] });
  };
  const { model } = await googleChat({ key: 'k', models: ['gemma-4-31b-it', 'gemini-3-flash'], body: { messages: [] } });
  assert.equal(model, 'gemini-3-flash');
  assert.deepEqual(tried, ['gemma-4-31b-it', 'gemini-3-flash']);
  resetGoogleAiState();
});

test('a crawl fetches nothing more once its reader has gone', async () => {
  let fetches = 0;
  globalThis.fetch = async () => { fetches++; return new Response('', { status: 404 }); };
  const ctl = new AbortController();
  const search = async () => { ctl.abort(); return [{ url: 'https://a.example/1', title: 'a' }, { url: 'https://b.example/2', title: 'b' }]; };
  assert.deepEqual(await crawl({ env: {}, question: 'q', search, signal: ctl.signal }), []);
  assert.equal(fetches, 0);
});

test('an MCP tool list is capped: 128 tools, and an oversized schema becomes an open one', async () => {
  const { listTools } = await import('../api/_mcp.js');
  const big = { type: 'object', properties: { x: { type: 'string', description: 'y'.repeat(50_000) } } };
  const fetchImpl = async (_url, opts) => {
    const msg = JSON.parse(opts.body);
    if (msg.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: {} } });
    if (msg.method === 'tools/list') {
      const tools = [{ name: 'huge', inputSchema: big }, { name: 5 }, null, ...Array.from({ length: 200 }, (_, i) => ({ name: `t${i}` }))];
      return Response.json({ jsonrpc: '2.0', id: msg.id, result: { tools } });
    }
    return new Response(null, { status: 202 });
  };
  const tools = await listTools('https://mcp.example.com/mcp', {}, { fetchImpl });
  assert.equal(tools.length, 128);
  assert.deepEqual(tools[0].inputSchema, { type: 'object', properties: {} });
  assert.equal(tools[1].name, 't0');
});

test('local forecast chat answers 400 for a malformed simulation (a retry can never succeed)', async () => {
  const { POST } = await import('../api/forecast.js');
  const env = { AI: { run: async () => ({ response: 'x' }) } };
  const post = (body) => POST(new Request('https://scalvs.app/api/forecast', { method: 'POST', body: JSON.stringify(body) }), env);
  const created = await (await post({ action: 'create', question: 'How will buyers react to a price rise?', seed: 'Acme sells a $20 widget to small shops; a rival cut prices.' })).json();
  assert.ok(created.job, JSON.stringify(created));
  const job = { ...created.job, step: 'done', status: 'completed', report: '# Report', sim: [1, 2, 3] };
  const res = await POST(new Request('https://scalvs.app/api/forecast', { method: 'POST', body: JSON.stringify({ action: 'chat', job, message: 'why?' }) }), env);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'Invalid forecast job');
});

test('crawler: each redirect hop is checked before it is requested; a hop to a private address is never fetched', async () => {
  const { fetchPublic, fetchPage } = await import('../api/_crawl.js');
  const asked = [];
  const fake = async (url, init) => {
    asked.push(String(url));
    assert.equal(init.redirect, 'manual');
    if (url === 'https://pub.test/a') return new Response(null, { status: 302, headers: { location: '/b' } });
    if (url === 'https://pub.test/b') return new Response(null, { status: 301, headers: { location: 'http://127.0.0.1/admin' } });
    return new Response('ok');
  };
  await assert.rejects(fetchPublic('https://pub.test/a', {}, {}, fake), /not a public server|https/);
  assert.deepEqual(asked, ['https://pub.test/a', 'https://pub.test/b']);
  asked.length = 0;
  const loop = async (url) => { asked.push(url); return new Response(null, { status: 307, headers: { location: url } }); };
  await assert.rejects(fetchPublic('https://pub.test/x', {}, {}, loop), /too many redirects/);
  assert.equal(asked.length, 6);
  const ok = await fetchPublic('https://pub.test/a', {}, {}, async (url) => (url.endsWith('/a') ? new Response(null, { status: 302, headers: { location: 'https://other.test/final' } }) : new Response('done')));
  assert.equal(ok.url, 'https://other.test/final');
  assert.equal(await ok.res.text(), 'done');

  // Through fetchPage (global fetch): the page redirects into the private network.
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    if (String(url).endsWith('/robots.txt')) return new Response('', { status: 404 });
    return new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/' } });
  };
  const page = await fetchPage('https://redir-private.test/page', {});
  assert.ok(page.error);
  assert.ok(!seen.some((u) => u.includes('10.0.0.5')), 'the private address was never requested');
});

test('linear time on hostile input: email HTML, page meta tags, hostnames, token issuers, task domains', async () => {
  const fast = async (label, fn, ms = 250) => { const t0 = performance.now(); const out = await fn(); assert.ok(performance.now() - t0 < ms, `${label} took too long`); return out; };
  const b64 = (s) => Buffer.from(s).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
  // Gmail: an HTML-only email made of "<" (anyone can send one to the person).
  const html = `<p>Hello <b>there</b></p>${'<'.repeat(200000)}`;
  globalThis.fetch = async () => Response.json({ payload: { mimeType: 'text/html', headers: [{ name: 'Subject', value: 'x' }], body: { data: b64(html) } } });
  const mail = await fast('gmail html', () => runNativeTool({ provider: 'google', service: 'gmail' }, 'tok', 'gmail_read', { id: 'm1' }));
  assert.match(mail.text, /Hello there/);

  // Crawler: a <meta> tag with a 200 KB attribute-like run.
  const { extractPage } = await import('../api/_crawl.js').then((m) => ({ extractPage: m.extract }));
  if (extractPage) {
    const page = `<html><head><meta property="og:title" content="Real title"><meta ${'0'.repeat(200000)}></head><body><p>${'word '.repeat(20)}</p></body></html>`;
    const out = await fast('meta tags', () => extractPage(page, 'https://pub.test/'));
    assert.ok(out);
  }

  // checkUrl: a hostname of many dots.
  const { checkUrl, trimEnd } = await import('../api/_vault.js');
  assert.equal(trimEnd('example.com...', '.'), 'example.com');
  await fast('hostname dots', () => { try { checkUrl(`https://a${'.'.repeat(60000)}b/`, {}); } catch { /* refused or accepted: only the time matters */ } });
  assert.throws(() => checkUrl('https://localhost.../x', {}), /not a public server/);

  // Several Cumulus ID issuers: an unverified token whose iss is a long run of "/".
  const { createCidVerifier } = await import('../api/scalvs-agent.js');
  const verify = createCidVerifier({ issuer: 'https://id.test/realms/a,https://ru-id.test/realms/a', fetch: async () => { throw new Error('no network'); } });
  const payload = Buffer.from(JSON.stringify({ iss: `${'/'.repeat(7000)}x` })).toString('base64url');
  assert.equal(await fast('issuer slashes', () => verify(`e30.${payload}.sig`)), null);
  assert.equal(await verify(`e30.${'a'.repeat(9000)}.sig`), null, 'an oversized token is refused before decoding');

  // Geo: domains in a task.
  const { domainsIn } = await import('../src/geo.js');
  assert.deepEqual(domainsIn('see news.example.com and a.b.co.uk'), ['news.example.com', 'a.b.co.uk']);
  await fast('task domains', () => domainsIn('a.'.repeat(20000)));
});

test('MCP toolText: a malformed connector answer is read, not a TypeError', async () => {
  const { toolText } = await import('../api/_mcp.js');
  assert.equal(toolText({ content: { type: 'text', text: 'x' } }), '');
  assert.equal(toolText({ content: [null, 7, { type: 'text', text: 'a' }] }), 'a');
  assert.equal(toolText({ content: [{ type: 'text', text: { a: 1 } }] }), '{"a":1}');
  assert.equal(toolText({ content: 'hi', structuredContent: { ok: true } }), '{"ok":true}');
});
