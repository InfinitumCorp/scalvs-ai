// api/_mcp.js: reading a connector's answer from a text/event-stream reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpSession } from '../api/_mcp.js';

const sse = (...chunks) => new Response(new ReadableStream({
  start(c) { for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch)); c.close(); },
}), { headers: { 'content-type': 'text/event-stream' } });
const result = { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 't' } };

async function initWith(chunks) {
  const fetchImpl = async (_url, init) => {
    const msg = JSON.parse(init.body);
    if (msg.id === undefined) return new Response(null, { status: 202 });
    return sse(...chunks(msg.id));
  };
  return mcpSession('https://mcp.example/mcp', {}, { fetchImpl }).initialize();
}

test('an answer whose stream ends without the closing blank line is still read', async () => {
  const got = await initWith((id) => [`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}`]);
  assert.equal(got.serverInfo.name, 't');
});

test('a CRLF blank line split across two chunks ends the event', async () => {
  const got = await initWith((id) => [`data: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\r`, '\n\r', '\n']);
  assert.equal(got.serverInfo.name, 't');
});

test('a plain JSON answer that never ends is cut off with a clear error', async () => {
  let pulled = 0;
  const fetchImpl = async () => new Response(new ReadableStream({
    pull(c) { pulled++; if (pulled > 5000) { c.close(); return; } c.enqueue(new Uint8Array(64 * 1024).fill(32)); },
  }), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(mcpSession('https://mcp.example/mcp', {}, { fetchImpl }).initialize(), /oversized/);
  assert.ok(pulled < 100, `pulled ${pulled} chunks`);
});

const jsonReply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const jsonSession = (answer) => mcpSession('https://mcp.example/mcp', {}, {
  fetchImpl: async (_url, init) => {
    const msg = JSON.parse(init.body);
    return msg.id === undefined ? new Response(null, { status: 202 }) : jsonReply(answer(msg.id));
  },
});

test('a plain JSON answer must be the reply to this request; a batch array is searched for it', async () => {
  await assert.rejects(jsonSession((id) => ({ jsonrpc: '2.0', id: id + 99, result })).initialize(), /different request/);
  const got = await jsonSession((id) => [{ jsonrpc: '2.0', method: 'notifications/progress' }, { jsonrpc: '2.0', id, result }]).initialize();
  assert.equal(got.serverInfo.name, 't');
  // A parse error has no id but is still reported as the connector's error.
  await assert.rejects(jsonSession(() => ({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })).initialize(), /Parse error/);
});

test('toolText skips malformed content blocks instead of losing the whole result', async () => {
  const { toolText } = await import('../api/_mcp.js');
  assert.equal(toolText({ content: [null, 'x', { type: 'text', text: { a: 1 } }, { type: 'text', text: 'kept' }] }), 'kept');
  assert.equal(toolText({ content: 'not a list', structuredContent: { n: 1 } }), '{"n":1}');
});
