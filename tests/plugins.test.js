import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculate, pluginTools, PLUGINS } from '../api/plugins.js';

test('calculator handles precedence, powers, percent and functions', () => {
  assert.equal(calculate('(1200*0.15)+sqrt(81)'), 189);
  assert.equal(calculate('2^10'), 1024);
  assert.equal(calculate('2^3^2'), 512);
  assert.equal(calculate('15% * 80'), 12);
  assert.equal(calculate('-3 + 4*2'), 5);
  assert.equal(calculate('1,000 / 8'), 125);
  assert.ok(Math.abs(calculate('pi') - Math.PI) < 1e-12);
});

test('calculator rejects anything that is not math', () => {
  assert.throws(() => calculate('process.exit()'));
  assert.throws(() => calculate('constructor'));
  assert.throws(() => calculate('1 +'));
  assert.throws(() => calculate('1/0'));
  assert.throws(() => calculate('x'.repeat(400)));
});

test('pluginTools returns only enabled, known plug-ins in tool-loop shape', async () => {
  assert.deepEqual(pluginTools(undefined), []);
  assert.deepEqual(pluginTools(['nope']), []);
  const tools = pluginTools(['calculator', 'clock']);
  assert.deepEqual(tools.map((t) => t.name), ['calculator', 'world_clock']);
  for (const t of tools) {
    assert.equal(typeof t.run, 'function');
    assert.equal(t.inputSchema.type, 'object');
    assert.match(t.label, / · /);
  }
  assert.equal(await tools[0].run({ expression: '6*7' }), '6*7 = 42');
  assert.match(await tools[1].run({ timezone: 'Mars/Base' }), /Unknown time zone/);
  assert.equal(PLUGINS.length, 6);
});

test('read_url refuses private addresses', async () => {
  const [reader] = pluginTools(['reader'], {});
  await assert.rejects(reader.run({ url: 'http://127.0.0.1/admin' }));
  await assert.rejects(reader.run({ url: 'https://10.0.0.1/' }));
});

test('weather spends at most 6 geocoder requests on a long place name', async () => {
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    if (String(url).includes('geocoding')) return new Response(JSON.stringify({ results: [] }), { headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({}), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const [tool] = pluginTools(['weather']);
    const out = await tool.run({ place: Array.from({ length: 40 }, (_, k) => `w${k}`).join(' ') });
    assert.match(out, /No place found/);
    assert.ok(calls <= 6, `made ${calls} requests`);
  } finally { globalThis.fetch = real; }
});

test('weather answers plainly when the forecast has no data', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(JSON.stringify(String(url).includes('geocoding')
    ? { results: [{ name: 'Oslo', country: 'Norway', latitude: 59.9, longitude: 10.7 }] }
    : { error: false }), { headers: { 'content-type': 'application/json' } });
  try {
    const [tool] = pluginTools(['weather']);
    assert.match(await tool.run({ place: 'Oslo' }), /No weather data for Oslo/);
  } finally { globalThis.fetch = real; }
});

const replyWith = (pick) => async (url) => new Response(JSON.stringify(pick(String(url))), { headers: { 'content-type': 'application/json' } });

test('weather shows "?" for a missing daily series instead of throwing', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = replyWith((url) => (url.includes('geocoding')
    ? { results: [{ name: 'Oslo', country: 'Norway', latitude: 59.9, longitude: 10.7 }] }
    : { current: { time: 't', temperature_2m: 1, weather_code: 0 }, daily: { time: ['2026-12-10'], temperature_2m_max: [3] } }));
  try {
    const [tool] = pluginTools(['weather']);
    const out = await tool.run({ place: 'Oslo' });
    assert.match(out, /2026-12-10: mixed, \?–3°C, rain chance \?%/);
  } finally { globalThis.fetch = real; }
});

test('currency answers plainly when the reply has no rate for the target', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = replyWith(() => ({ amount: 1, base: 'USD', date: '2026-12-10', rates: {} }));
  try {
    const [tool] = pluginTools(['currency']);
    const out = await tool.run({ amount: 5, from: 'usd', to: 'xyz' });
    assert.equal(out, 'No ECB reference rate for USD to XYZ.');
    assert.doesNotMatch(out, /undefined/);
  } finally { globalThis.fetch = real; }
});

test('wikipedia answers plainly when the summary has no extract', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = replyWith((url) => (url.includes('w/api.php') ? { query: { search: [{ title: 'Oslo' }] } } : { type: 'disambiguation' }));
  try {
    const [tool] = pluginTools(['wikipedia']);
    assert.equal(await tool.run({ topic: 'oslo' }), 'No Wikipedia summary for "Oslo".');
  } finally { globalThis.fetch = real; }
});

async function readWith(reply, url = 'https://example.com/docs/start') {
  const real = globalThis.fetch;
  globalThis.fetch = async () => reply();
  try {
    const [reader] = pluginTools(['reader'], {});
    return await reader.run({ url });
  } finally { globalThis.fetch = real; }
}

test('read_url gives a redirect target as a full URL', async () => {
  const to = (location) => () => new Response(null, { status: 302, headers: location ? { location } : {} });
  assert.match(await readWith(to('../new?x=1')), /redirects to https:\/\/example\.com\/new\?x=1\. /);
  assert.match(await readWith(to('//other.example.org/a')), /redirects to https:\/\/other\.example\.org\/a\. /);
  assert.equal(await readWith(to()), 'The site answered HTTP 302.');
  assert.equal(await readWith(to('https://[broken')), 'The site answered HTTP 302.');
});

test('read_url decodes entities once, in the title and the text', async () => {
  const out = await readWith(() => new Response(
    '<title>Tom &amp; Jerry &#8212; guide</title><p>Write &amp;lt; for a less-than sign. Caf&#xE9;&nbsp;&hellip;</p>',
    { headers: { 'content-type': 'text/html' } },
  ));
  assert.match(out, /^Title: Tom & Jerry — guide\n/);
  assert.match(out, /Write &lt; for a less-than sign\. Café …/);
});

test('weather and wikipedia answer plainly when the upstream replies null or with a non-array result list', async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = replyWith(() => null);
    assert.match(await pluginTools(['weather'])[0].run({ place: 'Oslo' }), /No place found for "Oslo"/);
    assert.match(await pluginTools(['wikipedia'])[0].run({ topic: 'Oslo' }), /No Wikipedia article found/);
    globalThis.fetch = replyWith(() => ({ results: 'nope' }));
    assert.match(await pluginTools(['weather'])[0].run({ place: 'Oslo' }), /No place found for "Oslo"/);
    globalThis.fetch = replyWith(() => ({ results: [null, 3] }));
    assert.match(await pluginTools(['weather'])[0].run({ place: 'Oslo' }), /No place found for "Oslo"/);
  } finally { globalThis.fetch = real; }
});
