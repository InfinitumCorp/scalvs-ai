// Ontology lineage/provenance graph: managed lineage from definitions, declared sources ->
// transforms -> objects/fields -> consumers, column-level edges, impact analysis, persistence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OntologyError } from '../api/ontology/registry.ts';
import { seedRegistry } from '../api/ontology/seed.ts';
import { LineageGraph, loadLineage, saveLineage, parseNodeId, nodeId, MAX_PROVENANCE_PER_RECORD, NODE_KINDS } from '../api/ontology/lineage.ts';

const fixedClock = () => { let t = Date.UTC(2026, 11, 20, 12, 0, 0); return () => new Date((t += 1000)); };
const code = (c) => (e) => e instanceof OntologyError && e.code === c;
const memKv = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };

function make() {
  const now = fixedClock();
  const reg = seedRegistry(undefined, { now });
  return { reg, g: new LineageGraph(reg, { now }), now };
}

/** A realistic feed: HubSpot contacts -> dedupe -> Lead fields; metrics -> agent + dashboard. */
function wire(g) {
  g.declareNode('source', 'hubspot.contacts', { owner: 'revops', description: 'HubSpot contacts export' });
  g.declareNode('column', 'hubspot.contacts#email');
  g.declareNode('column', 'hubspot.contacts#lifecycle_stage');
  g.declareNode('transform', 'dedupe_contacts', { by: 'etl' });
  g.declareNode('source', 'stripe.charges');
  g.declareNode('consumer', 'agent/sales-copilot');
  g.declareNode('consumer', 'dashboard/funnel');
  g.declareNode('action', 'qualify_lead');
  g.addEdge('column:hubspot.contacts#email', 'transform:dedupe_contacts', { note: 'lower(trim(email))' });
  g.addEdge('column:hubspot.contacts#lifecycle_stage', 'transform:dedupe_contacts');
  g.addEdge('transform:dedupe_contacts', 'field:Lead.email');
  g.addEdge('transform:dedupe_contacts', 'field:Lead.status', { note: 'lifecycle_stage -> status map' });
  g.addEdge('source:stripe.charges', 'field:Deal.amount');
  g.addEdge('metric:conversion_rate', 'consumer:dashboard/funnel');
  g.addEdge('metric:pipeline_value', 'consumer:agent/sales-copilot');
  g.addEdge('object:Lead', 'action:qualify_lead');
  return g;
}

test('sync derives managed lineage from the registry: objects, fields, links, metrics', () => {
  const { g } = make();
  assert.equal(g.getNode('object:Lead').managed, true);
  assert.equal(g.getNode('field:Lead.email').tags[0], 'pii');
  assert.equal(g.getNode('metric:pipeline_value').owner, 'sales');
  const edges = g.listEdges({ node: 'metric:customer_lifetime_value' }).map((e) => `${e.from}>${e.kind}`).sort();
  assert.deepEqual(edges, ['field:Deal.amount>computes', 'field:Deal.companyId>computes', 'field:Deal.stage>computes', 'object:Deal>computes']);
  assert.deepEqual(g.listEdges({ node: 'link:works_at' }).map((e) => e.from).sort(), ['object:Company', 'object:Contact']);
  assert.ok(g.listEdges({ node: 'field:Lead.status' }).some((e) => e.from === 'object:Lead' && e.kind === 'contains'));
  // nothing declared yet
  assert.equal(g.listNodes({ managed: false }).length, 0);
  // re-sync with no registry change is a no-op
  const rev = g.revision;
  assert.deepEqual(g.sync(), { added: 0, removed: 0, droppedEdges: [] });
  assert.equal(g.revision, rev);
});

test('formula metrics depend on the metrics they reference; new metrics appear after sync', () => {
  const { reg, g } = make();
  reg.registerMetric({ name: 'won_per_lead', description: 'clv * conversion', computation: { kind: 'formula', op: 'mul', left: 'customer_lifetime_value', right: 'conversion_rate' } });
  assert.equal(g.getNode('metric:won_per_lead'), undefined);
  const r = g.sync();
  assert.equal(r.added, 1);
  assert.deepEqual(g.listEdges({ node: 'metric:won_per_lead' }).map((e) => e.from).sort(), ['metric:conversion_rate', 'metric:customer_lifetime_value']);
  // Lead.status -> conversion_rate -> won_per_lead
  const down = g.downstream('Lead.status');
  const hit = down.nodes.find((n) => n.id === 'metric:won_per_lead');
  assert.equal(hit.distance, 2);
  assert.deepEqual(hit.path, ['field:Lead.status', 'metric:conversion_rate', 'metric:won_per_lead']);
});

test('declared nodes: kinds, names, columns need their source, metadata is validated', () => {
  const { g } = make();
  assert.throws(() => g.declareNode('metric', 'x'), code('invalid_lineage'));
  assert.throws(() => g.declareNode('object', 'Thing'), code('invalid_lineage'));
  assert.throws(() => g.declareNode('source', 'bad name!'), code('invalid_lineage'));
  assert.throws(() => g.declareNode('column', 'nohash'), code('invalid_lineage'));
  assert.throws(() => g.declareNode('column', 'crm.leads#email'), code('not_found'));
  assert.throws(() => g.declareNode('source', 'crm.leads', { tags: ['UPPER'] }), code('invalid_lineage'));
  const s = g.declareNode('source', 'crm.leads', { owner: 'ops', by: 'ann' });
  assert.equal(s.id, 'source:crm.leads');
  assert.equal(s.createdAt, s.updatedAt);
  const again = g.declareNode('source', 'crm.leads', { description: 'nightly' });
  assert.equal(again.owner, 'ops'); // kept
  assert.equal(again.description, 'nightly');
  assert.equal(again.createdAt, s.createdAt);
  assert.notEqual(again.updatedAt, s.updatedAt);
  g.declareNode('column', 'crm.leads#email');
  assert.deepEqual(g.listEdges({ node: 'column:crm.leads#email' }).map((e) => [e.from, e.kind]), [['source:crm.leads', 'contains']]);
  assert.throws(() => parseNodeId('nokind'), code('invalid_lineage'));
  assert.throws(() => parseNodeId('table:x'), code('invalid_lineage'));
});

test('edges: allowed directions only, endpoints must exist, cycles are refused, managed edges are read-only', () => {
  const { g } = make();
  wire(g);
  assert.throws(() => g.addEdge('source:nope', 'field:Lead.email'), code('not_found'));
  assert.throws(() => g.addEdge('field:Lead.email', 'source:hubspot.contacts'), code('invalid_lineage')); // sources are roots
  assert.throws(() => g.addEdge('consumer:dashboard/funnel', 'transform:dedupe_contacts'), code('invalid_lineage')); // consumers are sinks
  assert.throws(() => g.addEdge('source:stripe.charges', 'metric:pipeline_value'), code('invalid_lineage')); // metrics only from definitions
  assert.throws(() => g.addEdge('field:Lead.email', 'field:Lead.status'), code('invalid_lineage'));
  // reverse ETL: Lead.status -> export transform is fine, but feeding it back into dedupe closes a loop
  g.declareNode('transform', 'export_leads');
  g.addEdge('field:Lead.status', 'transform:export_leads');
  assert.throws(() => g.addEdge('transform:export_leads', 'transform:dedupe_contacts'), code('cycle'));
  assert.throws(() => g.removeEdge('object:Lead', 'field:Lead.status'), code('invalid_lineage'));
  assert.throws(() => g.removeNode('object:Lead'), code('invalid_lineage'));
  // re-adding updates the note without duplicating
  const before = g.listEdges({ managed: false }).length;
  const e = g.addEdge('source:stripe.charges', 'field:Deal.amount', { note: 'cents / 100' });
  assert.equal(e.note, 'cents / 100');
  assert.equal(e.kind, 'feeds');
  assert.equal(g.listEdges({ managed: false }).length, before);
  assert.equal(g.removeEdge('source:stripe.charges', 'field:Deal.amount'), true);
  assert.equal(g.removeEdge('source:stripe.charges', 'field:Deal.amount'), false);
});

test('downstream and impact honour depth limits and reject out-of-range depth', () => {
  const { g } = make();
  wire(g);
  const full = g.impact('column:hubspot.contacts#email');
  const shallow = g.impact('column:hubspot.contacts#email', { depth: 1 });
  assert.deepEqual(shallow.nodes.map((n) => n.id), ['transform:dedupe_contacts']);
  assert.equal(shallow.truncated, true);
  assert.ok(full.total > shallow.total);
  const down = g.downstream('column:hubspot.contacts#email', { depth: 1 });
  assert.deepEqual(down.nodes.map((n) => n.id), ['transform:dedupe_contacts']);
  assert.throws(() => g.impact('Lead.status', { depth: 0 }), code('invalid_query'));
  assert.throws(() => g.downstream('Lead.status', { depth: 99 }), code('invalid_query'));
});

test('upstream walks column-level lineage back to the source, with depth limits', () => {
  const { g } = make();
  wire(g);
  const up = g.upstream('Lead.status');
  assert.deepEqual(up.nodes.map((n) => n.id), [
    'object:Lead', 'transform:dedupe_contacts',
    'column:hubspot.contacts#email', 'column:hubspot.contacts#lifecycle_stage',
    'source:hubspot.contacts',
  ]);
  const src = up.nodes.find((n) => n.id === 'source:hubspot.contacts');
  assert.deepEqual(src.path, ['source:hubspot.contacts', 'column:hubspot.contacts#email', 'transform:dedupe_contacts', 'field:Lead.status']);
  const shallow = g.upstream('Lead.status', { depth: 1 });
  assert.deepEqual(shallow.nodes.map((n) => n.id), ['object:Lead', 'transform:dedupe_contacts']);
  assert.equal(shallow.truncated, true);
  assert.deepEqual(g.upstream('metric:pipeline_value', { kinds: ['source'] }).nodes.map((n) => n.id), ['source:stripe.charges']);
  assert.throws(() => g.upstream('Lead.status', { depth: 0 }), code('invalid_query'));
  assert.throws(() => g.upstream('Lead.status', { depth: 99 }), code('invalid_query'));
  assert.throws(() => g.upstream('Lead.nope'), code('not_found'));
});

test('impact analysis: a source column change reaches fields, metrics, consumers and actions', () => {
  const { g } = make();
  wire(g);
  const r = g.impact('column:hubspot.contacts#lifecycle_stage');
  assert.equal(r.root, 'column:hubspot.contacts#lifecycle_stage');
  assert.deepEqual(r.byKind.transform, ['transform:dedupe_contacts']);
  assert.deepEqual(r.byKind.field, ['field:Lead.email', 'field:Lead.status']);
  assert.deepEqual(r.byKind.metric, ['metric:conversion_rate']);
  assert.deepEqual(r.affectedConsumers, ['consumer:dashboard/funnel']);
  assert.equal(r.records.total, 0);
  assert.equal(r.truncated, false);

  // a whole object type: its fields, links, every metric over it, the action and consumers
  const lead = g.impact('Lead');
  assert.deepEqual(lead.byKind.link, ['link:converted_to', 'link:targets']);
  assert.deepEqual(lead.byKind.metric, ['metric:conversion_rate']);
  assert.deepEqual(lead.affectedConsumers, ['action:qualify_lead', 'consumer:dashboard/funnel']);

  // Deal.amount feeds two metrics; deprecating one shows up as a deprecated dependent
  g.registry.deprecateMetric('customer_lifetime_value', 'replaced by finance model');
  g.sync();
  const amt = g.impact('Deal.amount');
  assert.deepEqual(amt.byKind.metric, ['metric:customer_lifetime_value', 'metric:pipeline_value']);
  assert.deepEqual(amt.deprecated, ['metric:customer_lifetime_value']);
  assert.deepEqual(amt.affectedConsumers, ['consumer:agent/sales-copilot']);
});

test('record provenance: validated, ordered, capped, and listed by source impact', () => {
  const { g } = make();
  wire(g);
  assert.throws(() => g.recordProvenance('Nope', 'l1', { source: 'source:hubspot.contacts' }), code('not_found'));
  assert.throws(() => g.recordProvenance('Lead', 'l1', { source: 'consumer:dashboard/funnel' }), code('invalid_lineage'));
  assert.throws(() => g.recordProvenance('Lead', 'l1', { source: 'source:hubspot.contacts', transform: 'source:stripe.charges' }), code('invalid_lineage'));
  assert.throws(() => g.recordProvenance('Lead', 'l1', { source: 'source:hubspot.contacts', at: 'yesterday' }), code('invalid_lineage'));
  assert.throws(() => g.recordProvenance('Lead', '', { source: 'source:hubspot.contacts' }), code('invalid_object'));
  g.recordProvenance('Lead', 'l1', { source: 'column:hubspot.contacts#email', transform: 'transform:dedupe_contacts', at: '2026-12-19T10:00:00Z', by: 'etl' });
  g.recordProvenance('Lead', 'l1', { source: 'source:hubspot.contacts', at: '2026-12-18T10:00:00Z' });
  g.recordProvenance('Lead', 7, { source: 'transform:dedupe_contacts' });
  g.recordProvenance('Deal', 'd1', { source: 'source:stripe.charges' });
  const p = g.provenanceOf('Lead', 'l1');
  assert.deepEqual(p.map((e) => e.at), ['2026-12-18T10:00:00.000Z', '2026-12-19T10:00:00.000Z']);
  assert.equal(p[1].by, 'etl');
  assert.equal(g.provenanceOf('Lead', 7).length, 1);
  // a source covers records that came in through any of its columns
  const r = g.impact('source:hubspot.contacts');
  assert.deepEqual(r.records.items, [{ type: 'Lead', id: 'l1' }]);
  assert.deepEqual(g.impact('transform:dedupe_contacts').records.items, [{ type: 'Lead', id: '7' }, { type: 'Lead', id: 'l1' }]);
  // cap keeps the newest
  for (let i = 0; i < MAX_PROVENANCE_PER_RECORD + 5; i++) g.recordProvenance('Deal', 'd2', { source: 'source:stripe.charges', at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() });
  const d2 = g.provenanceOf('Deal', 'd2');
  assert.equal(d2.length, MAX_PROVENANCE_PER_RECORD);
  assert.equal(d2[0].at, new Date(Date.UTC(2026, 0, 1, 0, 5)).toISOString());
  // returned copies cannot change stored provenance
  d2[0].source = 'source:hacked';
  assert.equal(g.provenanceOf('Deal', 'd2')[0].source, 'source:stripe.charges');
});

test('removing a property drops declared edges into it on sync; removing a source drops its columns', () => {
  const { reg, g } = make();
  wire(g);
  const t = reg.getObjectType('Lead');
  const { email, ...rest } = t.properties;
  reg.updateObjectType('Lead', { properties: rest }, 'drop email');
  const r = g.sync();
  assert.equal(r.removed, 1);
  assert.deepEqual(r.droppedEdges.map((e) => `${e.from}>${e.to}`), ['transform:dedupe_contacts>field:Lead.email']);
  assert.equal(g.getNode('field:Lead.email'), undefined);
  const out = g.removeNode('source:hubspot.contacts');
  assert.equal(out.removed, true);
  assert.equal(g.getNode('column:hubspot.contacts#email'), undefined);
  assert.equal(g.getNode('column:hubspot.contacts#lifecycle_stage'), undefined);
  assert.deepEqual(g.upstream('transform:dedupe_contacts').nodes, []);
});

test('snapshot round-trip and KV persistence with a revision check', async () => {
  const { reg, g } = make();
  wire(g);
  g.recordProvenance('Lead', 'l1', { source: 'column:hubspot.contacts#email', at: '2026-12-19T10:00:00Z' });
  const snap = JSON.parse(JSON.stringify(g.toJSON()));
  assert.equal(snap.nodes.every((n) => !n.managed), true);
  assert.ok(snap.nodes.length >= 8);
  const back = LineageGraph.fromJSON(snap, reg);
  assert.deepEqual(back.toJSON(), g.toJSON());
  assert.deepEqual(back.impact('column:hubspot.contacts#lifecycle_stage').byKind, g.impact('column:hubspot.contacts#lifecycle_stage').byKind);

  // tampered snapshots are re-validated
  const bad = structuredClone(snap); bad.edges.push({ from: 'source:stripe.charges', to: 'metric:pipeline_value' });
  assert.throws(() => LineageGraph.fromJSON(bad, reg), code('invalid_lineage'));
  const cyc = structuredClone(snap);
  cyc.nodes.push({ kind: 'transform', name: 'loop', id: 'transform:loop' });
  cyc.edges.push({ from: 'field:Lead.status', to: 'transform:loop' }, { from: 'transform:loop', to: 'transform:dedupe_contacts' });
  assert.throws(() => LineageGraph.fromJSON(cyc, reg), code('cycle'));
  const managed = structuredClone(snap); managed.nodes.push({ kind: 'metric', name: 'fake', id: 'metric:fake' });
  assert.throws(() => LineageGraph.fromJSON(managed, reg), code('invalid_lineage'));
  assert.throws(() => LineageGraph.fromJSON({ format: 'other' }, reg), code('invalid_snapshot'));

  const kv = memKv();
  assert.equal(await loadLineage(kv, 'acct-1', reg), null);
  const first = await saveLineage(kv, 'acct-1', g, null);
  assert.ok(kv.m.has('ontology:acct-1:lineage'));
  const a = await loadLineage(kv, 'acct-1', reg);
  const b = await loadLineage(kv, 'acct-1', reg);
  assert.equal(a.revision, first.revision);
  a.declareNode('consumer', 'export/warehouse');
  await saveLineage(kv, 'acct-1', a, first.revision);
  b.declareNode('consumer', 'export/other');
  await assert.rejects(saveLineage(kv, 'acct-1', b, first.revision), code('version_conflict'));
  assert.ok((await loadLineage(kv, 'acct-1', reg)).getNode('consumer:export/warehouse'));
  await assert.rejects(loadLineage(kv, 'bad scope!', reg), code('invalid_key'));
});

test('lineage persistence: corrupt stored JSON, first-save conflict, and revision bump', async () => {
  const { reg, g } = make();
  const kv = memKv();
  kv.m.set('ontology:acct-2:lineage', '{not json');
  await assert.rejects(loadLineage(kv, 'acct-2', reg), code('invalid_snapshot'));

  const kv2 = memKv();
  const first = await saveLineage(kv2, 'acct-3', g, null);
  // a second "first save" must conflict because a snapshot already exists
  await assert.rejects(saveLineage(kv2, 'acct-3', g, null), code('version_conflict'));
  // saving against the stored revision always advances the revision
  const next = await saveLineage(kv2, 'acct-3', g, first.revision);
  assert.ok(next.revision > first.revision);
  // claiming a revision when nothing is stored conflicts
  await assert.rejects(saveLineage(memKv(), 'acct-4', g, 1), code('version_conflict'));
});

test('lineage safety limits are positive and consistent', async () => {
  const m = await import('../api/ontology/lineage.ts');
  assert.ok(m.MAX_DEPTH > 0);
  assert.ok(m.MAX_DECLARED_NODES > 0);
  assert.ok(m.MAX_DECLARED_EDGES >= m.MAX_DECLARED_NODES);
  assert.ok(m.MAX_PROVENANCE_PER_RECORD > 0);
});

test('nodeId and parseNodeId round-trip, keeping colons in the name', () => {
  assert.deepEqual(parseNodeId(nodeId('object', 'Lead')), { kind: 'object', name: 'Lead' });
  assert.deepEqual(parseNodeId('source:crm:leads'), { kind: 'source', name: 'crm:leads' });
  assert.throws(() => parseNodeId('object:'), code('invalid_lineage'));
  assert.throws(() => parseNodeId(5), code('invalid_lineage'));
});

test('every NODE_KIND round-trips through nodeId/parseNodeId', () => {
  assert.equal(new Set(NODE_KINDS).size, NODE_KINDS.length);
  for (const k of NODE_KINDS) assert.deepEqual(parseNodeId(nodeId(k, 'x')), { kind: k, name: 'x' });
});

test('parseNodeId rejects an unknown kind', () => {
  assert.throws(() => parseNodeId('bogus:Lead'), code('invalid_lineage'));
});

test('parseNodeId rejects a leading colon and empty string', () => {
  assert.throws(() => parseNodeId(':Lead'), code('invalid_lineage'));
  assert.throws(() => parseNodeId(''), code('invalid_lineage'));
});

test('parseNodeId rejects an empty kind and a missing separator', () => {
  assert.throws(() => parseNodeId(':Lead'), code('invalid_lineage'));
  assert.throws(() => parseNodeId('object'), code('invalid_lineage'));
  assert.throws(() => parseNodeId(''), code('invalid_lineage'));
});

test('parseNodeId keeps the error message bounded for very long invalid ids', () => {
  assert.throws(() => parseNodeId('bogus:' + 'x'.repeat(10_000)), (e) => e instanceof OntologyError && e.code === 'invalid_lineage' && e.message.length < 400);
});

test('parseNodeId rejects a leading colon and non-string inputs', () => {
  assert.throws(() => parseNodeId(':x'), code('invalid_lineage'));
  for (const bad of [null, undefined, {}, [], true]) assert.throws(() => parseNodeId(bad), code('invalid_lineage'));
});

test('lineageKey is scoped per tenant and distinct from the registry key', async () => {
  const { lineageKey } = await import('../api/ontology/lineage.ts');
  const { ontologyKey } = await import('../api/ontology/store.ts');
  assert.notEqual(lineageKey('acme'), lineageKey('globex'));
  assert.notEqual(lineageKey('acme'), ontologyKey('acme'));
  assert.equal(lineageKey('acme'), ontologyKey('acme:lineage'));
});

test('nodeId/parseNodeId round-trips every node kind', () => {
  for (const kind of NODE_KINDS) {
    const parsed = parseNodeId(nodeId(kind, 'some.name#col'));
    assert.equal(parsed.kind, kind);
    assert.equal(parsed.name, 'some.name#col');
  }
});

test('parseNodeId rejects non-strings, unknown kinds, empty names and missing separators', () => {
  for (const bad of [42, null, undefined, 'nokind', ':name', 'widget:x', 'object:', 'object']) {
    assert.throws(() => parseNodeId(bad), code('invalid_lineage'));
  }
});

test('parseNodeId rejects non-strings, empty names, leading colons and unknown kinds', () => {
  for (const bad of [undefined, null, 42, {}, 'object:', ':Lead', 'bogus:Lead', '']) {
    assert.throws(() => parseNodeId(bad), code('invalid_lineage'), String(bad));
  }
});

test('impact and downstream honour the depth limit and flag truncation; bad depth is rejected', () => {
  const { g } = make();
  wire(g);
  const full = g.impact('transform:dedupe_contacts');
  assert.equal(full.truncated, false);
  const near = g.impact('column:hubspot.contacts#email', { depth: 1 });
  assert.deepEqual(near.nodes.map((n) => n.id), ['transform:dedupe_contacts']);
  assert.equal(near.truncated, true);
  assert.ok(near.nodes.every((n) => n.distance <= 1));
  const down = g.downstream('column:hubspot.contacts#email', { depth: 2 });
  assert.ok(down.nodes.every((n) => n.distance <= 2));
  for (const depth of [0, -1, 1.5, 33, NaN]) {
    assert.throws(() => g.impact('transform:dedupe_contacts', { depth }), code('invalid_query'));
  }
});
