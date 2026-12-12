// "@search <question>" in the Command Center: SCALVS Search streams a cited answer into the thread.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const store = await import('../src/store.js');
const runner = await import('../src/runner.js');
const { mentionIn, searchQuestion } = await import('../src/mentions.js');

const tick = async (predicate) => {
  for (let n = 0; n < 100; n++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('Run did not reach expected state');
};

function sse(events, { split = 7 } = {}) {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream({
    start(c) {
      for (let i = 0; i < bytes.length; i += split) c.enqueue(bytes.slice(i, i + split));
      c.close();
    },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
}

const SOURCES = [{ n: 1, title: 'Example [one]', url: 'https://example.com/a' }, { n: 2, title: 'Bad', url: 'javascript:alert(1)' }];

beforeEach(() => store.reset());

test('@search is recognised, @conjure still wins, and lookalikes are not', () => {
  assert.equal(mentionIn('@search what is new in Workers?'), 'search');
  assert.equal(mentionIn('please ＠search this'), 'search');
  assert.equal(mentionIn('@conjure and @search'), 'conjure');
  assert.equal(mentionIn('mail me@search.com'), null);
  assert.equal(mentionIn('@searches'), null);
  assert.equal(searchQuestion('@search:  latest   Cloudflare news'), 'latest Cloudflare news');
});

test('parseSse keeps an unfinished event for the next chunk and skips malformed ones', () => {
  const { events, rest } = runner.parseSse('data: {"type":"text","text":"a"}\n\ndata: nope\n\ndata: {"type":"te');
  assert.deepEqual(events, [{ type: 'text', text: 'a' }]);
  assert.equal(rest, 'data: {"type":"te');
});

test('searchRunText lists only http(s) sources and strips brackets from titles', () => {
  const text = runner.searchRunText('Answer [1].', SOURCES);
  assert.match(text, /^Answer \[1\]\.\n\n\*\*Sources\*\*\n1\. \[Example one\]\(https:\/\/example\.com\/a\)$/);
  assert.doesNotMatch(text, /javascript:/);
  assert.equal(runner.searchRunText('Only text'), 'Only text');
});

test('a streamed answer completes the run with sources and charges no credits', async () => {
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url, body: JSON.parse(init.body) };
    return sse([{ type: 'status', stage: 'searching' }, { type: 'sources', sources: SOURCES }, { type: 'text', text: 'Workers ' }, { type: 'text', text: 'shipped X [1].' }, { type: 'done', model: 'm', ms: 5 }]);
  };
  const before = store.getState().wallet.creditsUsed;
  const { run } = runner.startSearchRun({ task: 'what shipped?' });
  assert.equal(run.status, 'running');
  await tick(() => run.status !== 'running');
  const r = store.getState().runs.find((x) => x.id === run.id);
  assert.equal(r.status, 'completed');
  assert.equal(r.verified, false);
  assert.match(r.steps[0].output, /Workers shipped X \[1\]\./);
  assert.match(r.steps[0].output, /\*\*Sources\*\*/);
  assert.equal(sent.url, 'api/search');
  assert.deepEqual(sent.body, { q: 'what shipped?', depth: 'quick' });
  assert.equal(store.getState().wallet.creditsUsed, before);
});

test('a stream without a done event, an error event or an HTTP error fails the run', async () => {
  for (const make of [
    () => sse([{ type: 'text', text: 'partial' }]),
    () => sse([{ type: 'error', message: 'Search engine down' }]),
    () => Response.json({ error: 'Too many searches' }, { status: 429 }),
  ]) {
    globalThis.fetch = async () => make();
    const { run } = runner.startSearchRun({ task: 'q' });
    await tick(() => store.getState().runs.find((x) => x.id === run.id).status !== 'running');
    const r = store.getState().runs.find((x) => x.id === run.id);
    assert.equal(r.status, 'failed');
    assert.ok(r.error);
  }
});

test('Stop aborts the search and the run stays stopped', async () => {
  globalThis.fetch = (_url, init) => new Promise((_res, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
  const { run } = runner.startSearchRun({ task: 'slow question' });
  runner.stopRun(run.id);
  await new Promise((r) => setTimeout(r, 30));
  const r = store.getState().runs.find((x) => x.id === run.id);
  assert.equal(r.status, 'stopped');
  assert.equal(r.error, undefined);
});

test('empty or overlong questions start nothing', () => {
  assert.ok(runner.startSearchRun({ task: '   ' }).error);
  assert.ok(runner.startSearchRun({ task: 'x'.repeat(501) }).error);
  assert.equal(store.getState().runs.length, 0);
});

test('CRLF framing, multi-line data and a final event without a blank line still complete the run', async () => {
  const body = 'data: {"type":"text",\r\ndata: "text":"Hello"}\r\n\r\ndata: {"type":"done"}';
  globalThis.fetch = async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const { run } = runner.startSearchRun({ task: 'q' });
  await tick(() => store.getState().runs.find((x) => x.id === run.id).status !== 'running');
  const r = store.getState().runs.find((x) => x.id === run.id);
  assert.equal(r.status, 'completed');
  assert.equal(r.steps[0].output, 'Hello');
});

test('parseSse drops events that are not objects ("data: null" stopped the @search reader)', () => {
  const { events } = runner.parseSse('data: null\n\ndata: 5\n\ndata: [1]\n\ndata: {"type":"done"}\n\n');
  assert.deepEqual(events, [{ type: 'done' }]);
});
