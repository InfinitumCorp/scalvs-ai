// The Russia mirror (mirror/cloudrun): visitor IP forwarding behind a shared key, Location and
// cookie rewriting, and cancelling the upstream request when the visitor leaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler, clientIp, publicHost } from '../mirror/cloudrun/server.mjs';
import { rateLimitKey } from '../worker.js';

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test('clientIp takes the hop Google appended (the last), not a forged first one', () => {
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' }, socket: {} }), '203.0.113.7');
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '198.51.100.2' } }), '198.51.100.2');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7, 34.1.1.1' }, socket: {} }, 2), '203.0.113.7');
});

test('forwards the visitor IP only with the mirror key, strips spoofed headers, rewrites Location and cookies', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, headers: init.headers };
    return new Response('ok', { status: 302, headers: [['location', 'https://scalvs.app/#/command'], ['set-cookie', 'scalvs_sid=x; Domain=scalvs.app; Path=/; HttpOnly']] });
  };
  for (const mirrorKey of ['k3y', '']) {
    const { server, url } = await serve(createHandler({ origin: 'https://origin.test', mirrorKey, fetchImpl }));
    try {
      const res = await fetch(`${url}/api/run`, { redirect: 'manual', headers: { 'x-forwarded-for': '203.0.113.7', 'x-scalvs-client-ip': '1.2.3.4', 'x-scalvs-mirror-key': 'guess', origin: 'https://evil.test' } });
      assert.equal(res.status, 302);
      assert.match(res.headers.get('location'), /^https:\/\/127\.0\.0\.1:\d+\/#\/command$/);
      assert.doesNotMatch(res.headers.get('set-cookie'), /domain=/i);
      assert.equal(seen.url, 'https://origin.test/api/run');
      assert.equal(seen.headers.origin, undefined);
      if (mirrorKey) {
        assert.equal(seen.headers['x-scalvs-mirror-key'], 'k3y');
        assert.equal(seen.headers['x-scalvs-client-ip'], '203.0.113.7');
      } else {
        assert.equal(seen.headers['x-scalvs-mirror-key'], undefined);
        assert.equal(seen.headers['x-scalvs-client-ip'], undefined);
      }
    } finally { server.close(); }
  }
});

test('a visitor who goes away cancels the upstream stream', async () => {
  let upstreamAborted;
  const done = new Promise((r) => { upstreamAborted = r; });
  const fetchImpl = async (_url, init) => {
    init.signal.addEventListener('abort', () => upstreamAborted(true));
    const body = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"text","text":"a"}\n\n')); } }); // never closes
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };
  const { server, url } = await serve(createHandler({ origin: 'https://origin.test', fetchImpl, log: () => {} }));
  try {
    const ctrl = new AbortController();
    const res = await fetch(`${url}/api/search`, { method: 'POST', body: '{}', signal: ctrl.signal });
    const reader = res.body.getReader();
    await reader.read();
    ctrl.abort();
    const result = await Promise.race([done, new Promise((r) => setTimeout(() => r(false), 2000))]);
    assert.equal(result, true);
  } finally { server.closeAllConnections?.(); server.close(); }
});

test('the Worker trusts x-scalvs-client-ip only with the right MIRROR_KEY', () => {
  const req = (h) => new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'cf-connecting-ip': '34.0.0.1', ...h } });
  const env = { MIRROR_KEY: 'k3y' };
  assert.equal(rateLimitKey(req({ 'x-scalvs-mirror-key': 'k3y', 'x-scalvs-client-ip': '203.0.113.7' }), env), 'mirror:203.0.113.7');
  assert.equal(rateLimitKey(req({ 'x-scalvs-mirror-key': 'k3y', 'x-scalvs-client-ip': '2001:db8::1' }), env), 'mirror:2001:db8::1');
  assert.equal(rateLimitKey(req({ 'x-scalvs-mirror-key': 'nope', 'x-scalvs-client-ip': '203.0.113.7' }), env), '34.0.0.1');
  assert.equal(rateLimitKey(req({ 'x-scalvs-mirror-key': 'k3y', 'x-scalvs-client-ip': 'evil;key' }), env), '34.0.0.1');
  assert.equal(rateLimitKey(req({ 'x-scalvs-mirror-key': '', 'x-scalvs-client-ip': '203.0.113.7' }), {}), '34.0.0.1');
  assert.equal(rateLimitKey(req({}), env), '34.0.0.1');
});

test('request targets that are not plain paths are refused (no open proxy)', async () => {
  const net = await import('node:net');
  const seen = [];
  const fetchImpl = async (u) => { seen.push(String(u)); return new Response('ok'); };
  const { server, url } = await serve(createHandler({ origin: 'https://origin.test', fetchImpl, log: () => {} }));
  const port = new URL(url).port;
  const raw = (target) => new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let out = ''; s.on('data', (d) => { out += d; }); s.on('end', () => resolve(out)); s.on('error', reject);
  });
  try {
    for (const target of ['@evil.example/x', '//evil.example/x']) {
      assert.match(await raw(target), /^HTTP\/1\.1 400/, target);
    }
    assert.match(await raw('/ok?x=1'), /^HTTP\/1\.1 200/);
    assert.deepEqual(seen, ['https://origin.test/ok?x=1']);
  } finally { server.close(); }
});

test('a slow visitor holds back the upstream read instead of buffering the whole reply', async () => {
  let pulled = 0;
  const body = new ReadableStream({
    pull(c) { pulled += 1; if (pulled > 20) c.close(); else c.enqueue(new Uint8Array(1024)); },
  }, { highWaterMark: 0 });
  const { EventEmitter } = await import('node:events');
  const res = Object.assign(new EventEmitter(), { writeHead() {}, write: () => false, end() { this.ended = true; } });
  const handler = createHandler({ origin: 'https://origin.test', fetchImpl: async () => new Response(body) });
  const done = handler({ method: 'GET', url: '/big', headers: {}, socket: {} }, res);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(pulled, 1, 'nothing more is read until the visitor takes the first piece');
  while (!res.ended) { res.emit('drain'); await new Promise((r) => setTimeout(r, 1)); }
  await done;
  assert.equal(pulled, 21);
  assert.equal(res.listenerCount('drain'), 0);
});

test('an upstream that drops part-way breaks the download instead of ending it as complete', async () => {
  const fetchImpl = async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('PARTIAL')); setTimeout(() => c.error(new Error('reset')), 20); },
  }));
  const { server, url } = await serve(createHandler({ origin: 'https://origin.test', fetchImpl, log: () => {} }));
  try {
    await assert.rejects(async () => (await fetch(`${url}/app.js`)).text());
  } finally { server.closeAllConnections?.(); server.close(); }
});

test('redirects go back to the first forwarded host; a malformed one falls back to Host', () => {
  const req = (h) => ({ headers: h });
  assert.equal(publicHost(req({ 'x-forwarded-host': 'mirror.example.ru, internal.run.app', host: 'x.run.app' })), 'mirror.example.ru');
  assert.equal(publicHost(req({ 'x-forwarded-host': 'bad host/evil', host: 'x.run.app' })), 'x.run.app');
  assert.equal(publicHost(req({ host: 'x.run.app:8080' })), 'x.run.app:8080');
  assert.equal(publicHost(req({})), '');
});
