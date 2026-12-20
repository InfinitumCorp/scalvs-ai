// Ontology instance store: objects and links, validated against the governed registry.
//
// Every write goes through OntologyRegistry.validateObject, link writes check the link
// type's source/target constraints and cardinality, and each object keeps a version and
// audit timestamps. The whole store (registry definitions + instances) serialises to one
// JSON snapshot that is persisted in Workers KV (api/_vault.js kv(): CONNECT binding, or the
// in-memory KV used by npm run dev and tests) with an optimistic revision check.
//
// Server-only, erasable TypeScript (runs under Node's type stripping like api/_conjure-engine.ts).

import { OntologyRegistry, OntologyError, matchesFilter } from './registry.ts';
import type { Filter, LinkType, OntologySnapshot, RegistryOptions } from './registry.ts';

export type ObjectId = string | number;

export interface ObjectRecord {
  type: string;
  id: string;
  data: Record<string, unknown>;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface LinkRecord {
  link: string;
  sourceType: string;
  sourceId: string;
  targetType: string;
  targetId: string;
  createdAt: string;
}

export interface Neighbour {
  /** Name the link was traversed under (link name, inverse name, or link name for undirected). */
  via: string;
  link: string;
  direction: 'out' | 'in';
  object: ObjectRecord;
}

export interface ListOptions {
  where?: Filter;
  limit?: number;
  offset?: number;
  orderBy?: string;
  desc?: boolean;
}

export interface StoreSnapshot {
  format: 'scalvs-ontology-store';
  formatVersion: 1;
  revision: number;
  registry: OntologySnapshot;
  objects: ObjectRecord[];
  links: LinkRecord[];
}

export const MAX_LIST_LIMIT = 500;
/** Largest snapshot written to KV (Workers KV allows 25 MiB per value). */
export const MAX_SNAPSHOT_CHARS = 20 * 1024 * 1024;

const clone = <T>(v: T): T => structuredClone(v);
const ref = (type: string, id: string) => `${type}\u0000${id}`;
const linkKey = (l: Pick<LinkRecord, 'link' | 'sourceType' | 'sourceId' | 'targetType' | 'targetId'>) =>
  [l.link, l.sourceType, l.sourceId, l.targetType, l.targetId].join('\u0000');

function normaliseId(id: unknown): string {
  if (typeof id === 'number' && Number.isInteger(id)) return String(id);
  if (typeof id === 'string' && id.trim() && id.length <= 256) return id;
  throw new OntologyError('invalid_object', 'object id must be a non-empty string (<= 256 chars) or an integer');
}

function compare(a: unknown, b: unknown): number {
  const na = a === undefined || a === null;
  const nb = b === undefined || b === null;
  if (na || nb) return na === nb ? 0 : na ? 1 : -1; // missing values sort last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

export interface StoreOptions extends RegistryOptions {}

export class OntologyStore {
  readonly registry: OntologyRegistry;
  /** Increases by one on every committed write; persisted for optimistic concurrency. */
  revision = 0;
  #objects = new Map<string, Map<string, ObjectRecord>>();
  #links = new Map<string, LinkRecord>();
  /** ref(type,id) -> link keys touching that object. */
  #adjacency = new Map<string, Set<string>>();
  #now: () => Date;

  constructor(registry: OntologyRegistry, options: StoreOptions = {}) {
    if (!(registry instanceof OntologyRegistry)) throw new TypeError('OntologyStore needs an OntologyRegistry');
    this.registry = registry;
    this.#now = options.now ?? (() => new Date());
  }

  /* ---------------- Objects ---------------- */

  #bucket(type: string) {
    let b = this.#objects.get(type);
    if (!b) { b = new Map(); this.#objects.set(type, b); }
    return b;
  }

  #requireType(type: string) {
    const def = this.registry.getObjectType(type);
    if (!def) throw new OntologyError('not_found', `unknown object type ${type}`);
    return def;
  }

  /**
   * Create or fully replace an object. New objects of a deprecated type are refused
   * (existing ones can still be updated so data can be migrated off it).
   */
  upsertObject(type: string, data: unknown): ObjectRecord {
    const def = this.#requireType(type);
    const clean = this.registry.validateObject(type, data);
    const id = normaliseId(clean[def.primaryKey]);
    const bucket = this.#bucket(type);
    const existing = bucket.get(id);
    const at = this.#now().toISOString();
    if (!existing && def.deprecated) {
      throw new OntologyError('deprecated', `${type} is deprecated${def.deprecated.replacedBy ? `; use ${def.deprecated.replacedBy}` : ''}`);
    }
    const rec: ObjectRecord = existing
      ? { ...existing, data: clean, version: existing.version + 1, updatedAt: at }
      : { type, id, data: clean, version: 1, createdAt: at, updatedAt: at };
    bucket.set(id, rec);
    this.revision += 1;
    return clone(rec);
  }

  /** Merge a partial update into an existing object; the merged result is re-validated. */
  patchObject(type: string, id: ObjectId, patch: unknown, options: { expectedVersion?: number } = {}): ObjectRecord {
    const def = this.#requireType(type);
    const key = normaliseId(id);
    const existing = this.#objects.get(type)?.get(key);
    if (!existing) throw new OntologyError('not_found', `${type} ${key} not found`);
    if (options.expectedVersion !== undefined && options.expectedVersion !== existing.version) {
      throw new OntologyError('version_conflict', `${type} ${key} is at version ${existing.version}, not ${options.expectedVersion}`);
    }
    const partial = this.registry.validateObject(type, patch, { partial: true });
    if (Object.hasOwn(partial, def.primaryKey) && normaliseId(partial[def.primaryKey]) !== key) {
      throw new OntologyError('invalid_object', `${def.primaryKey}: primary key cannot change`);
    }
    const merged: Record<string, unknown> = { ...existing.data, ...partial };
    for (const k of Object.keys(merged)) if (merged[k] === null && !def.properties[k]?.required) delete merged[k];
    const clean = this.registry.validateObject(type, merged);
    const rec: ObjectRecord = { ...existing, data: clean, version: existing.version + 1, updatedAt: this.#now().toISOString() };
    this.#objects.get(type)!.set(key, rec);
    this.revision += 1;
    return clone(rec);
  }

  getObject(type: string, id: ObjectId): ObjectRecord | undefined {
    const r = this.#objects.get(type)?.get(normaliseId(id));
    return r && clone(r);
  }

  /** Delete an object and every link touching it. Returns false if it did not exist. */
  deleteObject(type: string, id: ObjectId): { deleted: boolean; linksRemoved: number } {
    const key = normaliseId(id);
    const bucket = this.#objects.get(type);
    if (!bucket?.has(key)) return { deleted: false, linksRemoved: 0 };
    const keys = [...(this.#adjacency.get(ref(type, key)) ?? [])];
    for (const k of keys) this.#dropLink(k);
    bucket.delete(key);
    this.revision += 1;
    return { deleted: true, linksRemoved: keys.length };
  }

  /** Filtered, ordered, paginated listing of one object type. */
  listObjects(type: string, options: ListOptions = {}): { total: number; items: ObjectRecord[] } {
    const def = this.#requireType(type);
    // Non-numeric / NaN paging inputs fall back to defaults instead of yielding an empty page.
    const num = (v: unknown, d: number) => (typeof v === 'number' && !Number.isNaN(v) ? v : d);
    const limit = Math.min(Math.max(Math.trunc(num(options.limit, 100)), 0), MAX_LIST_LIMIT);
    const offset = Math.min(Math.max(Math.trunc(num(options.offset, 0)), 0), Number.MAX_SAFE_INTEGER);
    if (options.orderBy !== undefined && !Object.hasOwn(def.properties, options.orderBy)) {
      throw new OntologyError('invalid_query', `orderBy: ${options.orderBy} is not a property of ${type}`);
    }
    this.#checkFilterProps(type, options.where);
    let rows = [...(this.#objects.get(type)?.values() ?? [])].filter((r) => matchesFilter(r.data, options.where));
    const by = options.orderBy ?? def.primaryKey;
    rows.sort((a, b) => compare(a.data[by], b.data[by]) * (options.desc ? -1 : 1) || compare(a.id, b.id));
    return { total: rows.length, items: rows.slice(offset, offset + limit).map(clone) };
  }

  /** Every object of a type matching a filter (no pagination; used by aggregation). */
  scan(type: string, where?: Filter): ObjectRecord[] {
    this.#requireType(type);
    this.#checkFilterProps(type, where);
    return [...(this.#objects.get(type)?.values() ?? [])].filter((r) => matchesFilter(r.data, where)).map(clone);
  }

  count(type?: string): number {
    if (type) return this.#objects.get(type)?.size ?? 0;
    let n = 0;
    for (const b of this.#objects.values()) n += b.size;
    return n;
  }

  #checkFilterProps(type: string, where: Filter | undefined) {
    if (!where) return;
    const def = this.registry.getObjectType(type)!;
    const walk = (f: Filter) => {
      if (f === null || typeof f !== 'object' || Array.isArray(f)) throw new OntologyError('invalid_query', 'filter must be an object');
      for (const [k, v] of Object.entries(f)) {
        if (k === '$or' || k === '$and') {
          if (!Array.isArray(v)) throw new OntologyError('invalid_query', `${k} must be an array`);
          (v as Filter[]).forEach(walk);
        } else if (k === '$not') walk(v as Filter);
        else if (!Object.hasOwn(def.properties, k)) throw new OntologyError('invalid_query', `filter: ${k} is not a property of ${type}`);
      }
    };
    walk(where);
  }

  /* ---------------- Links ---------------- */

  /**
   * Resolve a link name (or inverse name) plus the two ends as given into the
   * canonical stored orientation (source -> target as declared on the link type).
   */
  #orient(name: string, fromType: string, fromId: ObjectId, toType: string, toId: ObjectId) {
    const resolved = this.registry.resolveLink(name);
    if (!resolved) throw new OntologyError('not_found', `unknown link type ${name}`);
    const { link, inverse } = resolved;
    let s = { type: fromType, id: normaliseId(fromId) };
    let t = { type: toType, id: normaliseId(toId) };
    if (inverse) [s, t] = [t, s];
    if (!link.directional && s.type === t.type && s.id > t.id) [s, t] = [t, s]; // one key per undirected pair
    if (!link.directional && link.source !== link.target && s.type === link.target && t.type === link.source) [s, t] = [t, s];
    if (s.type !== link.source || t.type !== link.target) {
      throw new OntologyError('invalid_link', `${name} links ${inverse ? `${link.target} -> ${link.source}` : `${link.source} -> ${link.target}`}, not ${fromType} -> ${toType}`);
    }
    return { link, rec: { link: link.name, sourceType: s.type, sourceId: s.id, targetType: t.type, targetId: t.id } };
  }

  #linksAt(type: string, id: string, linkName: string): LinkRecord[] {
    return [...(this.#adjacency.get(ref(type, id)) ?? [])].map((k) => this.#links.get(k)!).filter((l) => l.link === linkName);
  }

  #checkCardinality(link: LinkType, rec: Omit<LinkRecord, 'createdAt'>) {
    const outgoing = this.#linksAt(rec.sourceType, rec.sourceId, link.name).filter((l) => l.sourceType === rec.sourceType && l.sourceId === rec.sourceId);
    const incoming = this.#linksAt(rec.targetType, rec.targetId, link.name).filter((l) => l.targetType === rec.targetType && l.targetId === rec.targetId);
    const singleTarget = link.cardinality === 'one-to-one' || link.cardinality === 'many-to-one';
    const singleSource = link.cardinality === 'one-to-one' || link.cardinality === 'one-to-many';
    if (singleTarget && outgoing.length) {
      throw new OntologyError('cardinality', `${link.name} is ${link.cardinality}: ${rec.sourceType} ${rec.sourceId} already links to ${outgoing[0].targetType} ${outgoing[0].targetId}`);
    }
    if (singleSource && incoming.length) {
      throw new OntologyError('cardinality', `${link.name} is ${link.cardinality}: ${rec.targetType} ${rec.targetId} is already linked from ${incoming[0].sourceType} ${incoming[0].sourceId}`);
    }
  }

  /** Create a link. `name` may be the link name or its inverse name (ends are swapped). */
  link(name: string, fromType: string, fromId: ObjectId, toType: string, toId: ObjectId): LinkRecord {
    const { link, rec } = this.#orient(name, fromType, fromId, toType, toId);
    if (link.deprecated) throw new OntologyError('deprecated', `link type ${link.name} is deprecated`);
    for (const [t, i] of [[rec.sourceType, rec.sourceId], [rec.targetType, rec.targetId]]) {
      if (!this.#objects.get(t)?.has(i)) throw new OntologyError('not_found', `${t} ${i} not found`);
    }
    if (!link.directional && rec.sourceType === rec.targetType && rec.sourceId === rec.targetId) {
      throw new OntologyError('invalid_link', 'an object cannot be linked to itself by an undirected link');
    }
    const key = linkKey(rec);
    if (this.#links.has(key)) throw new OntologyError('conflict', `${link.name} ${rec.sourceId} -> ${rec.targetId} already exists`);
    this.#checkCardinality(link, rec);
    const stored: LinkRecord = { ...rec, createdAt: this.#now().toISOString() };
    this.#addLink(key, stored);
    this.revision += 1;
    return clone(stored);
  }

  unlink(name: string, fromType: string, fromId: ObjectId, toType: string, toId: ObjectId): boolean {
    const { rec } = this.#orient(name, fromType, fromId, toType, toId);
    const key = linkKey(rec);
    if (!this.#links.has(key)) return false;
    this.#dropLink(key);
    this.revision += 1;
    return true;
  }

  #addLink(key: string, l: LinkRecord) {
    this.#links.set(key, l);
    for (const r of [ref(l.sourceType, l.sourceId), ref(l.targetType, l.targetId)]) {
      let s = this.#adjacency.get(r);
      if (!s) { s = new Set(); this.#adjacency.set(r, s); }
      s.add(key);
    }
  }

  #dropLink(key: string) {
    const l = this.#links.get(key);
    if (!l) return;
    this.#links.delete(key);
    for (const r of [ref(l.sourceType, l.sourceId), ref(l.targetType, l.targetId)]) {
      const s = this.#adjacency.get(r);
      s?.delete(key);
      if (s && !s.size) this.#adjacency.delete(r);
    }
  }

  /**
   * Objects directly linked to (type, id). `via` restricts to one link name or
   * inverse name, traversed in the direction that name implies.
   */
  neighbours(type: string, id: ObjectId, options: { via?: string } = {}): Neighbour[] {
    const key = normaliseId(id);
    let only: { name: string; dir?: 'out' | 'in' } | undefined;
    if (options.via !== undefined) {
      const r = this.registry.resolveLink(options.via);
      if (!r) throw new OntologyError('not_found', `unknown link type ${options.via}`);
      only = { name: r.link.name, dir: r.link.directional ? (r.inverse ? 'in' : 'out') : undefined };
    }
    const out: Neighbour[] = [];
    for (const k of this.#adjacency.get(ref(type, key)) ?? []) {
      const l = this.#links.get(k)!;
      const isSource = l.sourceType === type && l.sourceId === key;
      const direction = isSource ? 'out' : 'in';
      if (only && (l.link !== only.name || (only.dir && only.dir !== direction))) continue;
      const def = this.registry.getLinkType(l.link)!;
      const [ot, oi] = isSource ? [l.targetType, l.targetId] : [l.sourceType, l.sourceId];
      const object = this.#objects.get(ot)?.get(oi);
      if (!object) continue;
      const via = !def.directional || direction === 'out' ? def.name : (def.inverseName ?? def.name);
      out.push({ via, link: def.name, direction, object: clone(object) });
    }
    out.sort((a, b) => compare(a.via, b.via) || compare(a.object.type, b.object.type) || compare(a.object.id, b.object.id));
    return out;
  }

  listLinks(name?: string): LinkRecord[] {
    return [...this.#links.values()].filter((l) => !name || l.link === name).map(clone)
      .sort((a, b) => compare(linkKey(a), linkKey(b)));
  }

  /* ---------------- Serialisation ---------------- */

  toJSON(): StoreSnapshot {
    const objects: ObjectRecord[] = [];
    for (const type of [...this.#objects.keys()].sort()) {
      for (const id of [...this.#objects.get(type)!.keys()].sort()) objects.push(clone(this.#objects.get(type)!.get(id)!));
    }
    return {
      format: 'scalvs-ontology-store',
      formatVersion: 1,
      revision: this.revision,
      registry: this.registry.toJSON(),
      objects,
      links: this.listLinks(),
    };
  }

  /**
   * Rebuild a store from a snapshot: the registry is rebuilt (and re-validated), every
   * object is re-validated against its type, and every link against its type and
   * cardinality. Versions and timestamps are kept as stored.
   */
  static fromJSON(snapshot: unknown, options: StoreOptions = {}): OntologyStore {
    const s = snapshot as StoreSnapshot;
    if (!s || typeof s !== 'object' || s.format !== 'scalvs-ontology-store' || s.formatVersion !== 1
      || !Number.isInteger(s.revision) || s.revision < 0 || !Array.isArray(s.objects) || !Array.isArray(s.links)) {
      throw new OntologyError('invalid_snapshot', 'not a scalvs-ontology-store v1 snapshot');
    }
    const store = new OntologyStore(OntologyRegistry.fromJSON(s.registry, options), options);
    for (const o of s.objects) {
      const def = store.registry.getObjectType(o?.type);
      if (!def) throw new OntologyError('invalid_snapshot', `object of unknown type ${o?.type}`);
      const data = store.registry.validateObject(o.type, o.data);
      const id = normaliseId(data[def.primaryKey]);
      if (id !== o.id || !Number.isInteger(o.version) || o.version < 1 || typeof o.createdAt !== 'string' || typeof o.updatedAt !== 'string') {
        throw new OntologyError('invalid_snapshot', `object ${o.type} ${o.id} is inconsistent`);
      }
      const bucket = store.#bucket(o.type);
      if (bucket.has(id)) throw new OntologyError('invalid_snapshot', `duplicate ${o.type} ${id}`);
      bucket.set(id, { type: o.type, id, data, version: o.version, createdAt: o.createdAt, updatedAt: o.updatedAt });
    }
    for (const l of s.links) {
      const { link, rec } = store.#orient(l?.link, l?.sourceType, l?.sourceId, l?.targetType, l?.targetId);
      for (const [t, i] of [[rec.sourceType, rec.sourceId], [rec.targetType, rec.targetId]]) {
        if (!store.#objects.get(t)?.has(i)) throw new OntologyError('invalid_snapshot', `link ${l.link} points at missing ${t} ${i}`);
      }
      const key = linkKey(rec);
      if (store.#links.has(key)) throw new OntologyError('invalid_snapshot', `duplicate link ${l.link}`);
      store.#checkCardinality(link, rec);
      store.#addLink(key, { ...rec, createdAt: typeof l.createdAt === 'string' ? l.createdAt : new Date(0).toISOString() });
    }
    store.revision = s.revision;
    return store;
  }
}

/* ---------------- KV persistence ---------------- */

/** Minimal Workers-KV shape (api/_vault.js kv(env) returns one). */
export interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

const KEY_RE = /^ontology:[A-Za-z0-9_:-]{1,120}$/;
export const ontologyKey = (scope: string) => {
  const key = `ontology:${scope}`;
  if (!KEY_RE.test(key)) throw new OntologyError('invalid_key', 'ontology scope must be 1-120 chars of A-Z a-z 0-9 _ : -');
  return key;
};

/** Load a persisted store, or null when nothing is stored under the scope. */
export async function loadStore(kv: KvLike, scope: string, options: StoreOptions = {}): Promise<OntologyStore | null> {
  const raw = await kv.get(ontologyKey(scope));
  if (raw === null || raw === undefined) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new OntologyError('invalid_snapshot', 'stored ontology is not valid JSON'); }
  return OntologyStore.fromJSON(parsed, options);
}

/**
 * Persist a store. `baseRevision` is the revision the caller loaded (null for a first
 * save); if the stored copy has moved on, nothing is written and `version_conflict` is
 * thrown so the caller can reload and retry. Like api/_sync-store.js's KV path, the
 * check and the write are not atomic across regions.
 */
export async function saveStore(kv: KvLike, scope: string, store: OntologyStore, baseRevision: number | null): Promise<{ revision: number; bytes: number }> {
  const key = ontologyKey(scope);
  const raw = await kv.get(key);
  let current: number | null = null;
  if (raw !== null && raw !== undefined) {
    try { current = JSON.parse(raw)?.revision ?? null; } catch { current = null; }
  }
  if (current !== baseRevision) {
    throw new OntologyError('version_conflict', `stored ontology is at revision ${current}, expected ${baseRevision}`);
  }
  if (baseRevision !== null && store.revision <= baseRevision) store.revision = baseRevision + 1;
  const text = JSON.stringify(store.toJSON());
  if (text.length > MAX_SNAPSHOT_CHARS) throw new OntologyError('too_large', `ontology snapshot is ${text.length} chars (max ${MAX_SNAPSHOT_CHARS})`);
  await kv.put(key, text);
  return { revision: store.revision, bytes: text.length };
}
