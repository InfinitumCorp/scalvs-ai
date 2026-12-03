// Store rules section 1: sign-in is Cumulus ID only, with Google and Apple inside it. Apps do not add their
// own Google or Apple SDK login, and there are no app-local passwords or PINs. Guard for the whole repo, like
// no-cognito.test.js: no social-login SDK or endpoint in code, config or dependencies, and no password form
// except the connector token entry on the Connect screen (a third-party token, not a SCALVS sign-in).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'tests', 'coverage', 'build', 'DerivedData']);
// PROGRESS.md records the rule; package-lock.json lists transitive dependencies (package.json is still checked).
const SKIP_FILES = new Set(['PROGRESS.md', 'package-lock.json']);

// Social login SDKs and endpoints an app would add itself (Google, Apple, or a Firebase/Identity Platform login).
const OWN_SOCIAL_LOGIN = [
  /GoogleSignIn/,
  /capacitor-google-auth|@codetrix-studio/,
  /accounts\.google\.com\/gsi/,
  /apis\.google\.com\/js\/platform|gapi\.auth2/,
  /@react-oauth\/google/,
  /ASAuthorizationAppleIDProvider|AuthenticationServices/,
  /appleid\.apple\.com\/auth|appleid\.apple\.com\/js/,
  /capacitor-community\/apple-sign-in|sign-in-with-apple|SignInWithApple/i,
  /firebase\/auth|identitytoolkit/,
];

// Password inputs. The Connect screen's token field is for a third-party connector's key, not a SCALVS sign-in.
const PASSWORD_INPUT = /type\s*=\s*["']password["']|type\s*:\s*['"]password['"]/;
const PASSWORD_ALLOWED = new Set(['src/views/connect.js']);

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
    yield { rel: relative(root, path).split(sep).join('/'), text: buf.toString('utf8') };
  }
}

function linesMatching(text, rel, patterns) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    if (patterns.some((re) => re.test(line))) hits.push(`${rel}:${i + 1}`);
  });
  return hits;
}

test('no app-owned Google or Apple sign-in SDK or endpoint (store rules section 1)', () => {
  const hits = [];
  for (const { rel, text } of textFiles(root)) {
    hits.push(...linesMatching(text, rel, OWN_SOCIAL_LOGIN));
  }
  assert.deepEqual(hits, [], 'Google and Apple sign-in come from Cumulus ID only; found: ' + hits.join(', '));
});

test('no app-local password or PIN form outside the connector token field (store rules section 1)', () => {
  const hits = [];
  for (const { rel, text } of textFiles(root)) {
    if (PASSWORD_ALLOWED.has(rel)) continue;
    hits.push(...linesMatching(text, rel, [PASSWORD_INPUT]));
  }
  assert.deepEqual(hits, [], 'sign-in is Cumulus ID only; found password inputs: ' + hits.join(', '));
});

test('the Connect screen keeps its password field only for third-party tokens', () => {
  const connect = readFileSync(join(root, 'src/views/connect.js'), 'utf8');
  assert.match(connect, /name="token" type="password"[^>]*placeholder="Access token or API key"/);
});
