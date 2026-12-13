import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { rateLimitBucket } from '../worker.js';

test('IPv4 and unknown clients are limited per address', () => {
  for (const key of ['203.0.113.7', 'mirror:203.0.113.7', 'unknown']) assert.equal(rateLimitBucket(key), key);
});

test('IPv6 clients are limited per /64, however the address is written', () => {
  const bucket = '2001:db8:1:2::/64';
  for (const ip of ['2001:db8:1:2::1', '2001:0DB8:0001:0002:aaaa:bbbb:cccc:dddd', '2001:db8:1:2:ffff::']) {
    assert.equal(rateLimitBucket(ip), bucket, ip);
    assert.equal(rateLimitBucket(`mirror:${ip}`), `mirror:${bucket}`, ip);
  }
  assert.notEqual(rateLimitBucket('2001:db8:1:3::1'), bucket);
  assert.equal(rateLimitBucket('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(rateLimitBucket('::1'), '0:0:0:0::/64');
});

test('IPv4-mapped addresses keep one bucket per IPv4 address', () => {
  assert.equal(rateLimitBucket('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(rateLimitBucket('mirror:::ffff:198.51.100.2'), 'mirror:198.51.100.2');
});

test('text that is not an IPv6 address is left as it is', () => {
  for (const key of [':::', 'mirror:1:2:3', 'mirror:dead:beef']) assert.equal(rateLimitBucket(key), key);
});

test('the Worker hands the /64 bucket to the limiter', async () => {
  const keys = [];
  const env = { API_LIMIT: { limit: async ({ key }) => { keys.push(key); return { success: false }; } } };
  for (const ip of ['2001:db8:1:2::1', '2001:db8:1:2:9:9:9:9']) {
    const res = await worker.fetch(new Request('https://scalvs.app/api/run', { method: 'POST', headers: { 'cf-connecting-ip': ip }, body: '{}' }), env);
    assert.equal(res.status, 429);
  }
  assert.deepEqual(keys, ['2001:db8:1:2::/64', '2001:db8:1:2::/64']);
});
