// The desktop window keeps scalvs.app and the Cumulus ID sign-in inside the app; everything else goes
// to the system browser, and only scalvs.app may ask for the microphone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isAllowed, opensInApp } = require('../desktop/hosts.js');

test('scalvs.app and Cumulus ID sign-in open in the window', () => {
  assert.ok(opensInApp('https://scalvs.app/#/command'));
  assert.ok(opensInApp('https://id.cumuluscloud.app/api/id/authorize?client_id=scalvs'));
  assert.ok(opensInApp('https://ru.id.cumuluscloud.app/api/id/authorize?prompt=create'));
});

test('other sites, plain http and lookalike hosts do not', () => {
  for (const url of ['https://accounts.google.com/o/oauth2/auth', 'http://scalvs.app/', 'http://id.cumuluscloud.app/', 'https://id.cumuluscloud.app.evil.test/', 'https://evil.test/?id.cumuluscloud.app', 'not a url', 'file:///etc/passwd']) {
    assert.equal(opensInApp(url), false, url);
  }
});

test('the sign-in host gets no permissions (only scalvs.app does)', () => {
  assert.equal(isAllowed('https://scalvs.app/'), true);
  assert.equal(isAllowed('https://id.cumuluscloud.app/'), false);
});

test('the only local page the window may show is the bundled offline page', () => {
  const { isLocalPage } = require('../desktop/hosts.js');
  const { pathToFileURL } = require('node:url');
  const path = require('node:path');
  const offline = path.resolve('desktop/offline.html');
  assert.ok(isLocalPage(pathToFileURL(offline).href + '?url=https%3A%2F%2Fscalvs.app%2F', offline));
  for (const url of ['file:///etc/passwd', pathToFileURL(path.resolve('desktop/main.js')).href, 'https://scalvs.app/', 'not a url']) {
    assert.equal(isLocalPage(url, offline), false, url);
  }
});

test('permissions go only to scalvs.app frames on scalvs.app pages', () => {
  const { mayGrant } = require('../desktop/hosts.js');
  const page = 'https://scalvs.app/#/command';
  assert.equal(mayGrant('media', page, { requestingUrl: page }), true);
  assert.equal(mayGrant('clipboard-sanitized-write', page, {}), true);
  assert.equal(mayGrant('media', page, { requestingUrl: 'https://evil.test/embed' }), false);
  assert.equal(mayGrant('media', 'https://evil.test/', { requestingUrl: page }), false);
  assert.equal(mayGrant('geolocation', page, { requestingUrl: page }), false);
});
