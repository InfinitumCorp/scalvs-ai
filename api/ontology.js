// Ontology HTTP API: the governed business domain (objects, links, metrics, actions,
// audit, lineage) and the MCP-style agent tool surface. One workspace per owner, stored
// in Workers KV (see api/ontology/workspace.ts); every mutation is persisted before the
// response is sent, and policy denials are audited too.
//
//   GET    /api/ontology                                catalog + viewer + counts
//   GET    /api/ontology/objects/:type                  search (?where=&text=&orderBy=&desc=&limit=&offset=)
//   POST   /api/ontology/objects/:type                  upsert { ...row }
//   GET    /api/ontology/objects/:type/:id              read (policy-redacted)
//   POST   /api/ontology/objects/:type/:id              patch { ...props, expectedVersion? }
//   DELETE /api/ontology/objects/:type/:id              delete
//   GET    /api/ontology/objects/:type/:id/neighbours   (?via=a,b)
//   GET    /api/ontology/objects/:type/:id/traverse     (?via=&depth=&types=&maxNodes=)
//   GET    /api/ontology/objects/:type/:id/provenance
//   POST   /api/ontology/objects/:type/:id/provenance   { source, transform?, note? }   (admin)
//   GET    /api/ontology/links                          (?name=)
//   POST   /api/ontology/links                          { name, fromType, fromId, toType, toId }
//   DELETE /api/ontology/links                          { name, fromType, fromId, toType, toId }
//   GET    /api/ontology/paths                          (?from=Type:id&to=Type:id&via=&maxDepth=&maxPaths=)
//   GET    /api/ontology/metrics                        metric definitions
//   GET    /api/ontology/metrics/:name                  (?groupBy=&scope=<JSON>)
//   POST   /api/ontology/actions/:action/:objectId      { params, dryRun?, expectedVersion? }
//   GET    /api/ontology/audit                          (?objectType=&objectId=&action=&actor=&outcome=&limit=&offset=)
//   GET    /api/ontology/lineage                        declared nodes and edges
//   GET    /api/ontology/lineage/:ref                   (?direction=upstream|downstream|impact&depth=&kinds=)
//   POST   /api/ontology/lineage/edges                  { from, to, note? }              (admin)
//   DELETE /api/ontology/lineage/edges                  { from, to }                     (admin)
//   POST   /api/ontology/lineage/nodes                  { kind, name, description? }     (admin)
//   GET    /api/ontology/tools                          MCP-style tool descriptors
//   POST   /api/ontology/mcp                            MCP JSON-RPC server (initialize, tools/list, tools/call)
//   POST   /api/ontology/tools/:name                    invoke a tool (agent principal)
//
// Owner: with a Cumulus ID access token (Authorization: Bearer) the person's cid, so their
// workspace follows them across devices; otherwise the browser's HttpOnly session cookie.
// Signed-in people own their workspace (role admin there); agents calling tools act as
// `agent/scalvs-ontology` with no roles, so the seeded policies decide what they can do.

import { kv, randomId, readSession, sessionCookie, sha256 } from './_vault.js';
import { createCidVerifier } from './scalvs-agent.js';
import { OntologyError } from './ontology/registry.ts';
import { loadWorkspace, persistWorkspace } from './ontology/workspace.ts';
import { handleMcpMessage } from './ontology/mcp.ts';

const mcpParseError = (code = -32700, message = 'Parse error') => ({ jsonrpc: '2.0', id: null, error: { code, message } });
import { QueryEngine } from './ontology/query.ts';
import { ActionRunner } from './ontology/actions.ts';
import { AGENT_PRINCIPAL, invokeTool, toolDescriptors } from './ontology/tools.ts';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
});

let verifier = null;
/** Tests swap the Cumulus ID verifier; production uses the real one. */
export function useCidVerifier(fn) { verifier = fn; }
const cidVerifier = (env) => (verifier ??= createCidVerifier({ issuer: env?.CID_ISSUER || (typeof process !== 'undefined' ? process.env?.CID_ISSUER : undefined) || undefined }));

let principalHook = null;
/** Tests swap the caller principal (e.g. to act as a sales rep); null restores the default. */
export function usePrincipal(fn) { principalHook = fn; }

// OntologyError code -> HTTP status. Unknown codes are 400 (invalid_*) or 500.
const STATUS = {
  not_found: 404, forbidden: 403,
  version_conflict: 409, tampered: 409, conflict: 409,
  too_large: 413,
};
const BAD = new Set(['cardinality', 'cycle', 'deprecated', 'in_use', 'precondition_failed', 'invalid_action', 'invalid_definition', 'invalid_key', 'invalid_lineage', 'invalid_link', 'invalid_object', 'invalid_params', 'invalid_policy', 'invalid_principal', 'invalid_query', 'invalid_snapshot']);
function statusFor(code) {
  if (STATUS[code]) return STATUS[code];
  if (BAD.has(code) || (typeof code === 'string' && code.startsWith('invalid_'))) return 400;
  return 500;
}

export async function handle(request, env) {
  try {
    return await route(request, env);
  } catch (e) {
    if (e instanceof OntologyError) {
      return json({ error: e.message, code: e.code, ...(e.details?.length ? { details: e.details } : {}) }, statusFor(e.code));
    }
    throw e;
  }
}

const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function listParam(v) {
  if (v === null || v === undefined || v === '') return undefined;
  const out = v.split(',').map((s) => s.trim()).filter(Boolean);
  return out.length ? out : undefined;
}
function boolParam(v) {
  return v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : undefined;
}
function intParam(v, name) {
  if (v === null || v === undefined || v === '') return undefined;
  if (!/^-?\d+$/.test(v)) throw new OntologyError('invalid_query', `${name} must be an integer`);
  return Number(v);
}
function jsonParam(v, name) {
  if (v === null || v === undefined || v === '') return undefined;
  try { return JSON.parse(v); } catch { throw new OntologyError('invalid_query', `${name} must be JSON`); }
}
function refParam(v, name) {
  if (typeof v !== 'string') throw new OntologyError('invalid_query', `${name} must be Type:id`);
  const i = v.indexOf(':');
  if (i <= 0 || i === v.length - 1) throw new OntologyError('invalid_query', `${name} must be Type:id`);
  return { type: v.slice(0, i), id: v.slice(i + 1) };
}
const requireAdmin = (principal, what) => {
  if (!principal.roles.includes('admin')) throw new OntologyError('forbidden', `${principal.id} may not ${what}`);
};

async function route(request, env) {
  const url = new URL(request.url);
  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'Cross-site request refused' }, 403);
  }
  let sid = readSession(request);
  const setCookie = {};
  if (!sid) { sid = randomId(32); setCookie['set-cookie'] = sessionCookie(sid, request); }
  const auth = request.headers.get('authorization') || '';
  let owner;
  if (/^Bearer\s+\S/i.test(auth)) {
    const cid = await cidVerifier(env)(auth.replace(/^Bearer\s+/i, '').trim()).catch(() => null);
    if (!cid) return json({ error: 'Your Cumulus ID sign-in expired. Sign in again.' }, 401, setCookie);
    owner = await sha256(`onto:cid:${cid}`);
  } else {
    owner = await sha256(`onto:${sid}`);
  }
  const scope = `user:${owner.slice(0, 48)}`;
  const base = { id: `user:${owner.slice(0, 24)}`, roles: ['admin'], kind: 'user' };
  const principal = principalHook ? (principalHook(base) ?? base) : base;

  const kvStore = kv(env);
  const ws = await loadWorkspace(kvStore, scope);
  const engine = new QueryEngine(ws.store, ws.policies);
  const runner = new ActionRunner(ws.store, ws.catalog, ws.policies, ws.audit);
  const out = (body, status = 200) => json(body, status, setCookie);

  const segments = url.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  // segments: ['api', 'ontology', ...rest]
  const rest = segments.slice(2);
  const q = url.searchParams;
  const body = async () => {
    const b = await request.json().catch(() => null);
    if (!isPlain(b)) throw new OntologyError('invalid_params', 'request body must be a JSON object');
    return b;
  };
  // Persist after a mutation, and also when an action failed after auditing a denial.
  const mutate = async (fn) => {
    try {
      const result = await fn();
      const persisted = await persistWorkspace(ws, kvStore);
      return { result, persisted };
    } catch (e) {
      if (e instanceof OntologyError) { try { await persistWorkspace(ws, kvStore); } catch { /* report the original error */ } }
      throw e;
    }
  };

  const [a, b, c, d] = rest;

  // ---- catalog ----
  if (!a) {
    if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
    const verified = await ws.audit.verify();
    const desc = await invokeTool(ws, principal, 'ontology_describe');
    return out({
      viewer: principal,
      revision: ws.store.revision,
      objectCount: ws.store.count(),
      linkCount: ws.store.listLinks().length,
      audit: { entries: ws.audit.length, head: ws.audit.head, verified: verified.ok },
      ...desc,
    });
  }

  // ---- objects ----
  if (a === 'objects') {
    if (!b) return out({ error: 'Method Not Allowed' }, 405);
    if (!c) {
      if (request.method === 'GET') {
        const opts = {
          where: jsonParam(q.get('where'), 'where'),
          text: q.get('text') ?? undefined,
          orderBy: q.get('orderBy') ?? undefined,
          desc: boolParam(q.get('desc')),
          limit: intParam(q.get('limit'), 'limit'),
          offset: intParam(q.get('offset'), 'offset'),
        };
        return out(engine.search(principal, b, opts));
      }
      if (request.method === 'POST') {
        const row = await body();
        const { result, persisted } = await mutate(() => {
          const verdict = ws.policies.decide(principal, 'write', b, row, Object.keys(row));
          if (!verdict.allowed) throw new OntologyError('forbidden', `${principal.id} may not write ${b}`, verdict.reasons);
          return ws.store.upsertObject(b, row);
        });
        return out({ object: engine.get(principal, result.type, result.id), persisted: persisted.saved }, 201);
      }
      return out({ error: 'Method Not Allowed' }, 405);
    }
    if (!d) {
      if (request.method === 'GET') {
        const hit = engine.get(principal, b, c);
        if (!hit) throw new OntologyError('not_found', `${b} ${c} not found`);
        return out({ object: hit });
      }
      if (request.method === 'POST') {
        const patch = await body();
        const expectedVersion = patch.expectedVersion;
        delete patch.expectedVersion;
        const { result, persisted } = await mutate(() => {
          const current = ws.store.getObject(b, c);
          if (!current) throw new OntologyError('not_found', `${b} ${c} not found`);
          const verdict = ws.policies.decide(principal, 'write', b, current.data, Object.keys(patch));
          if (!verdict.allowed) throw new OntologyError('forbidden', `${principal.id} may not write ${b}`, verdict.reasons);
          return ws.store.patchObject(b, c, patch, expectedVersion !== undefined ? { expectedVersion } : {});
        });
        return out({ object: engine.get(principal, result.type, result.id), persisted: persisted.saved });
      }
      if (request.method === 'DELETE') {
        const { result, persisted } = await mutate(() => {
          const current = ws.store.getObject(b, c);
          if (!current) throw new OntologyError('not_found', `${b} ${c} not found`);
          const verdict = ws.policies.decide(principal, 'delete', b, current.data);
          if (!verdict.allowed) throw new OntologyError('forbidden', `${principal.id} may not delete ${b}`, verdict.reasons);
          return ws.store.deleteObject(b, c);
        });
        return out({ ok: true, ...result, persisted: persisted.saved });
      }
      return out({ error: 'Method Not Allowed' }, 405);
    }
    if (d === 'neighbours') {
      if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
      return out({ neighbours: engine.neighbours(principal, b, c, { via: listParam(q.get('via')) }) });
    }
    if (d === 'traverse') {
      if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
      const opts = {};
      for (const [key, val] of [['via', listParam(q.get('via'))], ['types', listParam(q.get('types'))], ['depth', intParam(q.get('depth'), 'depth')], ['maxNodes', intParam(q.get('maxNodes'), 'maxNodes')]]) {
        if (val !== undefined) opts[key] = val;
      }
      return out(engine.traverse(principal, b, c, opts));
    }
    if (d === 'provenance') {
      if (request.method === 'GET') return out({ provenance: ws.lineage.provenanceOf(b, c) });
      if (request.method === 'POST') {
        requireAdmin(principal, 'record provenance');
        const input = await body();
        const { result, persisted } = await mutate(() => ws.lineage.recordProvenance(b, c, { source: input.source, transform: input.transform, note: input.note, by: principal.id }));
        return out({ provenance: result, persisted: persisted.saved }, 201);
      }
      return out({ error: 'Method Not Allowed' }, 405);
    }
    return out({ error: 'Not Found' }, 404);
  }

  // ---- links ----
  if (a === 'links') {
    if (request.method === 'GET') {
      return out({ links: ws.store.listLinks(b ?? undefined) });
    }
    if (request.method === 'POST' || request.method === 'DELETE') {
      const input = await body();
      const { name, fromType, fromId, toType, toId } = input;
      if (request.method === 'POST') {
        const { result, persisted } = await mutate(() => {
          const verdict = ws.policies.decide(principal, 'link', fromType, null);
          if (!verdict.allowed) throw new OntologyError('forbidden', `${principal.id} may not link ${fromType}`);
          try { return ws.store.link(name, fromType, fromId, toType, toId); } catch (e) {
            // A missing endpoint in the request body is a bad request, not a missing route.
            if (e instanceof OntologyError && e.code === 'not_found') throw new OntologyError('invalid_link', e.message);
            throw e;
          }
        });
        return out({ link: result, persisted: persisted.saved }, 201);
      }
      const { result, persisted } = await mutate(() => {
        const verdict = ws.policies.decide(principal, 'unlink', fromType, null);
        if (!verdict.allowed) throw new OntologyError('forbidden', `${principal.id} may not unlink ${fromType}`);
        return ws.store.unlink(name, fromType, fromId, toType, toId);
      });
      return out({ ok: result, persisted: persisted.saved });
    }
    return out({ error: 'Method Not Allowed' }, 405);
  }

  // ---- paths ----
  if (a === 'paths') {
    if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
    const opts = {};
    for (const [key, val] of [['via', listParam(q.get('via'))], ['maxDepth', intParam(q.get('maxDepth'), 'maxDepth')], ['maxPaths', intParam(q.get('maxPaths'), 'maxPaths')]]) {
      if (val !== undefined) opts[key] = val;
    }
    return out(engine.paths(principal, refParam(q.get('from'), 'from'), refParam(q.get('to'), 'to'), opts));
  }

  // ---- metrics ----
  if (a === 'metrics') {
    if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
    if (!b) {
      return out({
        metrics: ws.store.registry.listMetrics().map((m) => ({ name: m.name, description: m.description, computation: m.computation, unit: m.unit, owner: m.owner, tags: m.tags, version: m.version })),
      });
    }
    const opts = {};
    if (q.get('groupBy')) opts.groupBy = q.get('groupBy');
    if (q.get('scope')) opts.scope = jsonParam(q.get('scope'), 'scope');
    return out(engine.aggregate(principal, b, opts));
  }

  // ---- actions ----
  if (a === 'actions') {
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    if (!b || !c) return out({ error: 'Not Found' }, 404);
    const input = await body();
    const opts = { dryRun: input.dryRun === true };
    if (input.expectedVersion !== undefined) opts.expectedVersion = input.expectedVersion;
    const { result, persisted } = await mutate(() => runner.apply(principal, b, c, input.params ?? {}, opts));
    return out({
      dryRun: opts.dryRun,
      allowed: result.plan.allowed,
      plan: result.plan,
      object: result.object ? engine.get(principal, result.object.type, result.object.id) : null,
      audit: result.audit,
      persisted: persisted.saved,
    });
  }

  // ---- audit ----
  if (a === 'audit') {
    if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
    const filter = {};
    for (const k of ['objectType', 'objectId', 'action', 'actor', 'outcome']) { const v = q.get(k); if (v !== null && v !== '') filter[k] = v; }
    const all = ws.audit.entries(filter);
    const limit = Math.min(Math.max(intParam(q.get('limit'), 'limit') ?? 100, 0), 500);
    const offset = Math.max(intParam(q.get('offset'), 'offset') ?? 0, 0);
    return out({
      entries: all.slice(offset, offset + limit),
      total: all.length,
      head: ws.audit.head,
      verified: await ws.audit.verify(),
    });
  }

  // ---- lineage ----
  if (a === 'lineage') {
    if (!b) {
      if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
      return out({ revision: ws.lineage.revision, nodes: ws.lineage.listNodes(), edges: ws.lineage.listEdges() });
    }
    if (b === 'edges') {
      if (request.method === 'GET') return out({ edges: ws.lineage.listEdges() });
      if (request.method === 'POST' || request.method === 'DELETE') {
        requireAdmin(principal, request.method === 'POST' ? 'add lineage edges' : 'remove lineage edges');
        const input = await body();
        if (request.method === 'POST') {
          const { result, persisted } = await mutate(() => ws.lineage.addEdge(input.from, input.to, { note: input.note, by: principal.id }));
          return out({ edge: result, persisted: persisted.saved }, 201);
        }
        const { result, persisted } = await mutate(() => ws.lineage.removeEdge(input.from, input.to));
        return out({ ok: result, persisted: persisted.saved });
      }
      return out({ error: 'Method Not Allowed' }, 405);
    }
    if (b === 'nodes') {
      if (request.method === 'GET') return out({ nodes: ws.lineage.listNodes() });
      if (request.method === 'POST') {
        requireAdmin(principal, 'declare lineage nodes');
        const input = await body();
        const { result, persisted } = await mutate(() => ws.lineage.declareNode(input.kind, input.name, { description: input.description, owner: input.owner, tags: input.tags, by: principal.id }));
        return out({ node: result, persisted: persisted.saved }, 201);
      }
      return out({ error: 'Method Not Allowed' }, 405);
    }
    if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
    const direction = q.get('direction') || 'downstream';
    const opts = {};
    for (const [key, val] of [['depth', intParam(q.get('depth'), 'depth')], ['kinds', listParam(q.get('kinds'))]]) if (val !== undefined) opts[key] = val;
    if (direction === 'impact') return out(ws.lineage.impact(b, opts.depth !== undefined ? { depth: opts.depth } : {}));
    if (direction === 'upstream') return out(ws.lineage.upstream(b, opts));
    if (direction === 'downstream') return out(ws.lineage.downstream(b, opts));
    throw new OntologyError('invalid_query', 'direction must be upstream, downstream or impact');
  }

  // ---- MCP server (JSON-RPC 2.0), always as the agent principal ----
  if (a === 'mcp') {
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    const msg = await request.json().catch(() => undefined);
    if (msg === undefined) return out(mcpParseError(), 400);
    const backend = {
      list: () => toolDescriptors(ws),
      call: async (name, args) => (await mutate(() => invokeTool(ws, AGENT_PRINCIPAL, name, args))).result,
    };
    if (Array.isArray(msg)) {
      if (!msg.length) return out(mcpParseError(-32600, 'Invalid Request'), 400);
      const replies = [];
      for (const m of msg.slice(0, 20)) { const r = await handleMcpMessage(m, backend); if (r) replies.push(r); }
      return replies.length ? out(replies) : new Response(null, { status: 202, headers: setCookie });
    }
    const reply = await handleMcpMessage(msg, backend);
    return reply ? out(reply) : new Response(null, { status: 202, headers: setCookie });
  }

  // ---- agent tools ----
  if (a === 'tools') {
    if (!b) {
      if (request.method !== 'GET') return out({ error: 'Method Not Allowed' }, 405);
      return out({ tools: toolDescriptors(ws) });
    }
    if (request.method !== 'POST') return out({ error: 'Method Not Allowed' }, 405);
    const input = await body();
    // Tool calls run as the agent principal. An admin may pass `principal` to run a tool as
    // another caller (evaluations, debugging); everyone else's principal field is ignored.
    let who = AGENT_PRINCIPAL;
    if (input.principal !== undefined && principal.roles.includes('admin')) {
      const p = input.principal;
      if (!isPlain(p) || typeof p.id !== 'string' || !Array.isArray(p.roles) || !p.roles.every((r) => typeof r === 'string')) {
        throw new OntologyError('invalid_principal', 'principal must be { id, roles, kind?, attributes? }');
      }
      who = { id: p.id, roles: p.roles, ...(p.kind ? { kind: p.kind } : {}), ...(isPlain(p.attributes) ? { attributes: p.attributes } : {}) };
    }
    const { result, persisted } = await mutate(() => invokeTool(ws, who, b, input.args ?? {}));
    return out({ tool: b, principal: who, result, persisted: persisted.saved });
  }

  return out({ error: 'Not Found' }, 404);
}
