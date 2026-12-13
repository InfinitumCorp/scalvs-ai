// A JSON object with its own "toString" key can't be converted to text: String() throws. Request
// fields like that must be treated as missing, never crash a handler into a 500.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asText } from '../api/_text.js';
import { imagine, share } from '../api/grok.js';
import { gmailThreadId, driveFileId, parseTime, oneLine, driveListQuery } from '../api/_google.js';
import { buildSystemPrompt } from '../api/run.js';

const ORIGIN = 'https://scalvs.test';
const bad = () => JSON.parse('{"toString":1,"valueOf":1}');
const req = (path, body) => new Request(`${ORIGIN}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body),
});

test('asText keeps strings, numbers and booleans and empties everything else', () => {
  assert.equal(asText('a'), 'a');
  assert.equal(asText(3), '3');
  assert.equal(asText(false), 'false');
  for (const v of [null, undefined, bad(), [bad()], {}]) assert.equal(asText(v), '');
});

test('imagine answers 400 for a prompt that is not text', async () => {
  const res = await imagine(req('/api/imagine', { prompt: bad() }), {});
  assert.equal(res.status, 400);
});

test('share answers 400 or drops fields that are not text', async () => {
  const m = new Map();
  const env = { CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } } };
  const empty = await share(req('/api/share', { task: bad(), steps: [{ output: 'x' }] }), env);
  assert.equal(empty.status, 400);
  const res = await share(req('/api/share', { title: bad(), task: 't', steps: [{ name: bad(), output: [bad()] }] }), env);
  assert.equal(res.status, 200);
  const snap = JSON.parse(m.get(`share:${(await res.json()).id}`));
  assert.equal(snap.title, '');
  assert.equal(snap.steps[0].name, 'Agent');
  assert.equal(snap.steps[0].output, '');
});

test('Google field normalizers reject values that are not text', () => {
  assert.equal(gmailThreadId(bad()), null);
  assert.equal(driveFileId(bad()), null);
  assert.equal(parseTime(bad()), null);
  assert.equal(oneLine(bad(), 10), '');
  assert.equal(driveListQuery(bad()), 'trashed = false');
});

test('the system prompt is built when agent fields are not text', () => {
  const prompt = buildSystemPrompt({ name: bad(), role: bad(), instructions: bad(), tools: [bad()] }, [bad()]);
  assert.match(prompt, /AI agent running on SCALVS\.ai/);
});
