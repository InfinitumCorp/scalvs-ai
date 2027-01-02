// Ontology store: validated object writes, links with cardinality, listing, KV persistence round-trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OntologyError, OntologyRegistry } from '../api/ontology/registry.ts';
import { seedRegistry } from '../api/ontology/seed.ts';
import { OntologyStore, loadStore, saveStore, ontologyKey, MAX_LIST_LIMIT } from '../api/ontology/store.ts';

const fixedClock = () => { let t = Date.UTC(2026, 11, 20, 11, 0, 0); return () => new Date((t += 1000)); };
const code = (c) => (e) => e instanceof OntologyError && e.code === c;
const make = () => { const now = fixedClock(); return new OntologyStore(seedRegistry(undefined, { now }), { now }); };

const memKv = () => {
  const m = new Map();
  return { m, async get(k) { return m.has(k) ? m.get(k) : null; }, async put(k, v) { m.set(k, v); } };
};

function populate(s) {
  s.upsertObject('Company', { id: 'c1', name: 'Acme', industry: 'retail' });
  s.upsertObject('Company', { id: 'c2', name: 'Globex', industry: 'energy' });
  s.upsertObject('Contact', { id: 'p1', name: 'Ann', companyId: 'c1' });
  s.upsertObject('Contact', { id: 'p2', name: 'Bob' });
  s.upsertObject('Lead', { id: 'l1', name: 'Ann', status: 'qualified', score: 80 });
  s.upsertObject('Lead', { id: 'l2', name: 'Cy', status: 'new', score: 20 });
  s.upsertObject('Lead', { id: 'l3', name: 'Di', status: 'converted', score: 95 });
  s.upsertObject('Deal', { id: 'd1', name: 'Acme pilot', amount: 5000, stage: 'proposal' });
  s.upsertObject('Campaign', { id: 'k1', name: 'Winter', status: 'active', spend: 1200, acquisitions: 3 });
  s.link('works_at', 'Contact', 'p1', 'Company', 'c1');
  s.link('converted_to', 'Lead', 'l3', 'Deal', 'd1');
  s.link('targets', 'Campaign', 'k1', 'Lead', 'l1');
  s.link('targets', 'Campaign', 'k1', 'Lead', 'l2');
  return s;
}

test('upsert validates against the registry, versions objects and records timestamps', () => {
  const s = make();
  const a = s.upsertObject('Company', { id: 'c1', name: 'Acme' });
  assert.equal(a.version, 1);
  assert.equal(a.id, 'c1');
  const b = s.upsertObject('Company', { id: 'c1', name: 'Acme Ltd', employees: 40 });
  assert.equal(b.version, 2);
  assert.equal(b.createdAt, a.createdAt);
  assert.notEqual(b.updatedAt, a.updatedAt);
  assert.throws(() => s.upsertObject('Company', { id: 'c2' }), /name: required/);
  assert.throws(() => s.upsertObject('Company', { id: 'c2', name: 'X', employees: -1 }), code('invalid_object'));
  assert.throws(() => s.upsertObject('Nope', { id: 'x' }), code('not_found'));
  // Returned records are copies.
  b.data.name = 'mutated';
  assert.equal(s.getObject('Company', 'c1').data.name, 'Acme Ltd');
  assert.equal(s.count('Company'), 1);
});

test('patch merges, re-validates, honours expectedVersion and never changes the primary key', () => {
  const s = make();
  s.upsertObject('Lead', { id: 'l1', name: 'Ann', status: 'new', score: 10, owner: 'x' });
  const p = s.patchObject('Lead', 'l1', { score: 55, owner: null });
  assert.equal(p.version, 2);
  assert.equal(p.data.score, 55);
  assert.equal(Object.hasOwn(p.data, 'owner'), false);
  assert.throws(() => s.patchObject('Lead', 'l1', { status: 'bogus' }), code('invalid_object'));
  assert.throws(() => s.patchObject('Lead', 'l1', { status: null }), /status: required/);
  assert.throws(() => s.patchObject('Lead', 'l1', { id: 'l9' }), /primary key cannot change/);
  assert.throws(() => s.patchObject('Lead', 'l1', { score: 1 }, { expectedVersion: 1 }), code('version_conflict'));
  assert.equal(s.patchObject('Lead', 'l1', { score: 1 }, { expectedVersion: 2 }).version, 3);
  assert.throws(() => s.patchObject('Lead', 'zz', { score: 1 }), code('not_found'));
});

test('new objects of a deprecated type are refused, existing ones can still be updated', () => {
  const s = make();
  s.upsertObject('ContentAsset', { id: 'a1', title: 'Post', kind: 'post' });
  s.registry.deprecateObjectType('ContentAsset', 'moved to DAM', 'Campaign');
  assert.throws(() => s.upsertObject('ContentAsset', { id: 'a2', title: 'New', kind: 'post' }), code('deprecated'));
  assert.equal(s.upsertObject('ContentAsset', { id: 'a1', title: 'Post v2', kind: 'post' }).version, 2);
});

test('links enforce declared source/target types, existence, duplicates and inverse names', () => {
  const s = populate(make());
  assert.throws(() => s.link('works_at', 'Company', 'c1', 'Contact', 'p2'), code('invalid_link'));
  assert.throws(() => s.link('works_at', 'Contact', 'ghost', 'Company', 'c1'), code('not_found'));
  assert.throws(() => s.link('nope', 'Contact', 'p2', 'Company', 'c1'), code('not_found'));
  assert.throws(() => s.link('targets', 'Campaign', 'k1', 'Lead', 'l1'), code('conflict'));
  // Inverse name: Company employs Contact is stored as Contact works_at Company.
  const l = s.link('employs', 'Company', 'c2', 'Contact', 'p2');
  assert.deepEqual([l.link, l.sourceType, l.sourceId, l.targetType, l.targetId], ['works_at', 'Contact', 'p2', 'Company', 'c2']);
  assert.equal(s.unlink('works_at', 'Contact', 'p2', 'Company', 'c2'), true);
  assert.equal(s.unlink('works_at', 'Contact', 'p2', 'Company', 'c2'), false);
});

test('cardinality: many-to-one allows one target per source; one-to-one is exclusive both ways', () => {
  const s = populate(make());
  // p1 already works at c1.
  assert.throws(() => s.link('works_at', 'Contact', 'p1', 'Company', 'c2'), code('cardinality'));
  // Many contacts can work at one company.
  s.link('works_at', 'Contact', 'p2', 'Company', 'c1');
  // converted_to is one-to-one: l3 -> d1 exists.
  s.upsertObject('Deal', { id: 'd2', name: 'Other', amount: 1, stage: 'prospecting' });
  assert.throws(() => s.link('converted_to', 'Lead', 'l3', 'Deal', 'd2'), /l3 already links to Deal d1/);
  assert.throws(() => s.link('converted_to', 'Lead', 'l1', 'Deal', 'd1'), /d1 is already linked from Lead l3/);
  s.link('converted_to', 'Lead', 'l1', 'Deal', 'd2');
  // many-to-many has no limit.
  s.upsertObject('Campaign', { id: 'k2', name: 'Spring', status: 'draft' });
  s.link('targets', 'Campaign', 'k2', 'Lead', 'l1');
  assert.equal(s.neighbours('Lead', 'l1', { via: 'targeted_by' }).length, 2);
});

test('undirected links are stored once per pair and traversable from either end', () => {
  const now = fixedClock();
  const reg = new OntologyRegistry({ now });
  reg.registerObjectType({ name: 'Person', primaryKey: 'id', properties: { id: { type: 'string' } } });
  reg.registerLinkType({ name: 'knows', source: 'Person', target: 'Person', cardinality: 'many-to-many', directional: false });
  const s = new OntologyStore(reg, { now });
  for (const id of ['a', 'b']) s.upsertObject('Person', { id });
  s.link('knows', 'Person', 'b', 'Person', 'a');
  assert.throws(() => s.link('knows', 'Person', 'a', 'Person', 'b'), code('conflict'));
  assert.throws(() => s.link('knows', 'Person', 'a', 'Person', 'a'), /itself/);
  assert.deepEqual(s.neighbours('Person', 'a').map((n) => n.object.id), ['b']);
  assert.deepEqual(s.neighbours('Person', 'b', { via: 'knows' }).map((n) => n.object.id), ['a']);
  assert.equal(s.listLinks('knows').length, 1);
});

test('neighbours report the traversal name and direction; via filters by direction', () => {
  const s = populate(make());
  const fromCompany = s.neighbours('Company', 'c1');
  assert.deepEqual(fromCompany.map((n) => [n.via, n.direction, n.object.id]), [['employs', 'in', 'p1']]);
  const fromLead = s.neighbours('Lead', 'l1');
  assert.deepEqual(fromLead.map((n) => [n.via, n.object.type, n.object.id]), [['targeted_by', 'Campaign', 'k1']]);
  assert.deepEqual(s.neighbours('Campaign', 'k1', { via: 'targets' }).map((n) => n.object.id), ['l1', 'l2']);
  assert.deepEqual(s.neighbours('Campaign', 'k1', { via: 'targeted_by' }), []);
  assert.throws(() => s.neighbours('Lead', 'l1', { via: 'nope' }), code('not_found'));
});

test('deleting an object removes every link touching it', () => {
  const s = populate(make());
  assert.deepEqual(s.deleteObject('Campaign', 'k1'), { deleted: true, linksRemoved: 2 });
  assert.deepEqual(s.deleteObject('Campaign', 'k1'), { deleted: false, linksRemoved: 0 });
  assert.equal(s.listLinks('targets').length, 0);
  assert.deepEqual(s.neighbours('Lead', 'l1'), []);
});

test('listObjects filters, orders, paginates and rejects unknown properties', () => {
  const s = populate(make());
  const r = s.listObjects('Lead', { where: { score: { gte: 50 } }, orderBy: 'score', desc: true });
  assert.equal(r.total, 2);
  assert.deepEqual(r.items.map((o) => o.id), ['l3', 'l1']);
  const page = s.listObjects('Lead', { limit: 1, offset: 1 });
  assert.equal(page.total, 3);
  assert.deepEqual(page.items.map((o) => o.id), ['l2']);
  assert.deepEqual(s.listObjects('Lead', { where: { $or: [{ status: 'new' }, { status: 'converted' }] } }).items.map((o) => o.id), ['l2', 'l3']);
  assert.throws(() => s.listObjects('Lead', { where: { secret: 1 } }), code('invalid_query'));
  assert.throws(() => s.listObjects('Lead', { where: { $or: [{ nope: 1 }] } }), code('invalid_query'));
  assert.throws(() => s.listObjects('Lead', { orderBy: 'nope' }), code('invalid_query'));
  assert.equal(s.listObjects('Lead', { limit: 10_000 }).items.length, 3);
  assert.ok(MAX_LIST_LIMIT >= 100);
  assert.deepEqual(s.scan('Lead', { status: 'new' }).map((o) => o.id), ['l2']);
});

test('snapshot round-trips through JSON with versions, timestamps, links and revision intact', () => {
  const s = populate(make());
  s.patchObject('Lead', 'l1', { score: 81 });
  const snap = JSON.parse(JSON.stringify(s.toJSON()));
  const back = OntologyStore.fromJSON(snap);
  assert.deepEqual(back.toJSON(), s.toJSON());
  assert.equal(back.getObject('Lead', 'l1').version, 2);
  assert.equal(back.revision, s.revision);
  // Cardinality is still enforced after reload.
  assert.throws(() => back.link('works_at', 'Contact', 'p1', 'Company', 'c2'), code('cardinality'));
});

test('fromJSON re-validates objects and links and rejects tampered snapshots', () => {
  const good = populate(make()).toJSON();
  const bad = (mut) => { const s = structuredClone(good); mut(s); return () => OntologyStore.fromJSON(s); };
  assert.throws(bad((s) => { s.format = 'x'; }), code('invalid_snapshot'));
  assert.throws(bad((s) => { s.objects.find((o) => o.id === 'l1').data.score = 500; }), code('invalid_object'));
  assert.throws(bad((s) => { s.objects.find((o) => o.id === 'l1').id = 'l9'; }), /inconsistent/);
  assert.throws(bad((s) => { s.objects.push(structuredClone(s.objects[0])); }), /duplicate/);
  assert.throws(bad((s) => { s.links.push({ ...s.links.find((l) => l.link === 'works_at'), targetId: 'c2' }); }), code('cardinality'));
  assert.throws(bad((s) => { s.links.push({ link: 'targets', sourceType: 'Campaign', sourceId: 'k1', targetType: 'Lead', targetId: 'ghost' }); }), /missing Lead ghost/);
  assert.throws(bad((s) => { s.objects.push({ type: 'Ghost', id: 'g', data: {}, version: 1, createdAt: 'x', updatedAt: 'x' }); }), /unknown type/);
});

test('KV persistence: save, load, optimistic revision check and key validation', async () => {
  const kv = memKv();
  assert.equal(await loadStore(kv, 'acct-1'), null);
  const s = populate(make());
  const first = await saveStore(kv, 'acct-1', s, null);
  assert.equal(first.revision, s.revision);
  assert.ok(kv.m.has('ontology:acct-1'));
  const a = await loadStore(kv, 'acct-1');
  const b = await loadStore(kv, 'acct-1');
  assert.deepEqual(a.toJSON(), s.toJSON());
  const base = a.revision;
  a.patchObject('Deal', 'd1', { stage: 'negotiation' });
  await saveStore(kv, 'acct-1', a, base);
  // b loaded the same base but a saved first: b must reload.
  b.patchObject('Deal', 'd1', { stage: 'closed_lost' });
  await assert.rejects(saveStore(kv, 'acct-1', b, base), code('version_conflict'));
  await assert.rejects(saveStore(kv, 'acct-1', populate(make()), null), code('version_conflict'));
  const c = await loadStore(kv, 'acct-1');
  assert.equal(c.getObject('Deal', 'd1').data.stage, 'negotiation');
  assert.throws(() => ontologyKey('../etc'), code('invalid_key'));
  assert.throws(() => ontologyKey(''), code('invalid_key'));
  kv.m.set('ontology:broken', '{not json');
  await assert.rejects(loadStore(kv, 'broken'), code('invalid_snapshot'));
});

test('persists through the repo KV used by dev and tests (api/_vault.js)', async () => {
  const { kv } = await import('../api/_vault.js');
  const store = kv({});
  const s = populate(make());
  await saveStore(store, 'vault-roundtrip', s, null);
  const back = await loadStore(store, 'vault-roundtrip');
  assert.equal(back.count(), s.count());
  assert.equal(back.listLinks().length, 4);
});

test('listObjects: NaN/non-numeric limit and offset fall back to defaults, Infinity offset yields empty page', () => {
  const s = populate(make());
  assert.equal(s.listObjects('Lead', { limit: NaN, offset: NaN }).items.length, 3);
  assert.equal(s.listObjects('Lead', { limit: '2', offset: 'x' }).items.length, 3);
  assert.equal(s.listObjects('Lead', { limit: Infinity }).items.length, 3);
  assert.equal(s.listObjects('Lead', { offset: Infinity }).items.length, 0);
});

test('saveStore: oversized snapshot is rejected without writing; corrupt stored copy is overwritable on first save', async () => {
  const kv = memKv();
  const s = populate(make());
  s.toJSON = () => ({ pad: 'x'.repeat(21 * 1024 * 1024) }); // property caps make a real oversize store impractical
  await assert.rejects(saveStore(kv, 'huge', s, null), code('too_large'));
  assert.equal(kv.m.has('ontology:huge'), false);
  kv.m.set('ontology:corrupt', '{not json');
  const ok = await saveStore(kv, 'corrupt', populate(make()), null);
  assert.equal(ok.revision >= 1, true);
  assert.equal((await loadStore(kv, 'corrupt')).count() > 0, true);
});

test('fromJSON: null/empty/mistyped snapshot entries raise OntologyError, never a raw TypeError', () => {
  const good = populate(make()).toJSON();
  const attempt = (mut) => { const s = structuredClone(good); mut(s); return () => OntologyStore.fromJSON(s); };
  const typed = (e) => e instanceof OntologyError;
  assert.throws(attempt((s) => { s.objects.push(null); }), typed);
  assert.throws(attempt((s) => { s.links.push(null); }), typed);
  assert.throws(attempt((s) => { s.links.push({}); }), typed);
  assert.throws(attempt((s) => { s.links.push({ link: 'works_at', sourceType: 5, sourceId: {}, targetType: 'Company', targetId: 'c1' }); }), typed);
  assert.throws(attempt((s) => { s.registry = null; }), code('invalid_snapshot'));
  assert.throws(() => OntologyStore.fromJSON(null), code('invalid_snapshot'));
});

test('a deprecated link type refuses new links but existing links stay readable', () => {
  const s = make();
  populate(s);
  s.registry.deprecateLinkType('works_at', 'replaced by employment records');
  assert.throws(() => s.link('works_at', 'Contact', 'p2', 'Company', 'c2'), code('deprecated'));
  assert.equal(s.registry.getLinkType('works_at').deprecated.reason, 'replaced by employment records');
  assert.equal(s.registry.getLinkType('works_at').version, 2);
});

test('saveStore treats an unparseable stored value as no revision and a stale base is rejected', async () => {
  const kv = memKv();
  const s = make();
  populate(s);
  kv.m.set(ontologyKey('corrupt'), '{not json');
  const saved = await saveStore(kv, 'corrupt', s, null);
  assert.equal(saved.revision, s.revision);
  await assert.rejects(() => saveStore(kv, 'corrupt', s, saved.revision + 5), code('version_conflict'));
});

test('deleteObject cascades links and a repeat delete is a no-op', () => {
  const s = make();
  populate(s);
  const before = s.listLinks().length;
  const first = s.deleteObject('Lead', 'l1');
  assert.equal(first.deleted, true);
  assert.equal(first.linksRemoved, 1);
  assert.equal(s.listLinks().length, before - 1);
  assert.equal(s.getObject('Lead', 'l1'), undefined);
  const again = s.deleteObject('Lead', 'l1');
  assert.deepEqual(again, { deleted: false, linksRemoved: 0 });
});

test('loadStore returns null for a scope that was never saved', async () => {
  const kv = memKv();
  assert.equal(await loadStore(kv, 'never-saved'), null);
});

test('listObjects: negative offset is clamped to the start of the list', () => {
  const s = populate(make());
  const all = s.listObjects('Lead', {}).items.map((o) => o.id ?? o.key ?? JSON.stringify(o));
  const neg = s.listObjects('Lead', { offset: -5 }).items.map((o) => o.id ?? o.key ?? JSON.stringify(o));
  assert.deepEqual(neg, all);
});

test('ontologyKey accepts a 120-char scope and rejects 121', () => {
  assert.equal(ontologyKey('a'.repeat(120)), `ontology:${'a'.repeat(120)}`);
  assert.throws(() => ontologyKey('a'.repeat(121)), code('invalid_key'));
  assert.throws(() => ontologyKey('has space'), code('invalid_key'));
});

test('ontologyKey rejects whitespace, slash and non-ASCII scopes', () => {
  for (const bad of ['a b', 'a/b', 'a.b', 'é', 'a\nb']) {
    assert.throws(() => ontologyKey(bad), code('invalid_key'));
  }
});

test('revision bumps only on real deletes/unlinks, and a delete leaves no dangling links at the survivors', () => {
  const s = populate(make());
  const r0 = s.revision;
  assert.equal(s.unlink('works_at', 'Contact', 'p2', 'Company', 'c2'), false);
  assert.deepEqual(s.deleteObject('Lead', 'nope'), { deleted: false, linksRemoved: 0 });
  assert.equal(s.revision, r0);
  assert.equal(s.unlink('works_at', 'Contact', 'p1', 'Company', 'c1'), true);
  assert.equal(s.revision, r0 + 1);
  s.link('works_at', 'Contact', 'p1', 'Company', 'c1');
  const r1 = s.revision;
  assert.deepEqual(s.deleteObject('Company', 'c1'), { deleted: true, linksRemoved: 1 });
  assert.equal(s.revision, r1 + 1);
  assert.equal(s.listLinks().some((l) => l.targetId === 'c1' || l.sourceId === 'c1'), false);
  // the survivor can be relinked to a different company once the old link is gone
  s.link('works_at', 'Contact', 'p1', 'Company', 'c2');
  assert.equal(s.listLinks().filter((l) => l.sourceId === 'p1').length, 1);
});
