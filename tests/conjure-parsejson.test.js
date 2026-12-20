import { test } from 'node:test';
import assert from 'node:assert/strict';
const { parseJson, ConjureError } = await import('../api/_conjure-engine.ts');

test('parseJson extracts JSON from prose and fences', () => {
  assert.deepEqual(parseJson('Sure:\n```json\n{"a":[1,2],"b":"}"}\n```'), { a: [1, 2], b: '}' });
});
test('parseJson skips a bracketed prose phrase before the real JSON', () => {
  assert.deepEqual(parseJson('Result [see below] {"ok":true}'), { ok: true });
});
test('parseJson throws ConjureError, not SyntaxError, for malformed or missing JSON', () => {
  assert.throws(() => parseJson('only [see below] here'), ConjureError);
  assert.throws(() => parseJson('no json'), ConjureError);
  assert.throws(() => parseJson('{"a":'), ConjureError);
});
