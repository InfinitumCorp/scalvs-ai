import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReadOnlyTool } from '../src/connectors.js';

const ro = (name) => isReadOnlyTool({ name });

test('tool names that read are read-only by default', () => {
  for (const name of ['get_issue', 'list_projects', 'search', 'searchrepositories', 'notion-search', 'gmail_read', 'getUser', 'listIssues',
    'resolve-library-id', 'lookup', 'query_database', 'linear_list_issues', 'fetch-page', 'view']) assert.equal(ro(name), true, name);
});

test('tool names that write are off by default, even when a read word follows the action', () => {
  for (const name of ['delete_list', 'create_list', 'update_list', 'remove-view', 'update_view', 'create_query', 'add_check',
    'checkout_session_create', 'listen_and_post', 'getaway_book', 'showcase_publish', 'send_email', 'create_note', 'deleteList',
    'notion-create-pages', 'checkout', '', '___']) assert.equal(ro(name), false, name);
});

test('explicit hints still win over the name', () => {
  assert.equal(isReadOnlyTool({ name: 'delete_list', annotations: { readOnlyHint: true } }), true);
  assert.equal(isReadOnlyTool({ name: 'get_issue', annotations: { readOnlyHint: false } }), false);
  assert.equal(isReadOnlyTool({ name: 'create_list', readOnly: true }), true);
});
