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
