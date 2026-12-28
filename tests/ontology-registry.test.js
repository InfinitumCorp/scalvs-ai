// Ontology registry: object/link/metric definitions, write validation, versioning, persistence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OntologyRegistry, OntologyError, matchesFilter } from '../api/ontology/registry.ts';
import { seedRegistry, OBJECT_TYPES, LINK_TYPES, METRICS } from '../api/ontology/seed.ts';

const fixedClock = () => { let t = Date.UTC(2026, 11, 20, 11, 0, 0); return () => new Date((t += 1000)); };
const reg = () => new OntologyRegistry({ now: fixedClock() });
const code = (c) => (e) => e instanceof OntologyError && e.code === c;

const person = { name: 'Person', primaryKey: 'id', properties: { id: { type: 'string' }, age: { type: 'integer', min: 0 }, kind: { type: 'enum', values: ['a', 'b'] }, seen: { type: 'timestamp' } } };

test('registers an object type with version 1, history and a required primary key', () => {
  const r = reg();
  const t = r.registerObjectType(person);
  assert.equal(t.version, 1);
  assert.equal(t.history.length, 1);
  assert.equal(t.history[0].change, 'created');
  assert.equal(t.properties.id.required, true);
  assert.equal(t.createdAt, '2026-12-20T11:00:01.000Z');
  // Returned copies cannot mutate the registry.
  t.properties.id.type = 'number';
  assert.equal(r.getObjectType('Person').properties.id.type, 'string');
});

test('rejects invalid object type definitions with every problem listed', () => {
  const r = reg();
  assert.throws(() => r.registerObjectType({ name: 'lower', primaryKey: 'id', properties: { id: { type: 'string' } } }), code('invalid_definition'));
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'nope', properties: { id: { type: 'string' } } }), /primaryKey must name/);
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'id', properties: { id: { type: 'boolean' } } }), /string or integer/);
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'id', properties: { id: { type: 'string' }, s: { type: 'enum', values: [] } } }), /enum needs/);
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'id', properties: { id: { type: 'string' }, n: { type: 'number', min: 5, max: 1 } } }), /min is greater/);
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'id', properties: { id: { type: 'string' }, __proto__x: { type: 'string' } } }), /name must match/);
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'id', properties: { id: { type: 'uuid' } } }), /type must be one of/);
  assert.throws(() => r.registerObjectType({ name: 'X', primaryKey: 'id', properties: { id: { type: 'string', secret: 1 } } }), /unknown field/);
  try {
    r.registerObjectType({ name: 'bad name', primaryKey: 'missing', properties: { id: { type: 'nope' } } });
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e.details.length >= 3, e.message);
  }
  r.registerObjectType(person);
  assert.throws(() => r.registerObjectType(person), code('conflict'));
});

test('validateObject checks types, enums, bounds, required and unknown properties; normalises timestamps', () => {
  const r = reg();
  r.registerObjectType(person);
  assert.deepEqual(r.validateObject('Person', { id: 'p1', age: 30, kind: 'a', seen: '2026-12-20T10:00:00+03:00' }),
    { id: 'p1', age: 30, kind: 'a', seen: '2026-12-20T07:00:00.000Z' });
  assert.equal(r.validateObject('Person', { id: 'p1', seen: 0 }).seen, '1970-01-01T00:00:00.000Z');
  assert.throws(() => r.validateObject('Person', { age: 3 }), /id: required/);
  assert.throws(() => r.validateObject('Person', { id: '  ' }), /primary key cannot be empty/);
  assert.throws(() => r.validateObject('Person', { id: 'p', age: 1.5 }), /expected integer/);
  assert.throws(() => r.validateObject('Person', { id: 'p', age: -1 }), /below minimum/);
  assert.throws(() => r.validateObject('Person', { id: 'p', kind: 'c' }), /expected one of a, b/);
  assert.throws(() => r.validateObject('Person', { id: 'p', seen: 'yesterday' }), /ISO-8601/);
  assert.throws(() => r.validateObject('Person', { id: 'p', extra: 1 }), /not a property of Person/);
  assert.throws(() => r.validateObject('Person', { id: 'p', age: NaN }), /finite number/);
  assert.throws(() => r.validateObject('Person', null), code('invalid_object'));
  assert.throws(() => r.validateObject('Nobody', { id: 'p' }), code('not_found'));
  // Partial updates may omit required fields, but still type-check what is present.
  assert.deepEqual(r.validateObject('Person', { age: 4 }, { partial: true }), { age: 4 });
  assert.throws(() => r.validateObject('Person', { age: 'x' }, { partial: true }), /expected finite number/);
  // Optional properties may be cleared with null; required ones may not.
  assert.deepEqual(r.validateObject('Person', { id: 'p', age: null }), { id: 'p', age: null });
  assert.throws(() => r.validateObject('Person', { id: null }, { partial: true }), /id: required/);
});

test('updateObjectType bumps the version, flags breaking changes and protects the primary key', () => {
  const r = reg();
  r.registerObjectType(person);
  const v2 = r.updateObjectType('Person', { description: 'People', tags: ['crm'] }, 'add docs');
  assert.equal(v2.version, 2);
  assert.deepEqual(v2.history.map((h) => [h.version, h.change, !!h.breaking]), [[1, 'created', false], [2, 'add docs', false]]);
  const props = { ...person.properties, email: { type: 'string', pii: true } };
  const v3 = r.updateObjectType('Person', { properties: props });
  assert.equal(v3.version, 3);
  assert.equal(v3.history[2].breaking, undefined, 'adding an optional property is not breaking');
  const { age, ...noAge } = props;
  assert.equal(r.updateObjectType('Person', { properties: noAge }).history[3].breaking, true);
  assert.throws(() => r.updateObjectType('Person', { primaryKey: 'email' }), /primaryKey cannot change/);
  assert.throws(() => r.updateObjectType('Person', { name: 'Human' }), /name cannot change/);
  assert.throws(() => r.updateObjectType('Person', { properties: { id: { type: 'string' }, x: { type: 'enum' } } }), code('invalid_definition'));
  assert.equal(r.getObjectType('Person').version, 4, 'failed updates do not bump the version');
});

test('link types need registered, live end types, a valid cardinality and unique names', () => {
  const r = seedRegistry(reg());
  const l = r.getLinkType('works_at');
  assert.equal(l.directional, true);
  assert.equal(l.cardinality, 'many-to-one');
  assert.deepEqual(r.resolveLink('employs'), { link: l, inverse: true });
  assert.deepEqual(r.resolveLink('works_at'), { link: l, inverse: false });
  assert.equal(r.resolveLink('nope'), undefined);
  assert.deepEqual(r.linksFor('Lead').map((x) => x.name).sort(), ['converted_to', 'targets']);
  assert.throws(() => r.registerLinkType({ name: 'works_at', source: 'Contact', target: 'Company', cardinality: 'many-to-one' }), code('conflict'));
  assert.throws(() => r.registerLinkType({ name: 'staff', inverseName: 'employs', source: 'Contact', target: 'Company', cardinality: 'many-to-one' }), code('conflict'));
  assert.throws(() => r.registerLinkType({ name: 'owns', source: 'Contact', target: 'Planet', cardinality: 'one-to-many' }), /Planet is not a registered/);
  assert.throws(() => r.registerLinkType({ name: 'owns', source: 'Contact', target: 'Deal', cardinality: 'lots' }), /cardinality must be/);
  assert.throws(() => r.registerLinkType({ name: 'near', source: 'Contact', target: 'Deal', cardinality: 'one-to-many', directional: false }), /undirected/);
  const peer = r.registerLinkType({ name: 'peer_of', source: 'Contact', target: 'Contact', cardinality: 'many-to-many', directional: false });
  assert.equal(peer.directional, false);
  r.deprecateObjectType('ContentAsset', 'moved to the content service');
  assert.throws(() => r.registerLinkType({ name: 'promotes', source: 'ContentAsset', target: 'Campaign', cardinality: 'many-to-one' }), /deprecated/);
});

test('metrics: one canonical definition per name, validated against the object types', () => {
  const r = seedRegistry(reg());
  assert.deepEqual(r.listMetrics().map((m) => m.name).sort(), ['conversion_rate', 'cost_per_acquisition', 'customer_lifetime_value', 'pipeline_value']);
  assert.throws(() => r.registerMetric({ ...METRICS[0] }), code('conflict'));
  const bad = (computation, re) => assert.throws(() => r.registerMetric({ name: 'm', description: 'd', computation }), re);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'sum', property: 'stage' }, /needs a numeric property/);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'sum' }, /property must name/);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'count', property: 'amount' }, /count takes no property/);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'median', property: 'amount' }, /aggregate must be/);
  bad({ kind: 'aggregate', objectType: 'Ghost', aggregate: 'count' }, /Ghost is not a registered/);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'count', where: { colour: 'red' } }, /colour is not a property/);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'count', where: { amount: { approx: 3 } } }, /unknown operator approx/);
  bad({ kind: 'aggregate', objectType: 'Deal', aggregate: 'count', where: { $or: [] } }, /non-empty array/);
  bad({ kind: 'formula', op: 'div', left: 'pipeline_value', right: 'nope' }, /nope is not a registered metric/);
  bad({ kind: 'sql', query: 'select 1' }, /kind must be/);
  assert.throws(() => r.registerMetric({ name: 'm', computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'count' } }), /description is required/);
  const f = r.registerMetric({ name: 'pipeline_per_customer', description: 'Pipeline / CLV', computation: { kind: 'formula', op: 'div', left: 'pipeline_value', right: 'customer_lifetime_value' } });
  assert.equal(f.version, 1);
  // A metric's computation cannot change silently: updateMetric records a breaking version.
  const u = r.updateMetric('pipeline_value', { computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'sum', property: 'amount', where: { stage: { nin: ['closed_won', 'closed_lost'] } } } }, 'use nin');
  assert.equal(u.version, 2);
  assert.equal(u.history[1].breaking, true);
  assert.equal(u.owner, 'sales');
  assert.equal(r.updateMetric('pipeline_value', { description: 'Open deal value' }).history[2].breaking, undefined);
  // Circular formulas are refused.
  r.registerMetric({ name: 'a_metric', description: 'a', computation: { kind: 'formula', op: 'add', left: 'pipeline_value', right: 'pipeline_value' } });
  r.registerMetric({ name: 'b_metric', description: 'b', computation: { kind: 'formula', op: 'add', left: 'a_metric', right: 'pipeline_value' } });
  assert.throws(() => r.updateMetric('a_metric', { computation: { kind: 'formula', op: 'add', left: 'b_metric', right: 'pipeline_value' } }), /circular/);
});

test('a property used by a metric cannot be removed or retyped', () => {
  const r = seedRegistry(reg());
  const deal = r.getObjectType('Deal');
  const { amount, ...rest } = deal.properties;
  assert.throws(() => r.updateObjectType('Deal', { properties: rest }), (e) => e.code === 'in_use' && /pipeline_value/.test(e.message));
  assert.throws(() => r.updateObjectType('Deal', { properties: { ...deal.properties, stage: { type: 'string', required: true } } }), code('in_use'));
  assert.throws(() => r.updateObjectType('Deal', { properties: { ...deal.properties, stage: { type: 'enum', values: ['open', 'won'], required: true } } }), code('in_use'));
  // Unused properties can go.
  const { closeDate, ...withoutClose } = deal.properties;
  assert.equal(r.updateObjectType('Deal', { properties: withoutClose }).version, 2);
});

test('deprecation is versioned, needs a reason, and blocks new metrics on the type', () => {
  const r = seedRegistry(reg());
  assert.throws(() => r.deprecateObjectType('Lead', ' '), /needs a reason/);
  assert.throws(() => r.deprecateObjectType('Lead', 'x', 'Lead'), /cannot replace itself/);
  const d = r.deprecateObjectType('Lead', 'merged into Contact', 'Contact');
  assert.equal(d.version, 2);
  assert.deepEqual({ ...d.deprecated, at: undefined }, { reason: 'merged into Contact', replacedBy: 'Contact', at: undefined });
  assert.equal(r.listObjectTypes({ includeDeprecated: false }).some((t) => t.name === 'Lead'), false);
  assert.throws(() => r.registerMetric({ name: 'lead_count', description: 'Leads', computation: { kind: 'aggregate', objectType: 'Lead', aggregate: 'count' } }), /deprecated/);
  const m = r.deprecateMetric('conversion_rate', 'use funnel metrics');
  assert.equal(m.version, 2);
  assert.equal(r.listMetrics({ includeDeprecated: false }).some((x) => x.name === 'conversion_rate'), false);
  assert.equal(r.deprecateLinkType('targets', 'replaced by campaign members').version, 2);
});

test('the SCALVS.ai domain seed registers all types, links and metrics', () => {
  const r = seedRegistry(reg());
  assert.deepEqual(r.listObjectTypes().map((t) => t.name).sort(), ['Campaign', 'Company', 'Contact', 'ContentAsset', 'Conversation', 'Deal', 'Lead']);
  assert.deepEqual(r.listLinkTypes().map((l) => [l.name, l.source, l.target]),
    [['works_at', 'Contact', 'Company'], ['converted_to', 'Lead', 'Deal'], ['targets', 'Campaign', 'Lead'], ['with_contact', 'Conversation', 'Contact']]);
  assert.equal(OBJECT_TYPES.length, 7);
  assert.equal(LINK_TYPES.length, 4);
  assert.ok(r.getObjectType('Contact').properties.email.pii);
  assert.deepEqual(r.validateObject('Deal', { id: 'd1', name: 'Acme', amount: 1200, stage: 'proposal' }), { id: 'd1', name: 'Acme', amount: 1200, stage: 'proposal' });
  assert.throws(() => r.validateObject('Deal', { id: 'd1', name: 'Acme', amount: 1200, stage: 'won' }), /stage: expected one of/);
});

test('toJSON / fromJSON round-trips definitions, versions, history and deprecations', () => {
  const r = seedRegistry(reg());
  r.updateMetric('pipeline_value', { description: 'Open pipeline' });
  r.registerMetric({ name: 'zz_ratio', description: 'z', computation: { kind: 'formula', op: 'div', left: 'pipeline_value', right: 'cost_per_acquisition' } });
  r.deprecateObjectType('ContentAsset', 'moved');
  const snap = JSON.parse(JSON.stringify(r.toJSON()));
  // Put the formula metric first: fromJSON must resolve dependency order itself.
  snap.metrics.unshift(snap.metrics.pop());
  const back = OntologyRegistry.fromJSON(snap);
  const norm = (s) => ({ ...s, metrics: [...s.metrics].sort((a, b) => a.name.localeCompare(b.name)) });
  assert.deepEqual(norm(back.toJSON()), norm(r.toJSON()));
  assert.equal(back.getMetric('pipeline_value').version, 2);
  assert.ok(back.getObjectType('ContentAsset').deprecated);
  assert.throws(() => OntologyRegistry.fromJSON({ format: 'other' }), code('invalid_snapshot'));
  const broken = JSON.parse(JSON.stringify(snap));
  broken.objectTypes[0].version = 9;
  assert.throws(() => OntologyRegistry.fromJSON(broken), /history is inconsistent/);
  const tampered = JSON.parse(JSON.stringify(snap));
  tampered.metrics.find((m) => m.name === 'pipeline_value').computation.property = 'stage';
  assert.throws(() => OntologyRegistry.fromJSON(tampered), /needs a numeric property/);
});

test('matchesFilter: equality, sets, ranges, existence and boolean combinators', () => {
  const o = { stage: 'proposal', amount: 500, owner: null, name: 'Acme' };
  assert.ok(matchesFilter(o, { stage: 'proposal' }));
  assert.ok(matchesFilter(o, { stage: { in: ['proposal', 'negotiation'] }, amount: { gte: 500, lt: 1000 } }));
  assert.ok(!matchesFilter(o, { amount: { gt: 500 } }));
  assert.ok(!matchesFilter(o, { amount: { gt: '1' } }), 'type mismatch never matches');
  assert.ok(matchesFilter(o, { owner: { exists: false }, missing: { exists: false } }));
  assert.ok(!matchesFilter(o, { owner: { exists: true } }));
  assert.ok(matchesFilter(o, { $or: [{ stage: 'closed_won' }, { amount: { lte: 500 } }] }));
  assert.ok(!matchesFilter(o, { $not: { stage: 'proposal' } }));
  assert.ok(matchesFilter(o, { $and: [{ name: { ne: 'Other' } }, { stage: { nin: ['closed_lost'] } }] }));
  assert.ok(!matchesFilter(o, { missing: { lt: 3 } }));
  assert.ok(matchesFilter(o, undefined));
});

test('matchesFilter: malformed $or/$and (non-array) never match instead of throwing', () => {
  const o = { stage: 'proposal' };
  assert.equal(matchesFilter(o, { $or: 'x' }), false);
  assert.equal(matchesFilter(o, { $and: { stage: 'proposal' } }), false);
  assert.equal(matchesFilter(o, { $or: [] }), false);
  assert.equal(matchesFilter(o, { $and: [] }), true);
});

test('matchesFilter: malformed in/nin (non-array) never match instead of throwing', () => {
  const o = { stage: 'proposal' };
  assert.equal(matchesFilter(o, { stage: { in: 'proposal' } }), false);
  assert.equal(matchesFilter(o, { stage: { nin: 'closed' } }), false);
  assert.equal(matchesFilter(o, { stage: { in: ['proposal'] } }), true);
});

test('matchesFilter: non-primitive, non-object field conditions never match', () => {
  const o = { a: 1 };
  assert.equal(matchesFilter(o, { a: [1] }), false);
  assert.equal(matchesFilter(o, { a: NaN }), false);
  assert.equal(matchesFilter(o, { a: 1 }), true);
});

test('matchesFilter: malformed sub-filters (null, scalar, array) never match', () => {
  const o = { a: 1 };
  assert.equal(matchesFilter(o, { $or: [null] }), false);
  assert.equal(matchesFilter(o, { $and: [5] }), false);
  assert.equal(matchesFilter(o, { $not: 'x' }), false);
  assert.equal(matchesFilter(o, { $not: null }), false);
  assert.equal(matchesFilter(o, null), false);
  assert.equal(matchesFilter(o, {}), true);
});

test('matchesFilter: unknown condition operators (typos) never match', () => {
  const o = { a: 1 };
  assert.equal(matchesFilter(o, { a: { gtt: 0 } }), false);
  assert.equal(matchesFilter(o, { a: { eq: 1, bogus: true } }), false);
  assert.equal(matchesFilter(o, { a: { gte: 1 } }), true);
});

test('matchesFilter: non-primitive eq/ne operands never match', () => {
  const o = { a: 1 };
  assert.equal(matchesFilter(o, { a: { ne: [1] } }), false);
  assert.equal(matchesFilter(o, { a: { eq: { x: 1 } } }), false);
  assert.equal(matchesFilter(o, { a: { ne: 2 } }), true);
});

test('matchesFilter: non-orderable range bounds (object, boolean, null) never match', () => {
  const o = { a: { x: 1 }, b: true, n: 5 };
  assert.equal(matchesFilter(o, { a: { gte: {} } }), false);
  assert.equal(matchesFilter(o, { b: { gte: false } }), false);
  assert.equal(matchesFilter(o, { n: { gte: null } }), false);
  assert.equal(matchesFilter(o, { n: { gte: 5 } }), true);
});

test('matchesFilter: null/undefined fields count as missing and inherited keys are never present', () => {
  const o = { n: null, u: undefined, z: 0 };
  assert.equal(matchesFilter(o, { n: { exists: false } }), true);
  assert.equal(matchesFilter(o, { u: { exists: false } }), true);
  assert.equal(matchesFilter(o, { z: { exists: true } }), true);
  assert.equal(matchesFilter(o, { toString: { exists: true } }), false);
  assert.equal(matchesFilter(o, { constructor: { exists: false } }), true);
  assert.equal(matchesFilter(o, { n: { lt: 3 } }), false);
});

test('matchesFilter: in/nin lists with non-primitive members never match', () => {
  const o = { n: NaN, stage: 'a' };
  assert.equal(matchesFilter(o, { n: { in: [NaN] } }), false);
  assert.equal(matchesFilter(o, { stage: { in: ['a', {}] } }), false);
  assert.equal(matchesFilter(o, { stage: { nin: ['b', []] } }), false);
  assert.equal(matchesFilter(o, { stage: { in: ['a', null] } }), true);
});

test('matchesFilter: non-boolean exists and non-array in/nin never match', () => {
  const o = { stage: 'a' };
  assert.equal(matchesFilter(o, { stage: { exists: 'true' } }), false);
  assert.equal(matchesFilter(o, { stage: { exists: 1 } }), false);
  assert.equal(matchesFilter(o, { stage: { in: 'abc' } }), false);
  assert.equal(matchesFilter(o, { stage: { nin: 'abc' } }), false);
  assert.equal(matchesFilter(o, { stage: { gte: 'a', lte: 'a' } }), true);
});

test('matchesFilter: nested $or/$and/$not compose and propagate malformed members', () => {
  const o = { stage: 'a', amount: 10 };
  assert.equal(matchesFilter(o, { $and: [{ $or: [{ stage: 'b' }, { amount: { gte: 10 } }] }, { $not: { stage: 'c' } }] }), true);
  assert.equal(matchesFilter(o, { $not: { $or: [{ stage: 'a' }, { stage: 'b' }] } }), false);
  assert.equal(matchesFilter(o, { $or: [{ $and: [{ stage: 'a' }, { amount: { gt: 10 } }] }, { $not: { $and: [] } }] }), false);
  assert.equal(matchesFilter(o, { $and: [{ stage: 'a' }, { $or: ['x'] }] }), false);
});

test('matchesFilter: empty in/nin lists, ne on missing keys, and infinite/NaN range bounds', () => {
  const o = { amount: 10, note: null };
  assert.equal(matchesFilter(o, { amount: { in: [] } }), false);
  assert.equal(matchesFilter(o, { amount: { nin: [] } }), true);
  assert.equal(matchesFilter(o, { missing: { ne: 1 } }), true);
  assert.equal(matchesFilter(o, { note: { eq: null } }), true);
  assert.equal(matchesFilter(o, { note: { ne: null } }), false);
  assert.equal(matchesFilter(o, { amount: { lt: Infinity } }), true);
  assert.equal(matchesFilter(o, { amount: { gt: Infinity } }), false);
  assert.equal(matchesFilter(o, { amount: { gt: NaN } }), false);
});

test('seeded registry exposes every required domain object type and link', () => {
  const r = reg();
  seedRegistry(r);
  for (const n of ['Lead', 'Contact', 'Company', 'Campaign', 'Conversation', 'Deal', 'ContentAsset']) assert.ok(r.getObjectType(n), n);
  assert.ok(OBJECT_TYPES.length >= 7 && LINK_TYPES.length >= 4 && METRICS.length >= 4);
});

test('matchesFilter treats an empty filter as match-all and unknown fields as non-matching', () => {
  assert.equal(matchesFilter({ a: 1 }, {}), true);
  assert.equal(matchesFilter({ a: 1 }, { missing: { eq: 1 } }), false);
});

test('listing can exclude deprecated object types and metrics', () => {
  const r = reg();
  seedRegistry(r);
  r.deprecateObjectType('ContentAsset', 'moved to the content service');
  r.deprecateMetric('conversion_rate', 'use funnel metrics');
  const types = r.listObjectTypes({ includeDeprecated: false }).map((t) => t.name);
  assert.ok(!types.includes('ContentAsset'));
  assert.ok(types.includes('Lead'));
  assert.ok(r.listObjectTypes().some((t) => t.name === 'ContentAsset'));
  assert.ok(!r.listMetrics({ includeDeprecated: false }).some((m) => m.name === 'conversion_rate'));
  assert.ok(r.listMetrics().some((m) => m.name === 'conversion_rate'));
});

test('registering the same object type name twice throws and leaves the original untouched', () => {
  const r = reg();
  r.registerObjectType(person);
  assert.throws(() => r.registerObjectType(person), (e) => e instanceof OntologyError);
  const t = r.getObjectType('Person');
  assert.equal(t.version, 1);
  assert.equal(t.history.length, 1);
});
