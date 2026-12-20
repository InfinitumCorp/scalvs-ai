import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mirrorVisitor } from '../api/_client-ip.js';

const req = (h) => new Request('https://scalvs.ai/', { headers: h });
const env = { MIRROR_KEY: 's3cret-key' };

test('mirrorVisitor: a proven mirror request names the real visitor', () => {
  assert.equal(mirrorVisitor(req({ 'x-scalvs-client-ip': '203.0.113.7', 'x-scalvs-mirror-key': 's3cret-key' }), env), '203.0.113.7');
  assert.equal(mirrorVisitor(req({ 'x-scalvs-client-ip': ' 2001:db8::1 ', 'x-scalvs-mirror-key': 's3cret-key' }), env), '2001:db8::1');
});

test('mirrorVisitor: wrong, missing or unconfigured key is ignored', () => {
  const ip = { 'x-scalvs-client-ip': '203.0.113.7' };
  assert.equal(mirrorVisitor(req({ ...ip, 'x-scalvs-mirror-key': 'wrong-key!!' }), env), '');
  assert.equal(mirrorVisitor(req({ ...ip, 'x-scalvs-mirror-key': 's3cret-ke' }), env), '');
  assert.equal(mirrorVisitor(req(ip), env), '');
  assert.equal(mirrorVisitor(req({ ...ip, 'x-scalvs-mirror-key': 's3cret-key' }), {}), '');
  assert.equal(mirrorVisitor(req({ ...ip, 'x-scalvs-mirror-key': 's3cret-key' }), undefined), '');
  assert.equal(mirrorVisitor(req({ ...ip, 'x-scalvs-mirror-key': '' }), { MIRROR_KEY: '' }), '');
});

test('mirrorVisitor: a proven but malformed address is rejected', () => {
  const key = { 'x-scalvs-mirror-key': 's3cret-key' };
  assert.equal(mirrorVisitor(req({ ...key, 'x-scalvs-client-ip': '1.2.3.4, 5.6.7.8' }), env), '');
  assert.equal(mirrorVisitor(req({ ...key, 'x-scalvs-client-ip': '<script>' }), env), '');
  assert.equal(mirrorVisitor(req({ ...key, 'x-scalvs-client-ip': 'a'.repeat(65) }), env), 'a'.repeat(64)); // capped, not trusted longer
  assert.equal(mirrorVisitor(null, env), '');
});
