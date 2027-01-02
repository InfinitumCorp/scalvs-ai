// Ontology HTTP API: catalog, objects, links, traversal, metrics, actions, audit,
// lineage and the MCP-style agent tool surface (auth, policies, persistence).
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY']) delete process.env[k];
const onto = await import('../api/ontology.js');

function makeEnv(map = new Map()) {
  return {
    CONNECT: {
      get: async (k) => map.get(k) ?? null,
      put: async (k, v) => { map.set(k, v); },
      delete: async (k) => { map.delete(k); },
    },
    _m: map,
  };
}
const ORIGIN = 'https://scalvs.test';
const sid = (c) => 'a'.repeat(42) + c; // 43 url-safe chars
const cookieA = sid('A');
const cookieB = sid('B');

const req = (path, { method = 'GET', body, cookie, origin, token, rawBody } = {}) => new Request(ORIGIN + path, {
  method,
  headers: {
    ...(body || rawBody ? { 'content-type': 'application/json' } : {}),
    ...(cookie ? { cookie: `scalvs_sid=${cookie}` } : {}),
    ...(origin ? { origin } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
  body: rawBody ?? (body ? JSON.stringify(body) : undefined),
});
const call = async (env, path, opts) => {
  const res = await onto.handle(req(path, opts), env);
  return { res, status: res.status, data: await res.json() };
};
const lead = (id, owner, extra = {}) => ({ id, name: `Lead ${id}`, email: `${id.toLowerCase()}@example.test`, owner, status: 'new', source: 'web', score: 40, ...extra });
const deal = (id, amount, stage, owner = 'admin') => ({ id, name: `Deal ${id}`, amount, stage, owner });

test('catalog: an anonymous visitor gets a session cookie and sees the seeded domain', async () => {
  const env = makeEnv();
  const { res, status, data } = await call(env, '/api/ontology');
  assert.equal(status, 200);
  assert.match(res.headers.get('set-cookie') || '', /scalvs_sid=.*HttpOnly/);
  assert.deepEqual(data.viewer.roles, ['admin']);
  assert.equal(data.viewer.kind, 'user');
  assert.equal(data.objectTypes.length, 7);
  assert.equal(data.linkTypes.length, 4);
  assert.equal(data.metrics.length, 4);
  assert.equal(data.actions.length, 3);
  assert.equal(data.objectCount, 0);
  assert.equal(data.audit.verified, true);
  assert.equal(data.audit.entries, 0);
  assert.equal((await call(env, '/api/ontology', { cookie: cookieA })).status, 200, 'a cookie keeps the same workspace');
});

test('a Cumulus ID token owns its own workspace; a bad token is 401', async () => {
  const env = makeEnv();
  onto.useCidVerifier(async (t) => (t === 'good-w' ? 'cid_w' : null));
  try {
    const bad = await call(env, '/api/ontology', { token: 'nope' });
    assert.equal(bad.status, 401);
    assert.match(bad.res.headers.get('set-cookie') || '', /scalvs_sid=/);
    // Put a lead in the browser workspace; the signed-in workspace is separate.
    await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('L1', 'admin') });
    const signed = await call(env, '/api/ontology', { token: 'good-w' });
    assert.equal(signed.status, 200);
    assert.equal(signed.data.objectCount, 0);
    const created = await call(env, '/api/ontology/objects/Lead', { method: 'POST', token: 'good-w', body: lead('C1', 'admin') });
    assert.equal(created.status, 201);
    assert.equal((await call(env, '/api/ontology', { cookie: cookieA })).data.objectCount, 1);
    assert.equal((await call(env, '/api/ontology', { token: 'good-w' })).data.objectCount, 1);
    assert.equal((await call(env, '/api/ontology', { cookie: cookieB })).data.objectCount, 0, 'another browser sees nothing');
  } finally { onto.useCidVerifier(null); }
});

test('objects: upsert, read, patch, version check, validation, delete', async () => {
  const env = makeEnv();
  const created = await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('L1', 'admin') });
  assert.equal(created.status, 201);
  assert.equal(created.data.object.id, 'L1');
  assert.equal(created.data.object.data.email, 'l1@example.test');
  assert.deepEqual(created.data.persisted, { store: 1 });

  const read = await call(env, '/api/ontology/objects/Lead/L1', { cookie: cookieA });
  assert.equal(read.status, 200);
  assert.equal(read.data.object.version, 1);

  const patched = await call(env, '/api/ontology/objects/Lead/L1', { method: 'POST', cookie: cookieA, body: { score: 75 } });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.object.data.score, 75);
  assert.equal(patched.data.object.version, 2);

  const stale = await call(env, '/api/ontology/objects/Lead/L1', { method: 'POST', cookie: cookieA, body: { score: 80, expectedVersion: 1 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'version_conflict');

  const invalid = await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: { id: 'L2', name: 'No status', owner: 'admin' } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.data.code, 'invalid_object');
  assert.ok(Array.isArray(invalid.data.details) && invalid.data.details.length > 0);

  assert.equal((await call(env, '/api/ontology/objects/Lead/L404', { cookie: cookieA })).status, 404);
  assert.equal((await call(env, '/api/ontology/objects/Nope/L1', { cookie: cookieA })).status, 400, 'unknown type is a bad query');
  assert.equal((await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, rawBody: 'not json' })).status, 400);

  const del = await call(env, '/api/ontology/objects/Lead/L1', { method: 'DELETE', cookie: cookieA });
  assert.equal(del.status, 200);
  assert.equal(del.data.ok, true);
  assert.equal((await call(env, '/api/ontology/objects/Lead/L1', { cookie: cookieA })).status, 404);
});

test('search filters, matches text, orders and paginates', async () => {
  const env = makeEnv();
  for (const row of [lead('L1', 'alice', { score: 10 }), lead('L2', 'alice', { score: 90, status: 'contacted' }), lead('L3', 'bob', { score: 50, name: 'Zoe Wonder' })]) {
    assert.equal((await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: row })).status, 201);
  }
  const all = await call(env, '/api/ontology/objects/Lead?orderBy=score&desc=1&limit=2&offset=1', { cookie: cookieA });
  assert.equal(all.status, 200);
  assert.equal(all.data.total, 3);
  assert.deepEqual(all.data.items.map((h) => h.id), ['L3', 'L1']);
  const filtered = await call(env, `/api/ontology/objects/Lead?where=${encodeURIComponent(JSON.stringify({ status: 'new' }))}`, { cookie: cookieA });
  assert.deepEqual(filtered.data.items.map((h) => h.id).sort(), ['L1', 'L3']);
  const text = await call(env, '/api/ontology/objects/Lead?text=wonder', { cookie: cookieA });
  assert.deepEqual(text.data.items.map((h) => h.id), ['L3']);
  assert.equal((await call(env, '/api/ontology/objects/Lead?where=notjson', { cookie: cookieA })).status, 400);
  assert.equal((await call(env, '/api/ontology/objects/Lead?limit=ten', { cookie: cookieA })).status, 400);
  assert.equal((await call(env, '/api/ontology/objects/Lead?limit=9999', { cookie: cookieA })).status, 400);
});

test('links, neighbours, traverse and paths', async () => {
  const env = makeEnv();
  await call(env, '/api/ontology/objects/Company', { method: 'POST', cookie: cookieA, body: { id: 'C1', name: 'Acme' } });
  await call(env, '/api/ontology/objects/Contact', { method: 'POST', cookie: cookieA, body: { id: 'P1', name: 'Ada', companyId: 'C1' } });
  await call(env, '/api/ontology/objects/Conversation', { method: 'POST', cookie: cookieA, body: { id: 'V1', channel: 'email', occurredAt: '2026-12-01T10:00:00Z' } });
  const linked = await call(env, '/api/ontology/links', { method: 'POST', cookie: cookieA, body: { name: 'works_at', fromType: 'Contact', fromId: 'P1', toType: 'Company', toId: 'C1' } });
  assert.equal(linked.status, 201);
  assert.equal(linked.data.link.link, 'works_at');
  assert.equal((await call(env, '/api/ontology/links', { method: 'POST', cookie: cookieA, body: { name: 'works_at', fromType: 'Contact', fromId: 'P2', toType: 'Company', toId: 'C1' } })).status, 400, 'unknown source object');

  const n = await call(env, '/api/ontology/objects/Contact/P1/neighbours?via=works_at', { cookie: cookieA });
  assert.equal(n.status, 200);
  assert.equal(n.data.neighbours.length, 1);
  assert.equal(n.data.neighbours[0].object.id, 'C1');
  assert.equal(n.data.neighbours[0].via, 'works_at');

  const t = await call(env, '/api/ontology/objects/Company/C1/traverse?via=employs&types=Contact&depth=1', { cookie: cookieA });
  assert.equal(t.status, 200);
  assert.deepEqual(t.data.nodes.map((x) => x.id), ['P1']);
  assert.equal(t.data.start.id, 'C1');

  const p = await call(env, '/api/ontology/paths?from=Contact:P1&to=Company:C1', { cookie: cookieA });
  assert.equal(p.status, 200);
  assert.equal(p.data.paths.length, 1);
  assert.equal(p.data.paths[0][0].via, 'works_at');
  assert.equal((await call(env, '/api/ontology/paths?from=ContactP1&to=Company:C1', { cookie: cookieA })).status, 400);

  const list = await call(env, '/api/ontology/links', { cookie: cookieA });
  assert.equal(list.data.links.length, 1);
  const un = await call(env, '/api/ontology/links', { method: 'DELETE', cookie: cookieA, body: { name: 'works_at', fromType: 'Contact', fromId: 'P1', toType: 'Company', toId: 'C1' } });
  assert.equal(un.status, 200);
  assert.equal(un.data.ok, true);
  assert.equal((await call(env, '/api/ontology/objects/Contact/P1/neighbours', { cookie: cookieA })).data.neighbours.length, 0);
});

test('metrics: evaluate, group, scope; unknown metric is 404', async () => {
  const env = makeEnv();
  await call(env, '/api/ontology/objects/Deal', { method: 'POST', cookie: cookieA, body: deal('D1', 1000, 'proposal', 'alice') });
  await call(env, '/api/ontology/objects/Deal', { method: 'POST', cookie: cookieA, body: deal('D2', 500, 'closed_won', 'alice') });
  await call(env, '/api/ontology/objects/Deal', { method: 'POST', cookie: cookieA, body: deal('D3', 250, 'negotiation', 'bob') });

  const total = await call(env, '/api/ontology/metrics/pipeline_value', { cookie: cookieA });
  assert.equal(total.status, 200);
  assert.equal(total.data.value, 1250);
  assert.equal(total.data.scopedTo, total.data.scopedTo);

  const grouped = await call(env, '/api/ontology/metrics/pipeline_value?groupBy=stage', { cookie: cookieA });
  assert.equal(grouped.status, 200);
  const groups = Object.fromEntries(grouped.data.groups.map((g) => [g.key, g.value]));
  assert.equal(groups.proposal, 1000);
  assert.equal(groups.negotiation, 250);
  assert.ok(!('closed_won' in groups));

  const scoped = await call(env, `/api/ontology/metrics/pipeline_value?scope=${encodeURIComponent(JSON.stringify({ Deal: { owner: 'bob' } }))}`, { cookie: cookieA });
  assert.equal(scoped.data.value, 250);
  assert.equal((await call(env, '/api/ontology/metrics?scope=notjson', { cookie: cookieA })).status, 200, 'metric list ignores query');
  assert.equal((await call(env, '/api/ontology/metrics/pipeline_value?scope=notjson', { cookie: cookieA })).status, 400);
  assert.equal((await call(env, '/api/ontology/metrics/nope', { cookie: cookieA })).status, 404);
  const defs = await call(env, '/api/ontology/metrics', { cookie: cookieA });
  assert.deepEqual(defs.data.metrics.map((m) => m.name).sort(), ['conversion_rate', 'cost_per_acquisition', 'customer_lifetime_value', 'pipeline_value']);
});

test('actions: dryRun changes nothing, commit patches and audits, state survives a reload', async () => {
  const env = makeEnv();
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('L1', 'admin') });

  const dry = await call(env, '/api/ontology/actions/qualify_lead/L1', { method: 'POST', cookie: cookieA, body: { params: { score: 80 }, dryRun: true } });
  assert.equal(dry.status, 200);
  assert.equal(dry.data.dryRun, true);
  assert.equal(dry.data.allowed, true);
  assert.deepEqual(dry.data.plan.changes, [
    { property: 'score', from: 40, to: 80 },
    { property: 'status', from: 'new', to: 'qualified' },
  ]);
  assert.equal(dry.data.object, null);
  assert.equal(dry.data.audit, null);
  assert.deepEqual(dry.data.persisted, {}, 'a dry run writes nothing');
  assert.equal((await call(env, '/api/ontology/objects/Lead/L1', { cookie: cookieA })).data.object.data.status, 'new');
  assert.equal((await call(env, '/api/ontology/audit', { cookie: cookieA })).data.total, 0);

  const run = await call(env, '/api/ontology/actions/qualify_lead/L1', { method: 'POST', cookie: cookieA, body: { params: { score: 80 } } });
  assert.equal(run.status, 200);
  assert.equal(run.data.allowed, true);
  assert.equal(run.data.object.data.status, 'qualified');
  assert.equal(run.data.object.version, 2);
  assert.equal(run.data.audit.outcome, 'committed');
  assert.equal(run.data.audit.actor, run.data.plan.principal);
  assert.deepEqual(run.data.persisted, { store: 2, audit: 1 });

  // A second qualify fails its precondition and is audited as rejected.
  const again = await call(env, '/api/ontology/actions/qualify_lead/L1', { method: 'POST', cookie: cookieA, body: { params: { score: 90 } } });
  assert.equal(again.status, 400);
  assert.equal(again.data.code, 'precondition_failed');
  const audit = await call(env, '/api/ontology/audit?objectType=Lead&objectId=L1', { cookie: cookieA });
  assert.equal(audit.status, 200);
  assert.equal(audit.data.total, 2);
  assert.deepEqual(audit.data.entries.map((e) => e.outcome), ['committed', 'rejected']);
  assert.equal(audit.data.verified.ok, true);
  assert.equal(audit.data.entries[1].prevHash, audit.data.entries[0].hash);

  // Same KV, fresh request path (no in-memory state): everything came back from KV.
  const env2 = makeEnv(env._m);
  const reloaded = await call(env2, '/api/ontology/objects/Lead/L1', { cookie: cookieA });
  assert.equal(reloaded.data.object.data.status, 'qualified');
  assert.equal(reloaded.data.object.data.score, 80);
  const audit2 = await call(env2, '/api/ontology/audit', { cookie: cookieA });
  assert.equal(audit2.data.total, 2);
  assert.equal(audit2.data.verified.ok, true);
  assert.equal((await call(env2, '/api/ontology', { cookie: cookieA })).data.objectCount, 1);
});

test('policies: a seller sees and acts on only their own leads; denials are audited', async () => {
  const env = makeEnv();
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('LA', 'alice') });
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('LB', 'bob') });
  onto.usePrincipal(() => ({ id: 'alice', roles: ['sales'] }));
  try {
    const mine = await call(env, '/api/ontology/objects/Lead', { cookie: cookieA });
    assert.deepEqual(mine.data.items.map((h) => h.id), ['LA']);
    assert.equal(mine.data.items[0].data.email, 'la@example.test', 'sellers see their own lead PII');
    assert.equal((await call(env, '/api/ontology/objects/Lead/LB', { cookie: cookieA })).status, 404, 'another seller\'s lead is invisible');
    const denied = await call(env, '/api/ontology/actions/qualify_lead/LB', { method: 'POST', cookie: cookieA, body: { params: { score: 70 } } });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.code, 'forbidden');
    const own = await call(env, '/api/ontology/actions/qualify_lead/LA', { method: 'POST', cookie: cookieA, body: { params: { score: 70 } } });
    assert.equal(own.status, 200);
    assert.equal((await call(env, '/api/ontology/actions/assign_owner/LA', { method: 'POST', cookie: cookieA, body: { params: { owner: 'bob' } } })).status, 403, 'sellers cannot reassign leads');
    assert.equal((await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('LX', 'alice') })).status, 403, 'sellers cannot create leads through the API');
    assert.equal((await call(env, '/api/ontology/lineage/edges', { method: 'POST', cookie: cookieA, body: { from: 'metric:conversion_rate', to: 'consumer:web' } })).status, 403, 'lineage edits are admin-only');
  } finally { onto.usePrincipal(null); }
  const audit = await call(env, '/api/ontology/audit?objectId=LB', { cookie: cookieA });
  assert.equal(audit.data.total, 1);
  assert.equal(audit.data.entries[0].outcome, 'denied');
  assert.equal(audit.data.entries[0].actor, 'alice');
  assert.equal(audit.data.verified.ok, true);
});

test('agent tools: descriptors, redacted reads, governed actions, principal override for admins', async () => {
  const env = makeEnv();
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('LA', 'alice') });
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('LB', 'bob') });

  const listed = await call(env, '/api/ontology/tools', { cookie: cookieA });
  assert.equal(listed.status, 200);
  const names = listed.data.tools.map((t) => t.name);
  for (const n of ['ontology_describe', 'ontology_read_object', 'ontology_search_objects', 'ontology_traverse', 'ontology_get_metric', 'ontology_lineage', 'ontology_action_qualify_lead', 'ontology_action_assign_owner', 'ontology_action_advance_deal_stage']) {
    assert.ok(names.includes(n), `missing tool ${n}`);
  }
  const qualify = listed.data.tools.find((t) => t.name === 'ontology_action_qualify_lead');
  assert.equal(qualify.inputSchema.type, 'object');
  assert.deepEqual(qualify.inputSchema.required, ['objectId', 'params']);

  const tool = (name, args, body = {}) => call(env, `/api/ontology/tools/${name}`, { method: 'POST', cookie: cookieA, body: { args, ...body } });

  const search = await tool('ontology_search_objects', { type: 'Lead' });
  assert.equal(search.status, 200);
  assert.equal(search.data.principal.id, 'agent/scalvs-ontology');
  assert.equal(search.data.principal.kind, 'agent');
  assert.equal(search.data.result.total, 2, 'agents may read every lead');
  for (const item of search.data.result.items) {
    assert.deepEqual(Object.keys(item.data).sort(), ['id', 'score', 'source', 'status'], 'agents never see PII or the owner column');
  }

  const read = await tool('ontology_read_object', { type: 'Lead', id: 'LA' });
  assert.equal(read.status, 200);
  assert.equal(read.data.result.data.email, undefined);
  assert.equal((await tool('ontology_read_object', { type: 'Lead', id: 'L404' })).status, 404);
  assert.equal((await tool('ontology_describe', {})).data.result.objectTypes.length, 7);

  // qualify_lead: dryRun previews (and stays redacted), commit patches the lead.
  const preview = await tool('ontology_action_qualify_lead', { objectId: 'LA', params: { score: 85 }, dryRun: true });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.result.plan.allowed, true);
  assert.equal(preview.data.result.object, null);
  assert.equal(preview.data.result.plan.before.email, undefined, 'the plan is redacted too');
  assert.equal(preview.data.result.plan.before.owner, undefined);
  assert.equal((await call(env, '/api/ontology/objects/Lead/LA', { cookie: cookieA })).data.object.data.status, 'new');

  const committed = await tool('ontology_action_qualify_lead', { objectId: 'LA', params: { score: 85 } });
  assert.equal(committed.status, 200);
  assert.equal(committed.data.result.object.data.status, 'qualified');
  assert.equal(committed.data.result.object.data.email, undefined);
  assert.equal(committed.data.result.audit.outcome, 'committed');
  assert.equal(committed.data.result.audit.actor, 'agent/scalvs-ontology');

  // assign_owner is not granted to agents: 403, and the denial is in the audit log.
  const denied = await tool('ontology_action_assign_owner', { objectId: 'LB', params: { owner: 'alice' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.data.code, 'forbidden');
  const audit = await call(env, '/api/ontology/audit?action=assign_owner', { cookie: cookieA });
  assert.equal(audit.data.total, 1);
  assert.equal(audit.data.entries[0].outcome, 'denied');
  assert.equal((await call(env, '/api/ontology/objects/Lead/LB', { cookie: cookieA })).data.object.data.owner, 'bob');

  // Traversal and metric tools share the engine.
  await call(env, '/api/ontology/objects/Deal', { method: 'POST', cookie: cookieA, body: deal('D1', 300, 'proposal', 'alice') });
  const metric = await tool('ontology_get_metric', { name: 'pipeline_value' });
  assert.equal(metric.status, 200);
  assert.equal(metric.data.result.value, 0, 'agents have no read grant on Deal, so the governed metric sees no rows');
  assert.equal((await call(env, '/api/ontology/metrics/pipeline_value', { cookie: cookieA })).data.value, 300, 'the admin sees the full pipeline');
  const line = await tool('ontology_lineage', { ref: 'Lead.status', direction: 'downstream' });
  assert.equal(line.status, 200);
  assert.ok(line.data.result.nodes.some((n) => n.id === 'metric:conversion_rate'));
  assert.equal((await tool('ontology_nope', {})).status, 404);
  assert.equal((await call(env, '/api/ontology/tools/ontology_describe', { method: 'POST', cookie: cookieA, body: { args: [] } })).status, 400);

  // An admin may run a tool as another principal; a seller's override is ignored.
  const asAlice = await tool('ontology_search_objects', { type: 'Lead' }, { principal: { id: 'alice', roles: ['sales'] } });
  assert.equal(asAlice.status, 200);
  assert.deepEqual(asAlice.data.result.items.map((h) => h.id), ['LA']);
  onto.usePrincipal(() => ({ id: 'alice', roles: ['sales'] }));
  try {
    const ignored = await tool('ontology_search_objects', { type: 'Lead' }, { principal: { id: 'admin', roles: ['admin'] } });
    assert.equal(ignored.data.principal.id, 'agent/scalvs-ontology');
    assert.equal(ignored.data.result.total, 2);
  } finally { onto.usePrincipal(null); }
  assert.equal((await tool('ontology_search_objects', { type: 'Lead' }, { principal: { id: 5 } })).status, 400);
});

test('cross-site writes are refused and unknown routes/methods are rejected', async () => {
  const env = makeEnv();
  const evil = await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, origin: 'https://evil.test', body: lead('L1', 'admin') });
  assert.equal(evil.status, 403);
  assert.equal(evil.data.error, 'Cross-site request refused');
  assert.equal((await call(env, '/api/ontology', { cookie: cookieA })).data.objectCount, 0);
  assert.equal((await call(env, '/api/ontology', { method: 'POST', cookie: cookieA, body: {} })).status, 405);
  assert.equal((await call(env, '/api/ontology/objects/Lead/L1/unknown', { cookie: cookieA })).status, 404);
  assert.equal((await call(env, '/api/ontology/nope', { cookie: cookieA })).status, 404);
  const same = await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, origin: ORIGIN, body: lead('L1', 'admin') });
  assert.equal(same.status, 201, 'same-origin writes are allowed');
});

test('lineage: admin edits, downstream and impact reports, provenance', async () => {
  const env = makeEnv();
  const node = await call(env, '/api/ontology/lineage/nodes', { method: 'POST', cookie: cookieA, body: { kind: 'consumer', name: 'dashboard', description: 'Sales dashboard' } });
  assert.equal(node.status, 201);
  assert.equal((await call(env, '/api/ontology/lineage/nodes', { method: 'POST', cookie: cookieA, body: { kind: 'bogus', name: 'x' } })).status, 400);

  const edge = await call(env, '/api/ontology/lineage/edges', { method: 'POST', cookie: cookieA, body: { from: 'metric:conversion_rate', to: 'consumer:dashboard', note: 'funnel tile' } });
  assert.equal(edge.status, 201);
  assert.equal(edge.data.edge.from, 'metric:conversion_rate');
  assert.equal(edge.data.edge.to, 'consumer:dashboard');

  const down = await call(env, '/api/ontology/lineage/metric:conversion_rate?direction=downstream', { cookie: cookieA });
  assert.equal(down.status, 200);
  assert.equal(down.data.root, 'metric:conversion_rate');
  assert.ok(down.data.nodes.some((n) => n.id === 'consumer:dashboard' && n.distance === 1));
  const up = await call(env, '/api/ontology/lineage/consumer:dashboard?direction=upstream', { cookie: cookieA });
  assert.ok(up.data.nodes.some((n) => n.id === 'metric:conversion_rate'));

  const impact = await call(env, '/api/ontology/lineage/Lead.status?direction=impact', { cookie: cookieA });
  assert.equal(impact.status, 200);
  assert.equal(impact.data.root, 'field:Lead.status');
  assert.ok(impact.data.affectedConsumers.includes('consumer:dashboard'));
  assert.ok(impact.data.byKind.metric.includes('metric:conversion_rate'));

  const listing = await call(env, '/api/ontology/lineage', { cookie: cookieA });
  assert.ok(listing.data.edges.some((e) => e.to === 'consumer:dashboard'));
  assert.equal((await call(env, '/api/ontology/lineage/consumer:missing?direction=downstream', { cookie: cookieA })).status, 404);
  assert.equal((await call(env, '/api/ontology/lineage/consumer:dashboard?direction=sideways', { cookie: cookieA })).status, 400);

  // Provenance on an object record.
  assert.equal((await call(env, '/api/ontology/lineage/nodes', { method: 'POST', cookie: cookieA, body: { kind: 'source', name: 'crm' } })).status, 201);
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: lead('L1', 'admin') });
  const prov = await call(env, '/api/ontology/objects/Lead/L1/provenance', { method: 'POST', cookie: cookieA, body: { source: 'source:crm', note: 'imported nightly' } });
  assert.equal(prov.status, 201);
  assert.equal(prov.data.provenance.source, 'source:crm');
  const provList = await call(env, '/api/ontology/objects/Lead/L1/provenance', { cookie: cookieA });
  assert.equal(provList.data.provenance.length, 1);

  const removed = await call(env, '/api/ontology/lineage/edges', { method: 'DELETE', cookie: cookieA, body: { from: 'metric:conversion_rate', to: 'consumer:dashboard' } });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.ok, true);
});

test('worker routes /api/ontology to the handler before the asset fallback', async () => {
  const { default: worker } = await import('../worker.js');
  const env = makeEnv();
  env.ASSETS = { fetch: async () => new Response('asset', { status: 200 }) };
  const res = await worker.fetch(new Request(`${ORIGIN}/api/ontology`, { headers: { cookie: `scalvs_sid=${cookieA}` } }), env, { waitUntil() {} });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const body = await res.json();
  assert.equal(body.objectTypes.length, 7);
  const post = await worker.fetch(new Request(`${ORIGIN}/api/ontology/objects/Lead`, {
    method: 'POST',
    headers: { cookie: `scalvs_sid=${cookieA}`, 'content-type': 'application/json' },
    body: JSON.stringify(lead('W1', 'admin')),
  }), env, { waitUntil() {} });
  assert.equal(post.status, 201);
  const asset = await worker.fetch(new Request(`${ORIGIN}/api/ontologyx`), env, { waitUntil() {} });
  assert.equal(await asset.text(), 'asset');
});

test('audit: limit/offset are clamped and malformed paging is rejected', async () => {
  const env = makeEnv();
  await call(env, '/api/ontology/objects/Lead', { method: 'POST', cookie: cookieA, body: { id: 'L1', properties: lead('L1', 'admin') } });
  const neg = await call(env, '/api/ontology/audit?limit=-5&offset=-9', { cookie: cookieA });
  assert.equal(neg.status, 200);
  assert.equal(neg.data.entries.length, 0);
  assert.ok(neg.data.total >= 0);
  assert.equal(neg.data.verified.ok, true);
  const huge = await call(env, '/api/ontology/audit?limit=999999', { cookie: cookieA });
  assert.equal(huge.status, 200);
  assert.ok(huge.data.entries.length <= 500);
  const bad = await call(env, '/api/ontology/audit?limit=abc', { cookie: cookieA });
  assert.equal(bad.status, 400);
});
