// Ontology lineage and provenance graph, with impact analysis.
//
// Nodes are addressed as `<kind>:<name>`:
//   source:hubspot.contacts           an upstream system/table (declared)
//   column:hubspot.contacts#email     a column of a declared source (declared)
//   transform:dedupe_contacts         a job/step that reshapes data (declared)
//   object:Lead                       an ontology object type (managed, from the registry)
//   field:Lead.status                 an object type's property (managed)
//   link:works_at                     an ontology link type (managed)
//   metric:conversion_rate            a governed metric (managed)
//   action:qualify_lead               an action type (declared)
//   consumer:agent/sales-copilot      a downstream agent, dashboard or export (declared)
//
// Managed nodes and edges are rebuilt from the OntologyRegistry by sync() (object -> field,
// object -> link, field/object -> metric, metric -> metric), so lineage for the ontology
// itself can never drift from the definitions. Declared nodes and edges describe what
// feeds the ontology (sources -> transforms -> objects/fields, column-level) and what
// reads from it (metrics/objects -> consumers/actions). The graph is kept acyclic.
//
// Per-record provenance (which source/transform produced Lead l1, when, by whom) is kept
// alongside, capped per record. Everything serialises to one JSON snapshot persisted in
// Workers KV next to the store snapshot (ontology:<scope>:lineage).
//
// Server-only, erasable TypeScript (runs under Node's type stripping like api/_conjure-engine.ts).

import { OntologyRegistry, OntologyError } from './registry.ts';
import { OntologyStore, ontologyKey, MAX_SNAPSHOT_CHARS } from './store.ts';
import type { KvLike, ObjectId } from './store.ts';
import { MetricEngine } from './metrics.ts';

export type NodeKind = 'source' | 'column' | 'transform' | 'object' | 'field' | 'link' | 'metric' | 'action' | 'consumer';
export type EdgeKind = 'contains' | 'feeds' | 'connects' | 'computes' | 'reads';

export interface LineageNode {
  id: string;
  kind: NodeKind;
  name: string;
  /** true when derived from the registry by sync(). */
  managed: boolean;
  description?: string;
  owner?: string;
  tags?: string[];
  deprecated?: boolean;
  createdAt: string;
  updatedAt: string;
  by?: string;
}

export interface LineageEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  managed: boolean;
  /** Free-text description of the transformation (e.g. "lower(trim(email))"). */
  note?: string;
  createdAt: string;
  by?: string;
}

export interface ProvenanceEntry {
  /** A source, column or transform node id. */
  source: string;
  transform?: string;
  at: string;
  by?: string;
  note?: string;
}

export interface Reached {
  id: string;
  kind: NodeKind;
  distance: number;
  /** Shortest path from the starting node (inclusive at both ends). */
  path: string[];
}

export interface ImpactReport {
  root: string;
  direction: 'downstream';
  total: number;
  byKind: Partial<Record<NodeKind, string[]>>;
  /** Consumers and actions reached: the things that break or change behaviour. */
  affectedConsumers: string[];
  /** Deprecated nodes reached (still depended on). */
  deprecated: string[];
  nodes: Reached[];
  /** Records whose provenance names the root (sources/columns/transforms only). */
  records?: { total: number; items: { type: string; id: string }[] };
  truncated: boolean;
  generatedAt: string;
}

export interface LineageSnapshot {
  format: 'scalvs-ontology-lineage';
  formatVersion: 1;
  revision: number;
  nodes: LineageNode[];
  edges: LineageEdge[];
  provenance: Record<string, ProvenanceEntry[]>;
}

export const NODE_KINDS: NodeKind[] = ['source', 'column', 'transform', 'object', 'field', 'link', 'metric', 'action', 'consumer'];
const MANAGED_KINDS = new Set<NodeKind>(['object', 'field', 'link', 'metric']);
const DECLARED_KINDS = new Set<NodeKind>(['source', 'column', 'transform', 'action', 'consumer']);
const PROVENANCE_KINDS = new Set<NodeKind>(['source', 'column', 'transform']);
export const MAX_DEPTH = 32;
export const MAX_DECLARED_NODES = 10_000;
export const MAX_DECLARED_EDGES = 50_000;
export const MAX_PROVENANCE_PER_RECORD = 50;
const MAX_IMPACT_RECORDS = 100;

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,127}$/;
const COLUMN_RE = /^([A-Za-z0-9][A-Za-z0-9_.\-/]{0,127})#([A-Za-z0-9_][A-Za-z0-9_.\-]{0,127})$/;
const TAG_RE = /^[a-z0-9][a-z0-9:_.-]{0,63}$/;
const clone = <T>(v: T): T => structuredClone(v);
const edgeKey = (from: string, to: string) => `${from}\u0000${to}`;
const recordKey = (type: string, id: string) => `${type}/${id}`;
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

export function nodeId(kind: NodeKind, name: string) { return `${kind}:${name}`; }

export function parseNodeId(id: unknown): { kind: NodeKind; name: string } {
  if (typeof id !== 'string') throw new OntologyError('invalid_lineage', 'node id must be a string');
  const i = id.indexOf(':');
  const kind = id.slice(0, i) as NodeKind;
  const name = id.slice(i + 1);
  if (i < 1 || !NODE_KINDS.includes(kind) || !name) throw new OntologyError('invalid_lineage', `node id ${id.slice(0, 80)} must look like <kind>:<name> with kind one of ${NODE_KINDS.join(', ')}`);
  return { kind, name };
}

/** Which edge kinds are allowed between which node kinds (declared edges). */
function declaredEdgeKind(from: NodeKind, to: NodeKind): EdgeKind | null {
  if (to === 'source' || to === 'column') return null; // sources are roots
  if (from === 'consumer') return null; // consumers are sinks
  if (to === 'metric' || to === 'link') return null; // computed only from definitions
  if (from === 'source' || from === 'column' || from === 'transform') {
    return to === 'transform' || to === 'object' || to === 'field' || to === 'consumer' || to === 'action' ? 'feeds' : null;
  }
  // from object / field / link / metric / action
  if (to === 'consumer' || to === 'action') return 'reads';
  if (from === 'action' && (to === 'object' || to === 'field' || to === 'transform')) return 'feeds'; // actions write back
  if ((from === 'object' || from === 'field' || from === 'metric') && to === 'transform') return 'feeds'; // reverse ETL / exports
  return null;
}

export interface LineageOptions { now?: () => Date }

export class LineageGraph {
  readonly registry: OntologyRegistry;
  revision = 0;
  #nodes = new Map<string, LineageNode>();
  #edges = new Map<string, LineageEdge>();
  #out = new Map<string, Set<string>>();
  #in = new Map<string, Set<string>>();
  #provenance = new Map<string, ProvenanceEntry[]>();
  #now: () => Date;

  constructor(registry: OntologyRegistry, options: LineageOptions = {}) {
    if (!(registry instanceof OntologyRegistry)) throw new TypeError('LineageGraph needs an OntologyRegistry');
    this.registry = registry;
    this.#now = options.now ?? (() => new Date());
    this.sync();
  }

  /* ---------------- internals ---------------- */

  #addEdgeRaw(e: LineageEdge) {
    this.#edges.set(edgeKey(e.from, e.to), e);
    if (!this.#out.has(e.from)) this.#out.set(e.from, new Set());
    if (!this.#in.has(e.to)) this.#in.set(e.to, new Set());
    this.#out.get(e.from)!.add(e.to);
    this.#in.get(e.to)!.add(e.from);
  }

  #removeEdgeRaw(from: string, to: string) {
    this.#edges.delete(edgeKey(from, to));
    this.#out.get(from)?.delete(to);
    this.#in.get(to)?.delete(from);
  }

  #reaches(from: string, target: string): boolean {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur === target) return true;
      for (const n of this.#out.get(cur) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    }
    return false;
  }

  #requireNode(id: string): LineageNode {
    parseNodeId(id);
    const n = this.#nodes.get(id);
    if (!n) throw new OntologyError('not_found', `unknown lineage node ${id}`);
    return n;
  }

  /* ---------------- managed part (from the registry) ---------------- */

  /**
   * Rebuild managed nodes/edges from the registry. Call after registry changes.
   * Declared edges that pointed at a managed node which no longer exists (e.g. a
   * removed property) are dropped and returned.
   */
  sync(): { added: number; removed: number; droppedEdges: LineageEdge[] } {
    const at = this.#now().toISOString();
    const wantNodes = new Map<string, Omit<LineageNode, 'createdAt' | 'updatedAt'>>();
    const wantEdges: { from: string; to: string; kind: EdgeKind }[] = [];
    const reg = this.registry;

    for (const t of reg.listObjectTypes({ includeDeprecated: true })) {
      const oid = nodeId('object', t.name);
      wantNodes.set(oid, { id: oid, kind: 'object', name: t.name, managed: true, ...(t.description ? { description: t.description } : {}), ...(t.tags?.length ? { tags: [...t.tags] } : {}), ...(t.deprecated ? { deprecated: true } : {}) });
      for (const [p, def] of Object.entries(t.properties)) {
        const fid = nodeId('field', `${t.name}.${p}`);
        wantNodes.set(fid, { id: fid, kind: 'field', name: `${t.name}.${p}`, managed: true, ...(def.description ? { description: def.description } : {}), ...(def.pii ? { tags: ['pii'] } : {}), ...(t.deprecated ? { deprecated: true } : {}) });
        wantEdges.push({ from: oid, to: fid, kind: 'contains' });
      }
    }
    for (const l of reg.listLinkTypes()) {
      const lid = nodeId('link', l.name);
      wantNodes.set(lid, { id: lid, kind: 'link', name: l.name, managed: true, ...(l.description ? { description: l.description } : {}), ...(l.deprecated ? { deprecated: true } : {}) });
      wantEdges.push({ from: nodeId('object', l.source), to: lid, kind: 'connects' });
      if (l.target !== l.source) wantEdges.push({ from: nodeId('object', l.target), to: lid, kind: 'connects' });
    }
    const engine = new MetricEngine(new OntologyStore(reg));
    for (const m of reg.listMetrics({ includeDeprecated: true })) {
      const mid = nodeId('metric', m.name);
      wantNodes.set(mid, { id: mid, kind: 'metric', name: m.name, managed: true, description: m.description, ...(m.owner ? { owner: m.owner } : {}), ...(m.tags?.length ? { tags: [...m.tags] } : {}), ...(m.deprecated ? { deprecated: true } : {}) });
      const c = m.computation;
      if (c.kind === 'formula') {
        // direct references only; transitive ones follow from the graph
        for (const ref of new Set([c.left, c.right])) wantEdges.push({ from: nodeId('metric', ref), to: mid, kind: 'computes' });
        continue;
      }
      const deps = engine.dependencies(m.name);
      for (const t of deps.objectTypes) wantEdges.push({ from: nodeId('object', t), to: mid, kind: 'computes' });
      for (const p of deps.properties) wantEdges.push({ from: nodeId('field', p), to: mid, kind: 'computes' });
    }

    let added = 0;
    let removed = 0;
    const droppedEdges: LineageEdge[] = [];
    // remove managed nodes that disappeared (and every edge touching them)
    for (const [id, n] of [...this.#nodes]) {
      if (!n.managed || wantNodes.has(id)) continue;
      for (const to of [...(this.#out.get(id) ?? [])]) { const e = this.#edges.get(edgeKey(id, to))!; if (!e.managed) droppedEdges.push(clone(e)); this.#removeEdgeRaw(id, to); }
      for (const from of [...(this.#in.get(id) ?? [])]) { const e = this.#edges.get(edgeKey(from, id))!; if (!e.managed) droppedEdges.push(clone(e)); this.#removeEdgeRaw(from, id); }
      this.#nodes.delete(id); this.#out.delete(id); this.#in.delete(id);
      removed++;
    }
    for (const [id, want] of wantNodes) {
      const cur = this.#nodes.get(id);
      if (!cur) { this.#nodes.set(id, { ...want, createdAt: at, updatedAt: at }); added++; continue; }
      const next = { ...want, createdAt: cur.createdAt, updatedAt: cur.updatedAt };
      if (JSON.stringify({ ...next, updatedAt: '' }) !== JSON.stringify({ ...cur, updatedAt: '' })) next.updatedAt = at;
      this.#nodes.set(id, next);
    }
    // replace managed edges
    const wantKeys = new Set(wantEdges.map((e) => edgeKey(e.from, e.to)));
    for (const [k, e] of [...this.#edges]) if (e.managed && !wantKeys.has(k)) this.#removeEdgeRaw(e.from, e.to);
    for (const e of wantEdges) {
      const existing = this.#edges.get(edgeKey(e.from, e.to));
      if (existing?.managed) continue;
      if (existing) this.#removeEdgeRaw(e.from, e.to); // a managed edge supersedes a declared duplicate
      this.#addEdgeRaw({ ...e, managed: true, createdAt: at });
    }
    if (added || removed || droppedEdges.length) this.revision++;
    return { added, removed, droppedEdges };
  }

  /* ---------------- declared part ---------------- */

  /** Declare a source, column, transform, action or consumer node (idempotent; updates metadata). */
  declareNode(kind: NodeKind, name: string, meta: { description?: string; owner?: string; tags?: string[]; by?: string } = {}): LineageNode {
    if (!DECLARED_KINDS.has(kind)) throw new OntologyError('invalid_lineage', `${kind} nodes come from the registry; only ${[...DECLARED_KINDS].join(', ')} can be declared`);
    const errors: string[] = [];
    let columnSource: string | null = null;
    if (kind === 'column') {
      const m = typeof name === 'string' ? COLUMN_RE.exec(name) : null;
      if (!m) errors.push('column name must look like <source>#<column>');
      else columnSource = nodeId('source', m[1]);
    } else if (typeof name !== 'string' || !NAME_RE.test(name)) errors.push(`name must match ${NAME_RE}`);
    if (!isPlainObject(meta)) errors.push('meta must be an object');
    else {
      if (meta.description !== undefined && (typeof meta.description !== 'string' || meta.description.length > 2000)) errors.push('description must be a string (<= 2000 chars)');
      if (meta.owner !== undefined && (typeof meta.owner !== 'string' || meta.owner.length > 128)) errors.push('owner must be a string (<= 128 chars)');
      if (meta.by !== undefined && (typeof meta.by !== 'string' || meta.by.length > 128)) errors.push('by must be a string (<= 128 chars)');
      if (meta.tags !== undefined && (!Array.isArray(meta.tags) || meta.tags.length > 32 || !meta.tags.every((t) => typeof t === 'string' && TAG_RE.test(t)))) errors.push('tags must be up to 32 lowercase tags');
    }
    if (errors.length) throw new OntologyError('invalid_lineage', `invalid ${kind} node`, errors);
    if (columnSource && !this.#nodes.has(columnSource)) throw new OntologyError('not_found', `declare ${columnSource} before its columns`);
    const id = nodeId(kind, name);
    const at = this.#now().toISOString();
    const cur = this.#nodes.get(id);
    if (!cur && this.#declaredCount() >= MAX_DECLARED_NODES) throw new OntologyError('too_large', `at most ${MAX_DECLARED_NODES} declared lineage nodes`);
    const node: LineageNode = {
      id, kind, name, managed: false,
      ...(meta.description !== undefined ? { description: meta.description } : cur?.description !== undefined ? { description: cur.description } : {}),
      ...(meta.owner !== undefined ? { owner: meta.owner } : cur?.owner !== undefined ? { owner: cur.owner } : {}),
      ...(meta.tags !== undefined ? { tags: [...meta.tags] } : cur?.tags ? { tags: cur.tags } : {}),
      createdAt: cur?.createdAt ?? at,
      updatedAt: at,
      ...(meta.by !== undefined ? { by: meta.by } : cur?.by !== undefined ? { by: cur.by } : {}),
    };
    this.#nodes.set(id, node);
    if (columnSource && !this.#edges.has(edgeKey(columnSource, id))) this.#addEdgeRaw({ from: columnSource, to: id, kind: 'contains', managed: false, createdAt: at, ...(meta.by ? { by: meta.by } : {}) });
    this.revision++;
    return clone(node);
  }

  #declaredCount() { let n = 0; for (const v of this.#nodes.values()) if (!v.managed) n++; return n; }

  /**
   * Record that `from` feeds or is read by `to`. Only sensible directions are allowed
   * (sources are roots, consumers are sinks, metrics/links only come from definitions)
   * and an edge that would create a cycle is refused. Re-adding updates the note.
   */
  addEdge(from: string, to: string, meta: { note?: string; by?: string } = {}): LineageEdge {
    const a = this.#requireNode(from);
    const b = this.#requireNode(to);
    if (from === to) throw new OntologyError('invalid_lineage', 'an edge cannot point at its own node');
    const kind = declaredEdgeKind(a.kind, b.kind);
    if (!kind) throw new OntologyError('invalid_lineage', `${a.kind} -> ${b.kind} edges are not allowed`);
    if (meta.note !== undefined && (typeof meta.note !== 'string' || meta.note.length > 2000)) throw new OntologyError('invalid_lineage', 'note must be a string (<= 2000 chars)');
    if (meta.by !== undefined && (typeof meta.by !== 'string' || meta.by.length > 128)) throw new OntologyError('invalid_lineage', 'by must be a string (<= 128 chars)');
    const existing = this.#edges.get(edgeKey(from, to));
    if (existing?.managed) return clone(existing);
    if (!existing && this.#reaches(to, from)) throw new OntologyError('cycle', `${from} -> ${to} would create a lineage cycle`);
    if (!existing && this.#edges.size - this.#managedEdgeCount() >= MAX_DECLARED_EDGES) throw new OntologyError('too_large', `at most ${MAX_DECLARED_EDGES} declared lineage edges`);
    const edge: LineageEdge = {
      from, to, kind, managed: false,
      ...(meta.note !== undefined ? { note: meta.note } : existing?.note !== undefined ? { note: existing.note } : {}),
      createdAt: existing?.createdAt ?? this.#now().toISOString(),
      ...(meta.by !== undefined ? { by: meta.by } : existing?.by !== undefined ? { by: existing.by } : {}),
    };
    if (existing) this.#edges.set(edgeKey(from, to), edge); else this.#addEdgeRaw(edge);
    this.revision++;
    return clone(edge);
  }

  #managedEdgeCount() { let n = 0; for (const e of this.#edges.values()) if (e.managed) n++; return n; }

  removeEdge(from: string, to: string): boolean {
    const e = this.#edges.get(edgeKey(from, to));
    if (!e) return false;
    if (e.managed) throw new OntologyError('invalid_lineage', 'managed edges follow the registry; change the definition instead');
    this.#removeEdgeRaw(from, to);
    this.revision++;
    return true;
  }

  /** Remove a declared node and its edges. Provenance that names it is kept (history). */
  removeNode(id: string): { removed: boolean; edgesRemoved: number } {
    const n = this.#nodes.get(id);
    if (!n) return { removed: false, edgesRemoved: 0 };
    if (n.managed) throw new OntologyError('invalid_lineage', 'managed nodes follow the registry; deprecate the definition instead');
    const ids = [id];
    if (n.kind === 'source') for (const to of this.#out.get(id) ?? []) if (this.#nodes.get(to)?.kind === 'column') ids.push(to);
    let edgesRemoved = 0;
    for (const x of ids) {
      for (const to of [...(this.#out.get(x) ?? [])]) { this.#removeEdgeRaw(x, to); edgesRemoved++; }
      for (const from of [...(this.#in.get(x) ?? [])]) { this.#removeEdgeRaw(from, x); edgesRemoved++; }
      this.#nodes.delete(x); this.#out.delete(x); this.#in.delete(x);
    }
    this.revision++;
    return { removed: true, edgesRemoved };
  }

  /* ---------------- reading ---------------- */

  getNode(id: string): LineageNode | undefined { const n = this.#nodes.get(id); return n ? clone(n) : undefined; }

  listNodes(options: { kind?: NodeKind; managed?: boolean } = {}): LineageNode[] {
    return [...this.#nodes.values()]
      .filter((n) => (options.kind === undefined || n.kind === options.kind) && (options.managed === undefined || n.managed === options.managed))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(clone);
  }

  listEdges(options: { node?: string; managed?: boolean } = {}): LineageEdge[] {
    return [...this.#edges.values()]
      .filter((e) => (options.node === undefined || e.from === options.node || e.to === options.node) && (options.managed === undefined || e.managed === options.managed))
      .sort((a, b) => (a.from + '\u0000' + a.to < b.from + '\u0000' + b.to ? -1 : 1))
      .map(clone);
  }

  /** Accepts a node id, `Type` (object) or `Type.property` (field). */
  resolve(ref: string): string {
    if (typeof ref !== 'string' || !ref) throw new OntologyError('invalid_lineage', 'ref must be a non-empty string');
    const id = /^[a-z]+:/.test(ref) ? ref : /^[A-Z][A-Za-z0-9]*\.[A-Za-z0-9_]+$/.test(ref) ? nodeId('field', ref) : /^[A-Z][A-Za-z0-9]*$/.test(ref) ? nodeId('object', ref) : ref;
    this.#requireNode(id);
    return id;
  }

  #walk(start: string, dir: 'up' | 'down', depth: number, kinds?: NodeKind[]): { nodes: Reached[]; truncated: boolean } {
    if (!Number.isInteger(depth) || depth < 1 || depth > MAX_DEPTH) throw new OntologyError('invalid_query', `depth must be an integer 1-${MAX_DEPTH}`);
    if (kinds !== undefined && (!Array.isArray(kinds) || !kinds.every((k) => NODE_KINDS.includes(k)))) throw new OntologyError('invalid_query', `kinds must be a list of ${NODE_KINDS.join(', ')}`);
    const adj = dir === 'down' ? this.#out : this.#in;
    const prev = new Map<string, string | null>([[start, null]]);
    const dist = new Map<string, number>([[start, 0]]);
    let frontier = [start];
    let truncated = false;
    for (let d = 1; frontier.length; d++) {
      const next: string[] = [];
      for (const cur of frontier) {
        for (const n of [...(adj.get(cur) ?? [])].sort()) {
          if (dist.has(n)) continue;
          if (d > depth) { truncated = true; continue; }
          dist.set(n, d); prev.set(n, cur); next.push(n);
        }
      }
      frontier = next;
    }
    const pathTo = (id: string) => { const p: string[] = []; for (let c: string | null = id; c !== null; c = prev.get(c) ?? null) p.unshift(c); return dir === 'up' ? p.reverse() : p; };
    const nodes = [...dist.entries()]
      .filter(([id]) => id !== start)
      .map(([id, distance]) => ({ id, kind: this.#nodes.get(id)!.kind, distance, path: pathTo(id) }))
      .filter((r) => !kinds || kinds.includes(r.kind))
      .sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
    return { nodes, truncated };
  }

  /** Everything `ref` depends on (sources, transforms, fields...), nearest first. */
  upstream(ref: string, options: { depth?: number; kinds?: NodeKind[] } = {}) {
    const id = this.resolve(ref);
    return { root: id, direction: 'upstream' as const, ...this.#walk(id, 'up', options.depth ?? MAX_DEPTH, options.kinds) };
  }

  /** Everything that depends on `ref`, nearest first. */
  downstream(ref: string, options: { depth?: number; kinds?: NodeKind[] } = {}) {
    const id = this.resolve(ref);
    return { root: id, direction: 'downstream' as const, ...this.#walk(id, 'down', options.depth ?? MAX_DEPTH, options.kinds) };
  }

  /**
   * Impact analysis: what changes or breaks if `ref` changes. Lists every downstream
   * node grouped by kind, the consumers/actions reached, deprecated dependents, and for
   * sources/columns/transforms the records whose provenance names it.
   */
  impact(ref: string, options: { depth?: number } = {}): ImpactReport {
    const id = this.resolve(ref);
    const { nodes, truncated } = this.#walk(id, 'down', options.depth ?? MAX_DEPTH);
    const byKind: Partial<Record<NodeKind, string[]>> = {};
    for (const n of nodes) (byKind[n.kind] ??= []).push(n.id);
    for (const k of Object.keys(byKind) as NodeKind[]) byKind[k]!.sort();
    const report: ImpactReport = {
      root: id,
      direction: 'downstream',
      total: nodes.length,
      byKind,
      affectedConsumers: nodes.filter((n) => n.kind === 'consumer' || n.kind === 'action').map((n) => n.id).sort(),
      deprecated: nodes.filter((n) => this.#nodes.get(n.id)!.deprecated).map((n) => n.id).sort(),
      nodes,
      truncated,
      generatedAt: this.#now().toISOString(),
    };
    const kind = this.#nodes.get(id)!.kind;
    if (PROVENANCE_KINDS.has(kind)) {
      // a source covers its columns too
      const names = new Set([id]);
      if (kind === 'source') for (const to of this.#out.get(id) ?? []) if (this.#nodes.get(to)?.kind === 'column') names.add(to);
      const hits: { type: string; id: string }[] = [];
      for (const [key, entries] of this.#provenance) {
        if (!entries.some((e) => names.has(e.source) || (e.transform !== undefined && names.has(e.transform)))) continue;
        const slash = key.indexOf('/');
        hits.push({ type: key.slice(0, slash), id: key.slice(slash + 1) });
      }
      hits.sort((a, b) => (recordKey(a.type, a.id) < recordKey(b.type, b.id) ? -1 : 1));
      report.records = { total: hits.length, items: hits.slice(0, MAX_IMPACT_RECORDS) };
      if (hits.length > MAX_IMPACT_RECORDS) report.truncated = true;
    }
    return report;
  }

  /* ---------------- per-record provenance ---------------- */

  /** Record where one object record came from. Newest entries are kept (cap per record). */
  recordProvenance(type: string, id: ObjectId, entry: { source: string; transform?: string; at?: string; by?: string; note?: string }): ProvenanceEntry {
    if (!this.registry.getObjectType(type)) throw new OntologyError('not_found', `unknown object type ${type}`);
    const sid = typeof id === 'number' && Number.isInteger(id) ? String(id) : id;
    if (typeof sid !== 'string' || !sid.trim() || sid.length > 256) throw new OntologyError('invalid_object', 'object id must be a non-empty string (<= 256 chars) or an integer');
    if (!isPlainObject(entry)) throw new OntologyError('invalid_lineage', 'provenance entry must be an object');
    const src = this.#requireNode(entry.source);
    if (src.kind !== 'source' && src.kind !== 'column' && src.kind !== 'transform') throw new OntologyError('invalid_lineage', 'provenance source must be a source, column or transform node');
    if (entry.transform !== undefined && this.#requireNode(entry.transform).kind !== 'transform') throw new OntologyError('invalid_lineage', 'provenance transform must be a transform node');
    if (entry.at !== undefined && (typeof entry.at !== 'string' || Number.isNaN(Date.parse(entry.at)))) throw new OntologyError('invalid_lineage', 'at must be an ISO timestamp');
    if (entry.by !== undefined && (typeof entry.by !== 'string' || entry.by.length > 128)) throw new OntologyError('invalid_lineage', 'by must be a string (<= 128 chars)');
    if (entry.note !== undefined && (typeof entry.note !== 'string' || entry.note.length > 2000)) throw new OntologyError('invalid_lineage', 'note must be a string (<= 2000 chars)');
    const e: ProvenanceEntry = {
      source: entry.source,
      ...(entry.transform !== undefined ? { transform: entry.transform } : {}),
      at: entry.at !== undefined ? new Date(entry.at).toISOString() : this.#now().toISOString(),
      ...(entry.by !== undefined ? { by: entry.by } : {}),
      ...(entry.note !== undefined ? { note: entry.note } : {}),
    };
    const key = recordKey(type, sid);
    const list = this.#provenance.get(key) ?? [];
    list.push(e);
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    if (list.length > MAX_PROVENANCE_PER_RECORD) list.splice(0, list.length - MAX_PROVENANCE_PER_RECORD);
    this.#provenance.set(key, list);
    this.revision++;
    return clone(e);
  }

  provenanceOf(type: string, id: ObjectId): ProvenanceEntry[] {
    return clone(this.#provenance.get(recordKey(type, String(id))) ?? []);
  }

  /* ---------------- serialisation ---------------- */

  /** Only declared nodes/edges and provenance are stored; managed ones are rebuilt from the registry. */
  toJSON(): LineageSnapshot {
    return {
      format: 'scalvs-ontology-lineage',
      formatVersion: 1,
      revision: this.revision,
      nodes: this.listNodes({ managed: false }),
      edges: this.listEdges({ managed: false }),
      provenance: Object.fromEntries([...this.#provenance.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, clone(v)])),
    };
  }

  /** Rebuild from a snapshot, re-validating every declared node, edge and provenance entry. */
  static fromJSON(snapshot: unknown, registry: OntologyRegistry, options: LineageOptions = {}): LineageGraph {
    if (!isPlainObject(snapshot) || snapshot.format !== 'scalvs-ontology-lineage' || snapshot.formatVersion !== 1) throw new OntologyError('invalid_snapshot', 'not a scalvs-ontology-lineage v1 snapshot');
    const { nodes, edges, provenance, revision } = snapshot as unknown as LineageSnapshot;
    if (!Array.isArray(nodes) || !Array.isArray(edges) || !isPlainObject(provenance)) throw new OntologyError('invalid_snapshot', 'nodes, edges and provenance are required');
    if (!Number.isInteger(revision) || revision < 0) throw new OntologyError('invalid_snapshot', 'revision must be a non-negative integer');
    const g = new LineageGraph(registry, options);
    // sources before columns
    const order = (n: LineageNode) => (n.kind === 'source' ? 0 : n.kind === 'column' ? 1 : 2);
    for (const n of [...nodes].sort((a, b) => order(a) - order(b))) {
      if (!isPlainObject(n)) throw new OntologyError('invalid_snapshot', 'node must be an object');
      g.declareNode(n.kind, n.name, { ...(n.description !== undefined ? { description: n.description } : {}), ...(n.owner !== undefined ? { owner: n.owner } : {}), ...(n.tags !== undefined ? { tags: n.tags } : {}), ...(n.by !== undefined ? { by: n.by } : {}) });
      const stored = g.#nodes.get(n.id);
      if (!stored || stored.id !== nodeId(n.kind, n.name)) throw new OntologyError('invalid_snapshot', `node id ${String(n.id).slice(0, 80)} does not match its kind/name`);
      if (typeof n.createdAt === 'string' && !Number.isNaN(Date.parse(n.createdAt))) stored.createdAt = n.createdAt;
      if (typeof n.updatedAt === 'string' && !Number.isNaN(Date.parse(n.updatedAt))) stored.updatedAt = n.updatedAt;
    }
    for (const e of edges) {
      if (!isPlainObject(e)) throw new OntologyError('invalid_snapshot', 'edge must be an object');
      const stored = g.#edges.get(edgeKey(e.from, e.to));
      if (stored && !stored.managed && e.kind === 'contains') { if (typeof e.createdAt === 'string') stored.createdAt = e.createdAt; continue; } // column edges come with their column
      const made = g.addEdge(e.from, e.to, { ...(e.note !== undefined ? { note: e.note } : {}), ...(e.by !== undefined ? { by: e.by } : {}) });
      const s = g.#edges.get(edgeKey(made.from, made.to))!;
      if (!s.managed && typeof e.createdAt === 'string' && !Number.isNaN(Date.parse(e.createdAt))) s.createdAt = e.createdAt;
    }
    for (const [key, entries] of Object.entries(provenance)) {
      const slash = key.indexOf('/');
      if (slash < 1 || !Array.isArray(entries)) throw new OntologyError('invalid_snapshot', `bad provenance key ${key.slice(0, 80)}`);
      for (const e of entries) g.recordProvenance(key.slice(0, slash), key.slice(slash + 1), e);
    }
    g.revision = revision;
    return g;
  }
}

/* ---------------- KV persistence ---------------- */

export const lineageKey = (scope: string) => ontologyKey(`${scope}:lineage`);

export async function loadLineage(kv: KvLike, scope: string, registry: OntologyRegistry, options: LineageOptions = {}): Promise<LineageGraph | null> {
  const raw = await kv.get(lineageKey(scope));
  if (raw === null || raw === undefined) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new OntologyError('invalid_snapshot', 'stored lineage is not valid JSON'); }
  return LineageGraph.fromJSON(parsed, registry, options);
}

/** Persist with the same optimistic revision check as saveStore. */
export async function saveLineage(kv: KvLike, scope: string, graph: LineageGraph, baseRevision: number | null): Promise<{ revision: number; bytes: number }> {
  const key = lineageKey(scope);
  const raw = await kv.get(key);
  let current: number | null = null;
  if (raw !== null && raw !== undefined) {
    try { current = JSON.parse(raw)?.revision ?? null; } catch { current = null; }
  }
  if (current !== baseRevision) throw new OntologyError('version_conflict', `stored lineage is at revision ${current}, expected ${baseRevision}`);
  if (baseRevision !== null && graph.revision <= baseRevision) graph.revision = baseRevision + 1;
  const text = JSON.stringify(graph.toJSON());
  if (text.length > MAX_SNAPSHOT_CHARS) throw new OntologyError('too_large', `lineage snapshot is ${text.length} chars (max ${MAX_SNAPSHOT_CHARS})`);
  await kv.put(key, text);
  return { revision: graph.revision, bytes: text.length };
}
