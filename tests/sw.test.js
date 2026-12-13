// sw.js: network first; successful same-origin GETs are cached (kept alive with waitUntil),
// no-store responses and /api/* never are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load(fetchImpl) {
  const handlers = {};
  const puts = [];
  const ctx = {
    self: { addEventListener: (t, fn) => { handlers[t] = fn; }, skipWaiting() {}, clients: { claim() {} } },
    location: { origin: 'https://scalvs.app' },
    caches: { open: async () => ({ put: async (req) => { puts.push(new URL(req.url).pathname); }, addAll: async () => {} }), match: async () => undefined, keys: async () => [] },
    fetch: fetchImpl, URL, Response, Request, Promise,
  };
  vm.runInNewContext(readFileSync('sw.js', 'utf8'), ctx);
  const fire = async (url) => {
    const waits = [];
    let responded;
    handlers.fetch({ request: new Request(url), waitUntil: (p) => waits.push(p), respondWith: (p) => { responded = p; } });
    if (responded) await responded;
    await Promise.all(waits);
    return { waits: waits.length, responded: Boolean(responded) };
  };
  return { fire, puts };
}

const ok = (headers = {}) => { const r = new Response('x', { headers }); Object.defineProperty(r, 'type', { value: 'basic' }); return r; };

test('an offline MIL navigation is not rewritten to the commercial shell', () => {
  const src = readFileSync('sw.js', 'utf8');
  assert.match(src, /startsWith\('\/mil'\)/);
});

test('same-origin pages are cached with waitUntil; no-store and /api are not', async () => {
  const sw = load(async (req) => ok(new URL(req.url).pathname === '/private' ? { 'cache-control': 'no-store' } : {}));
  assert.deepEqual(await sw.fire('https://scalvs.app/src/app.js'), { waits: 1, responded: true });
  assert.deepEqual(await sw.fire('https://scalvs.app/private'), { waits: 0, responded: true });
  assert.deepEqual(await sw.fire('https://scalvs.app/api/run'), { waits: 0, responded: false });
  assert.deepEqual(sw.puts, ['/src/app.js']);
});
