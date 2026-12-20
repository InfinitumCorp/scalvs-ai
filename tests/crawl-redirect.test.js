// The crawler follows redirects itself, so a target is checked before it is ever requested.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPage } from '../api/_crawl.js';

const TEXT = 'A paragraph long enough for the extractor to keep it as page content.';
const page = () => new Response(`<html><body><article><p>${TEXT}</p></article></body></html>`, { headers: { 'content-type': 'text/html' } });
const to = (location, status = 302) => () => new Response(null, { status, headers: { location } });

// Each test uses its own host names: robots.txt answers are cached per origin.
async function withWeb(pages, run) {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    seen.push(url);
    assert.equal(init.redirect, 'manual', `redirects must not be followed by fetch: ${url}`);
    return pages[url] ? pages[url]() : new Response('', { status: 404 });
  };
  try { return await run(seen); } finally { globalThis.fetch = realFetch; }
}

test('a public redirect is followed, relative targets included', async () => {
  await withWeb({
    'https://one.test/old': to('/moved', 301),
    'https://one.test/moved': to('https://two.test/new', 308),
    'https://two.test/new': page,
  }, async (seen) => {
    const out = await fetchPage('https://one.test/old', {});
    assert.equal(out.url, 'https://two.test/new');
    assert.deepEqual(out.paragraphs, [TEXT]);
    assert.ok(seen.includes('https://two.test/robots.txt'), 'the new site\'s robots.txt was not read');
  });
});

test('a redirect to a private or plain-http address is never requested', async () => {
  const targets = ['https://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data/', 'https://10.0.0.8/', 'https://[::1]/', 'https://db.internal/', 'http://public.test/'];
  for (const [i, target] of targets.entries()) {
    const start = `https://private${i}.test/go`;
    await withWeb({ [start]: to(target) }, async (seen) => {
      const out = await fetchPage(start, {});
      assert.ok(out.error, `${target} was not refused`);
      assert.deepEqual(seen, [`https://private${i}.test/robots.txt`, start]);
    });
  }
});

test('a robots.txt redirect to a private address is not requested either', async () => {
  await withWeb({
    'https://robots.test/robots.txt': to('http://127.0.0.1:8080/robots.txt'),
    'https://robots.test/page': page,
  }, async (seen) => {
    const out = await fetchPage('https://robots.test/page', {});
    assert.deepEqual(out.paragraphs, [TEXT]);
    assert.ok(!seen.some((u) => u.includes('127.0.0.1')), 'private address was requested');
  });
});

test('a redirect into a path robots.txt disallows is not fetched', async () => {
  await withWeb({
    'https://polite.test/robots.txt': () => new Response('User-agent: *\nDisallow: /secret', { headers: { 'content-type': 'text/plain' } }),
    'https://polite.test/go': to('/secret'),
    'https://polite.test/secret': page,
  }, async (seen) => {
    const out = await fetchPage('https://polite.test/go', {});
    assert.deepEqual(out, { url: 'https://polite.test/secret', blocked: 'robots' });
    assert.ok(!seen.includes('https://polite.test/secret'), 'disallowed page was fetched');
  });
});

test('a redirect loop stops', async () => {
  await withWeb({ 'https://loop.test/a': to('/a') }, async (seen) => {
    const out = await fetchPage('https://loop.test/a', {});
    assert.equal(out.error, 'too many redirects');
    assert.equal(seen.filter((u) => u.endsWith('/a')).length, 6);
  });
});

test('a corrupt crawl cache entry is a miss and the page is fetched', async () => {
  const realCaches = globalThis.caches;
  Object.defineProperty(globalThis, 'caches', { configurable: true, writable: true, value: { default: { match: async () => new Response('"junk"'), put: async () => {} } } });
  try {
    await withWeb({ 'https://corrupt-cache.test/p': page }, async () => {
      const out = await fetchPage('https://corrupt-cache.test/p', {});
      assert.notEqual(out.cached, true);
      assert.equal(out.url, 'https://corrupt-cache.test/p');
    });
  } finally {
    if (realCaches === undefined) delete globalThis.caches; else globalThis.caches = realCaches;
  }
});
