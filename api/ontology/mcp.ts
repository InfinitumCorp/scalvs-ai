// MCP server surface (JSON-RPC 2.0 over HTTP POST, spec 2025-06-18) for the ontology tools.
//
// Handles initialize, ping, tools/list and tools/call. Notifications get no reply (null).
// Tool failures (policy denial, bad input, failed preconditions) are returned as
// `isError` tool results, as MCP specifies; protocol faults use JSON-RPC error codes.
//
// Server-only, erasable TypeScript.

import { OntologyError } from './registry.ts';
import type { ToolDescriptor } from './actions.ts';

export const MCP_PROTOCOL = '2025-06-18';
const SUPPORTED = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);

export interface McpBackend {
  list(): ToolDescriptor[];
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
type Id = string | number | null;
const rpcError = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
const rpcResult = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });

/** Handle one JSON-RPC message. Returns the reply, or null when none is due (notification). */
export async function handleMcpMessage(msg: unknown, backend: McpBackend): Promise<Record<string, unknown> | null> {
  if (!isPlain(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return rpcError(null, -32600, 'Invalid Request');
  }
  const hasId = 'id' in msg;
  const id = (hasId && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null) as Id;
  if (!hasId) return null; // notifications (e.g. notifications/initialized) are accepted silently
  const params = isPlain(msg.params) ? msg.params : {};

  switch (msg.method) {
    case 'initialize': {
      const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      return rpcResult(id, {
        protocolVersion: SUPPORTED.has(asked) ? asked : MCP_PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'scalvs-ontology', version: '1.0.0' },
        instructions: 'Governed SCALVS.ai ontology: read objects, traverse links, evaluate metrics and run actions. Results are filtered by policy for the calling agent.',
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: backend.list().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
    case 'tools/call': {
      const name = params.name;
      if (typeof name !== 'string' || !name) return rpcError(id, -32602, 'tools/call needs a tool name');
      if (params.arguments !== undefined && !isPlain(params.arguments)) return rpcError(id, -32602, 'arguments must be an object');
      if (!backend.list().some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      try {
        const result = await backend.call(name, (params.arguments as Record<string, unknown> | undefined) ?? {});
        return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: isPlain(result) ? result : { result }, isError: false });
      } catch (e) {
        if (e instanceof OntologyError) {
          return rpcResult(id, { content: [{ type: 'text', text: JSON.stringify({ error: e.message, code: e.code }) }], isError: true });
        }
        throw e;
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}
