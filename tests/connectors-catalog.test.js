// Connector catalog invariants and isReadOnlyTool heuristics (src/connectors.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, CONNECTOR_GROUPS, findConnector, isReadOnlyTool } from '../src/connectors.js';

test('catalog ids are unique and every entry has a known group, kind and description', () => {
  const ids = CATALOG.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of CATALOG) {
    assert.ok(CONNECTOR_GROUPS.includes(c.group), `${c.id} group`);
    assert.ok(['mcp', 'native', 'builtin'].includes(c.kind), `${c.id} kind`);
    assert.ok(c.name && c.desc, `${c.id} name/desc`);
  }
});

test('mcp connectors have an https url; native ones name a provider and service', () => {
  for (const c of CATALOG) {
    if (c.kind === 'mcp') assert.match(c.url, /^https:\/\//, c.id);
    if (c.kind === 'native') assert.ok(c.provider && c.service, c.id);
    if (c.appOnly) assert.ok(c.app, `${c.id} appOnly needs an app`);
  }
});

test('findConnector finds by id and returns undefined otherwise', () => {
  assert.equal(findConnector('gmail').name, 'Gmail');
  assert.equal(findConnector('nope'), undefined);
});

test('isReadOnlyTool: annotations beat the readOnly flag, which beats name verbs', () => {
  assert.equal(isReadOnlyTool({ name: 'delete_all', annotations: { readOnlyHint: true } }), true);
  assert.equal(isReadOnlyTool({ name: 'get_x', annotations: { readOnlyHint: false } }), false);
  assert.equal(isReadOnlyTool({ name: 'get_x', readOnly: false }), false);
  assert.equal(isReadOnlyTool({ name: 'delete_x', readOnly: true }), true);
});

test('isReadOnlyTool: read verbs, prefixed names, and writes', () => {
  for (const n of ['get_issue', 'List_repos', 'notion-search', 'gmail_read', 'fetch']) assert.equal(isReadOnlyTool({ name: n }), true, n);
  for (const n of ['create_issue', 'send_email', 'notion-update-page', 'delete']) assert.equal(isReadOnlyTool({ name: n }), false, n);
});

test('isReadOnlyTool tolerates missing or malformed tools', () => {
  assert.equal(isReadOnlyTool(undefined), false);
  assert.equal(isReadOnlyTool(null), false);
  assert.equal(isReadOnlyTool({}), false);
  assert.equal(isReadOnlyTool({ name: 42 }), false);
});

test('isReadOnlyTool: a read verb must end a word (checkout, listen are not reads; getIssue is)', () => {
  for (const n of ['checkout', 'listen_to_events', 'showcase', 'getaway', 'askew']) assert.equal(isReadOnlyTool({ name: n }), false, n);
  for (const n of ['getIssue', 'GetIssue', 'list-repos', 'notion-fetch', 'check']) assert.equal(isReadOnlyTool({ name: n }), true, n);
});
