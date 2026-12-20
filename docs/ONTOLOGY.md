# SCALVS.ai Ontology

A Databricks "Unity Ontology"-style semantic layer: define once how SCALVS.ai's
business data connects and how its metrics are calculated, so AI agents stop
guessing where to look and how to compute an answer.

Status: the **registry**, the **domain seed** and the **object/link store** (with
cardinality enforcement and KV persistence) are built and tested. Metric
evaluation, lineage and impact analysis, governed
actions with policies and audit log, the query engine and the HTTP / agent
surface are being added one piece at a time; this document grows with them.

Code lives in `api/ontology/` (server-only: `src/` is copied to the public
`dist/`). It is TypeScript using only erasable syntax, so Node 24 and Wrangler
run it directly, like `api/_conjure-engine.ts`.

| File | What it does |
| --- | --- |
| `api/ontology/registry.ts` | `OntologyRegistry`: object types, link types, metrics, write validation, versions, snapshots |
| `api/ontology/seed.ts` | SCALVS.ai's domain registered through the registry |
| `api/ontology/store.ts` | `OntologyStore`: validated objects and links, cardinality, neighbours, listing, KV persistence |
| `tests/ontology-registry.test.js` | Registry tests (part of `npm test`) |
| `tests/ontology-store.test.js` | Store and persistence tests (part of `npm test`) |

## Object types

```ts
registry.registerObjectType({
  name: 'Deal',                 // PascalCase
  primaryKey: 'id',             // a string or integer property; always required
  titleProperty: 'name',
  tags: ['crm', 'revenue'],
  properties: {
    id:     { type: 'string', min: 1, max: 128 },
    amount: { type: 'number', min: 0, required: true },
    stage:  { type: 'enum', values: ['prospecting', 'closed_won', 'closed_lost'], required: true },
    email:  { type: 'string', pii: true },   // personal data, for column-level policies
  },
});
```

Property types: `string`, `number`, `integer`, `boolean`, `timestamp`, `enum`,
`json`. `min`/`max` bound numbers, or string length.

`registry.validateObject(type, data, { partial })` is the gate for every write.
It rejects unknown properties, wrong types, values outside an enum or a bound,
missing required properties (unless `partial`), and an empty primary key. It
returns a normalised copy: timestamps (ISO-8601 or epoch ms) become ISO-8601 UTC.

## Link types

```ts
registry.registerLinkType({
  name: 'works_at', inverseName: 'employs',
  source: 'Contact', target: 'Company',
  cardinality: 'many-to-one',   // one-to-one | one-to-many | many-to-one | many-to-many
  directional: true,            // default; undirected links must be one-to-one or many-to-many
});
```

Both ends must be registered, non-deprecated object types. Link names and
inverse names share one namespace; `resolveLink(name)` returns the definition and
whether the name was the inverse.

## Metrics

Every metric has one canonical computation, written as data so it can be stored,
diffed and evaluated identically by every agent and dashboard:

- `aggregate`: `{ objectType, aggregate, property?, where? }` with `sum`, `avg`,
  `min`, `max` (numeric property; `min`/`max` also take timestamps), `count`
  (no property) or `count_distinct`.
- `ratio`: `{ numerator, denominator }`, two aggregate terms (may be different
  object types).
- `formula`: `{ op: add | sub | mul | div, left, right }` over other metrics.
  Circular references are refused.

`where` filters: `{ prop: value }` (equality) or `{ prop: { eq, ne, in, nin,
gt, gte, lt, lte, exists } }`, combined with `$and`, `$or`, `$not`. Every
property referenced must exist on the object type. `matchesFilter(object,
filter)` evaluates a filter.

A metric needs a description. Registering a name twice is refused; change a
definition with `updateMetric`, which records a new version and flags a changed
computation as breaking.

## Versions, history and deprecation

Every definition starts at version 1 with a `created` history entry. Each
update or deprecation bumps the version and appends `{ version, at, change,
breaking? }`. Breaking changes: removing or retyping a property, changing enum
values, making a property required, changing a metric's computation. A property
that a metric computes over or filters on cannot be removed or retyped until the
metric is changed. The primary key and the type name never change: register a
new type and deprecate the old one (`deprecateObjectType(name, reason,
replacedBy?)`). Deprecated types and metrics stay readable but cannot gain new
links or metrics.

## Persistence

`registry.toJSON()` returns a `scalvs-ontology` v1 snapshot (plain JSON).
`OntologyRegistry.fromJSON(snapshot)` re-validates every definition (a tampered
metric over a non-numeric property is refused), resolves formula metrics in
dependency order, and restores versions, history and deprecations exactly.

## Objects and links (`store.ts`)

`new OntologyStore(registry)` holds instances of the registered types.

- `upsertObject(type, data)` validates through `registry.validateObject`, keys the
  object by its primary key, and keeps `version`, `createdAt`, `updatedAt`. New
  objects of a deprecated type are refused; existing ones can still be updated.
- `patchObject(type, id, patch, { expectedVersion })` merges, re-validates the
  whole object, refuses primary key changes, and rejects stale versions
  (`version_conflict`). `null` clears an optional property.
- `link(name, fromType, fromId, toType, toId)` accepts the link name or its
  inverse name (`employs` is stored as `works_at` the other way round), checks
  both ends exist and match the declared source/target types, refuses duplicates
  and enforces cardinality: `many-to-one` allows one target per source,
  `one-to-many` one source per target, `one-to-one` both. Undirected links are
  stored once per pair. `unlink` removes one; `deleteObject` removes the object
  and every link touching it.
- `neighbours(type, id, { via })` returns linked objects with the name they were
  reached by (`works_at` outward, `employs` inward) and the direction.
- `listObjects(type, { where, orderBy, desc, limit, offset })` uses the same
  filter language as metrics; filters and `orderBy` may only name declared
  properties (`invalid_query` otherwise). Pages are capped at 500.

`store.toJSON()` is a `scalvs-ontology-store` v1 snapshot holding the registry
snapshot, every object and every link. `OntologyStore.fromJSON` re-validates all
of it, including cardinality, so a tampered snapshot is refused.

`saveStore(kv, scope, store, baseRevision)` / `loadStore(kv, scope)` persist the
snapshot in Workers KV under `ontology:<scope>` (`kv(env)` from `api/_vault.js`:
the `CONNECT` binding, or the in-memory KV in dev and tests). Saves carry the
revision the caller loaded; if someone else saved first the write is refused with
`version_conflict` and the caller reloads. As with `api/_sync-store.js`'s KV path,
the check and the write are not atomic across regions. Snapshots over 20 MB are
refused.

## Evaluating metrics (`metrics.ts`)

`new MetricEngine(store).evaluate(name, options)` is the one place a governed
metric becomes a number, so the UI, the API and AI agents always get the same
answer for the same data.

- `aggregate` terms run `count`, `count_distinct`, `sum`, `avg`, `min`, `max`
  over the objects matching the metric's `where`. Missing values are ignored
  (`count` counts objects). Empty `sum` is 0; empty `avg`/`min`/`max` is null.
- `ratio` divides numerator by denominator; a zero or null denominator gives
  `null`, never Infinity or NaN.
- `formula` combines two other metrics (`add`, `sub`, `mul`, `div`); a null
  operand gives null. Nesting is bounded (`MAX_FORMULA_DEPTH`).

Options (callers can only narrow, never redefine):

- `scope: { Deal: { owner: 'ann' } }` ANDs a filter onto every term over that
  type. Unknown types or properties are refused (`invalid_query`). A scope
  cannot bring back rows the metric excludes (e.g. closed deals in
  `pipeline_value`).
- `groupBy: 'owner'` splits every term by a property; every type the metric
  reads must have it. Objects without a value are grouped under `null` (sorted
  last). For ratios and formulas a group missing on one side uses that side's
  empty value.
- `explain: false` drops `inputs` (each leaf term's row count and value).

The result carries the metric `version`, `unit`, `owner`, `warnings` (e.g.
deprecated metric and its replacement), `storeRevision` and `computedAt`.
`evaluateMany(names)` evaluates up to 50 metrics on the same state.
`dependencies(name)` lists the metrics, object types and `Type.property`
columns a metric reads (input for lineage and impact analysis).

## Lineage, provenance and impact (`lineage.ts`)

`new LineageGraph(registry)` is a directed, acyclic graph of nodes addressed as
`<kind>:<name>`:

| Kind | Example | Where it comes from |
| --- | --- | --- |
| `source` | `source:hubspot.contacts` | declared |
| `column` | `column:hubspot.contacts#email` | declared (its source must exist; gets a `contains` edge) |
| `transform` | `transform:dedupe_contacts` | declared |
| `object` | `object:Lead` | managed (registry) |
| `field` | `field:Lead.status` | managed (registry) |
| `link` | `link:works_at` | managed (registry) |
| `metric` | `metric:conversion_rate` | managed (registry) |
| `action` | `action:qualify_lead` | declared |
| `consumer` | `consumer:agent/sales-copilot` | declared (agents, dashboards, exports) |

Managed nodes and edges (object -> field, object -> link, object/field ->
metric, metric -> metric for formulas) are rebuilt from the registry by
`sync()`; call it after definitions change. They cannot be edited or removed
directly, so ontology lineage never drifts from the definitions. If a property
is removed, declared edges into it are dropped and returned by `sync()`.

`declareNode(kind, name, { description, owner, tags, by })` and
`addEdge(from, to, { note, by })` describe what feeds the ontology and what
reads it. Only sensible directions are allowed: sources/columns are roots,
consumers are sinks, nothing declared can point into a metric or link (those
come only from definitions), and an edge that would create a cycle is refused
(`cycle`). Every node and edge carries `createdAt` (nodes also `updatedAt`) and
an optional `by`.

Queries accept a node id, `Type` or `Type.property`:

- `upstream(ref, { depth, kinds })` / `downstream(ref, ...)`: nearest first,
  each with `distance` and the shortest `path`; `truncated` when the depth
  limit (1-32) cut the walk.
- `impact(ref)`: every downstream node grouped `byKind`, the
  `affectedConsumers` (consumers and actions), `deprecated` dependents, and for
  sources/columns/transforms the `records` whose provenance names them (a
  source covers its columns; first 100 listed).

Per-record provenance: `recordProvenance(type, id, { source, transform, at,
by, note })` notes which source/column/transform produced a record;
`provenanceOf(type, id)` returns it oldest first (newest 50 kept per record).

Persistence: `toJSON()` stores only declared nodes, edges and provenance;
`LineageGraph.fromJSON(snapshot, registry)` re-syncs from the registry and
re-validates everything (so a tampered snapshot cannot add a metric, an illegal
edge or a cycle). `saveLineage` / `loadLineage` keep it in KV under
`ontology:<scope>:lineage` with the same revision check as `saveStore`.

## SCALVS.ai domain (`seed.ts`)

Object types: Lead, Contact, Company, Campaign, Conversation, Deal, ContentAsset.

Links: `Contact -works_at-> Company` (many-to-one), `Lead -converted_to-> Deal`
(one-to-one), `Campaign -targets-> Lead` (many-to-many), `Conversation
-with_contact-> Contact` (many-to-many).

Metrics:

| Metric | Definition |
| --- | --- |
| `pipeline_value` | sum of `Deal.amount` over open stages |
| `conversion_rate` | converted leads / all leads |
| `customer_lifetime_value` | sum of closed_won `Deal.amount` / distinct companies with a closed_won deal |
| `cost_per_acquisition` | sum of `Campaign.spend` / sum of `Campaign.acquisitions`, non-draft campaigns |

Actions `qualify_lead`, `assign_owner` and `advance_deal_stage` arrive with the
governed actions piece.

## Extending

Add types, links or metrics to `seed.ts` (or register them at runtime) and add a
test in `tests/ontology-registry.test.js` (or `tests/ontology-store.test.js` for
instance behaviour, `tests/ontology-metrics.test.js` for metric values,
`tests/ontology-lineage.test.js` for lineage and impact). Never redefine an existing metric
under a new name; update it so the change is versioned.
