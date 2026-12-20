// SCALVS.ai Ontology registry (Databricks "Unity Ontology" / Unity Catalog style).
//
// Define once how business data connects and how metrics are calculated, so AI
// agents stop guessing where to look and how to compute answers. The registry
// holds three governed kinds of definition:
//   - Object Types: typed properties, one primary key, tags, schema version,
//     deprecation. Every write is validated against the type (validateObject).
//   - Link Types: typed, directional or undirected relations between two object
//     types, with a cardinality.
//   - Metric Definitions: named KPIs with exactly one canonical computation,
//     written as data (aggregate / ratio / formula) so they can be stored,
//     audited and evaluated the same way everywhere.
// Every change bumps the definition's version and is recorded in its history.
// Definitions are plain JSON (toJSON / fromJSON) so they persist anywhere.
//
// Server-only: lives under api/ (src/ is copied to the public dist/). Uses only
// erasable TypeScript syntax so Node runs it directly (type stripping).

export type PropertyType = 'string' | 'number' | 'integer' | 'boolean' | 'timestamp' | 'enum' | 'json';
export type Cardinality = 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';
export type Aggregate = 'sum' | 'avg' | 'min' | 'max' | 'count' | 'count_distinct';
export type Primitive = string | number | boolean | null;

export interface PropertyDef {
  type: PropertyType;
  required?: boolean;
  description?: string;
  /** Allowed values when type is 'enum'. */
  values?: string[];
  min?: number;
  max?: number;
  /** Personal data: column-level policies may hide it (see actions/policies). */
  pii?: boolean;
}

export interface Deprecation {
  reason: string;
  replacedBy?: string;
  at: string;
}

export interface HistoryEntry {
  version: number;
  at: string;
  change: string;
  breaking?: boolean;
}

interface Versioned {
  version: number;
  createdAt: string;
  updatedAt: string;
  history: HistoryEntry[];
  deprecated?: Deprecation;
}

export interface ObjectTypeInput {
  name: string;
  primaryKey: string;
  properties: Record<string, PropertyDef>;
  description?: string;
  tags?: string[];
  /** Property shown as the object's title (defaults to the primary key). */
  titleProperty?: string;
}
export interface ObjectType extends ObjectTypeInput, Versioned {}

export interface LinkTypeInput {
  name: string;
  source: string;
  target: string;
  cardinality: Cardinality;
  /** Defaults to true. Undirected links can be traversed from either end under the same name. */
  directional?: boolean;
  /** Optional name for traversing target -> source (e.g. works_at / employs). */
  inverseName?: string;
  description?: string;
  tags?: string[];
}
export interface LinkType extends LinkTypeInput, Versioned {}

/** Condition on one property. A bare primitive means { eq: value }. */
export interface Condition {
  eq?: Primitive;
  ne?: Primitive;
  in?: Primitive[];
  nin?: Primitive[];
  gt?: number | string;
  gte?: number | string;
  lt?: number | string;
  lte?: number | string;
  exists?: boolean;
}
/** Property conditions are ANDed; $or / $and / $not combine sub-filters. */
export interface Filter {
  [property: string]: Condition | Primitive | Filter[] | Filter | undefined;
  $or?: Filter[];
  $and?: Filter[];
  $not?: Filter;
}

export interface AggregateTerm {
  objectType: string;
  aggregate: Aggregate;
  /** Required for every aggregate except count. */
  property?: string;
  where?: Filter;
}

export type MetricComputation =
  | ({ kind: 'aggregate' } & AggregateTerm)
  | { kind: 'ratio'; numerator: AggregateTerm; denominator: AggregateTerm }
  | { kind: 'formula'; op: 'add' | 'sub' | 'mul' | 'div'; left: string; right: string };

export interface MetricInput {
  name: string;
  description: string;
  computation: MetricComputation;
  unit?: string;
  /** Accountable owner (team or person) for the definition. */
  owner?: string;
  tags?: string[];
}
export interface Metric extends MetricInput, Versioned {}

export interface OntologySnapshot {
  format: 'scalvs-ontology';
  formatVersion: 1;
  objectTypes: ObjectType[];
  linkTypes: LinkType[];
  metrics: Metric[];
}

export class OntologyError extends Error {
  code: string;
  details: string[];
  constructor(code: string, message: string, details: string[] = []) {
    super(details.length ? `${message}: ${details.join('; ')}` : message);
    this.name = 'OntologyError';
    this.code = code;
    this.details = details;
  }
}

const TYPE_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/;
const MEMBER_NAME = /^[a-z][A-Za-z0-9_]{0,63}$/;
const PROPERTY_TYPES: PropertyType[] = ['string', 'number', 'integer', 'boolean', 'timestamp', 'enum', 'json'];
const CARDINALITIES: Cardinality[] = ['one-to-one', 'one-to-many', 'many-to-one', 'many-to-many'];
const AGGREGATES: Aggregate[] = ['sum', 'avg', 'min', 'max', 'count', 'count_distinct'];
const NUMERIC_AGGREGATES: Aggregate[] = ['sum', 'avg', 'min', 'max'];
const FORMULA_OPS = ['add', 'sub', 'mul', 'div'];
const CONDITION_OPS = ['eq', 'ne', 'in', 'nin', 'gt', 'gte', 'lt', 'lte', 'exists'];
const MAX_PROPERTIES = 200;
const MAX_TAGS = 32;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isPrimitive = (v: unknown): v is Primitive =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const isNumericType = (t: PropertyType) => t === 'number' || t === 'integer';

function checkTags(tags: unknown, errors: string[]) {
  if (tags === undefined) return;
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || !tags.every((t) => typeof t === 'string' && /^[a-z0-9][a-z0-9:_.-]{0,63}$/.test(t))) {
    errors.push(`tags must be up to ${MAX_TAGS} lowercase strings (a-z 0-9 : _ . -)`);
  }
}

function checkPropertyDef(name: string, def: unknown, errors: string[]) {
  if (!MEMBER_NAME.test(name)) { errors.push(`property "${name}": name must match ${MEMBER_NAME}`); return; }
  if (!isPlainObject(def)) { errors.push(`property "${name}": definition must be an object`); return; }
  const p = def as unknown as PropertyDef;
  if (!PROPERTY_TYPES.includes(p.type)) errors.push(`property "${name}": type must be one of ${PROPERTY_TYPES.join(', ')}`);
  if (p.type === 'enum') {
    if (!Array.isArray(p.values) || !p.values.length || !p.values.every((v) => typeof v === 'string' && v.length > 0)
      || new Set(p.values).size !== p.values.length) {
      errors.push(`property "${name}": enum needs a non-empty list of distinct string values`);
    }
  } else if (p.values !== undefined) errors.push(`property "${name}": values is only allowed on enum properties`);
  for (const bound of ['min', 'max'] as const) {
    if (p[bound] === undefined) continue;
    if (!isNumericType(p.type) && p.type !== 'string') errors.push(`property "${name}": ${bound} only applies to number, integer or string`);
    else if (typeof p[bound] !== 'number' || !Number.isFinite(p[bound])) errors.push(`property "${name}": ${bound} must be a finite number`);
  }
  if (typeof p.min === 'number' && typeof p.max === 'number' && p.min > p.max) errors.push(`property "${name}": min is greater than max`);
  for (const flag of ['required', 'pii'] as const) {
    if (p[flag] !== undefined && typeof p[flag] !== 'boolean') errors.push(`property "${name}": ${flag} must be boolean`);
  }
  const allowed = ['type', 'required', 'description', 'values', 'min', 'max', 'pii'];
  for (const k of Object.keys(p)) if (!allowed.includes(k)) errors.push(`property "${name}": unknown field "${k}"`);
}

function checkValue(prop: string, def: PropertyDef, value: unknown, errors: string[]): unknown {
  switch (def.type) {
    case 'string':
      if (typeof value !== 'string') { errors.push(`${prop}: expected string`); return value; }
      if (def.min !== undefined && value.length < def.min) errors.push(`${prop}: shorter than ${def.min}`);
      if (def.max !== undefined && value.length > def.max) errors.push(`${prop}: longer than ${def.max}`);
      return value;
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value)) { errors.push(`${prop}: expected finite number`); return value; }
      if (def.type === 'integer' && !Number.isInteger(value)) errors.push(`${prop}: expected integer`);
      if (def.min !== undefined && value < def.min) errors.push(`${prop}: below minimum ${def.min}`);
      if (def.max !== undefined && value > def.max) errors.push(`${prop}: above maximum ${def.max}`);
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${prop}: expected boolean`);
      return value;
    case 'enum':
      if (typeof value !== 'string' || !def.values!.includes(value)) errors.push(`${prop}: expected one of ${def.values!.join(', ')}`);
      return value;
    case 'timestamp': {
      // Accept epoch milliseconds or an ISO-8601 string; store ISO-8601 (UTC).
      const ms = typeof value === 'number' ? value
        : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(value) ? Date.parse(value) : NaN;
      if (!Number.isFinite(ms)) { errors.push(`${prop}: expected ISO-8601 timestamp or epoch milliseconds`); return value; }
      return new Date(ms).toISOString();
    }
    case 'json':
      try {
        const s = JSON.stringify(value);
        if (s === undefined) throw new Error('not JSON');
        return JSON.parse(s);
      } catch { errors.push(`${prop}: expected JSON-serialisable value`); return value; }
  }
  return value;
}

/** Does `object` satisfy `filter`? Missing properties never satisfy comparisons. */
export function matchesFilter(object: Record<string, unknown>, filter: Filter | undefined): boolean {
  if (filter === undefined) return true;
  if (!isPlainObject(filter)) return false; // malformed sub-filter (null, string, array...) never matches
  for (const [key, cond] of Object.entries(filter)) {
    if (cond === undefined) continue;
    if (key === '$or') { if (!Array.isArray(cond) || !cond.some((f: Filter) => matchesFilter(object, f))) return false; continue; }
    if (key === '$and') { if (!Array.isArray(cond) || !cond.every((f: Filter) => matchesFilter(object, f))) return false; continue; }
    if (key === '$not') { if (!isPlainObject(cond) || matchesFilter(object, cond as Filter)) return false; continue; }
    const has = Object.hasOwn(object, key) && object[key] !== undefined && object[key] !== null;
    const value = has ? object[key] : null;
    if (!isPrimitive(cond) && !isPlainObject(cond)) return false; // arrays, NaN, functions... never match
    const c: Condition = isPrimitive(cond) ? { eq: cond } : (cond as Condition);
    if (Object.keys(c).some((op) => !CONDITION_OPS.includes(op))) return false; // unknown operator (typo) never matches
    if ((c.eq !== undefined && !isPrimitive(c.eq)) || (c.ne !== undefined && !isPrimitive(c.ne))) return false; // object/array operand never matches
    if (c.exists !== undefined && c.exists !== has) return false;
    if (c.eq !== undefined && value !== c.eq) return false;
    if (c.ne !== undefined && value === c.ne) return false;
    if (c.in !== undefined && (!Array.isArray(c.in) || !c.in.includes(value as Primitive))) return false;
    if (c.nin !== undefined && (!Array.isArray(c.nin) || c.nin.includes(value as Primitive))) return false;
    for (const op of ['gt', 'gte', 'lt', 'lte'] as const) {
      const bound = c[op];
      if (bound === undefined) continue;
      if (!has || typeof value !== typeof bound) return false;
      if (typeof bound !== 'number' && typeof bound !== 'string') return false; // object/boolean bounds are not orderable
      const v = value as number | string;
      if (op === 'gt' && !(v > bound)) return false;
      if (op === 'gte' && !(v >= bound)) return false;
      if (op === 'lt' && !(v < bound)) return false;
      if (op === 'lte' && !(v <= bound)) return false;
    }
  }
  return true;
}

export interface RegistryOptions {
  /** Clock for audit timestamps (tests pass a fixed one). */
  now?: () => Date;
}

export class OntologyRegistry {
  #objectTypes = new Map<string, ObjectType>();
  #linkTypes = new Map<string, LinkType>();
  #metrics = new Map<string, Metric>();
  #now: () => Date;

  constructor(options: RegistryOptions = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  #stamp(change: string): Versioned {
    const at = this.#now().toISOString();
    return { version: 1, createdAt: at, updatedAt: at, history: [{ version: 1, at, change }] };
  }

  #bump(def: Versioned, change: string, breaking = false) {
    const at = this.#now().toISOString();
    def.version += 1;
    def.updatedAt = at;
    def.history.push({ version: def.version, at, change, ...(breaking ? { breaking: true } : {}) });
  }

  /* ---------------- Object types ---------------- */

  #checkObjectType(input: ObjectTypeInput, errors: string[]) {
    if (!isPlainObject(input)) { errors.push('definition must be an object'); return; }
    if (typeof input.name !== 'string' || !TYPE_NAME.test(input.name)) errors.push(`name must match ${TYPE_NAME} (PascalCase)`);
    if (!isPlainObject(input.properties) || !Object.keys(input.properties).length) {
      errors.push('properties must be a non-empty object'); return;
    }
    const names = Object.keys(input.properties);
    if (names.length > MAX_PROPERTIES) errors.push(`at most ${MAX_PROPERTIES} properties`);
    for (const n of names) checkPropertyDef(n, input.properties[n], errors);
    const pk = input.properties[input.primaryKey];
    if (typeof input.primaryKey !== 'string' || !pk) errors.push('primaryKey must name one of the properties');
    else if (pk.type !== 'string' && pk.type !== 'integer') errors.push('primaryKey property must be string or integer');
    if (input.titleProperty !== undefined && !Object.hasOwn(input.properties, input.titleProperty)) errors.push('titleProperty must name one of the properties');
    if (input.description !== undefined && typeof input.description !== 'string') errors.push('description must be a string');
    checkTags(input.tags, errors);
  }

  registerObjectType(input: ObjectTypeInput): ObjectType {
    const errors: string[] = [];
    this.#checkObjectType(input, errors);
    if (!errors.length && this.#objectTypes.has(input.name)) throw new OntologyError('conflict', `object type ${input.name} already exists`);
    if (errors.length) throw new OntologyError('invalid_definition', `invalid object type ${input?.name ?? ''}`.trim(), errors);
    const def = clone(input);
    def.properties[def.primaryKey].required = true;
    const stored: ObjectType = { ...def, ...this.#stamp('created') };
    this.#objectTypes.set(stored.name, stored);
    return clone(stored);
  }

  /**
   * Change an object type's properties, description, tags or title. The primary
   * key cannot change. Removing a property, or changing its type, is a breaking
   * change and is refused while a metric still computes over that property.
   */
  updateObjectType(name: string, patch: Partial<Omit<ObjectTypeInput, 'name' | 'primaryKey'>> & { primaryKey?: string; name?: string }, change = 'updated'): ObjectType {
    const current = this.#requireObjectType(name);
    if (patch.name !== undefined && patch.name !== name) throw new OntologyError('invalid_definition', 'object type name cannot change; register a new type and deprecate this one');
    if (patch.primaryKey !== undefined && patch.primaryKey !== current.primaryKey) throw new OntologyError('invalid_definition', 'primaryKey cannot change');
    const next: ObjectTypeInput = {
      name, primaryKey: current.primaryKey,
      properties: patch.properties !== undefined ? clone(patch.properties) : clone(current.properties),
      description: patch.description !== undefined ? patch.description : current.description,
      tags: patch.tags !== undefined ? clone(patch.tags) : clone(current.tags),
      titleProperty: patch.titleProperty !== undefined ? patch.titleProperty : current.titleProperty,
    };
    for (const k of ['description', 'tags', 'titleProperty'] as const) if (next[k] === undefined) delete next[k];
    const errors: string[] = [];
    this.#checkObjectType(next, errors);
    if (errors.length) throw new OntologyError('invalid_definition', `invalid object type ${name}`, errors);
    const removed = Object.keys(current.properties).filter((p) => !Object.hasOwn(next.properties, p));
    const retyped = Object.keys(current.properties).filter((p) => Object.hasOwn(next.properties, p)
      && (next.properties[p].type !== current.properties[p].type
        || JSON.stringify(next.properties[p].values ?? null) !== JSON.stringify(current.properties[p].values ?? null)));
    const tightened = Object.keys(next.properties).filter((p) => next.properties[p].required && !current.properties[p]?.required && p !== current.primaryKey);
    const touched = [...removed, ...retyped];
    if (touched.length) {
      const users = this.#metricsUsing(name, touched);
      if (users.length) throw new OntologyError('in_use', `cannot remove or retype ${touched.join(', ')} on ${name}`, users.map((m) => `metric ${m} depends on it`));
    }
    next.properties[current.primaryKey].required = true;
    const breaking = touched.length > 0 || tightened.length > 0;
    Object.assign(current, next);
    for (const k of ['description', 'tags', 'titleProperty'] as const) if (next[k] === undefined) delete current[k];
    this.#bump(current, change, breaking);
    return clone(current);
  }

  deprecateObjectType(name: string, reason: string, replacedBy?: string): ObjectType {
    const def = this.#requireObjectType(name);
    if (typeof reason !== 'string' || !reason.trim()) throw new OntologyError('invalid_definition', 'deprecation needs a reason');
    if (replacedBy !== undefined) {
      if (replacedBy === name) throw new OntologyError('invalid_definition', 'a type cannot replace itself');
      this.#requireObjectType(replacedBy);
    }
    def.deprecated = { reason: reason.trim(), at: this.#now().toISOString(), ...(replacedBy ? { replacedBy } : {}) };
    this.#bump(def, `deprecated: ${reason.trim()}`);
    return clone(def);
  }

  getObjectType(name: string): ObjectType | undefined {
    const d = this.#objectTypes.get(name);
    return d && clone(d);
  }

  listObjectTypes(options: { includeDeprecated?: boolean; tag?: string } = {}): ObjectType[] {
    return [...this.#objectTypes.values()]
      .filter((d) => (options.includeDeprecated ?? true) || !d.deprecated)
      .filter((d) => !options.tag || d.tags?.includes(options.tag))
      .map(clone);
  }

  #requireObjectType(name: string): ObjectType {
    const d = typeof name === 'string' ? this.#objectTypes.get(name) : undefined;
    if (!d) throw new OntologyError('not_found', `unknown object type ${name}`);
    return d;
  }

  /**
   * Validate an object for writing. Returns a normalised copy (timestamps as
   * ISO-8601 UTC). With partial=true (updates) required properties may be
   * omitted, but the primary key is never allowed to change shape.
   */
  validateObject(typeName: string, data: unknown, options: { partial?: boolean } = {}): Record<string, unknown> {
    const def = this.#requireObjectType(typeName);
    if (!isPlainObject(data)) throw new OntologyError('invalid_object', `${typeName} must be a plain object`);
    const errors: string[] = [];
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (!Object.hasOwn(def.properties, key)) { errors.push(`${key}: not a property of ${typeName}`); continue; }
      if (value === undefined) continue;
      if (value === null) {
        if (def.properties[key].required) errors.push(`${key}: required`);
        else out[key] = null;
        continue;
      }
      out[key] = checkValue(key, def.properties[key], value, errors);
    }
    if (!options.partial) {
      for (const [key, p] of Object.entries(def.properties)) {
        if (p.required && (out[key] === undefined || out[key] === null) && !errors.some((e) => e.startsWith(`${key}:`))) errors.push(`${key}: required`);
      }
    }
    const pk = out[def.primaryKey];
    if (typeof pk === 'string' && !pk.trim()) errors.push(`${def.primaryKey}: primary key cannot be empty`);
    if (errors.length) throw new OntologyError('invalid_object', `invalid ${typeName}`, errors);
    return out;
  }

  /* ---------------- Link types ---------------- */

  registerLinkType(input: LinkTypeInput): LinkType {
    const errors: string[] = [];
    if (!isPlainObject(input)) throw new OntologyError('invalid_definition', 'invalid link type', ['definition must be an object']);
    if (typeof input.name !== 'string' || !MEMBER_NAME.test(input.name)) errors.push(`name must match ${MEMBER_NAME}`);
    if (input.inverseName !== undefined && (typeof input.inverseName !== 'string' || !MEMBER_NAME.test(input.inverseName) || input.inverseName === input.name)) {
      errors.push('inverseName must be a different valid name');
    }
    if (!CARDINALITIES.includes(input.cardinality)) errors.push(`cardinality must be one of ${CARDINALITIES.join(', ')}`);
    if (input.directional !== undefined && typeof input.directional !== 'boolean') errors.push('directional must be boolean');
    if (input.directional === false) {
      if (input.source !== input.target && input.cardinality !== 'many-to-many' && input.cardinality !== 'one-to-one') {
        errors.push('undirected links between different types must be one-to-one or many-to-many');
      }
      if (input.inverseName !== undefined) errors.push('undirected links have no inverseName');
    }
    for (const end of ['source', 'target'] as const) {
      const t = this.#objectTypes.get(input[end]);
      if (!t) errors.push(`${end} ${input[end]} is not a registered object type`);
      else if (t.deprecated) errors.push(`${end} ${input[end]} is deprecated${t.deprecated.replacedBy ? `; use ${t.deprecated.replacedBy}` : ''}`);
    }
    checkTags(input.tags, errors);
    if (!errors.length) {
      const taken = [input.name, input.inverseName].filter(Boolean) as string[];
      for (const l of this.#linkTypes.values()) {
        const used = [l.name, l.inverseName].filter(Boolean);
        if (taken.some((n) => used.includes(n))) throw new OntologyError('conflict', `link name ${taken.find((n) => used.includes(n))} already exists`);
      }
    }
    if (errors.length) throw new OntologyError('invalid_definition', `invalid link type ${input.name ?? ''}`.trim(), errors);
    const stored: LinkType = { ...clone(input), directional: input.directional ?? true, ...this.#stamp('created') };
    this.#linkTypes.set(stored.name, stored);
    return clone(stored);
  }

  deprecateLinkType(name: string, reason: string): LinkType {
    const def = this.#linkTypes.get(name);
    if (!def) throw new OntologyError('not_found', `unknown link type ${name}`);
    if (typeof reason !== 'string' || !reason.trim()) throw new OntologyError('invalid_definition', 'deprecation needs a reason');
    def.deprecated = { reason: reason.trim(), at: this.#now().toISOString() };
    this.#bump(def, `deprecated: ${reason.trim()}`);
    return clone(def);
  }

  getLinkType(name: string): LinkType | undefined {
    const d = this.#linkTypes.get(name);
    return d && clone(d);
  }

  /** Resolve a link name or inverse name to its definition and traversal direction. */
  resolveLink(name: string): { link: LinkType; inverse: boolean } | undefined {
    for (const l of this.#linkTypes.values()) {
      if (l.name === name) return { link: clone(l), inverse: false };
      if (l.inverseName === name) return { link: clone(l), inverse: true };
    }
    return undefined;
  }

  /** Link types that touch an object type (either end). */
  linksFor(typeName: string): LinkType[] {
    return [...this.#linkTypes.values()].filter((l) => l.source === typeName || l.target === typeName).map(clone);
  }

  listLinkTypes(): LinkType[] {
    return [...this.#linkTypes.values()].map(clone);
  }

  /* ---------------- Metrics ---------------- */

  #checkFilter(typeName: string, filter: unknown, path: string, errors: string[]) {
    if (filter === undefined) return;
    if (!isPlainObject(filter)) { errors.push(`${path}: filter must be an object`); return; }
    const def = this.#objectTypes.get(typeName)!;
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$or' || key === '$and') {
        if (!Array.isArray(cond) || !cond.length) errors.push(`${path}.${key}: must be a non-empty array`);
        else cond.forEach((f, i) => this.#checkFilter(typeName, f, `${path}.${key}[${i}]`, errors));
        continue;
      }
      if (key === '$not') { this.#checkFilter(typeName, cond, `${path}.$not`, errors); continue; }
      if (!Object.hasOwn(def.properties, key)) { errors.push(`${path}: ${key} is not a property of ${typeName}`); continue; }
      if (isPrimitive(cond)) continue;
      if (!isPlainObject(cond) || !Object.keys(cond).length) { errors.push(`${path}.${key}: condition must be a value or an operator object`); continue; }
      for (const [op, v] of Object.entries(cond)) {
        if (!CONDITION_OPS.includes(op)) errors.push(`${path}.${key}: unknown operator ${op}`);
        else if ((op === 'in' || op === 'nin') && (!Array.isArray(v) || !v.every(isPrimitive))) errors.push(`${path}.${key}.${op}: must be an array of values`);
        else if (op === 'exists' && typeof v !== 'boolean') errors.push(`${path}.${key}.exists: must be boolean`);
        else if (['gt', 'gte', 'lt', 'lte'].includes(op) && typeof v !== 'number' && typeof v !== 'string') errors.push(`${path}.${key}.${op}: must be a number or string`);
        else if ((op === 'eq' || op === 'ne') && !isPrimitive(v)) errors.push(`${path}.${key}.${op}: must be a value`);
      }
    }
  }

  #checkTerm(term: unknown, path: string, errors: string[]) {
    if (!isPlainObject(term)) { errors.push(`${path}: must be an object`); return; }
    const t = term as unknown as AggregateTerm;
    const type = this.#objectTypes.get(t.objectType);
    if (!type) { errors.push(`${path}: ${t.objectType} is not a registered object type`); return; }
    if (type.deprecated) errors.push(`${path}: ${t.objectType} is deprecated`);
    if (!AGGREGATES.includes(t.aggregate)) { errors.push(`${path}: aggregate must be one of ${AGGREGATES.join(', ')}`); return; }
    if (t.aggregate === 'count') {
      if (t.property !== undefined) errors.push(`${path}: count takes no property (use count_distinct)`);
    } else if (typeof t.property !== 'string' || !Object.hasOwn(type.properties, t.property)) {
      errors.push(`${path}: property must name a property of ${t.objectType}`);
    } else if (NUMERIC_AGGREGATES.includes(t.aggregate) && !isNumericType(type.properties[t.property].type)
      && !(t.aggregate !== 'sum' && t.aggregate !== 'avg' && type.properties[t.property].type === 'timestamp')) {
      errors.push(`${path}: ${t.aggregate} needs a numeric property, ${t.property} is ${type.properties[t.property].type}`);
    }
    this.#checkFilter(t.objectType, t.where, `${path}.where`, errors);
  }

  /** Every metric a metric depends on, transitively (formula metrics). */
  #metricDeps(name: string, seen = new Set<string>()): Set<string> {
    const m = this.#metrics.get(name);
    if (!m || m.computation.kind !== 'formula') return seen;
    for (const dep of [m.computation.left, m.computation.right]) {
      if (!seen.has(dep)) { seen.add(dep); this.#metricDeps(dep, seen); }
    }
    return seen;
  }

  #metricsUsing(typeName: string, properties: string[]): string[] {
    const uses = (t: AggregateTerm) => t.objectType === typeName
      && ((t.property && properties.includes(t.property)) || JSON.stringify(t.where ?? {}).match(new RegExp(properties.map((p) => `"${p}"`).join('|'))));
    return [...this.#metrics.values()].filter((m) => {
      const c = m.computation;
      if (c.kind === 'aggregate') return uses(c);
      if (c.kind === 'ratio') return uses(c.numerator) || uses(c.denominator);
      return false;
    }).map((m) => m.name);
  }

  #checkMetric(input: MetricInput, errors: string[]) {
    if (!isPlainObject(input)) { errors.push('definition must be an object'); return; }
    if (typeof input.name !== 'string' || !MEMBER_NAME.test(input.name)) errors.push(`name must match ${MEMBER_NAME}`);
    if (typeof input.description !== 'string' || !input.description.trim()) errors.push('description is required (governed metrics are documented)');
    for (const k of ['unit', 'owner'] as const) if (input[k] !== undefined && typeof input[k] !== 'string') errors.push(`${k} must be a string`);
    checkTags(input.tags, errors);
    const c = input.computation as MetricComputation;
    if (!isPlainObject(c)) { errors.push('computation must be an object'); return; }
    if (c.kind === 'aggregate') this.#checkTerm(c, 'computation', errors);
    else if (c.kind === 'ratio') { this.#checkTerm(c.numerator, 'computation.numerator', errors); this.#checkTerm(c.denominator, 'computation.denominator', errors); }
    else if (c.kind === 'formula') {
      if (!FORMULA_OPS.includes(c.op)) errors.push(`computation.op must be one of ${FORMULA_OPS.join(', ')}`);
      for (const side of ['left', 'right'] as const) {
        const ref = this.#metrics.get(c[side]);
        if (!ref) errors.push(`computation.${side}: ${c[side]} is not a registered metric`);
        else if (ref.deprecated) errors.push(`computation.${side}: ${c[side]} is deprecated`);
        else if (c[side] === input.name || this.#metricDeps(c[side]).has(input.name)) errors.push(`computation.${side}: circular reference to ${input.name}`);
      }
    } else errors.push('computation.kind must be aggregate, ratio or formula');
  }

  /** Register a governed metric. Each name has exactly one canonical computation. */
  registerMetric(input: MetricInput): Metric {
    const errors: string[] = [];
    this.#checkMetric(input, errors);
    if (!errors.length && this.#metrics.has(input.name)) {
      throw new OntologyError('conflict', `metric ${input.name} already exists; change its definition with updateMetric so the version is recorded`);
    }
    if (errors.length) throw new OntologyError('invalid_definition', `invalid metric ${input?.name ?? ''}`.trim(), errors);
    const stored: Metric = { ...clone(input), ...this.#stamp('created') };
    this.#metrics.set(stored.name, stored);
    return clone(stored);
  }

  /** Replace a metric's definition. A new computation is recorded as a breaking change. */
  updateMetric(name: string, patch: Partial<Omit<MetricInput, 'name'>>, change = 'updated'): Metric {
    const current = this.#metrics.get(name);
    if (!current) throw new OntologyError('not_found', `unknown metric ${name}`);
    const next: MetricInput = {
      name,
      description: patch.description ?? current.description,
      computation: clone(patch.computation ?? current.computation),
      ...(patch.unit ?? current.unit) !== undefined ? { unit: patch.unit ?? current.unit } : {},
      ...(patch.owner ?? current.owner) !== undefined ? { owner: patch.owner ?? current.owner } : {},
      ...(patch.tags ?? current.tags) !== undefined ? { tags: clone(patch.tags ?? current.tags) } : {},
    };
    const errors: string[] = [];
    this.#checkMetric(next, errors);
    if (errors.length) throw new OntologyError('invalid_definition', `invalid metric ${name}`, errors);
    const breaking = JSON.stringify(next.computation) !== JSON.stringify(current.computation);
    Object.assign(current, next);
    this.#bump(current, change, breaking);
    return clone(current);
  }

  deprecateMetric(name: string, reason: string, replacedBy?: string): Metric {
    const def = this.#metrics.get(name);
    if (!def) throw new OntologyError('not_found', `unknown metric ${name}`);
    if (typeof reason !== 'string' || !reason.trim()) throw new OntologyError('invalid_definition', 'deprecation needs a reason');
    if (replacedBy !== undefined && (replacedBy === name || !this.#metrics.has(replacedBy))) throw new OntologyError('invalid_definition', `replacedBy must be another registered metric`);
    def.deprecated = { reason: reason.trim(), at: this.#now().toISOString(), ...(replacedBy ? { replacedBy } : {}) };
    this.#bump(def, `deprecated: ${reason.trim()}`);
    return clone(def);
  }

  getMetric(name: string): Metric | undefined {
    const d = this.#metrics.get(name);
    return d && clone(d);
  }

  listMetrics(options: { includeDeprecated?: boolean } = {}): Metric[] {
    return [...this.#metrics.values()].filter((m) => (options.includeDeprecated ?? true) || !m.deprecated).map(clone);
  }

  /* ---------------- Persistence ---------------- */

  toJSON(): OntologySnapshot {
    return {
      format: 'scalvs-ontology',
      formatVersion: 1,
      objectTypes: this.listObjectTypes(),
      linkTypes: this.listLinkTypes(),
      metrics: this.listMetrics(),
    };
  }

  /**
   * Rebuild a registry from a snapshot. Every definition is re-validated, and
   * versions, history and deprecations are kept exactly as stored.
   */
  static fromJSON(snapshot: unknown, options: RegistryOptions = {}): OntologyRegistry {
    if (!isPlainObject(snapshot) || snapshot.format !== 'scalvs-ontology' || snapshot.formatVersion !== 1) {
      throw new OntologyError('invalid_snapshot', 'not a scalvs-ontology v1 snapshot');
    }
    const reg = new OntologyRegistry(options);
    const s = snapshot as unknown as OntologySnapshot;
    const meta = (d: Versioned) => {
      if (!Number.isInteger(d.version) || d.version < 1 || !Array.isArray(d.history) || d.history.length !== d.version
        || typeof d.createdAt !== 'string' || typeof d.updatedAt !== 'string') {
        throw new OntologyError('invalid_snapshot', 'definition version history is inconsistent');
      }
      return { version: d.version, createdAt: d.createdAt, updatedAt: d.updatedAt, history: clone(d.history), ...(d.deprecated ? { deprecated: clone(d.deprecated) } : {}) };
    };
    const strip = <T extends Versioned>(d: T) => {
      const { version, createdAt, updatedAt, history, deprecated, ...rest } = d;
      return rest;
    };
    // Register everything live first (deprecated ends would refuse links/metrics), then restore metadata.
    const restore: Array<[Versioned, ReturnType<typeof meta>]> = [];
    for (const d of s.objectTypes ?? []) { reg.registerObjectType(strip(d) as ObjectTypeInput); restore.push([reg.#objectTypes.get(d.name)!, meta(d)]); }
    for (const d of s.linkTypes ?? []) { reg.registerLinkType(strip(d) as LinkTypeInput); restore.push([reg.#linkTypes.get(d.name)!, meta(d)]); }
    // Formula metrics may reference metrics listed later: register in dependency order.
    const pending = [...(s.metrics ?? [])];
    while (pending.length) {
      const i = pending.findIndex((m) => m.computation?.kind !== 'formula'
        || [m.computation.left, m.computation.right].every((dep) => reg.#metrics.has(dep)));
      if (i < 0) throw new OntologyError('invalid_snapshot', `unresolvable metric references: ${pending.map((m) => m.name).join(', ')}`);
      const [d] = pending.splice(i, 1);
      reg.registerMetric(strip(d) as MetricInput);
      restore.push([reg.#metrics.get(d.name)!, meta(d)]);
    }
    for (const [target, m] of restore) Object.assign(target, m);
    return reg;
  }
}
