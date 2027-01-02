// Ontology metric engine: governed metrics evaluated over stored objects, scoping, group-by, formulas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OntologyError } from '../api/ontology/registry.ts';
import { seedRegistry } from '../api/ontology/seed.ts';
import { OntologyStore } from '../api/ontology/store.ts';
import { MetricEngine, aggregateRows, applyOp, compareKeys, divide } from '../api/ontology/metrics.ts';

const fixedClock = () => { let t = Date.UTC(2026, 11, 20, 12, 0, 0); return () => new Date((t += 1000)); };
const code = (c) => (e) => e instanceof OntologyError && e.code === c;

function make() {
  const now = fixedClock();
  const s = new OntologyStore(seedRegistry(undefined, { now }), { now });
  s.upsertObject('Lead', { id: 'l1', name: 'Ann', status: 'qualified', owner: 'ann' });
  s.upsertObject('Lead', { id: 'l2', name: 'Cy', status: 'new', owner: 'bob' });
  s.upsertObject('Lead', { id: 'l3', name: 'Di', status: 'converted', owner: 'ann' });
  s.upsertObject('Lead', { id: 'l4', name: 'Ed', status: 'converted', owner: 'bob' });
  s.upsertObject('Lead', { id: 'l5', name: 'Fi', status: 'converted' });
  s.upsertObject('Deal', { id: 'd1', name: 'A', amount: 5000, stage: 'proposal', owner: 'ann', companyId: 'c1' });
  s.upsertObject('Deal', { id: 'd2', name: 'B', amount: 3000, stage: 'negotiation', owner: 'bob', companyId: 'c2' });
  s.upsertObject('Deal', { id: 'd3', name: 'C', amount: 10000, stage: 'closed_won', owner: 'ann', companyId: 'c1' });
  s.upsertObject('Deal', { id: 'd4', name: 'D', amount: 2000, stage: 'closed_won', owner: 'bob', companyId: 'c1' });
  s.upsertObject('Deal', { id: 'd5', name: 'E', amount: 6000, stage: 'closed_won', owner: 'bob', companyId: 'c2' });
  s.upsertObject('Deal', { id: 'd6', name: 'F', amount: 9999, stage: 'closed_lost', owner: 'ann' });
  s.upsertObject('Deal', { id: 'd7', name: 'G', amount: 700, stage: 'closed_won', owner: 'ann' });
  s.upsertObject('Campaign', { id: 'k1', name: 'Winter', status: 'active', channel: 'ads', spend: 1200, acquisitions: 3 });
  s.upsertObject('Campaign', { id: 'k2', name: 'Spring', status: 'ended', channel: 'email', spend: 300, acquisitions: 1 });
  s.upsertObject('Campaign', { id: 'k3', name: 'Draft', status: 'draft', channel: 'ads', spend: 9000, acquisitions: 0 });
  return { s, engine: new MetricEngine(s, { now: () => new Date(Date.UTC(2026, 11, 20, 13, 0, 0)) }) };
}

test('aggregateRows: sum/avg/min/max/count/count_distinct ignore missing values', () => {
  const rows = [{ data: { a: 2, b: 'x' } }, { data: { a: 4, b: 'x' } }, { data: { b: 'y' } }, { data: { a: null } }];
  assert.equal(aggregateRows(rows, 'count'), 4);
  assert.equal(aggregateRows(rows, 'sum', 'a'), 6);
  assert.equal(aggregateRows(rows, 'avg', 'a'), 3);
  assert.equal(aggregateRows(rows, 'min', 'a'), 2);
  assert.equal(aggregateRows(rows, 'max', 'a'), 4);
  assert.equal(aggregateRows(rows, 'count_distinct', 'b'), 2);
  assert.equal(aggregateRows([], 'sum', 'a'), 0);
  assert.equal(aggregateRows([], 'avg', 'a'), null);
  assert.equal(aggregateRows([], 'max', 'a'), null);
  // count_distinct does not merge 1 and '1'
  assert.equal(aggregateRows([{ data: { v: 1 } }, { data: { v: '1' } }], 'count_distinct', 'v'), 2);
});

test('seeded metrics compute their one canonical definition over stored objects', () => {
  const { engine } = make();
  const pv = engine.evaluate('pipeline_value');
  assert.equal(pv.value, 8000); // open deals only
  assert.equal(pv.unit, 'currency');
  assert.equal(pv.owner, 'sales');
  assert.equal(pv.version, 1);
  assert.deepEqual(pv.inputs.pipeline_value, { objectType: 'Deal', aggregate: 'sum', property: 'amount', rows: 2, value: 8000 });
  assert.equal(pv.computedAt, '2026-12-20T13:00:00.000Z');

  const cr = engine.evaluate('conversion_rate');
  assert.equal(cr.value, 3 / 5);
  assert.equal(cr.inputs['conversion_rate.numerator'].value, 3);
  assert.equal(cr.inputs['conversion_rate.denominator'].value, 5);

  // won revenue 18700 / distinct companies with a won deal (c1, c2; d7 has none) = 9350
  assert.equal(engine.evaluate('customer_lifetime_value').value, 9350);
  // non-draft spend 1500 / acquisitions 4
  assert.equal(engine.evaluate('cost_per_acquisition').value, 375);
});

test('ratios with a zero or empty denominator return null instead of Infinity/NaN', () => {
  const now = fixedClock();
  const engine = new MetricEngine(new OntologyStore(seedRegistry(undefined, { now }), { now }), { now });
  for (const m of ['conversion_rate', 'customer_lifetime_value', 'cost_per_acquisition']) assert.equal(engine.evaluate(m).value, null, m);
  assert.equal(engine.evaluate('pipeline_value').value, 0);
});

test('scope narrows every term on that type and is validated; it cannot widen the metric', () => {
  const { engine } = make();
  assert.equal(engine.evaluate('pipeline_value', { scope: { Deal: { owner: 'ann' } } }).value, 5000);
  // A scope cannot bring closed deals back into pipeline value.
  assert.equal(engine.evaluate('pipeline_value', { scope: { Deal: { stage: 'closed_won' } } }).value, 0);
  assert.equal(engine.evaluate('conversion_rate', { scope: { Lead: { owner: 'bob' } } }).value, 0.5);
  assert.throws(() => engine.evaluate('pipeline_value', { scope: { Deal: { nope: 1 } } }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { scope: { Ghost: {} } }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { scope: [] }), code('invalid_query'));
  assert.throws(() => engine.evaluate('nope'), code('not_found'));
});

test('group-by splits each term by the property, keeps missing keys as null and sorts keys', () => {
  const { engine } = make();
  const pv = engine.evaluate('pipeline_value', { groupBy: 'owner' });
  assert.equal(pv.value, 8000);
  assert.deepEqual(pv.groups, [{ key: 'ann', value: 5000 }, { key: 'bob', value: 3000 }]);

  const cr = engine.evaluate('conversion_rate', { groupBy: 'owner' });
  assert.deepEqual(cr.groups, [{ key: 'ann', value: 0.5 }, { key: 'bob', value: 0.5 }, { key: null, value: 1 }]);

  const clv = engine.evaluate('customer_lifetime_value', { groupBy: 'owner' });
  // ann: 10700 won / companies {c1} = 10700; bob: 8000 / {c1,c2} = 4000
  assert.deepEqual(clv.groups, [{ key: 'ann', value: 10700 }, { key: 'bob', value: 4000 }]);

  const cpa = engine.evaluate('cost_per_acquisition', { groupBy: 'channel' });
  assert.deepEqual(cpa.groups, [{ key: 'ads', value: 400 }, { key: 'email', value: 300 }]);

  assert.throws(() => engine.evaluate('pipeline_value', { groupBy: 'channel' }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { groupBy: '' }), code('invalid_query'));
});

test('formula metrics combine other governed metrics, including per group', () => {
  const { s, engine } = make();
  const reg = s.registry;
  reg.registerMetric({ name: 'won_revenue', description: 'Sum of closed_won deal amounts.', unit: 'currency',
    computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'sum', property: 'amount', where: { stage: 'closed_won' } } });
  reg.registerMetric({ name: 'won_deals', description: 'Number of closed_won deals.',
    computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'count', where: { stage: 'closed_won' } } });
  reg.registerMetric({ name: 'avg_won_deal', description: 'Won revenue per won deal.', unit: 'currency',
    computation: { kind: 'formula', op: 'div', left: 'won_revenue', right: 'won_deals' } });
  reg.registerMetric({ name: 'forecast_total', description: 'Pipeline plus won revenue.', unit: 'currency',
    computation: { kind: 'formula', op: 'add', left: 'pipeline_value', right: 'won_revenue' } });

  const avg = engine.evaluate('avg_won_deal');
  assert.equal(avg.value, 18700 / 4);
  assert.equal(avg.inputs.won_revenue.value, 18700);
  assert.equal(avg.inputs.won_deals.value, 4);

  const ft = engine.evaluate('forecast_total', { groupBy: 'owner' });
  assert.equal(ft.value, 8000 + 18700);
  // A group absent on one side counts as that side's empty value (0 for sums).
  assert.deepEqual(ft.groups, [{ key: 'ann', value: 5000 + 10700 }, { key: 'bob', value: 3000 + 8000 }]);

  assert.deepEqual(engine.dependencies('forecast_total'), {
    metrics: ['pipeline_value', 'won_revenue'], objectTypes: ['Deal'], properties: ['Deal.amount', 'Deal.stage'],
  });
  assert.deepEqual(engine.dependencies('customer_lifetime_value').properties, ['Deal.amount', 'Deal.companyId', 'Deal.stage']);
});

test('a changed definition changes the answer everywhere and the result reports the new version; deprecation warns', () => {
  const { s, engine } = make();
  s.registry.updateMetric('pipeline_value', {
    computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'sum', property: 'amount', where: { stage: { in: ['negotiation'] } } },
  }, 'only late-stage deals');
  const r = engine.evaluate('pipeline_value');
  assert.equal(r.value, 3000);
  assert.equal(r.version, 2);
  assert.deepEqual(r.warnings, []);
  s.registry.registerMetric({ name: 'pipeline_value_v2', description: 'x', computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'count' } });
  s.registry.deprecateMetric('pipeline_value', 'renamed', 'pipeline_value_v2');
  assert.match(engine.evaluate('pipeline_value').warnings[0], /deprecated: renamed \(use pipeline_value_v2\)/);
});

test('results follow store writes and report the store revision; evaluateMany is bounded', () => {
  const { s, engine } = make();
  const before = engine.evaluate('pipeline_value', { explain: false });
  assert.equal(before.inputs, undefined);
  s.patchObject('Deal', 'd1', { stage: 'closed_won' });
  const after = engine.evaluate('pipeline_value');
  assert.equal(after.value, 3000);
  assert.equal(after.storeRevision, before.storeRevision + 1);
  const many = engine.evaluateMany(['pipeline_value', 'conversion_rate']);
  assert.deepEqual(many.map((m) => m.metric), ['pipeline_value', 'conversion_rate']);
  assert.throws(() => engine.evaluateMany([]), code('invalid_query'));
  assert.throws(() => engine.evaluateMany(Array(51).fill('pipeline_value')), code('invalid_query'));
  assert.throws(() => new MetricEngine({}), TypeError);
});

test('option and aggregate hardening: bad scope/groupBy shapes, explain:false, unknown aggregate, unknown metric', () => {
  const { engine } = make();
  assert.throws(() => engine.evaluate('pipeline_value', { scope: [] }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { scope: null }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { groupBy: '' }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { groupBy: 42 }), code('invalid_query'));
  assert.throws(() => engine.evaluate('pipeline_value', { groupBy: 'nope' }), code('invalid_query'));
  assert.throws(() => engine.evaluate('no_such_metric'), code('not_found'));
  assert.throws(() => engine.dependencies('no_such_metric'), code('not_found'));
  assert.throws(() => aggregateRows([{ data: { a: 1 } }], 'median', 'a'), code('invalid_definition'));
  const r = engine.evaluate('pipeline_value', { explain: false });
  assert.equal(r.inputs, undefined);
  assert.equal(typeof r.value, 'number');
  assert.equal(r.groups, undefined);
});

test('aggregateRows: sum/avg skip non-numeric and non-finite values', () => {
  const rows = [{ data: { a: 2 } }, { data: { a: '5' } }, { data: { a: NaN } }, { data: { a: Infinity } }, { data: { a: 4 } }];
  assert.equal(aggregateRows(rows, 'sum', 'a'), 6);
  assert.equal(aggregateRows(rows, 'avg', 'a'), 3);
  assert.equal(aggregateRows([{ data: { a: 'x' } }], 'avg', 'a'), null);
  assert.equal(aggregateRows([{ data: { a: 'x' } }], 'sum', 'a'), 0);
});

test('aggregateRows: min/max skip NaN instead of letting it stick', () => {
  const rows = [{ data: { a: NaN } }, { data: { a: 3 } }, { data: { a: 1 } }];
  assert.equal(aggregateRows(rows, 'min', 'a'), 1);
  assert.equal(aggregateRows(rows, 'max', 'a'), 3);
  assert.equal(aggregateRows([{ data: { a: NaN } }], 'min', 'a'), null);
});

test('applyOp: non-finite results become null; unknown op still throws', () => {
  assert.equal(applyOp('add', 1, 2), 3);
  assert.equal(applyOp('mul', 1e308, 10), null);
  assert.equal(applyOp('sub', Infinity, Infinity), null);
  assert.equal(applyOp('add', NaN, 1), null);
  assert.equal(applyOp('div', 1, 0), null);
  assert.equal(applyOp('add', '1', 2), null);
  assert.throws(() => applyOp('pow', 1, 2), code('invalid_definition'));
});

test('compareKeys: NaN sorts last among numbers, null after all, 1 vs "1" is deterministic', () => {
  assert.deepEqual([NaN, 3, 1, NaN, 2].sort(compareKeys), [1, 2, 3, NaN, NaN]);
  assert.deepEqual([null, NaN, 1].sort(compareKeys), [1, NaN, null]);
  assert.equal(compareKeys(NaN, NaN), 0);
  assert.equal(compareKeys(1, 1), 0);
  assert.equal(compareKeys(1, '1'), -compareKeys('1', 1));
  assert.notEqual(compareKeys(1, '1'), 0);
});

test('aggregateRows: sum/avg return null when finite inputs overflow', () => {
  const rows = [{ data: { a: Number.MAX_VALUE } }, { data: { a: Number.MAX_VALUE } }];
  assert.equal(aggregateRows(rows, 'sum', 'a'), null);
  assert.equal(aggregateRows(rows, 'avg', 'a'), Number.MAX_VALUE);
});

test('divide: overflowing quotients and zero denominators return null', () => {
  assert.equal(divide(Number.MAX_VALUE, 1e-10), null);
  assert.equal(divide(1, 0), null);
  assert.equal(divide('1', 2), null);
  assert.equal(divide(9, 3), 3);
});

test('aggregateRows: min/max over mixed number/string values are independent of row order', () => {
  const a = [{ data: { a: 'x' } }, { data: { a: 5 } }, { data: { a: 2 } }];
  const b = [...a].reverse();
  for (const rows of [a, b]) {
    assert.equal(aggregateRows(rows, 'min', 'a'), 2);
    assert.equal(aggregateRows(rows, 'max', 'a'), 5);
  }
  assert.equal(aggregateRows([{ data: { a: 'b' } }, { data: { a: 'a' } }], 'min', 'a'), 'a');
});

test('aggregateRows: count_distinct tells distinct object values apart', () => {
  const rows = [{ data: { a: { x: 1 } } }, { data: { a: { x: 2 } } }, { data: { a: { x: 1 } } }];
  assert.equal(aggregateRows(rows, 'count_distinct', 'a'), 2);
});

test('aggregateRows: count_distinct ignores object key order', () => {
  const rows = [{ data: { a: { x: 1, y: { p: 1, q: 2 } } } }, { data: { a: { y: { q: 2, p: 1 }, x: 1 } } }, { data: { a: [1, 2] } }, { data: { a: [2, 1] } }];
  assert.equal(aggregateRows(rows, 'count_distinct', 'a'), 3);
});

test('aggregateRows: sum/avg survive intermediate overflow that cancels out', () => {
  const rows = [1e308, 1e308, -1e308].map((a) => ({ data: { a } }));
  assert.equal(aggregateRows(rows, 'sum', 'a'), 1e308);
  assert.equal(aggregateRows(rows, 'avg', 'a'), 1e308 / 3);
  assert.equal(aggregateRows([1e308, 1e308].map((a) => ({ data: { a } })), 'sum', 'a'), null);
});

test('groupBy puts rows without the property in a trailing null group', () => {
  const { engine } = make();
  const r = engine.evaluate('pipeline_value', { groupBy: 'owner' });
  assert.deepEqual(r.groups.map((g) => g.key), ['ann', 'bob']);
  const leads = engine.evaluate('conversion_rate', { groupBy: 'owner' });
  assert.equal(leads.groups.at(-1).key, null);
  assert.deepEqual(leads.groups.map((g) => g.key), ['ann', 'bob', null]);
});

test('aggregateRows: count_distinct separates 1 from "1", true from "true", and ignores null/undefined', () => {
  const vals = [1, '1', true, 'true', 1, null, undefined, [{ b: 1, a: 2 }], [{ a: 2, b: 1 }]];
  const rows = vals.map((a) => ({ data: { a } }));
  assert.equal(aggregateRows(rows, 'count_distinct', 'a'), 5);
});

test('groupBy on a json property is rejected', () => {
  const now = fixedClock();
  const reg = seedRegistry(undefined, { now });
  reg.registerObjectType({ name: 'Doc', primaryKey: 'id', properties: { id: { type: 'string' }, meta: { type: 'json' } } });
  reg.registerMetric({ name: 'doc_count', description: 'Docs', computation: { kind: 'aggregate', objectType: 'Doc', aggregate: 'count' } });
  const s = new OntologyStore(reg, { now });
  s.upsertObject('Doc', { id: 'a', meta: { x: 1 } });
  const engine = new MetricEngine(s);
  assert.throws(() => engine.evaluate('doc_count', { groupBy: 'meta' }), code('invalid_query'));
  assert.equal(engine.evaluate('doc_count').value, 1);
});

test('groupBy honours scope: groups come only from rows the scope keeps, and unrelated scope types are inert', () => {
  const { engine } = make();
  const r = engine.evaluate('pipeline_value', { groupBy: 'owner', scope: { Deal: { owner: 'ann' } } });
  assert.deepEqual(r.groups, [{ key: 'ann', value: 5000 }]);
  const same = engine.evaluate('pipeline_value', { scope: { Campaign: { channel: 'ads' } } });
  assert.equal(same.value, engine.evaluate('pipeline_value').value);
});

test('aggregateRows: avg of several MAX_VALUE inputs stays representable while sum is null', () => {
  const rows = [1, 2, 3].map(() => ({ data: { a: Number.MAX_VALUE } }));
  assert.equal(aggregateRows(rows, 'sum', 'a'), null);
  assert.ok(Math.abs(aggregateRows(rows, 'avg', 'a') / Number.MAX_VALUE - 1) < 1e-12);
  const neg = [-Number.MAX_VALUE, -Number.MAX_VALUE].map((a) => ({ data: { a } }));
  assert.equal(aggregateRows(neg, 'avg', 'a'), -Number.MAX_VALUE);
});

test('aggregateRows: min/max skip +/-Infinity like sum/avg do', () => {
  const rows = [Infinity, 3, -Infinity, 7].map((a) => ({ data: { a } }));
  assert.equal(aggregateRows(rows, 'min', 'a'), 3);
  assert.equal(aggregateRows(rows, 'max', 'a'), 7);
  assert.equal(aggregateRows([Infinity, -Infinity].map((a) => ({ data: { a } })), 'max', 'a'), null);
});

test('aggregateRows: empty input yields count 0 and null for numeric aggregates', () => {
  assert.equal(aggregateRows([], 'count'), 0);
  assert.equal(aggregateRows([], 'min', 'value'), null);
  assert.equal(aggregateRows([], 'avg', 'value'), null);
});

test('applyOp/divide: non-numbers, zero divisors and overflow give null; unknown op throws', () => {
  assert.equal(divide(1, 0), null);
  assert.equal(divide('1', 2), null);
  assert.equal(applyOp('mul', Number.MAX_VALUE, 2), null);
  assert.equal(applyOp('add', 2, 3), 5);
  assert.equal(applyOp('sub', null, 3), null);
  assert.throws(() => applyOp('pow', 1, 2), OntologyError);
});

test('aggregateRows: empty row set gives count 0 and null for value aggregates', () => {
  assert.equal(aggregateRows([], 'count'), 0);
  assert.equal(aggregateRows([], 'sum', 'a'), 0);
  for (const agg of ['avg', 'min', 'max']) assert.equal(aggregateRows([], agg, 'a'), null);
  assert.equal(aggregateRows([], 'count_distinct', 'a'), 0);
});

test('aggregateRows: unknown aggregate throws invalid_definition', () => {
  assert.throws(() => aggregateRows([{ data: { a: 1 } }], 'median', 'a'), code('invalid_definition'));
});

test('compareKeys: strings sort lexically, booleans sort false before true, infinities bracket finite numbers', () => {
  assert.deepEqual(['b', 'a', 'c'].sort(compareKeys), ['a', 'b', 'c']);
  assert.deepEqual([true, false, null, true].sort(compareKeys), [false, true, true, null]);
  assert.deepEqual([Infinity, 5, -Infinity, 0].sort(compareKeys), [-Infinity, 0, 5, Infinity]);
  assert.equal(compareKeys(Infinity, Infinity), 0);
});

test('aggregateRows: count_distinct ignores missing values and rejects unknown aggregates', () => {
  const rows = [{ data: { s: 'a' } }, { data: { s: 'a' } }, { data: { s: 'b' } }, { data: {} }, { data: { s: null } }];
  assert.equal(aggregateRows(rows, 'count_distinct', 's'), 2);
  assert.equal(aggregateRows(rows, 'count'), 5);
  assert.throws(() => aggregateRows(rows, 'median', 's'), code('invalid_definition'));
});

test('aggregateRows: min/max over pure string columns use lexical order and ignore nulls', () => {
  const rows = [{ data: { s: 'pear' } }, { data: { s: null } }, { data: { s: 'apple' } }, { data: {} }, { data: { s: 'zed' } }];
  assert.equal(aggregateRows(rows, 'min', 's'), 'apple');
  assert.equal(aggregateRows(rows, 'max', 's'), 'zed');
});

test('aggregateRows: count_distinct ignores missing values; unknown aggregate throws', () => {
  const rows = [{ data: { x: 'a' } }, { data: { x: 'a' } }, { data: { x: 'b' } }, { data: {} }, { data: { x: null } }];
  assert.equal(aggregateRows(rows, 'count_distinct', 'x'), 2);
  assert.equal(aggregateRows(rows, 'count'), 5);
  assert.throws(() => aggregateRows(rows, 'median', 'x'), code('invalid_definition'));
});

test('aggregateRows: min/max on strings, mixed columns prefer numbers, null/NaN/Infinity skipped', () => {
  const r = (v) => ({ data: { a: v } });
  assert.equal(aggregateRows([r('b'), r('a'), r('c')], 'min', 'a'), 'a');
  assert.equal(aggregateRows([r('b'), r('a'), r('c')], 'max', 'a'), 'c');
  assert.equal(aggregateRows([r('z'), r(3), r(7)], 'max', 'a'), 7);
  assert.equal(aggregateRows([r('z'), r(3), r(7)], 'min', 'a'), 3);
  assert.equal(aggregateRows([r(NaN), r(Infinity), r(null)], 'max', 'a'), null);
  assert.equal(aggregateRows([r(null), r(undefined), r(2)], 'count_distinct', 'a'), 1);
  assert.throws(() => aggregateRows([r(1)], 'median', 'a'), code('invalid_definition'));
});

test('count_distinct: objects compare structurally regardless of key order, and differ by content', () => {
  const row = (v) => ({ data: { a: v } });
  const rows = [row({ x: 1, y: 2 }), row({ y: 2, x: 1 }), row({ x: 1, y: 3 }), row(1), row('1'), row(null)];
  assert.equal(aggregateRows(rows, 'count_distinct', 'a'), 4);
});

test('aggregateRows: min/max over strings only and over all-null columns', () => {
  const rows = [{ data: { s: 'b' } }, { data: { s: 'a' } }, { data: { s: 'c' } }, { data: {} }];
  assert.equal(aggregateRows(rows, 'min', 's'), 'a');
  assert.equal(aggregateRows(rows, 'max', 's'), 'c');
  assert.equal(aggregateRows([{ data: { s: null } }], 'max', 's'), null);
  assert.equal(aggregateRows([{ data: { n: Infinity } }, { data: { n: 4 } }], 'min', 'n'), 4);
});

test('aggregateRows: sum and avg ignore null and missing values', () => {
  const rows = [{ data: { n: 2 } }, { data: { n: null } }, { data: {} }, { data: { n: 4 } }];
  assert.equal(aggregateRows(rows, 'sum', 'n'), 6);
  assert.equal(aggregateRows(rows, 'avg', 'n'), 3);
});
