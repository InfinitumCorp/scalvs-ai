// Per-scope ontology workspace backed by Workers KV.
//
// One workspace holds the governed store (registry + objects + links), the hash-chained
// audit log and the lineage graph for one owner scope. On first use the SCALVS.ai domain
// is seeded (seedRegistry) and the action catalog and policy set are built from it.
// Persisted snapshots are re-validated on load (store, audit chain, lineage), so a
// damaged or tampered value is refused instead of silently replaced.
//
// persistWorkspace writes only what changed since the last load/save, using the same
// optimistic revision checks as saveStore / saveLineage (a concurrent writer gets
// `version_conflict`) and the append-only prefix check of saveAudit.
//
// Server-only, erasable TypeScript (runs under Node type stripping).

import { seedRegistry, seedActions, seedPolicies } from './seed.ts';
import { OntologyStore, loadStore, saveStore, ontologyKey } from './store.ts';
import type { KvLike } from './store.ts';
import { ActionCatalog, AuditLog, PolicySet, loadAudit, saveAudit } from './actions.ts';
import { LineageGraph, loadLineage, saveLineage } from './lineage.ts';

export interface WorkspaceOptions {
  now?: () => Date;
}

export interface Workspace {
  scope: string;
  store: OntologyStore;
  catalog: ActionCatalog;
  policies: PolicySet;
  audit: AuditLog;
  lineage: LineageGraph;
  /** Revisions last loaded from or saved to KV (store null: nothing stored yet). */
  base: { store: number | null; lineage: number | null; audit: number };
  /** Whether a lineage snapshot exists in KV (the first save needs baseRevision null). */
  lineageStored: boolean;
}

/**
 * Load the workspace for `scope` from KV, seeding the SCALVS.ai domain when nothing is
 * stored yet. `scope` is validated by ontologyKey before any KV read.
 */
export async function loadWorkspace(kv: KvLike, scope: string, options: WorkspaceOptions = {}): Promise<Workspace> {
  ontologyKey(scope);
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') throw new TypeError('loadWorkspace needs a KV store');
  const opts = options.now ? { now: options.now } : {};
  const stored = await loadStore(kv, scope, opts);
  const store = stored ?? new OntologyStore(seedRegistry(undefined, opts), opts);
  const loadedLineage = await loadLineage(kv, scope, store.registry, opts);
  const lineage = loadedLineage ?? new LineageGraph(store.registry, opts);
  const loadedAudit = await loadAudit(kv, scope, opts);
  const audit = loadedAudit ?? new AuditLog(opts);
  return {
    scope,
    store,
    catalog: seedActions(store.registry, opts),
    policies: seedPolicies(store.registry),
    audit,
    lineage,
    base: {
      store: stored ? stored.revision : null,
      lineage: lineage.revision,
      audit: audit.length,
    },
    lineageStored: loadedLineage !== null,
  };
}

export interface PersistResult {
  saved: { store?: number; lineage?: number; audit?: number };
}

/**
 * Save whatever changed in the workspace since it was loaded (or last saved). Read-only
 * calls write nothing. Throws OntologyError (`version_conflict`, `tampered`, `too_large`)
 * when KV holds a newer or broken copy; `base` is only advanced after a successful write.
 */
export async function persistWorkspace(ws: Workspace, kv: KvLike): Promise<PersistResult> {
  const saved: PersistResult['saved'] = {};
  const storeDirty = ws.base.store === null ? ws.store.revision > 0 : ws.store.revision !== ws.base.store;
  if (storeDirty) {
    const r = await saveStore(kv, ws.scope, ws.store, ws.base.store);
    ws.base.store = r.revision;
    saved.store = r.revision;
  }
  if (ws.lineage.revision !== ws.base.lineage) {
    const r = await saveLineage(kv, ws.scope, ws.lineage, ws.lineageStored ? ws.base.lineage : null);
    ws.base.lineage = r.revision;
    ws.lineageStored = true;
    saved.lineage = r.revision;
  }
  if (ws.audit.length !== ws.base.audit) {
    await saveAudit(kv, ws.scope, ws.audit);
    ws.base.audit = ws.audit.length;
    saved.audit = ws.audit.length;
  }
  return { saved };
}
