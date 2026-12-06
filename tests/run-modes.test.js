import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../api/run.js';

const originalFetch = globalThis.fetch;
const KEYS = ['ANTHROPIC_API_KEY', 'OPENCLAW_URL', 'OPEN_WEIGHTS_URL', 'OPEN_WEIGHTS_MODEL', 'OPEN_WEIGHTS_THINK_MODEL', 'BRAVE_SEARCH_API_KEY'];
const saved = {};
beforeEach(() => { for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; } });
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const post = (body, env) => POST(new Request('http://localhost/api/run', { method: 'POST', body: JSON.stringify(body) }), env);
const events = (text) => text.split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
const PNG = 'data:image/png;base64,AAAA';

test('think mode on Claude requests adaptive thinking and returns the summary', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  let sent;
  globalThis.fetch = async (_u, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ model: 'cm', content: [{ type: 'thinking', thinking: 'pondering' }, { type: 'text', text: 'the answer' }] });
  };
  const res = await post({ task: 'hard one', mode: 'think', stream: true });
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.deepEqual(sent.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(sent.max_tokens, 16000);
  assert.match(body, /"type":"thinking","text":"pondering"/);
  assert.match(body, /the answer/);
});

test('image attachments are sent as base64 blocks; invalid images are dropped', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  let sent;
  globalThis.fetch = async (_u, init) => { sent = JSON.parse(init.body); return Response.json({ model: 'm', content: [{ type: 'text', text: 'seen' }] }); };
  const res = await post({ task: 'describe', images: [PNG, 'data:text/html;base64,AAAA', 'nope'] });
  assert.equal(res.status, 200);
  const content = sent.messages[0].content;
  assert.equal(content.length, 2);
  assert.deepEqual(content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });
  assert.equal(content[1].type, 'text');
  assert.equal(sent.thinking, undefined);
});

test('images without a key use the Workers AI vision model', async () => {
  let req, model;
  const env = { AI: { run: async (m, r) => { model = m; req = r; return { response: ' a cat ' }; } } };
  const res = await post({ task: 'what is this', images: [PNG] }, env);
  assert.equal(res.status, 200);
  assert.match(model, /llama-4-scout/);
  assert.equal(req.messages[1].content[1].image_url.url, PNG);
  assert.match(await res.text(), /a cat/);
});

test('think mode on Workers AI splits the <think> trace from the answer', async () => {
  let model;
  const env = { AI: { run: async (m) => { model = m; return { response: '<think>step by step</think>42' }; } } };
  const res = await post({ task: 'q', mode: 'think', stream: true }, env);
  assert.match(model, /qwq/);
  const evs = events(await res.text());
  assert.equal(evs.find((e) => e.type === 'thinking').text, 'step by step');
  assert.equal(evs.find((e) => e.type === 'text').text, '42');
});

test('a mode run with empty model output returns 502', async () => {
  const env = { AI: { run: async () => ({ response: '   ' }) } };
  const res = await post({ task: 'q', mode: 'think', stream: true }, env);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /no text/);
});

test('a mode run whose model call throws returns a generic 502', async () => {
  const env = { AI: { run: async () => { throw new Error('secret internal detail'); } } };
  const res = await post({ task: 'q', mode: 'think', stream: true }, env);
  assert.equal(res.status, 502);
  const text = JSON.stringify(await res.json());
  assert.ok(!text.includes('secret internal detail'));
});

test('deepsearch feeds numbered sources to the model and appends a footer', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  let sent;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.search.brave.com')) {
      return Response.json({ web: { results: [
        { title: 'Alpha [x]', url: 'https://alpha.test/a', description: 'alpha snippet' },
        { title: 'Beta', url: 'https://beta.test/b', description: 'beta snippet' },
      ] } });
    }
    if (u.startsWith('https://alpha.test')) return new Response('<html><body><p>Alpha page body</p></body></html>');
    if (u.startsWith('https://beta.test')) return new Response('nope', { status: 404 });
    sent = JSON.parse(init.body);
    return Response.json({ model: 'm', content: [{ type: 'text', text: 'Answer [1]' }] });
  };
  const res = await post({ task: 'who is alpha', mode: 'deepsearch', stream: true }, { BRAVE_SEARCH_API_KEY: 'bk' });
  assert.equal(res.status, 200);
  const user = sent.messages[0].content.at(-1).text;
  assert.match(user, /\[1\] Alpha \[x\] \(https:\/\/alpha\.test\/a\)\nAlpha page body/);
  assert.match(user, /\[2\] Beta \(https:\/\/beta\.test\/b\)\nbeta snippet/, 'failed page read falls back to the snippet');
  const evs = events(await res.text());
  assert.deepEqual(evs.find((e) => e.type === 'sources').sources.map((s) => s.url), ['https://alpha.test/a', 'https://beta.test/b']);
  const text = evs.find((e) => e.type === 'text').text;
  assert.match(text, /Answer \[1\]/);
  assert.match(text, /\*\*Sources\*\*\n1\. \[Alpha x\]\(https:\/\/alpha\.test\/a\)/, 'brackets stripped from link text');
});

test('browse mode without a BROWSER binding runs web_search tools and reports usage', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  const bodies = [];
  let n = 0;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('https://api.search.brave.com')) return Response.json({ web: { results: [{ title: 'Doc', url: 'https://doc.test/', description: 'doc snippet' }] } });
    if (u.startsWith('https://doc.test')) return new Response('<p>Doc body</p>');
    bodies.push(JSON.parse(init.body));
    if (n++ === 0) return Response.json({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'web_search', input: { query: 'docs' } }] });
    return Response.json({ model: 'bm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Found it' }] });
  };
  const res = await post({ task: 'find docs', mode: 'browse', stream: true }, { BRAVE_SEARCH_API_KEY: 'bk' });
  assert.equal(res.status, 200);
  const names = bodies[0].tools.map((t) => t.name);
  assert.ok(names.includes('web_search'));
  assert.ok(!names.includes('browser'), 'no browser tool without BROWSER binding');
  assert.ok(!/drive a real browser/.test(bodies[0].system));
  assert.match(bodies[0].system, /search with "web_search"/);
  const result = bodies[1].messages.at(-1).content[0];
  assert.match(result.content, /\[1\] Doc \(https:\/\/doc\.test\/\)/);
  const text = events(await res.text()).find((e) => e.type === 'text').text;
  assert.match(text, /^\*Used Web · search\*\n\nFound it$/);
});

test('browse mode maps a failing tool loop to a generic 502', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  globalThis.fetch = async (url) => (String(url).includes('brave') ? Response.json({}) : new Response('x', { status: 500 }));
  const res = await post({ task: 'go', mode: 'browse' }, {});
  assert.equal(res.status, 502);
});

test('unknown mode values fall back to the normal path', async () => {
  process.env.ANTHROPIC_API_KEY = 'k';
  let sent;
  globalThis.fetch = async (_u, init) => { sent = JSON.parse(init.body); return Response.json({ model: 'm', content: [{ type: 'text', text: 'plain' }] }); };
  const res = await post({ task: 'hi', mode: 'bogus' });
  assert.equal((await res.json()).output, 'plain');
  assert.equal(sent.max_tokens, 1500);
});
