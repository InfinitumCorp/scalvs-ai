import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReadOnlyTool } from '../src/connectors.js';

const ro = (name) => isReadOnlyTool({ name });

test('tool names that read are read-only by default', () => {
  for (const name of ['get_issue', 'list_projects', 'search', 'searchrepositories', 'notion-search', 'gmail_read', 'getUser', 'listIssues',
    'resolve-library-id', 'lookup', 'query_database', 'linear_list_issues', 'fetch-page', 'view', 'get_issue_comment',
    'search_and_list_files', 'get_label']) assert.equal(ro(name), true, name);
});

test('tool names that write are off by default, even when a read word follows the action', () => {
  for (const name of ['delete_list', 'create_list', 'update_list', 'remove-view', 'update_view', 'create_query', 'add_check',
    'checkout_session_create', 'listen_and_post', 'getaway_book', 'showcase_publish', 'send_email', 'create_note', 'deleteList',
    'notion-create-pages', 'checkout', '', '___', 'get_or_create_user', 'find_or_create_customer', 'search_and_replace',
    'fetch_and_apply', 'read_and_send_email', 'getOrCreateUser', 'list_then_delete']) assert.equal(ro(name), false, name);
});

test('explicit hints still win over the name', () => {
  assert.equal(isReadOnlyTool({ name: 'delete_list', annotations: { readOnlyHint: true } }), true);
  assert.equal(isReadOnlyTool({ name: 'get_issue', annotations: { readOnlyHint: false } }), false);
  assert.equal(isReadOnlyTool({ name: 'create_list', readOnly: true }), true);
});
