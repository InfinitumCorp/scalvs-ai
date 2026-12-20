// Ontology query engine: policy-aware search, link traversal, path finding and
// governed metric aggregation over an OntologyStore.
//
// Every read goes through PolicySet.redact, so a principal (user, service or AI agent)
// only ever sees rows its policies let it read, without denied or unauthorised pii
// columns. Filters, text search and ordering run on the redacted row, so hidden columns
// cannot be probed. Traversal never passes through an unreadable object, and an
// unreadable start object looks exactly like a missing one (not_found). Metric
// aggregation runs the canonical MetricEngine over the principal's readable rows only
// and refuses metrics that would read a column hidden from the principal.
//
// Server-only, erasable TypeScript (runs under Node type stripping).

import { OntologyError, matchesFilter } from './registry.ts';
import type { Filter } from './registry.ts';
import { OntologyStore, MAX_LIST_LIMIT } from './store.ts';
import type { ObjectId, ObjectRecord } from './store.ts';
import { PolicySet } from './actions.ts';
import type { Principal } from './actions.ts';
import { MetricEngine } from './metrics.ts';
import type { EvaluateOptions, MetricResult } from './metrics.ts';

export interface ObjectRef { type: string; id: string }

export interface QueryHit {
  type: string;
  id: string;
  version: number;
  updatedAt: string;
  /** Redacted properties visible to the principal. */
  data: Record<string, unknown>;
}

export interface SearchOptions {
  where?: Filter;
  /** Case-insensitive substring match over the visible string properties (max 200 chars). */
  text?: string;
  orderBy?: string;
  desc?: boolean;
  limit?: number;
  offset?: number;
}

export interface TraverseOptions {
  /** Link names or inverse names to follow (omit: every link type). */
  via?: string[];
  /** Hops from the start object, 1..MAX_TRAVERSE_DEPTH (default 2). */
  depth?: number;
  /** Only return objects of these types (traversal still passes through others). */
  types?: string[];
  /** Stop after this many objects (default 200, max MAX_TRAVERSE_NODES). */
  maxNodes?: number;
}

export interface TraverseNode extends QueryHit {
  depth: number;
  /** Link names (as traversed) from the start object to this one, along the first path found. */
  path: string[];
}

export interface TraverseEdge {
  from: ObjectRef;
  to: ObjectRef;
  via: string;
  link: string;
  direction: 'out' | 'in';
}

export interface Hop extends TraverseEdge {}

export interface PathOptions {
  via?: string[];
  /** Max hops per path, 1..MAX_TRAVERSE_DEPTH (default 4). */
  maxDepth?: number;
  /** Max paths returned, 1..MAX_PATHS (default 20). */
  maxPaths?: number;
}

export const MAX_TRAVERSE_DEPTH = 6;
export const MAX_TRAVERSE_NODES = 2000;
export const MAX_PATHS = 100;
/** Bounds the work of one path search (neighbour expansions). */
export const MAX_PATH_EXPANSIONS = 20_000;
export const MAX_TEXT_QUERY = 200;

const refKey = (type: string, id: string) => `${type}\u0000${id}`;

function intIn(v: unknown, name: string, min: number, max: number, dflt: number): number {
  if (v === undefined) return dflt;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new OntologyError('invalid_query', `${name} must be an integer from ${min} to ${max}`);
  }
  return v;
}

function normId(id: unknown): string {
  if (typeof id === 'number' && Number.isInteger(id)) return String(id);
  if (typeof id === 'string' && id.trim() && id.length <= 256) return id;
  throw new OntologyError('invalid_query', 'object id must be a non-empty string (<= 256 chars) or an integer');
}

function compare(a: unknown, b: unknown): number {
  const na = a === undefined || a === null;
  const nb = b === undefined || b === null;
  if (na || nb) return na === nb ? 0 : na ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
}

/**
 * Read-only view of a store restricted to the rows a principal may read. Used only to
 * feed MetricEngine, which reads through scan(), registry and revision.
 */
class ReadableView extends OntologyStore {
  #base: OntologyStore;
  #keep: (r: ObjectRecord) => boolean;
  constructor(base: OntologyStore, keep: (r: ObjectRecord) => boolean) {
    super(base.registry);
    this.#base = base;
    this.#keep = keep;
    this.revision = base.revision;
  }
  scan(type: string, where?: Filter): ObjectRecord[] {
    return this.#base.scan(type, where).filter((r) => this.#keep(r));
  }
  upsertObject(): never { throw new OntologyError('forbidden', 'read-only view'); }
  patchObject(): never { throw new OntologyError('forbidden', 'read-only view'); }
  deleteObject(): never { throw new OntologyError('forbidden', 'read-only view'); }
  link(): never { throw new OntologyError('forbidden', 'read-only view'); }
  unlink(): never { throw new OntologyError('forbidden', 'read-only view'); }
}

export class QueryEngine {
  readonly store: OntologyStore;
  readonly policies: PolicySet;
  #now: () => Date;

  constructor(store: OntologyStore, policies: PolicySet, options: { now?: () => Date } = {}) {
    if (!(store instanceof OntologyStore)) throw new TypeError('QueryEngine needs an OntologyStore');
    if (!(policies instanceof PolicySet)) throw new TypeError('QueryEngine needs a PolicySet');
    if (policies.registry !== store.registry) throw new TypeError('store and policies must share one registry');
    this.store = store;
    this.policies = policies;
    this.#now = options.now ?? (() => new Date());
  }

  #hit(principal: Principal, rec: ObjectRecord): QueryHit | null {
    const data = this.policies.redact(principal, rec.type, rec.data);
    return data ? { type: rec.type, id: rec.id, version: rec.version, updatedAt: rec.updatedAt, data } : null;
  }

  #via(via: unknown): string[] | undefined {
    if (via === undefined) return undefined;
    if (!Array.isArray(via) || !via.length || via.length > 32 || !via.every((v) => typeof v === 'string')) {
      throw new OntologyError('invalid_query', 'via must be a non-empty list (max 32) of link names');
    }
    for (const v of via) if (!this.store.registry.resolveLink(v)) throw new OntologyError('invalid_query', `via: unknown link type ${v}`);
    return [...new Set(via as string[])];
  }

  #requireType(type: unknown): string {
    if (typeof type !== 'string' || !this.store.registry.getObjectType(type)) {
      throw new OntologyError('invalid_query', `unknown object type ${String(type)}`);
    }
    return type;
  }

  /** One object as the principal sees it; null if missing or unreadable (indistinguishable). */
  get(principal: Principal, type: string, id: ObjectId): QueryHit | null {
    this.#requireType(type);
    const rec = this.store.getObject(type, normId(id));
    return rec ? this.#hit(principal, rec) : null;
  }

  /** Filtered, ordered, paginated search over the principal's readable, redacted rows. */
  search(principal: Principal, type: string, options: SearchOptions = {}): { total: number; items: QueryHit[] } {
    this.#requireType(type);
    if (options === null || typeof options !== 'object') throw new OntologyError('invalid_query', 'options must be an object');
    const def = this.store.registry.getObjectType(type)!;
    const limit = intIn(options.limit, 'limit', 0, MAX_LIST_LIMIT, 100);
    const offset = intIn(options.offset, 'offset', 0, Number.MAX_SAFE_INTEGER, 0);
    if (options.orderBy !== undefined && (typeof options.orderBy !== 'string' || !Object.hasOwn(def.properties, options.orderBy))) {
      throw new OntologyError('invalid_query', `orderBy: ${String(options.orderBy)} is not a property of ${type}`);
    }
    let text: string | undefined;
    if (options.text !== undefined) {
      if (typeof options.text !== 'string' || !options.text.trim() || options.text.length > MAX_TEXT_QUERY) {
        throw new OntologyError('invalid_query', `text must be 1-${MAX_TEXT_QUERY} characters`);
      }
      text = options.text.trim().toLowerCase();
    }
    // Validates filter shape and property names against the type (throws invalid_query).
    this.store.scan(type, options.where);
    const hits: QueryHit[] = [];
    for (const rec of this.store.scan(type)) {
      const h = this.#hit(principal, rec);
      if (!h) continue;
      if (!matchesFilter(h.data, options.where)) continue;
      if (text && !Object.values(h.data).some((v) => typeof v === 'string' && v.toLowerCase().includes(text!))) continue;
      hits.push(h);
    }
    const by = options.orderBy ?? def.primaryKey;
    const sign = options.desc ? -1 : 1;
    hits.sort((a, b) => compare(a.data[by], b.data[by]) * sign || compare(a.id, b.id));
    return { total: hits.length, items: hits.slice(offset, offset + limit) };
  }

  /** Readable objects directly linked to a readable object. */
  neighbours(principal: Principal, type: string, id: ObjectId, options: { via?: string[] } = {}): Array<TraverseEdge & { object: QueryHit }> {
    const start = this.#start(principal, type, id);
    const via = this.#via(options.via);
    const cache = new Map<string, QueryHit | null>();
    return this.#expand(principal, start, via, cache).map((e) => ({ ...e.edge, object: e.hit }));
  }

  #start(principal: Principal, type: string, id: ObjectId): QueryHit {
    const hit = this.get(principal, type, id);
    if (!hit) throw new OntologyError('not_found', `no ${type} ${String(id)}`);
    return hit;
  }

  #expand(principal: Principal, from: ObjectRef, via: string[] | undefined, cache: Map<string, QueryHit | null>) {
    const raw = via ? via.flatMap((v) => this.store.neighbours(from.type, from.id, { via: v })) : this.store.neighbours(from.type, from.id);
    const seen = new Set<string>();
    const out: Array<{ edge: TraverseEdge; hit: QueryHit }> = [];
    for (const n of raw) {
      const k = `${n.link}\u0000${n.direction}\u0000${refKey(n.object.type, n.object.id)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const rk = refKey(n.object.type, n.object.id);
      if (!cache.has(rk)) cache.set(rk, this.#hit(principal, n.object));
      const hit = cache.get(rk);
      if (!hit) continue; // never reveal or pass through unreadable objects
      out.push({
        edge: { from: { type: from.type, id: from.id }, to: { type: hit.type, id: hit.id }, via: n.via, link: n.link, direction: n.direction },
        hit,
      });
    }
    out.sort((a, b) => compare(a.edge.via, b.edge.via) || compare(a.hit.type, b.hit.type) || compare(a.hit.id, b.hit.id));
    return out;
  }

  /** Breadth-first multi-hop traversal with depth and size limits. */
  traverse(principal: Principal, type: string, id: ObjectId, options: TraverseOptions = {}): {
    start: QueryHit; nodes: TraverseNode[]; edges: TraverseEdge[]; truncated: boolean;
  } {
    const start = this.#start(principal, type, id);
    const depth = intIn(options.depth, 'depth', 1, MAX_TRAVERSE_DEPTH, 2);
    const maxNodes = intIn(options.maxNodes, 'maxNodes', 1, MAX_TRAVERSE_NODES, 200);
    const via = this.#via(options.via);
    let types: Set<string> | undefined;
    if (options.types !== undefined) {
      if (!Array.isArray(options.types) || !options.types.length) throw new OntologyError('invalid_query', 'types must be a non-empty list');
      types = new Set(options.types.map((t) => this.#requireType(t)));
    }
    const cache = new Map<string, QueryHit | null>([[refKey(start.type, start.id), start]]);
    const visited = new Map<string, TraverseNode>([[refKey(start.type, start.id), { ...start, depth: 0, path: [] }]]);
    const edges: TraverseEdge[] = [];
    const edgeKeys = new Set<string>();
    let frontier: TraverseNode[] = [visited.get(refKey(start.type, start.id))!];
    let truncated = false;
    for (let d = 1; d <= depth && frontier.length && !truncated; d++) {
      const next: TraverseNode[] = [];
      for (const node of frontier) {
        for (const { edge, hit } of this.#expand(principal, node, via, cache)) {
          const k = refKey(hit.type, hit.id);
          if (!visited.has(k)) {
            if (visited.size - 1 >= maxNodes) { truncated = true; break; }
            const n: TraverseNode = { ...hit, depth: d, path: [...node.path, edge.via] };
            visited.set(k, n);
            next.push(n);
          }
          // Each undirected/inverse edge is recorded once.
          const a = refKey(edge.from.type, edge.from.id), b = k;
          const ek = `${edge.link}\u0000${a < b ? a : b}\u0000${a < b ? b : a}`;
          if (!edgeKeys.has(ek)) { edgeKeys.add(ek); edges.push(edge); }
        }
        if (truncated) break;
      }
      frontier = next;
    }
    const nodes = [...visited.values()].filter((n) => n.depth > 0 && (!types || types.has(n.type)));
    nodes.sort((a, b) => a.depth - b.depth || compare(a.type, b.type) || compare(a.id, b.id));
    return { start, nodes, edges, truncated };
  }

  /** Simple paths (no repeated object) between two readable objects, shortest first. */
  paths(principal: Principal, from: ObjectRef, to: ObjectRef, options: PathOptions = {}): { paths: Hop[][]; truncated: boolean } {
    const a = this.#start(principal, this.#requireType(from?.type), from.id);
    const b = this.#start(principal, this.#requireType(to?.type), to.id);
    const maxDepth = intIn(options.maxDepth, 'maxDepth', 1, MAX_TRAVERSE_DEPTH, 4);
    const maxPaths = intIn(options.maxPaths, 'maxPaths', 1, MAX_PATHS, 20);
    const via = this.#via(options.via);
    const target = refKey(b.type, b.id);
    if (refKey(a.type, a.id) === target) return { paths: [[]], truncated: false };
    const cache = new Map<string, QueryHit | null>();
    const adj = new Map<string, Array<{ edge: TraverseEdge; hit: QueryHit }>>();
    let expansions = 0;
    let truncated = false;
    const found: Hop[][] = [];
    // Iterative deepening keeps results shortest-first and bounded.
    for (let limit = 1; limit <= maxDepth && !truncated; limit++) {
      const onPath = new Set<string>([refKey(a.type, a.id)]);
      const hops: Hop[] = [];
      const dfs = (node: ObjectRef, remaining: number): void => {
        if (truncated) return;
        const k = refKey(node.type, node.id);
        let list = adj.get(k);
        if (!list) {
          if (++expansions > MAX_PATH_EXPANSIONS) { truncated = true; return; }
          list = this.#expand(principal, node, via, cache);
          adj.set(k, list);
        }
        for (const { edge, hit } of list) {
          const hk = refKey(hit.type, hit.id);
          if (onPath.has(hk)) continue;
          hops.push(edge);
          if (hk === target) {
            if (remaining === 1) {
              if (found.length >= maxPaths) { truncated = true; hops.pop(); return; }
              found.push(hops.map((h) => ({ ...h, from: { ...h.from }, to: { ...h.to } })));
            }
          } else if (remaining > 1) {
            onPath.add(hk);
            dfs(hit, remaining - 1);
            onPath.delete(hk);
          }
          hops.pop();
          if (truncated) return;
        }
      };
      dfs(a, limit);
    }
    return { paths: found, truncated };
  }

  /**
   * Evaluate a governed metric over the rows the principal may read. Refused (forbidden)
   * when the metric, scope or groupBy reads a column hidden from the principal on any of
   * those rows, so a KPI can never leak a hidden value.
   */
  aggregate(principal: Principal, metric: string, options: EvaluateOptions = {}): MetricResult & { scopedTo: string } {
    const engine0 = new MetricEngine(this.store, { now: this.#now });
    const deps = engine0.dependencies(metric);
    const needed = new Map<string, Set<string>>();
    const need = (type: string, prop: string) => {
      if (!needed.has(type)) needed.set(type, new Set());
      needed.get(type)!.add(prop);
    };
    for (const p of deps.properties) { const i = p.indexOf('.'); need(p.slice(0, i), p.slice(i + 1)); }
    for (const t of deps.objectTypes) {
      if (typeof options.groupBy === 'string') need(t, options.groupBy);
      const scope = options.scope?.[t];
      if (scope && typeof scope === 'object') for (const k of filterKeys(scope)) need(t, k);
    }
    const verdict = new Map<string, boolean>();
    const hidden = new Set<string>();
    const keep = (r: ObjectRecord): boolean => {
      const k = refKey(r.type, r.id);
      if (verdict.has(k)) return verdict.get(k)!;
      const visible = this.policies.redact(principal, r.type, r.data);
      if (visible) {
        for (const p of needed.get(r.type) ?? []) {
          if (Object.hasOwn(r.data, p) && r.data[p] !== null && r.data[p] !== undefined && !Object.hasOwn(visible, p)) hidden.add(`${r.type}.${p}`);
        }
      }
      verdict.set(k, visible !== null);
      return visible !== null;
    };
    for (const t of deps.objectTypes) for (const r of this.store.scan(t)) keep(r);
    if (hidden.size) {
      throw new OntologyError('forbidden', `${principal.id} may not aggregate ${metric}`, [...hidden].sort().map((c) => `column ${c} is hidden`));
    }
    const engine = new MetricEngine(new ReadableView(this.store, keep), { now: this.#now });
    return { ...engine.evaluate(metric, options), scopedTo: principal.id };
  }
}

function filterKeys(f: Filter, out: Set<string> = new Set()): Set<string> {
  for (const [k, v] of Object.entries(f)) {
    if ((k === '$or' || k === '$and') && Array.isArray(v)) (v as Filter[]).forEach((s) => filterKeys(s, out));
    else if (k === '$not' && v && typeof v === 'object') filterKeys(v as Filter, out);
    else out.add(k);
  }
  return out;
}
