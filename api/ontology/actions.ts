// Governed Action Types, row/column policies and a hash-chained, append-only audit log.
//
// - ActionCatalog: declarative Action Types bound to one Object Type: typed parameters
//   (same PropertyDef rules as object properties), preconditions (a Filter on the target
//   object), optional state-machine transitions, and a `set` effect that maps target
//   properties to parameters or constants. Validated against the registry on registration.
// - PolicySet: RBAC (roles) + ABAC (principal attributes, row filters that can reference
//   `$principal.<attr>`), column-level write denials and PII read gating. Deny overrides
//   allow; nothing is allowed unless an allow rule matches.
// - AuditLog: append-only, frozen entries, each carrying the SHA-256 of the previous entry
//   (a hash chain), so editing, dropping or reordering any past entry is detectable with
//   verify(). Persisted in KV; a save refuses to replace a stored chain it does not extend.
// - ActionRunner: plan (dry-run: validated diff, nothing committed, store revision unchanged)
//   and apply (policy + precondition checks, commit via OntologyStore.patchObject with the
//   object's expected version, audit entry for committed, denied and rejected attempts).
//   toolDescriptors() exposes each action as an MCP-style tool with a JSON Schema input.
//
// Server-only, erasable TypeScript (Node type stripping / Workers bundling).

import { OntologyError, OntologyRegistry, checkPropertyDef, checkValue, matchesFilter } from './registry.ts';
import type { Filter, PropertyDef, Primitive } from './registry.ts';
import { OntologyStore, ontologyKey } from './store.ts';
import type { KvLike, ObjectRecord } from './store.ts';

/* ---------------- Types ---------------- */

export type EffectValue = { param: string } | { value: Primitive };

export interface Transition {
  /** Target property holding the state (e.g. Deal.stage). */
  property: string;
  /** Parameter giving the new state. */
  param: string;
  /** from-state -> allowed next states. States not listed cannot move. */
  allowed: Record<string, string[]>;
}

export interface ActionTypeInput {
  name: string;
  objectType: string;
  description: string;
  parameters?: Record<string, PropertyDef>;
  /** The target object must match this filter (current values) for the action to run. */
  preconditions?: Filter;
  transition?: Transition;
  /** Target property -> parameter or constant. Every write is re-validated by the store. */
  set: Record<string, EffectValue>;
  tags?: string[];
}

export interface ActionType extends ActionTypeInput {
  parameters: Record<string, PropertyDef>;
  version: number;
  registeredAt: string;
}

export interface Principal {
  id: string;
  roles: string[];
  kind?: 'user' | 'agent' | 'service';
  attributes?: Record<string, Primitive>;
}

export interface PolicyRule {
  id: string;
  effect: 'allow' | 'deny';
  description?: string;
  /** Principal must hold at least one of these roles (omit: any principal). */
  roles?: string[];
  /** Principal kind/attributes must equal (or be one of) these values. */
  principal?: Record<string, Primitive | Primitive[]>;
  /** Action names, 'read', or '*' (omit: '*'). */
  actions?: string[];
  /** Object types the rule covers (omit: all). */
  objectTypes?: string[];
  /** Row filter on the target object; string values "$principal.id" / "$principal.<attr>" are substituted. */
  where?: Filter;
  /** Columns this rule forbids writing (actions) or reading ('read'). Applies for allow and deny rules. */
  denyColumns?: string[];
  /** Allow rules only: lets matching principals read properties marked pii. */
  pii?: boolean;
}

export interface Decision {
  allowed: boolean;
  /** Matching rule ids, in evaluation order. */
  matched: string[];
  reasons: string[];
}

export interface Change { property: string; from: unknown; to: unknown }

export interface ActionPlan {
  action: string;
  actionVersion: number;
  objectType: string;
  objectId: string;
  principal: string;
  params: Record<string, unknown>;
  allowed: boolean;
  reasons: string[];
  policy: Decision;
  changes: Change[];
  before: ObjectRecord | null;
  after: Record<string, unknown> | null;
  dryRun: boolean;
}

export type AuditOutcome = 'committed' | 'denied' | 'rejected';

export interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  actorKind: string;
  action: string;
  actionVersion: number | null;
  objectType: string;
  objectId: string;
  params: Record<string, unknown>;
  outcome: AuditOutcome;
  reasons: string[];
  changes: Change[];
  objectVersion: number | null;
  prevHash: string;
  hash: string;
}

export const GENESIS_HASH = '0'.repeat(64);
export const MAX_AUDIT_ENTRIES = 100_000;
export const MAX_PARAMS_CHARS = 8 * 1024;
const ACTION_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const RULE_ID = /^[A-Za-z0-9_.:-]{1,64}$/;
const PRINCIPAL_REF = /^\$principal\.([A-Za-z_][A-Za-z0-9_]{0,63})$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const isPrimitive = (v: unknown): v is Primitive =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const strList = (v: unknown, max = 64) => Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 128);

function filterProps(f: Filter, out: Set<string> = new Set()): Set<string> {
  for (const [k, v] of Object.entries(f)) {
    if (k === '$or' || k === '$and') (v as Filter[]).forEach((x) => filterProps(x, out));
    else if (k === '$not') filterProps(v as Filter, out);
    else out.add(k);
  }
  return out;
}

function checkFilterShape(f: unknown, where: string, errors: string[]) {
  if (!isPlainObject(f)) { errors.push(`${where} must be an object`); return; }
  for (const [k, v] of Object.entries(f)) {
    if (k === '$or' || k === '$and') {
      if (!Array.isArray(v) || !v.length) errors.push(`${where}.${k} must be a non-empty array`);
      else v.forEach((x, i) => checkFilterShape(x, `${where}.${k}[${i}]`, errors));
    } else if (k === '$not') checkFilterShape(v, `${where}.$not`, errors);
    else if (!isPrimitive(v) && !isPlainObject(v)) errors.push(`${where}.${k} must be a value or a condition object`);
  }
}

/* ---------------- Action catalog ---------------- */

export class ActionCatalog {
  readonly registry: OntologyRegistry;
  #actions = new Map<string, ActionType>();
  #now: () => Date;

  constructor(registry: OntologyRegistry, options: { now?: () => Date } = {}) {
    if (!(registry instanceof OntologyRegistry)) throw new TypeError('ActionCatalog needs an OntologyRegistry');
    this.registry = registry;
    this.#now = options.now ?? (() => new Date());
  }

  /** Register (or re-register with a version bump) a governed action type. */
  register(input: ActionTypeInput): ActionType {
    const errors: string[] = [];
    if (!isPlainObject(input)) throw new OntologyError('invalid_action', 'action type must be an object');
    const { name, objectType, description } = input;
    if (typeof name !== 'string' || !ACTION_NAME.test(name) || name === 'read') errors.push('name must be snake_case (a-z 0-9 _), not "read"');
    const type = typeof objectType === 'string' ? this.registry.getObjectType(objectType) : undefined;
    if (!type) errors.push(`objectType: unknown object type ${objectType}`);
    if (typeof description !== 'string' || !description.trim() || description.length > 2000) errors.push('description is required (<= 2000 chars)');
    const allowed = ['name', 'objectType', 'description', 'parameters', 'preconditions', 'transition', 'set', 'tags'];
    for (const k of Object.keys(input)) if (!allowed.includes(k)) errors.push(`unknown field "${k}"`);
    const params = input.parameters ?? {};
    if (!isPlainObject(params) || Object.keys(params).length > 50) errors.push('parameters must be an object with at most 50 entries');
    else for (const [p, def] of Object.entries(params)) checkPropertyDef(p, def, errors);
    if (input.tags !== undefined && !strList(input.tags, 32)) errors.push('tags must be a list of strings');

    if (type) {
      if (!isPlainObject(input.set) || !Object.keys(input.set).length) errors.push('set must map at least one target property');
      else {
        for (const [prop, ev] of Object.entries(input.set)) {
          const pd = type.properties[prop];
          if (!pd) { errors.push(`set.${prop}: not a property of ${type.name}`); continue; }
          if (prop === type.primaryKey) errors.push(`set.${prop}: the primary key cannot be changed by an action`);
          if (isPlainObject(ev) && typeof ev.param === 'string' && Object.keys(ev).length === 1) {
            const par = (params as Record<string, PropertyDef>)[ev.param];
            if (!par) errors.push(`set.${prop}: unknown parameter ${ev.param}`);
            else if (par.type !== pd.type && !(par.type === 'integer' && pd.type === 'number')) {
              errors.push(`set.${prop}: parameter ${ev.param} is ${par.type} but ${type.name}.${prop} is ${pd.type}`);
            } else if (pd.type === 'enum' && !par.values!.every((v) => pd.values!.includes(v))) {
              errors.push(`set.${prop}: parameter ${ev.param} allows values ${type.name}.${prop} does not`);
            }
          } else if (isPlainObject(ev) && Object.hasOwn(ev, 'value') && Object.keys(ev).length === 1 && isPrimitive(ev.value)) {
            if (ev.value !== null) checkValue(`set.${prop}`, pd, ev.value, errors);
            else if (pd.required) errors.push(`set.${prop}: ${type.name}.${prop} is required`);
          } else errors.push(`set.${prop}: must be { param } or { value }`);
        }
      }
      if (input.preconditions !== undefined) {
        const before = errors.length;
        checkFilterShape(input.preconditions, 'preconditions', errors);
        if (errors.length === before) {
          for (const p of filterProps(input.preconditions)) if (!type.properties[p]) errors.push(`preconditions: ${p} is not a property of ${type.name}`);
        }
      }
      const t = input.transition;
      if (t !== undefined) {
        const pd = isPlainObject(t) ? type.properties[t.property as string] : undefined;
        if (!isPlainObject(t) || !pd || pd.type !== 'enum') errors.push('transition.property must be an enum property of the object type');
        else {
          if (!(params as Record<string, PropertyDef>)[t.param]) errors.push(`transition.param: unknown parameter ${t.param}`);
          if (!isPlainObject(t.allowed)) errors.push('transition.allowed must map states to lists of states');
          else for (const [from, tos] of Object.entries(t.allowed)) {
            if (!pd.values!.includes(from)) errors.push(`transition.allowed: ${from} is not a ${type.name}.${t.property} value`);
            if (!Array.isArray(tos) || !tos.every((x) => pd.values!.includes(x))) errors.push(`transition.allowed.${from}: every state must be a ${type.name}.${t.property} value`);
          }
        }
      }
    }
    if (errors.length) throw new OntologyError('invalid_action', `invalid action type ${typeof name === 'string' ? name : ''}`.trim(), errors);
    const prev = this.#actions.get(name);
    const def: ActionType = {
      ...clone(input),
      parameters: clone(params as Record<string, PropertyDef>),
      version: prev ? prev.version + 1 : 1,
      registeredAt: this.#now().toISOString(),
    };
    this.#actions.set(name, def);
    return clone(def);
  }

  get(name: string): ActionType | undefined {
    const a = this.#actions.get(name);
    return a && clone(a);
  }

  list(objectType?: string): ActionType[] {
    return [...this.#actions.values()].filter((a) => !objectType || a.objectType === objectType)
      .sort((a, b) => (a.name < b.name ? -1 : 1)).map(clone);
  }

  /** Validate and normalise call parameters (unknown keys and missing required ones are errors). */
  validateParams(name: string, params: unknown): Record<string, unknown> {
    const a = this.#actions.get(name);
    if (!a) throw new OntologyError('not_found', `unknown action ${name}`);
    const input = params ?? {};
    if (!isPlainObject(input)) throw new OntologyError('invalid_params', `${name}: parameters must be an object`);
    const errors: string[] = [];
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input)) {
      const def = a.parameters[k];
      if (!def) { errors.push(`${k}: not a parameter of ${name}`); continue; }
      if (v === undefined || v === null) continue;
      out[k] = checkValue(k, def, v, errors);
    }
    for (const [k, def] of Object.entries(a.parameters)) if (def.required && out[k] === undefined) errors.push(`${k}: required`);
    if (JSON.stringify(out).length > MAX_PARAMS_CHARS) errors.push(`parameters exceed ${MAX_PARAMS_CHARS} chars`);
    if (errors.length) throw new OntologyError('invalid_params', `invalid parameters for ${name}`, errors);
    return out;
  }

  toJSON() { return { format: 'scalvs-ontology-actions', formatVersion: 1, actions: this.list() }; }

  static fromJSON(snapshot: unknown, registry: OntologyRegistry, options: { now?: () => Date } = {}): ActionCatalog {
    const s = snapshot as { format?: string; formatVersion?: number; actions?: ActionType[] };
    if (!s || s.format !== 'scalvs-ontology-actions' || s.formatVersion !== 1 || !Array.isArray(s.actions)) {
      throw new OntologyError('invalid_snapshot', 'not a scalvs-ontology-actions v1 snapshot');
    }
    const c = new ActionCatalog(registry, options);
    for (const a of s.actions) {
      const { version, registeredAt, ...input } = a;
      const reg = c.register(input);
      if (!Number.isInteger(version) || version < 1 || typeof registeredAt !== 'string') throw new OntologyError('invalid_snapshot', `action ${a.name} is inconsistent`);
      c.#actions.set(reg.name, { ...reg, version, registeredAt });
    }
    return c;
  }
}

/* ---------------- Policies ---------------- */

function principalValue(p: Principal, attr: string): Primitive | undefined {
  if (attr === 'id') return p.id;
  if (attr === 'kind') return p.kind ?? 'user';
  const v = p.attributes?.[attr];
  return v === undefined ? undefined : v;
}

/** Replace "$principal.x" strings in a filter; an unknown attribute makes the rule never match. */
function bindFilter(f: Filter, p: Principal): Filter | null {
  let impossible = false;
  const sub = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const m = PRINCIPAL_REF.exec(v);
      if (!m) return v;
      const r = principalValue(p, m[1]);
      if (r === undefined) { impossible = true; return null; }
      return r;
    }
    if (Array.isArray(v)) return v.map(sub);
    if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sub(x)]));
    return v;
  };
  const out = sub(f) as Filter;
  return impossible ? null : out;
}

function checkPrincipal(p: Principal) {
  if (!isPlainObject(p) || typeof p.id !== 'string' || !p.id || p.id.length > 256 || !strList(p.roles)
    || (p.kind !== undefined && !['user', 'agent', 'service'].includes(p.kind))
    || (p.attributes !== undefined && (!isPlainObject(p.attributes) || !Object.values(p.attributes).every(isPrimitive)))) {
    throw new OntologyError('invalid_principal', 'principal needs id (string), roles (string[]), optional kind and primitive attributes');
  }
}

export class PolicySet {
  readonly registry: OntologyRegistry;
  #rules: PolicyRule[] = [];

  constructor(registry: OntologyRegistry, rules: PolicyRule[] = []) {
    if (!(registry instanceof OntologyRegistry)) throw new TypeError('PolicySet needs an OntologyRegistry');
    this.registry = registry;
    for (const r of rules) this.add(r);
  }

  add(rule: PolicyRule): PolicyRule {
    const errors: string[] = [];
    if (!isPlainObject(rule)) throw new OntologyError('invalid_policy', 'policy rule must be an object');
    const allowed = ['id', 'effect', 'description', 'roles', 'principal', 'actions', 'objectTypes', 'where', 'denyColumns', 'pii'];
    for (const k of Object.keys(rule)) if (!allowed.includes(k)) errors.push(`unknown field "${k}"`);
    if (typeof rule.id !== 'string' || !RULE_ID.test(rule.id)) errors.push('id must be 1-64 chars of A-Z a-z 0-9 _ . : -');
    else if (this.#rules.some((r) => r.id === rule.id)) errors.push(`duplicate rule id ${rule.id}`);
    if (rule.effect !== 'allow' && rule.effect !== 'deny') errors.push('effect must be allow or deny');
    for (const k of ['roles', 'actions', 'objectTypes', 'denyColumns'] as const) {
      if (rule[k] !== undefined && (!strList(rule[k]) || !rule[k]!.length)) errors.push(`${k} must be a non-empty list of strings`);
    }
    if (rule.principal !== undefined) {
      if (!isPlainObject(rule.principal)) errors.push('principal must be an object');
      else for (const [k, v] of Object.entries(rule.principal)) {
        if (!isPrimitive(v) && !(Array.isArray(v) && v.every(isPrimitive))) errors.push(`principal.${k} must be a value or list of values`);
      }
    }
    if (rule.pii !== undefined && (typeof rule.pii !== 'boolean' || rule.effect !== 'allow')) errors.push('pii must be boolean and only on allow rules');
    const types = Array.isArray(rule.objectTypes) ? rule.objectTypes : [];
    for (const t of types) if (!this.registry.getObjectType(t)) errors.push(`objectTypes: unknown object type ${t}`);
    const scoped = types.map((t) => this.registry.getObjectType(t)).filter((t) => t !== undefined);
    if ((rule.where !== undefined || rule.denyColumns !== undefined) && !types.length) errors.push('where and denyColumns need objectTypes');
    if (rule.where !== undefined) {
      const before = errors.length;
      checkFilterShape(rule.where, 'where', errors);
      if (errors.length === before) {
        for (const p of filterProps(rule.where)) for (const t of scoped) if (!t.properties[p]) errors.push(`where: ${p} is not a property of ${t.name}`);
      }
    }
    if (Array.isArray(rule.denyColumns)) {
      for (const c of rule.denyColumns) for (const t of scoped) {
        if (!t.properties[c]) errors.push(`denyColumns: ${c} is not a property of ${t.name}`);
        else if (c === t.primaryKey) errors.push(`denyColumns: ${c} is the primary key of ${t.name}`);
      }
    }
    if (errors.length) throw new OntologyError('invalid_policy', `invalid policy rule ${typeof rule.id === 'string' ? rule.id : ''}`.trim(), errors);
    const r = clone(rule);
    this.#rules.push(r);
    return clone(r);
  }

  list(): PolicyRule[] { return this.#rules.map(clone); }

  /** Rules whose principal/action/type scope matches (row filter checked separately). */
  #scoped(p: Principal, action: string, objectType: string): PolicyRule[] {
    return this.#rules.filter((r) => {
      if (r.roles && !r.roles.some((role) => p.roles.includes(role))) return false;
      if (r.principal) {
        for (const [k, want] of Object.entries(r.principal)) {
          const have = principalValue(p, k);
          if (have === undefined) return false;
          if (Array.isArray(want) ? !want.includes(have) : want !== have) return false;
        }
      }
      if (r.actions && !r.actions.includes('*') && !r.actions.includes(action)) return false;
      if (r.objectTypes && !r.objectTypes.includes(objectType)) return false;
      return true;
    });
  }

  #rowMatches(r: PolicyRule, p: Principal, row: Record<string, unknown> | null): boolean {
    if (!r.where) return true;
    if (!row) return false;
    const bound = bindFilter(r.where, p);
    return bound !== null && matchesFilter(row, bound);
  }

  /**
   * May `principal` run `action` (or 'read') on `row` of `objectType`, writing `columns`?
   * Deny overrides allow; denyColumns on any matching rule forbid those columns; with no
   * matching allow rule the answer is no.
   */
  decide(principal: Principal, action: string, objectType: string, row: Record<string, unknown> | null, columns: string[] = []): Decision {
    checkPrincipal(principal);
    const matched: string[] = [];
    const reasons: string[] = [];
    let allow = false;
    for (const r of this.#scoped(principal, action, objectType)) {
      if (!this.#rowMatches(r, principal, row)) continue;
      matched.push(r.id);
      if (r.effect === 'deny') reasons.push(`denied by ${r.id}`);
      else allow = true;
      const blocked = (r.denyColumns ?? []).filter((c) => columns.includes(c));
      if (blocked.length) reasons.push(`${r.id} forbids writing ${blocked.join(', ')}`);
    }
    if (!allow && !reasons.length) reasons.push(`no policy allows ${principal.id} to ${action} ${objectType}`);
    return { allowed: allow && !reasons.length, matched, reasons };
  }

  /**
   * Row- and column-level read: null if the row is not readable, otherwise a copy without
   * denied columns and, unless a matching allow rule grants pii, without pii properties.
   */
  redact(principal: Principal, objectType: string, row: Record<string, unknown>): Record<string, unknown> | null {
    checkPrincipal(principal);
    const def = this.registry.getObjectType(objectType);
    if (!def) throw new OntologyError('not_found', `unknown object type ${objectType}`);
    const rules = this.#scoped(principal, 'read', objectType).filter((r) => this.#rowMatches(r, principal, row));
    if (rules.some((r) => r.effect === 'deny') || !rules.some((r) => r.effect === 'allow')) return null;
    const hidden = new Set(rules.flatMap((r) => r.denyColumns ?? []));
    const pii = rules.some((r) => r.effect === 'allow' && r.pii);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (hidden.has(k)) continue;
      if (!pii && def.properties[k]?.pii) continue;
      out[k] = clone(v);
    }
    return out;
  }

  toJSON() { return { format: 'scalvs-ontology-policies', formatVersion: 1, rules: this.list() }; }

  static fromJSON(snapshot: unknown, registry: OntologyRegistry): PolicySet {
    const s = snapshot as { format?: string; formatVersion?: number; rules?: PolicyRule[] };
    if (!s || s.format !== 'scalvs-ontology-policies' || s.formatVersion !== 1 || !Array.isArray(s.rules)) {
      throw new OntologyError('invalid_snapshot', 'not a scalvs-ontology-policies v1 snapshot');
    }
    return new PolicySet(registry, s.rules);
  }
}

/* ---------------- Audit log ---------------- */

/** JSON with object keys sorted at every level: the input to each entry's hash. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SHA-256 over the canonical JSON of every field except `hash` (prevHash included). */
export function entryHash(e: Omit<AuditEntry, 'hash'> | AuditEntry): Promise<string> {
  const rest: Record<string, unknown> = { ...(e as AuditEntry) };
  delete rest.hash;
  return sha256Hex(canonicalJson(rest));
}

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); }
  return o;
};

export type AuditFilter = Partial<Pick<AuditEntry, 'objectType' | 'objectId' | 'action' | 'actor' | 'outcome'>>;

export class AuditLog {
  #entries: AuditEntry[] = [];
  #now: () => Date;
  /** Serialises appends so concurrent callers cannot fork the chain. */
  #tail: Promise<unknown> = Promise.resolve();

  constructor(options: { now?: () => Date } = {}) { this.#now = options.now ?? (() => new Date()); }

  get length() { return this.#entries.length; }
  get head(): string { return this.#entries.at(-1)?.hash ?? GENESIS_HASH; }

  /** Matching entries. They are deep-frozen: callers cannot mutate the log through them. */
  entries(filter: AuditFilter = {}): readonly AuditEntry[] {
    const f = Object.entries(filter).filter(([, v]) => v !== undefined);
    return this.#entries.filter((e) => f.every(([k, v]) => (e as unknown as Record<string, unknown>)[k] === v));
  }

  append(entry: Omit<AuditEntry, 'seq' | 'at' | 'prevHash' | 'hash'>): Promise<AuditEntry> {
    const run = this.#tail.then(async () => {
      if (this.#entries.length >= MAX_AUDIT_ENTRIES) throw new OntologyError('too_large', `audit log is full (${MAX_AUDIT_ENTRIES} entries)`);
      const base = { ...clone(entry), seq: this.#entries.length + 1, at: this.#now().toISOString(), prevHash: this.head };
      const full = deepFreeze({ ...base, hash: await entryHash(base) }) as AuditEntry;
      this.#entries.push(full);
      return full;
    });
    this.#tail = run.catch(() => undefined);
    return run;
  }

  /** Recompute the chain; reports the first broken entry. */
  static async verifyEntries(entries: AuditEntry[] | readonly AuditEntry[]): Promise<{ ok: boolean; brokenAt: number | null; reason?: string }> {
    let prev = GENESIS_HASH;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      if (!e || e.seq !== i + 1) return { ok: false, brokenAt: i + 1, reason: 'sequence gap or reorder' };
      if (e.prevHash !== prev) return { ok: false, brokenAt: e.seq, reason: 'prevHash does not match the previous entry' };
      if (await entryHash(e) !== e.hash) return { ok: false, brokenAt: e.seq, reason: 'entry content does not match its hash' };
      prev = e.hash;
    }
    return { ok: true, brokenAt: null };
  }

  verify() { return AuditLog.verifyEntries(this.#entries); }

  toJSON() { return { format: 'scalvs-ontology-audit', formatVersion: 1, head: this.head, entries: this.#entries.map(clone) }; }

  /** Rebuild from a snapshot; refuses any snapshot whose chain or head does not verify. */
  static async fromJSON(snapshot: unknown, options: { now?: () => Date } = {}): Promise<AuditLog> {
    const s = snapshot as { format?: string; formatVersion?: number; head?: string; entries?: AuditEntry[] };
    if (!s || s.format !== 'scalvs-ontology-audit' || s.formatVersion !== 1 || !Array.isArray(s.entries)) {
      throw new OntologyError('invalid_snapshot', 'not a scalvs-ontology-audit v1 snapshot');
    }
    const check = await AuditLog.verifyEntries(s.entries);
    if (!check.ok) throw new OntologyError('tampered', `audit log chain broken at entry ${check.brokenAt}: ${check.reason}`);
    const log = new AuditLog(options);
    log.#entries = s.entries.map((e) => deepFreeze(clone(e)));
    if (s.head !== log.head) throw new OntologyError('tampered', 'audit log head does not match its last entry');
    return log;
  }
}

export const auditKey = (scope: string) => ontologyKey(`${scope}:audit`);

export async function loadAudit(kv: KvLike, scope: string, options: { now?: () => Date } = {}): Promise<AuditLog | null> {
  const raw = await kv.get(auditKey(scope));
  if (raw === null || raw === undefined) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new OntologyError('invalid_snapshot', 'stored audit log is not valid JSON'); }
  return AuditLog.fromJSON(parsed, options);
}

/**
 * Persist an audit log. Append-only: the stored chain must be a prefix of `log` (the stored
 * head hash must equal this copy's hash at the same position), so a save can add entries
 * but never drop, edit or replace any. A stale or diverged copy gets `version_conflict`;
 * an unreadable stored log is never overwritten (`tampered`).
 */
export async function saveAudit(kv: KvLike, scope: string, log: AuditLog): Promise<{ entries: number; head: string }> {
  const key = auditKey(scope);
  const raw = await kv.get(key);
  const mine = log.entries();
  if (raw !== null && raw !== undefined) {
    let stored: { head?: string; entries?: AuditEntry[] } | null = null;
    try { stored = JSON.parse(raw); } catch { stored = null; }
    if (!stored || !Array.isArray(stored.entries)) throw new OntologyError('tampered', 'stored audit log is unreadable; refusing to overwrite it');
    const n = stored.entries.length;
    if (n > mine.length) throw new OntologyError('version_conflict', `stored audit log has ${n} entries, this copy has ${mine.length}`);
    const storedHead = n ? stored.entries[n - 1]?.hash : GENESIS_HASH;
    const myAt = n ? mine[n - 1].hash : GENESIS_HASH;
    if (storedHead !== myAt || (stored.head ?? GENESIS_HASH) !== storedHead) {
      throw new OntologyError('version_conflict', 'stored audit log is not a prefix of this copy; reload and retry');
    }
  }
  const check = await log.verify();
  if (!check.ok) throw new OntologyError('tampered', `refusing to save a broken audit chain (entry ${check.brokenAt})`);
  await kv.put(key, JSON.stringify(log.toJSON()));
  return { entries: mine.length, head: log.head };
}

/* ---------------- Runner ---------------- */

export interface RunOptions {
  /** Plan only: validate, check policies and preconditions, return the diff; nothing is written. */
  dryRun?: boolean;
  /** Optimistic check on the target object's version. */
  expectedVersion?: number;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export class ActionRunner {
  readonly store: OntologyStore;
  readonly catalog: ActionCatalog;
  readonly policies: PolicySet;
  readonly audit: AuditLog;

  constructor(store: OntologyStore, catalog: ActionCatalog, policies: PolicySet, audit: AuditLog) {
    if (!(store instanceof OntologyStore) || !(catalog instanceof ActionCatalog) || !(policies instanceof PolicySet) || !(audit instanceof AuditLog)) {
      throw new TypeError('ActionRunner needs an OntologyStore, ActionCatalog, PolicySet and AuditLog');
    }
    if (catalog.registry !== store.registry || policies.registry !== store.registry) {
      throw new TypeError('ActionRunner: store, catalog and policies must share one registry');
    }
    this.store = store;
    this.catalog = catalog;
    this.policies = policies;
    this.audit = audit;
  }

  /**
   * Plan a call: validated params, policy decision, precondition/transition checks and
   * the property diff. Never writes. Throws only for unknown actions/objects and bad input.
   */
  plan(principal: Principal, actionName: string, objectId: string | number, rawParams: unknown, dryRun = true): ActionPlan {
    checkPrincipal(principal);
    const a = this.catalog.get(actionName);
    if (!a) throw new OntologyError('not_found', `unknown action ${actionName}`);
    const params = this.catalog.validateParams(actionName, rawParams);
    const before = this.store.getObject(a.objectType, objectId);
    if (!before) throw new OntologyError('not_found', `${a.objectType} ${objectId} not found`);
    const reasons: string[] = [];

    if (a.preconditions && !matchesFilter(before.data, a.preconditions)) {
      reasons.push(`precondition failed: ${a.objectType} ${before.id} does not match ${JSON.stringify(a.preconditions)}`);
    }
    if (a.transition) {
      const from = before.data[a.transition.property];
      const to = params[a.transition.param];
      if (to !== undefined && to !== from) {
        const next = typeof from === 'string' ? a.transition.allowed[from] : undefined;
        if (!next || !next.includes(to as string)) reasons.push(`transition ${a.transition.property} ${String(from)} -> ${String(to)} is not allowed`);
      } else if (to !== undefined) reasons.push(`${a.transition.property} is already ${String(to)}`);
    }

    const next: Record<string, unknown> = { ...before.data };
    for (const [prop, ev] of Object.entries(a.set)) {
      if ('param' in ev) { if (params[ev.param] !== undefined) next[prop] = params[ev.param]; }
      else if (ev.value === null) delete next[prop];
      else next[prop] = ev.value;
    }
    let after: Record<string, unknown> | null = null;
    try { after = this.store.registry.validateObject(a.objectType, next); } catch (e) {
      if (!(e instanceof OntologyError)) throw e;
      reasons.push(e.message);
    }
    const changes: Change[] = [];
    if (after) {
      for (const k of [...new Set([...Object.keys(before.data), ...Object.keys(after)])].sort()) {
        if (canonicalJson(before.data[k]) !== canonicalJson(after[k])) changes.push({ property: k, from: before.data[k] ?? null, to: after[k] ?? null });
      }
    }
    const policy = this.policies.decide(principal, actionName, a.objectType, before.data, changes.map((c) => c.property));
    // A denied caller learns only that it was denied, not the object's contents.
    const visibleBefore = policy.allowed ? before : null;
    return {
      action: a.name, actionVersion: a.version, objectType: a.objectType, objectId: before.id, principal: principal.id,
      params, allowed: policy.allowed && !reasons.length,
      reasons: policy.allowed ? reasons : policy.reasons,
      policy, changes: policy.allowed ? changes : [], before: visibleBefore, after: policy.allowed ? after : null, dryRun,
    };
  }

  /**
   * Run an action. dryRun returns the plan and writes nothing (no store write, no audit
   * entry). Otherwise denied/rejected attempts are audited and thrown as `forbidden` /
   * `precondition_failed`; committed ones patch the object (version-checked) and are audited.
   */
  async apply(principal: Principal, actionName: string, objectId: string | number, params: unknown, options: RunOptions = {}): Promise<{ plan: ActionPlan; object: ObjectRecord | null; audit: AuditEntry | null }> {
    const plan = this.plan(principal, actionName, objectId, params, !!options.dryRun);
    if (options.dryRun) return { plan, object: null, audit: null };
    const current = this.store.getObject(plan.objectType, plan.objectId)!;
    const base = {
      actor: principal.id, actorKind: principal.kind ?? 'user', action: plan.action, actionVersion: plan.actionVersion,
      objectType: plan.objectType, objectId: plan.objectId, params: plan.params,
    };
    if (!plan.policy.allowed) {
      await this.audit.append({ ...base, outcome: 'denied', reasons: plan.reasons, changes: [], objectVersion: current.version });
      throw new OntologyError('forbidden', `${principal.id} may not ${actionName} ${plan.objectType} ${plan.objectId}`, plan.reasons);
    }
    if (!plan.allowed) {
      await this.audit.append({ ...base, outcome: 'rejected', reasons: plan.reasons, changes: [], objectVersion: current.version });
      throw new OntologyError('precondition_failed', `${actionName} cannot run on ${plan.objectType} ${plan.objectId}`, plan.reasons);
    }
    const expected = options.expectedVersion ?? current.version;
    let object: ObjectRecord;
    if (plan.changes.length) {
      const patch: Record<string, unknown> = {};
      for (const c of plan.changes) patch[c.property] = c.to;
      object = this.store.patchObject(plan.objectType, plan.objectId, patch, { expectedVersion: expected });
    } else {
      if (expected !== current.version) throw new OntologyError('version_conflict', `${plan.objectType} ${plan.objectId} is at version ${current.version}, not ${expected}`);
      object = current;
    }
    const audit = await this.audit.append({ ...base, outcome: 'committed', reasons: [], changes: plan.changes, objectVersion: object.version });
    return { plan, object, audit };
  }

  /** MCP-style tool descriptors (name, description, JSON Schema input) for agents. */
  toolDescriptors(): ToolDescriptor[] {
    return this.catalog.list().map((a) => {
      const def = this.store.registry.getObjectType(a.objectType)!;
      const props: Record<string, unknown> = {};
      for (const [k, p] of Object.entries(a.parameters)) props[k] = jsonSchemaFor(p);
      return {
        name: `ontology_action_${a.name}`,
        description: `${a.description} Target: ${a.objectType} by ${def.primaryKey}. Set dryRun to preview the change without committing.`,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['objectId', 'params'],
          properties: {
            objectId: { type: 'string', description: `${a.objectType}.${def.primaryKey}` },
            params: {
              type: 'object', additionalProperties: false, properties: props,
              required: Object.entries(a.parameters).filter(([, p]) => p.required).map(([k]) => k),
            },
            dryRun: { type: 'boolean', default: false },
            expectedVersion: { type: 'integer', minimum: 1 },
          },
        },
      };
    });
  }
}

function jsonSchemaFor(p: PropertyDef): Record<string, unknown> {
  const s: Record<string, unknown> = {};
  if (p.description) s.description = p.description;
  switch (p.type) {
    case 'string': s.type = 'string'; if (p.min !== undefined) s.minLength = p.min; if (p.max !== undefined) s.maxLength = p.max; break;
    case 'number': case 'integer': s.type = p.type; if (p.min !== undefined) s.minimum = p.min; if (p.max !== undefined) s.maximum = p.max; break;
    case 'boolean': s.type = 'boolean'; break;
    case 'enum': s.type = 'string'; s.enum = [...p.values!]; break;
    case 'timestamp': s.type = ['string', 'integer']; s.description = `${p.description ? `${p.description}. ` : ''}ISO-8601 or epoch milliseconds`; break;
    case 'json': break;
  }
  return s;
}
