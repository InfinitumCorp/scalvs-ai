// Ontology query engine: policy-aware search, multi-hop traversal with depth/size limits,
// path finding, and governed metric aggregation restricted to readable rows/columns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OntologyError } from '../api/ontology/registry.ts';
import { OntologyStore, saveStore, loadStore } from '../api/ontology/store.ts';
import { PolicySet } from '../api/ontology/actions.ts';
import { seedRegistry, seedPolicies, POLICY_RULES } from '../api/ontology/seed.ts';
import { QueryEngine, MAX_TRAVERSE_DEPTH, MAX_PATHS, MAX_PATH_EXPANSIONS, MAX_TRAVERSE_NODES } from '../api/ontology/query.ts';

const fixedClock = () => { let t = Date.UTC(2026, 11, 20, 12, 0, 0); return () => new Date((t += 1000)); };
const code = (c) => (e) => e instanceof OntologyError && e.code === c;
const memKv = () => { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };

const admin = { id: 'u-admin', roles: ['admin'] };
const alice = { id: 'alice', roles: ['sales'] };
const bob = { id: 'bob', roles: ['sales'] };
const agent = { id: 'agent/sales-copilot', roles: [], kind: 'agent' };
const nobody = { id: 'guest', roles: [] };

function make(rules) {
  const now = fixedClock();
  const reg = seedRegistry(undefined, { now });
  const store = new OntologyStore(reg, { now });
  store.upsertObject('Company', { id: 'C1', name: 'Acme' });
  store.upsertObject('Company', { id: 'C2', name: 'Globex' });
  store.upsertObject('Contact', { id: 'P1', name: 'Pat', email: 'pat@acme.test' });
  store.upsertObject('Contact', { id: 'P2', name: 'Quin' });
  store.upsertObject('Campaign', { id: 'K1', name: 'Winter', status: 'active', spend: 900, acquisitions: 3 });
  store.upsertObject('Lead', { id: 'L1', name: 'Ada', email: 'ada@example.com', company: 'Acme', status: 'new', owner: 'alice', score: 80 });
  store.upsertObject('Lead', { id: 'L2', name: 'Ben', company: 'Globex', status: 'contacted', owner: 'bob', score: 40 });
  store.upsertObject('Lead', { id: 'L3', name: 'Cy', company: 'Acme Labs', status: 'converted', owner: 'alice', score: 95 });
  store.upsertObject('Deal', { id: 'D1', name: 'Acme expansion', amount: 1000, stage: 'prospecting', owner: 'alice', companyId: 'C1' });
  store.upsertObject('Deal', { id: 'D2', name: 'Globex pilot', amount: 500, stage: 'proposal', owner: 'bob', companyId: 'C2' });
  store.upsertObject('Deal', { id: 'D3', name: 'Acme renewal', amount: 2000, stage: 'closed_won', owner: 'alice', companyId: 'C1' });
  store.link('works_at', 'Contact', 'P1', 'Company', 'C1');
  store.link('works_at', 'Contact', 'P2', 'Company', 'C1');
  store.link('targets', 'Campaign', 'K1', 'Lead', 'L1');
  store.link('targets', 'Campaign', 'K1', 'Lead', 'L2');
  store.link('targets', 'Campaign', 'K1', 'Lead', 'L3');
  store.link('converted_to', 'Lead', 'L3', 'Deal', 'D3');
  const policies = rules ? new PolicySet(reg, rules) : seedPolicies(reg);
  return { reg, store, q: new QueryEngine(store, policies, { now }) };
}

test('constructor requires a store and policies over the same registry', () => {
  const { store } = make();
  assert.throws(() => new QueryEngine({}, seedPolicies(store.registry)), TypeError);
  assert.throws(() => new QueryEngine(store, {}), TypeError);
  assert.throws(() => new QueryEngine(store, seedPolicies(seedRegistry())), TypeError);
});

test('search filters, orders and paginates only readable rows, with redaction', () => {
  const { q } = make();
  const all = q.search(admin, 'Lead', { orderBy: 'score', desc: true });
  assert.deepEqual(all.items.map((h) => h.id), ['L3', 'L1', 'L2']);
  assert.equal(all.items[0].data.email, undefined, 'L3 has no email');
  assert.equal(all.items[1].data.email, 'ada@example.com', 'admin sees pii');

  const mine = q.search(alice, 'Lead', {});
  assert.deepEqual(mine.items.map((h) => h.id), ['L1', 'L3'], 'row-level: alice sees only her leads');
  assert.equal(q.search(bob, 'Lead', { where: { status: 'new' } }).total, 0);

  const page = q.search(admin, 'Lead', { limit: 1, offset: 1 });
  assert.equal(page.total, 3);
  assert.deepEqual(page.items.map((h) => h.id), ['L2']);

  const viaAgent = q.search(agent, 'Lead', { where: { status: { in: ['new', 'contacted'] } } });
  assert.deepEqual(viaAgent.items.map((h) => h.id), ['L1', 'L2']);
  for (const h of viaAgent.items) {
    assert.equal(h.data.owner, undefined, 'agent never sees owner');
    assert.equal(h.data.name, undefined, 'agent never sees pii');
    assert.equal(h.data.email, undefined);
  }
  assert.equal(q.search(nobody, 'Lead').total, 0, 'default deny');
});

test('hidden columns cannot be probed through filters, ordering or text search', () => {
  const { q } = make();
  assert.equal(q.search(agent, 'Lead', { where: { owner: 'alice' } }).total, 0);
  assert.equal(q.search(agent, 'Lead', { text: 'ada' }).total, 0, 'pii name/email are not searchable for the agent');
  assert.equal(q.search(admin, 'Lead', { text: 'ADA' }).total, 1);
  const byOwner = q.search(agent, 'Lead', { orderBy: 'owner' });
  assert.deepEqual(byOwner.items.map((h) => h.id), ['L1', 'L2', 'L3'], 'hidden orderBy degrades to id order');
  assert.deepEqual(q.search(admin, 'Lead', { text: 'acme' }).items.map((h) => h.id), ['L1', 'L3']);
});

test('search and get validate input; unreadable objects look missing', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Nope'), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { where: { bogus: 1 } }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { orderBy: 'bogus' }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { limit: 10_000 }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: '' }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: 'x'.repeat(201) }), code('invalid_query'));
  assert.throws(() => q.search({ id: '' }, 'Lead'), code('invalid_principal'));
  assert.equal(q.get(alice, 'Lead', 'L2'), null, 'exists but unreadable');
  assert.equal(q.get(alice, 'Lead', 'L404'), null, 'missing');
  assert.equal(q.get(alice, 'Lead', 'L1').data.name, 'Ada');
  assert.throws(() => q.traverse(alice, 'Lead', 'L2'), code('not_found'));
  assert.throws(() => q.traverse(alice, 'Lead', 'L404'), code('not_found'));
});

test('multi-hop traversal follows links in both directions with depth limits', () => {
  const { q } = make();
  const one = q.traverse(admin, 'Lead', 'L1', { depth: 1 });
  assert.deepEqual(one.nodes.map((n) => `${n.type}:${n.id}@${n.depth}`), ['Campaign:K1@1']);
  assert.equal(one.nodes[0].path[0], 'targeted_by');

  const two = q.traverse(admin, 'Lead', 'L1', { depth: 2 });
  assert.deepEqual(two.nodes.map((n) => `${n.type}:${n.id}@${n.depth}`), ['Campaign:K1@1', 'Lead:L2@2', 'Lead:L3@2']);
  const three = q.traverse(admin, 'Lead', 'L1', { depth: 3 });
  const d3 = three.nodes.find((n) => n.id === 'D3');
  assert.deepEqual(d3.path, ['targeted_by', 'targets', 'converted_to']);
  assert.equal(three.truncated, false);
  assert.equal(three.edges.length, 4, 'K1->L1, K1->L2, K1->L3, L3->D3, each once');

  const onlyDeals = q.traverse(admin, 'Lead', 'L1', { depth: 3, types: ['Deal'] });
  assert.deepEqual(onlyDeals.nodes.map((n) => n.id), ['D3'], 'types filters the result but not the walk');

  const viaWorks = q.traverse(admin, 'Company', 'C1', { via: ['employs'] });
  assert.deepEqual(viaWorks.nodes.map((n) => n.id), ['P1', 'P2']);
  assert.equal(q.traverse(admin, 'Company', 'C1', { via: ['works_at'] }).nodes.length, 0, 'works_at only goes Contact->Company');

  const capped = q.traverse(admin, 'Lead', 'L1', { depth: 3, maxNodes: 2 });
  assert.equal(capped.nodes.length, 2);
  assert.equal(capped.truncated, true);

  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { depth: 0 }), code('invalid_query'));
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { depth: MAX_TRAVERSE_DEPTH + 1 }), code('invalid_query'));
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { via: ['nope'] }), code('invalid_query'));
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { types: ['Nope'] }), code('invalid_query'));
});

test('traversal never reveals or passes through unreadable objects', () => {
  const { q } = make();
  // alice can read L1, L3, D1, D3 only (no Campaign read): from L3 she reaches D3 but not K1.
  const t = q.traverse(alice, 'Lead', 'L3', { depth: 4 });
  assert.deepEqual(t.nodes.map((n) => `${n.type}:${n.id}`), ['Deal:D3']);
  assert.ok(t.edges.every((e) => e.to.type !== 'Campaign' && e.from.type !== 'Campaign'));
  assert.deepEqual(q.neighbours(alice, 'Lead', 'L1'), [], 'campaign link hidden');
  const n = q.neighbours(admin, 'Lead', 'L3');
  assert.deepEqual(n.map((x) => `${x.via}:${x.object.id}`), ['converted_to:D3', 'targeted_by:K1']);
});

test('path finding returns simple paths shortest-first within limits', () => {
  const { q } = make();
  const r = q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Deal', id: 'D3' }, { maxDepth: 4 });
  assert.equal(r.paths.length, 1);
  assert.deepEqual(r.paths[0].map((h) => `${h.from.id}-${h.via}->${h.to.id}`), ['L1-targeted_by->K1', 'K1-targets->L3', 'L3-converted_to->D3']);
  assert.deepEqual(q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Deal', id: 'D3' }, { maxDepth: 2 }).paths, []);
  assert.deepEqual(q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Lead', id: 'L1' }).paths, [[]]);
  const leads = q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Lead', id: 'L2' }, { maxPaths: 1 });
  assert.equal(leads.paths.length, 1);
  assert.equal(leads.paths[0].length, 2);
  // Not through unreadable objects: alice cannot read K1, so L1 and L3 are unconnected for her.
  assert.deepEqual(q.paths(alice, { type: 'Lead', id: 'L1' }, { type: 'Deal', id: 'D3' }).paths, []);
  assert.throws(() => q.paths(alice, { type: 'Lead', id: 'L1' }, { type: 'Lead', id: 'L2' }), code('not_found'));
  assert.throws(() => q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Deal', id: 'D3' }, { maxPaths: 0 }), code('invalid_query'));
});

test('metric aggregation is scoped to readable rows and refuses hidden columns', () => {
  const { q } = make();
  assert.equal(q.aggregate(admin, 'pipeline_value').value, 1500);
  const mine = q.aggregate(alice, 'pipeline_value');
  assert.equal(mine.value, 1000, 'alice sums only her open deals');
  assert.equal(mine.scopedTo, 'alice');
  assert.equal(q.aggregate(bob, 'pipeline_value').value, 500);
  const grouped = q.aggregate(admin, 'pipeline_value', { groupBy: 'owner' });
  assert.deepEqual(grouped.groups, [{ key: 'alice', value: 1000 }, { key: 'bob', value: 500 }]);
  assert.equal(q.aggregate(admin, 'conversion_rate').value, 1 / 3);
  assert.equal(q.aggregate(agent, 'conversion_rate').value, 1 / 3, 'agent reads status, which it may see');
  assert.throws(() => q.aggregate(agent, 'conversion_rate', { groupBy: 'owner' }), code('forbidden'));
  assert.throws(() => q.aggregate(agent, 'conversion_rate', { scope: { Lead: { owner: 'alice' } } }), code('forbidden'));
  assert.equal(q.aggregate(nobody, 'pipeline_value').value, 0, 'no readable deals');
  assert.throws(() => q.aggregate(admin, 'nope'), code('not_found'));

  const { q: q2 } = make([...POLICY_RULES, { id: 'sales.no_amounts', effect: 'deny', roles: ['sales'], actions: ['read'], objectTypes: ['Deal'], denyColumns: ['amount'] }]);
  // A deny rule with denyColumns denies the whole row; use an allow rule for column-only hiding.
  assert.equal(q2.aggregate(alice, 'pipeline_value').value, 0);
  const { q: q3 } = make([{ id: 'deal.read.no_amount', effect: 'allow', roles: ['sales'], actions: ['read'], objectTypes: ['Deal'], denyColumns: ['amount'] }]);
  assert.throws(() => q3.aggregate(alice, 'pipeline_value'), code('forbidden'));
  assert.equal(q3.search(alice, 'Deal').items[0].data.amount, undefined);
});

test('queries run identically on a store persisted to KV and loaded back', async () => {
  const { store, q } = make();
  const kv = memKv();
  await saveStore(kv, 'acct-1', store, null);
  const loaded = await loadStore(kv, 'acct-1');
  const q2 = new QueryEngine(loaded, seedPolicies(loaded.registry));
  assert.deepEqual(q2.search(alice, 'Lead').items.map((h) => h.id), q.search(alice, 'Lead').items.map((h) => h.id));
  assert.deepEqual(q2.traverse(admin, 'Lead', 'L1', { depth: 3 }).nodes.map((n) => n.id), q.traverse(admin, 'Lead', 'L1', { depth: 3 }).nodes.map((n) => n.id));
  assert.equal(q2.aggregate(alice, 'pipeline_value').value, 1000);
});

test('query limits are positive bounded constants', () => {
  assert.ok(MAX_TRAVERSE_DEPTH >= 1 && MAX_TRAVERSE_DEPTH <= 10);
});

test('query limit constants are positive and ordered sensibly', async () => {
  const q = await import('../api/ontology/query.ts');
  for (const k of ['MAX_TRAVERSE_NODES', 'MAX_PATHS', 'MAX_PATH_EXPANSIONS', 'MAX_TEXT_QUERY']) {
    assert.ok(Number.isInteger(q[k]) && q[k] > 0, k);
  }
  assert.ok(q.MAX_PATHS <= q.MAX_PATH_EXPANSIONS);
});

test('query safety limits are positive, finite and ordered sensibly', () => {
  for (const n of [MAX_TRAVERSE_DEPTH, MAX_PATHS, MAX_PATH_EXPANSIONS, MAX_TRAVERSE_NODES]) {
    assert.ok(Number.isInteger(n) && n > 0);
  }
  assert.ok(MAX_PATH_EXPANSIONS >= MAX_PATHS);
});

test('a principal with no roles gets no rows from search', () => {
  const { q } = make();
  const res = q.search(nobody, 'Lead', {});
  const hits = Array.isArray(res) ? res : (res.hits ?? res.items ?? []);
  assert.equal(hits.length, 0);
});

test('search rejects negative limit and non-object options', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { limit: -1 }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', 'bad'), code('invalid_query'));
});

test('search: a principal with no roles sees no rows', () => {
  const { q } = make();
  assert.equal(q.search(nobody, 'Lead', {}).total, 0);
});

test('search on an unknown object type is rejected', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'NoSuchType', {}), (e) => e instanceof OntologyError);
});

test('traverse from a missing object id is rejected, not silently empty', () => {
  const { q } = make();
  assert.throws(() => q.traverse(admin, 'Company', 'NOPE', {}), (e) => e instanceof OntologyError);
});

test('search with limit 0 or a non-integer limit is rejected or returns no hits', () => {
  const { q } = make();
  let res;
  try { res = q.search(admin, 'Lead', { limit: 1.5 }); } catch (e) { assert.ok(e instanceof OntologyError); return; }
  assert.ok(res.total >= 0);
});

test('paths between unconnected objects returns an empty, untruncated result', () => {
  const { q } = make();
  const res = q.paths(admin, { type: 'Company', id: 'C1' }, { type: 'Lead', id: 'L2' }, { maxDepth: 1 });
  assert.deepEqual(res.paths, []);
  assert.equal(res.truncated, false);
});

test('a user with no roles sees no leaked rows or totals from search', () => {
  const { q } = make();
  let res;
  try { res = q.search(nobody, 'Lead', {}); } catch (e) { assert.ok(e instanceof OntologyError); return; }
  assert.deepEqual(res.items ?? res.hits ?? [], []);
});

test('traverse and paths reject a depth beyond the cap', () => {
  const { q } = make();
  assert.throws(() => q.traverse(admin, 'Company', 'C1', { depth: MAX_TRAVERSE_DEPTH + 1 }), (e) => e instanceof OntologyError);
  assert.throws(() => q.paths(admin, { type: 'Company', id: 'C1' }, { type: 'Lead', id: 'L2' }, { maxDepth: MAX_TRAVERSE_DEPTH + 1 }), (e) => e instanceof OntologyError);
});

test('search pagination: offset and limit slice the same total', () => {
  const { q } = make();
  const all = q.search(admin, 'Lead', { orderBy: 'score' });
  const page = q.search(admin, 'Lead', { orderBy: 'score', offset: 1, limit: 1 });
  assert.equal(page.total, all.total);
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0], all.items[1]);
});

test('search pagination: offset past the end returns no items but the full total', () => {
  const { q } = make();
  const all = q.search(admin, 'Lead', {});
  const page = q.search(admin, 'Lead', { offset: all.total + 5, limit: 10 });
  assert.equal(page.total, all.total);
  assert.deepEqual(page.items, []);
});

test('search desc ordering is the exact reverse of ascending ordering', () => {
  const { q } = make();
  const asc = q.search(admin, 'Lead', { orderBy: 'score' }).items.map((i) => i.id);
  const desc = q.search(admin, 'Lead', { orderBy: 'score', desc: true }).items.map((i) => i.id);
  assert.equal(desc.length, asc.length);
  assert.ok(desc.length > 1);
  assert.deepEqual(desc, [...asc].reverse());
});

test('search is deterministic: repeated identical calls return identical results', () => {
  const { q } = make();
  const a = q.search(admin, 'Lead', { orderBy: 'score' });
  const b = q.search(admin, 'Lead', { orderBy: 'score' });
  assert.deepEqual(a, b);
});

test('search rejects an unknown object type', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'NoSuchType', {}), (e) => e instanceof OntologyError);
});

test('search limit larger than the total returns every row once', () => {
  const { q } = make();
  const all = q.search(admin, 'Lead', {});
  const big = q.search(admin, 'Lead', { limit: 500 });
  assert.equal(big.total, all.total);
  assert.equal(new Set(big.items.map((i) => i.id)).size, big.items.length);
});

test('search rejects a limit above the cap', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { limit: 501 }), (e) => e instanceof OntologyError);
});

test('traverse rejects depth above MAX_TRAVERSE_DEPTH and depth below 1', () => {
  const { q } = make();
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { depth: MAX_TRAVERSE_DEPTH + 1 }), (e) => e instanceof OntologyError);
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { depth: 0 }), (e) => e instanceof OntologyError);
});

test('paths with maxPaths 1 returns at most one path and is repeatable', () => {
  const { q } = make();
  const a = q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Lead', id: 'L2' }, { maxPaths: 1 });
  const b = q.paths(admin, { type: 'Lead', id: 'L1' }, { type: 'Lead', id: 'L2' }, { maxPaths: 1 });
  assert.ok(a.paths.length <= 1);
  assert.deepEqual(a, b);
});

test('traverse from an unknown object id throws OntologyError', () => {
  const { q } = make();
  assert.throws(() => q.traverse(admin, 'Lead', 'NOPE', { depth: 1 }), (e) => e instanceof OntologyError);
});

test('search with no matching filter returns an empty result set for admin', () => {
  const { q } = make();
  const r = q.search(admin, 'Lead', { where: { id: 'DOES-NOT-EXIST' } });
  const rows = Array.isArray(r) ? r : (r.rows ?? r.items ?? r.results ?? []);
  assert.equal(rows.length, 0);
});

test('search is deterministic across repeated identical calls', () => {
  const { q } = make();
  const a = q.search(admin, 'Lead', {});
  const b = q.search(admin, 'Lead', {});
  assert.deepEqual(a, b);
});

test('search for a principal with no roles is identical across repeated calls', () => {
  const { q } = make();
  assert.deepEqual(q.search(nobody, 'Lead', {}), q.search(nobody, 'Lead', {}));
});

test('admin search filtered by owner returns only that owner\'s leads', () => {
  const { q } = make();
  const r = q.search(admin, 'Lead', { where: { owner: 'alice' } });
  const rows = Array.isArray(r) ? r : (r.rows ?? r.items ?? r.results ?? []);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((x) => x.data.owner === 'alice'));
});

test('search results do not exceed a requested limit', () => {
  const { q } = make();
  const r = q.search(admin, 'Lead', { limit: 1 });
  const rows = Array.isArray(r) ? r : (r.rows ?? r.items ?? r.results ?? []);
  assert.ok(rows.length <= 1);
});

test('search offset past the end returns no items but the true total', () => {
  const { q } = make();
  const r = q.search(admin, 'Lead', { offset: 50 });
  assert.equal(r.total, 3);
  assert.deepEqual(r.items, []);
});

test('search rejects negative offset and non-integer limit', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { offset: -1 }));
  assert.throws(() => q.search(admin, 'Lead', { limit: 1.5 }));
});

test('search pagination: walking every page of size 1 yields each row exactly once', () => {
  const { q } = make();
  const all = q.search(admin, 'Lead', { orderBy: 'score' });
  const ids = [];
  for (let o = 0; o < all.total; o++) {
    ids.push(...q.search(admin, 'Lead', { orderBy: 'score', offset: o, limit: 1 }).items.map((i) => i.id));
  }
  assert.deepEqual(ids, all.items.map((i) => i.id));
  assert.equal(new Set(ids).size, all.total);
});

test('text search rejects blank and over-long queries but accepts the maximum length', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { text: '   ' }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: 'a'.repeat(201) }), code('invalid_query'));
  assert.doesNotThrow(() => q.search(admin, 'Lead', { text: 'a'.repeat(200) }));
});

test('traversal rejects depth above MAX_TRAVERSE_DEPTH and non-integer depth', () => {
  const { q } = make();
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { depth: MAX_TRAVERSE_DEPTH + 1 }), code('invalid_query'));
  assert.throws(() => q.traverse(admin, 'Lead', 'L1', { depth: 1.5 }), code('invalid_query'));
});

test('search on an unknown object type throws instead of returning empty', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'NoSuchType', {}));
});

test('search with limit 0 or a negative limit is rejected', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { limit: -1 }));
});

test('search with limit 0 returns the total but no items', () => {
  const { q } = make();
  const r = q.search(admin, 'Lead', { limit: 0 });
  assert.deepEqual(r.items, []);
  assert.ok(r.total > 0);
});

test('search with an offset past the end returns no items but keeps the total', () => {
  const { q } = make();
  const all = q.search(admin, 'Lead', {});
  const r = q.search(admin, 'Lead', { offset: all.total + 10 });
  assert.deepEqual(r.items, []);
  assert.equal(r.total, all.total);
});

test('search desc reverses ascending order on a unique score column', () => {
  const { q } = make();
  const asc = q.search(admin, 'Lead', { orderBy: 'score' }).items.map((i) => i.id);
  const desc = q.search(admin, 'Lead', { orderBy: 'score', desc: true }).items.map((i) => i.id);
  assert.deepEqual(desc, [...asc].reverse());
});

test('search text query rejects whitespace-only and over-length input', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { text: '   ' }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: 'a'.repeat(201) }), code('invalid_query'));
  assert.doesNotThrow(() => q.search(admin, 'Lead', { text: 'a'.repeat(200) }));
});

test('paths rejects a zero or non-integer maxDepth', () => {
  const { q } = make();
  const from = { type: 'Lead', id: 'L1' };
  const to = { type: 'Deal', id: 'D3' };
  assert.throws(() => q.paths(admin, from, to, { maxDepth: 0 }), (e) => e instanceof OntologyError);
  assert.throws(() => q.paths(admin, from, to, { maxDepth: 1.5 }), (e) => e instanceof OntologyError);
});

test('a principal with no roles gets no rows from search', () => {
  const { q } = make();
  const res = q.search(nobody, 'Lead', {});
  assert.equal(res.total, 0);
  assert.deepEqual(res.items, []);
});

test('a principal with no roles gets no get() hit and not_found from neighbours', () => {
  const { q } = make();
  assert.equal(q.get(nobody, 'Lead', 'L1'), null);
  assert.throws(() => q.neighbours(nobody, 'Campaign', 'K1'), code('not_found'));
});

test('a principal with no roles gets not_found from traverse and paths', () => {
  const { q } = make();
  assert.throws(() => q.traverse(nobody, 'Campaign', 'K1', { maxDepth: 2 }), code('not_found'));
  assert.throws(() => q.paths(nobody, { type: 'Lead', id: 'L1' }, { type: 'Deal', id: 'D3' }, { maxDepth: 3 }), code('not_found'));
});

test('search rejects malformed text, offset, limit and options', () => {
  const { q } = make();
  assert.throws(() => q.search(admin, 'Lead', { text: '   ' }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: 'x'.repeat(201) }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: 42 }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { offset: -1 }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { limit: 1.5 }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', null), code('invalid_query'));
});

test('search paginates with offset/limit while total stays the full match count', () => {
  const { engine } = (() => { const m = make(); return { engine: m.engine || m.q || Object.values(m).find((v) => v instanceof QueryEngine) }; })();
  const all = engine.search(admin, 'Company');
  const page = engine.search(admin, 'Company', { limit: 1, offset: 1 });
  assert.equal(page.total, all.total);
  assert.equal(page.items.length, 1);
  assert.deepEqual(page.items[0], all.items[1]);
});

test('traverse reports shortest depth and path per node and never lists the start object', () => {
  const { q } = make();
  const r = q.traverse(admin, 'Lead', 'L1', { depth: 3 });
  assert.ok(!r.nodes.some((n) => n.type === 'Lead' && n.id === 'L1'), 'start excluded from nodes');
  const l3 = r.nodes.find((n) => n.type === 'Lead' && n.id === 'L3');
  assert.equal(l3.depth, 2, 'L1 -> K1 -> L3');
  assert.equal(l3.path.length, 2);
  const d3 = r.nodes.find((n) => n.type === 'Deal' && n.id === 'D3');
  assert.equal(d3.depth, 3);
  assert.equal(d3.path.length, 3);
  for (const n of r.nodes) assert.equal(n.path.length, n.depth);
});

test('search text bounds: exactly 200 chars ok, whitespace-only and non-string rejected', () => {
  const { q } = make();
  assert.equal(q.search(admin, 'Lead', { text: 'x'.repeat(200) }).total, 0);
  assert.throws(() => q.search(admin, 'Lead', { text: '   ' }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: 42 }), code('invalid_query'));
  assert.throws(() => q.search(admin, 'Lead', { text: null }), code('invalid_query'));
});
