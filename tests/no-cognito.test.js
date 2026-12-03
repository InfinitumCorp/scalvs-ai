// Store rules section 0: no product signs anyone in with Amazon Cognito. Guard for the whole repo:
// no Cognito sign-in path, setting, env example, SDK or doc outside the tests (which name Cognito only
// to check it is refused). Build output, dependencies and PROGRESS.md (which records this rule) are skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'tests', 'coverage', 'build', 'DerivedData']);
const SKIP_FILES = new Set(['PROGRESS.md']);
const COGNITO = /cognito/i;

function* textFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) yield* textFiles(path);
      continue;
    }
    if (!st.isFile() || SKIP_FILES.has(name)) continue;
    const buf = readFileSync(path);
    if (buf.subarray(0, 8000).includes(0)) continue; // binary (images, fonts, archives)
    yield { path, text: buf.toString('utf8') };
  }
}

test('no Cognito sign-in path, setting or doc anywhere in the repo (store rules section 0)', () => {
  const hits = [];
  for (const { path, text } of textFiles(root)) {
    if (!COGNITO.test(text)) continue;
    text.split('\n').forEach((line, i) => {
      if (COGNITO.test(line)) hits.push(`${relative(root, path).split(sep).join('/')}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, [], 'Cognito must not be offered anywhere; found: ' + hits.join(', '));
});

test('the sign-in provider list refuses Cognito', async () => {
  const { parseProviders } = await import('../src/sign-in-providers.js');
  assert.deepEqual(parseProviders(['cognito', { id: 'cognito' }, 'amazon']), []);
});
