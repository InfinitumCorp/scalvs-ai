// Ontology metric engine: evaluates governed metrics over an OntologyStore.
//
// Each metric has exactly one canonical computation in the registry (aggregate,
// ratio or formula). This module is the single place that turns that definition
// into a number, so every caller (UI, API, AI agents) gets the same answer for
// "pipeline value" or "conversion rate". Callers can only narrow the data
// (scope filters per object type) and group the result by a property; they can
// never change how the metric is computed.
//
// Server-only, erasable TypeScript (runs under Node type stripping).

import { OntologyError, matchesFilter } from './registry.ts';
import type { AggregateTerm, Filter, Metric, MetricComputation, Primitive } from './registry.ts';
import { OntologyStore } from './store.ts';
import type { ObjectRecord } from './store.ts';

export type GroupKey = Primitive;

export interface EvaluateOptions {
  /**
   * Extra filters per object type, ANDed with the metric's own where clause on
   * every term over that type (e.g. { Deal: { owner: 'ann' } }). Narrows only.
   */
  scope?: Record<string, Filter>;
  /** Property to group by. Every term the metric reads must have it. */
  groupBy?: string;
  /** Include each term's raw input values in the result (default true). */
  explain?: boolean;
}

export interface TermResult {
  objectType: string;
  aggregate: string;
  property?: string;
  rows: number;
  value: number | string | null;
}

export interface GroupResult {
  key: GroupKey;
  value: number | string | null;
}

export interface MetricResult {
  metric: string;
  version: number;
  unit?: string;
  owner?: string;
  description: string;
  value: number | string | null;
  groupBy?: string;
  groups?: GroupResult[];
  /** Leaf inputs (aggregate terms and referenced metrics) for the ungrouped value. */
  inputs?: Record<string, TermResult | number | string | null>;
  warnings: string[];
  storeRevision: number;
  computedAt: string;
}

/** Formula metrics may nest; this bounds evaluation depth (the registry already forbids cycles). */
export const MAX_FORMULA_DEPTH = 16;

const NULL_KEY = '\u0000null';
function keyOf(v: unknown): string {
  if (v === undefined || v === null) return NULL_KEY;
  // String(obj) is '[object Object]' for every object, which would collapse distinct values.
  if (typeof v === 'object') {
    try { return `object:${JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x))}`; } catch { return `object:${String(v)}`; }
  }
  return `${typeof v}:${String(v)}`;
}

export function compareKeys(a: GroupKey, b: GroupKey): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') {
    // NaN (or equal infinities) would make a - b NaN and break sort consistency; order NaN last.
    if (Number.isNaN(a) || Number.isNaN(b)) return Number.isNaN(a) ? (Number.isNaN(b) ? 0 : 1) : -1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  // Different types: order by type first. Comparing String(a) to String(b) across number/string pairs is not
  // transitive (9 < 10 numerically, "10" < "1a", "1a" < "9"), which makes Array.sort order unspecified.
  if (typeof a !== typeof b) return typeof a < typeof b ? -1 : 1;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** sum/avg ignore non-numeric and non-finite values instead of string-concatenating or propagating NaN. */
function finiteNumbers(values: unknown[]): number[] {
  return values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
}

/** Sum finite numbers; an intermediate overflow that later cancels out (1e308 + 1e308 - 1e308) is retried at half scale. */
function safeSum(nums: number[]): number | null {
  const t = nums.reduce((s, v) => s + v, 0);
  if (Number.isFinite(t)) return t;
  const half = nums.reduce((s, v) => s + v / 2, 0) * 2;
  return Number.isFinite(half) ? half : null;
}

/** Apply one aggregate to the values of the rows. Missing values are ignored (count counts rows). */
export function aggregateRows(rows: ObjectRecord[], aggregate: string, property?: string): number | string | null {
  if (aggregate === 'count') return rows.length;
  const values = rows.map((r) => r.data[property as string]).filter((v) => v !== undefined && v !== null);
  switch (aggregate) {
    case 'count_distinct': return new Set(values.map(keyOf)).size;
    // Summing finite values can still overflow to Infinity; report that as null like formula ops do.
    case 'sum': return safeSum(finiteNumbers(values));
    case 'avg': { const nums = finiteNumbers(values); if (!nums.length) return null; const t = safeSum(nums); if (t !== null) return divide(t, nums.length); const k = Math.ceil(Math.log2(nums.length)); const m = (nums.reduce((acc, v) => acc + v * 2 ** -k, 0) / nums.length) * 2 ** k; return Number.isFinite(m) ? m : null; }
    case 'min':
    case 'max': {
      // NaN never compares true, so it would stick as the result; skip it. Infinity is skipped too
      // (like sum/avg) so a bad value cannot leak as the metric result.
      // Mixed number/string columns: < and > across types are always false (order-dependent), so numbers win.
      const nonNan = values.filter((v) => !(typeof v === 'number' && !Number.isFinite(v)));
      const nums = nonNan.filter((v) => typeof v === 'number');
      const cmp = nums.length ? nums : nonNan.filter((v) => typeof v === 'string');
      if (!cmp.length) return null;
      let best = cmp[0] as number | string;
      for (const v of cmp) if (aggregate === 'min' ? (v as number | string) < best : (v as number | string) > best) best = v as number | string;
      return best;
    }
    default: throw new OntologyError('invalid_definition', `unknown aggregate ${aggregate}`);
  }
}

export function divide(a: unknown, b: unknown): number | null {
  if (typeof a !== 'number' || typeof b !== 'number' || b === 0) return null;
  const r = a / b;
  return Number.isFinite(r) ? r : null;
}

/** Non-finite results (overflow, Infinity - Infinity, NaN inputs) become null rather than leaking NaN/Infinity. */
export function applyOp(op: string, a: unknown, b: unknown): number | null {
  if (typeof a !== 'number' || typeof b !== 'number') return null;
  let r: number | null;
  switch (op) {
    case 'add': r = a + b; break;
    case 'sub': r = a - b; break;
    case 'mul': r = a * b; break;
    case 'div': r = divide(a, b); break;
    default: throw new OntologyError('invalid_definition', `unknown formula op ${op}`);
  }
  return r !== null && Number.isFinite(r) ? r : null;
}

type Grouped = Map<string, { key: GroupKey; value: number | string | null }>;

export class MetricEngine {
  readonly store: OntologyStore;
  #now: () => Date;

  constructor(store: OntologyStore, options: { now?: () => Date } = {}) {
    if (!(store instanceof OntologyStore)) throw new TypeError('MetricEngine needs an OntologyStore');
    this.store = store;
    this.#now = options.now ?? (() => new Date());
  }

  #metric(name: string): Metric {
    const m = this.store.registry.getMetric(name);
    if (!m) throw new OntologyError('not_found', `unknown metric ${name}`);
    return m;
  }

  /** Every aggregate term a metric reads, through formula references. */
  terms(name: string, depth = 0): AggregateTerm[] {
    if (depth > MAX_FORMULA_DEPTH) throw new OntologyError('invalid_definition', `metric ${name} nests deeper than ${MAX_FORMULA_DEPTH}`);
    const c = this.#metric(name).computation;
    if (c.kind === 'aggregate') return [c];
    if (c.kind === 'ratio') return [c.numerator, c.denominator];
    return [...this.terms(c.left, depth + 1), ...this.terms(c.right, depth + 1)];
  }

  /** Object types (and properties) a metric depends on; used for lineage and impact analysis. */
  dependencies(name: string): { metrics: string[]; objectTypes: string[]; properties: string[] } {
    const metrics = new Set<string>();
    const walk = (n: string, depth: number) => {
      if (depth > MAX_FORMULA_DEPTH) throw new OntologyError('invalid_definition', `metric ${name} nests deeper than ${MAX_FORMULA_DEPTH}`);
      const c = this.#metric(n).computation;
      if (c.kind === 'formula') for (const d of [c.left, c.right]) { metrics.add(d); walk(d, depth + 1); }
    };
    walk(name, 0);
    const types = new Set<string>();
    const props = new Set<string>();
    const collectWhere = (type: string, f: Filter | undefined) => {
      if (!f) return;
      for (const [k, v] of Object.entries(f)) {
        if (k === '$or' || k === '$and') (v as Filter[]).forEach((s) => collectWhere(type, s));
        else if (k === '$not') collectWhere(type, v as Filter);
        else props.add(`${type}.${k}`);
      }
    };
    for (const t of this.terms(name)) {
      types.add(t.objectType);
      if (t.property) props.add(`${t.objectType}.${t.property}`);
      collectWhere(t.objectType, t.where);
    }
    return { metrics: [...metrics].sort(), objectTypes: [...types].sort(), properties: [...props].sort() };
  }

  #checkOptions(name: string, options: EvaluateOptions) {
    const reg = this.store.registry;
    if (options.scope !== undefined) {
      if (options.scope === null || typeof options.scope !== 'object' || Array.isArray(options.scope)) {
        throw new OntologyError('invalid_query', 'scope must be an object of objectType -> filter');
      }
      for (const [type, filter] of Object.entries(options.scope)) {
        if (!reg.getObjectType(type)) throw new OntologyError('invalid_query', `scope: unknown object type ${type}`);
        // Validates property names / shape; throws invalid_query.
        this.store.scan(type, filter);
      }
    }
    if (options.groupBy !== undefined) {
      if (typeof options.groupBy !== 'string' || !options.groupBy) throw new OntologyError('invalid_query', 'groupBy must be a property name');
      const missing = [...new Set(this.terms(name).map((t) => t.objectType))]
        .filter((type) => !Object.hasOwn(reg.getObjectType(type)!.properties, options.groupBy as string));
      if (missing.length) {
        throw new OntologyError('invalid_query', `cannot group ${name} by ${options.groupBy}`, missing.map((t) => `${t} has no property ${options.groupBy}`));
      }
      const jsonTypes = [...new Set(this.terms(name).map((t) => t.objectType))]
        .filter((type) => reg.getObjectType(type)!.properties[options.groupBy as string].type === 'json');
      if (jsonTypes.length) throw new OntologyError('invalid_query', `cannot group by json property ${options.groupBy}`);
    }
  }

  #rows(term: AggregateTerm, options: EvaluateOptions): ObjectRecord[] {
    const scope = options.scope?.[term.objectType];
    return this.store.scan(term.objectType, term.where).filter((r) => matchesFilter(r.data, scope));
  }

  #termGrouped(term: AggregateTerm, options: EvaluateOptions, groupBy: string): Grouped {
    const buckets = new Map<string, { key: GroupKey; rows: ObjectRecord[] }>();
    for (const r of this.#rows(term, options)) {
      const raw = r.data[groupBy];
      const k = keyOf(raw);
      let b = buckets.get(k);
      if (!b) { b = { key: (raw ?? null) as GroupKey, rows: [] }; buckets.set(k, b); }
      b.rows.push(r);
    }
    const out: Grouped = new Map();
    for (const [k, b] of buckets) out.set(k, { key: b.key, value: aggregateRows(b.rows, term.aggregate, term.property) });
    return out;
  }

  /** Combine two grouped results key by key; a group missing on one side uses that side's empty value. */
  #combine(left: Grouped, right: Grouped, emptyLeft: unknown, emptyRight: unknown, f: (a: unknown, b: unknown) => number | null): Grouped {
    const out: Grouped = new Map();
    for (const k of new Set([...left.keys(), ...right.keys()])) {
      const key = (left.get(k) ?? right.get(k))!.key;
      out.set(k, { key, value: f(left.has(k) ? left.get(k)!.value : emptyLeft, right.has(k) ? right.get(k)!.value : emptyRight) });
    }
    return out;
  }

  #emptyTerm(term: AggregateTerm) {
    return aggregateRows([], term.aggregate, term.property);
  }

  #emptyValue(c: MetricComputation, depth: number): unknown {
    if (c.kind === 'aggregate') return this.#emptyTerm(c);
    if (c.kind === 'ratio') return divide(this.#emptyTerm(c.numerator), this.#emptyTerm(c.denominator));
    if (depth > MAX_FORMULA_DEPTH) return null;
    return applyOp(c.op, this.#emptyValue(this.#metric(c.left).computation, depth + 1), this.#emptyValue(this.#metric(c.right).computation, depth + 1));
  }

  #grouped(name: string, options: EvaluateOptions, groupBy: string, depth: number): Grouped {
    if (depth > MAX_FORMULA_DEPTH) throw new OntologyError('invalid_definition', `metric ${name} nests deeper than ${MAX_FORMULA_DEPTH}`);
    const c = this.#metric(name).computation;
    if (c.kind === 'aggregate') return this.#termGrouped(c, options, groupBy);
    if (c.kind === 'ratio') {
      return this.#combine(this.#termGrouped(c.numerator, options, groupBy), this.#termGrouped(c.denominator, options, groupBy),
        this.#emptyTerm(c.numerator), this.#emptyTerm(c.denominator), divide);
    }
    const l = this.#metric(c.left).computation;
    const r = this.#metric(c.right).computation;
    return this.#combine(this.#grouped(c.left, options, groupBy, depth + 1), this.#grouped(c.right, options, groupBy, depth + 1),
      this.#emptyValue(l, depth + 1), this.#emptyValue(r, depth + 1), (a, b) => applyOp(c.op, a, b));
  }

  #value(name: string, options: EvaluateOptions, inputs: Record<string, TermResult | number | string | null>, prefix: string, depth: number): number | string | null {
    if (depth > MAX_FORMULA_DEPTH) throw new OntologyError('invalid_definition', `metric ${name} nests deeper than ${MAX_FORMULA_DEPTH}`);
    const c = this.#metric(name).computation;
    const term = (t: AggregateTerm, label: string) => {
      const rows = this.#rows(t, options);
      const value = aggregateRows(rows, t.aggregate, t.property);
      inputs[label] = { objectType: t.objectType, aggregate: t.aggregate, ...(t.property ? { property: t.property } : {}), rows: rows.length, value };
      return value;
    };
    if (c.kind === 'aggregate') return term(c, prefix || name);
    if (c.kind === 'ratio') {
      const n = term(c.numerator, `${prefix || name}.numerator`);
      const d = term(c.denominator, `${prefix || name}.denominator`);
      return divide(n, d);
    }
    const a = this.#value(c.left, options, inputs, c.left, depth + 1);
    const b = this.#value(c.right, options, inputs, c.right, depth + 1);
    if (!prefix) { inputs[c.left] ??= a; inputs[c.right] ??= b; }
    return applyOp(c.op, a, b);
  }

  /** Evaluate one governed metric, optionally scoped and grouped. */
  evaluate(name: string, options: EvaluateOptions = {}): MetricResult {
    const def = this.#metric(name);
    this.#checkOptions(name, options);
    const warnings: string[] = [];
    if (def.deprecated) warnings.push(`metric ${name} is deprecated: ${def.deprecated.reason}${def.deprecated.replacedBy ? ` (use ${def.deprecated.replacedBy})` : ''}`);
    const inputs: Record<string, TermResult | number | string | null> = {};
    const value = this.#value(name, options, inputs, '', 0);
    const result: MetricResult = {
      metric: def.name,
      version: def.version,
      ...(def.unit ? { unit: def.unit } : {}),
      ...(def.owner ? { owner: def.owner } : {}),
      description: def.description,
      value,
      warnings,
      storeRevision: this.store.revision,
      computedAt: this.#now().toISOString(),
    };
    if (options.explain ?? true) result.inputs = inputs;
    if (options.groupBy !== undefined) {
      result.groupBy = options.groupBy;
      result.groups = [...this.#grouped(name, options, options.groupBy, 0).values()]
        .map((g) => ({ key: g.key, value: g.value }))
        .sort((a, b) => compareKeys(a.key, b.key));
    }
    return result;
  }

  /** Evaluate several metrics against the same store state. */
  evaluateMany(names: string[], options: EvaluateOptions = {}): MetricResult[] {
    if (!Array.isArray(names) || !names.length) throw new OntologyError('invalid_query', 'names must be a non-empty array');
    if (names.length > 50) throw new OntologyError('invalid_query', 'at most 50 metrics per request');
    return names.map((n) => this.evaluate(n, options));
  }
}
