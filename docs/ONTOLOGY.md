# SCALVS.ai Ontology

A Databricks "Unity Ontology"-style semantic layer: define once how SCALVS.ai's
business data connects and how its metrics are calculated, so AI agents stop
guessing where to look and how to compute an answer.

Status: the **registry**, the **domain seed**, the **object/link store** (with
cardinality enforcement and KV persistence), **metric evaluation**, **lineage and
impact analysis**, **governed actions with policies and audit log** and the
**policy-aware query engine**, the **HTTP API**, the **agent tools** and the
**MCP server endpoint** are built and tested. The whole layer is complete and
runs on the Worker with per-workspace KV persistence.

Code lives in `api/ontology/` (server-only: `src/` is copied to the public
`dist/`). It is TypeScript using only erasable syntax, so Node 24 and Wrangler
run it directly, like `api/_conjure-engine.ts`.

| File | What it does |
| --- | --- |
| `api/ontology/registry.ts` | `OntologyRegistry`: object types, link types, metrics, write validation, versions, snapshots |
| `api/ontology/seed.ts` | SCALVS.ai's domain registered through the registry |
| `api/ontology/store.ts` | `OntologyStore`: validated objects and links, cardinality, neighbours, listing, KV persistence |
| `api/ontology/query.ts` | `QueryEngine`: policy-aware search, multi-hop traversal, path finding, scoped metric aggregation |
| `api/ontology/workspace.ts` | KV-persisted workspace (store, policies, audit log) per client id or session cookie |
| `api/ontology/tools.ts` | MCP-style tool descriptors and `invoke` as principal `agent/scalvs-ontology` |
| `api/ontology/mcp.ts` | JSON-RPC 2.0 MCP server over the same tools |
| `api/ontology.js` | HTTP routes under `/api/ontology/*`, wired into `worker.js` |
| `tests/ontology-api.test.js`, `tests/ontology-mcp.test.js` | Integration tests through the HTTP and MCP surfaces |
| `tests/ontology-query.test.js` | Query engine tests (part of `npm test`) |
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

## Governed actions, policies and audit (`actions.ts`)

Agents and people change ontology objects only through declared **Action Types**.
Each action is bound to one object type and declares:

- `parameters`: typed like object properties (`string`, `integer`, `enum`, ...,
  with `min`/`max`/`values`/`required`). Unknown or missing parameters are refused.
- `preconditions`: a filter the target object's current values must match.
- `transition` (optional): a state machine on an enum property, e.g. the deal
  pipeline only moves forward (`prospecting -> qualification -> proposal ->
  negotiation -> closed_won`, any open stage may go to `closed_lost`).
- `set`: target property -> `{ param }` or `{ value }`. The primary key can never
  be set, and the resulting object is re-validated by the registry.

`ActionCatalog.register` checks all of this against the registry (types must line
up, enum values must be a subset, filter properties must exist) and bumps the
action's version on re-registration.

**Policies** (`PolicySet`) combine RBAC and ABAC:

| Field | Meaning |
| --- | --- |
| `roles` | principal needs one of these roles |
| `principal` | principal `kind`/attributes must match (`{ kind: 'agent' }`) |
| `actions` | action names, `read`, or `*` |
| `objectTypes` | object types covered |
| `where` | row filter on the target; `"$principal.id"` / `"$principal.<attr>"` are substituted, an unknown attribute never matches |
| `denyColumns` | columns this rule forbids writing (actions) or reading (`read`) |
| `pii` | allow rules only: lets matching principals read `pii` properties |

Deny overrides allow, and with no matching allow rule the answer is no.
`decide()` returns the decision with matched rule ids and reasons; `redact()`
applies row- and column-level read rules (and hides PII by default).

**Running** (`ActionRunner`):

- `plan()` / `apply(..., { dryRun: true })`: validates parameters, checks policy,
  preconditions and transitions, and returns the planned property diff and the
  object after the change. Nothing is written and nothing is audited. A denied
  caller gets no object contents back.
- `apply()`: denied calls are audited as `denied` and thrown as `forbidden`;
  failed preconditions/transitions are audited as `rejected` and thrown as
  `precondition_failed`; otherwise the object is patched (checked against its
  current or the caller's `expectedVersion`) and audited as `committed` with the
  diff and the new object version.
- `toolDescriptors()`: one MCP-style tool per action (`ontology_action_<name>`)
  with a JSON Schema for `objectId`, `params`, `dryRun` and `expectedVersion`.

**Audit log** (`AuditLog`): append-only, entries are deep-frozen, and each one
stores the SHA-256 of the previous entry (`prevHash`) and its own hash over its
canonical JSON. `verify()` finds edited, dropped or reordered entries; snapshots
that fail verification are refused on load. Appends are serialised so concurrent
calls cannot fork the chain. `saveAudit`/`loadAudit` persist it in KV under
`ontology:<scope>:audit`; a save only goes through when the stored chain is a
prefix of the copy being saved, so entries can be added but never removed or
rewritten, and an unreadable stored log is never overwritten.

## Querying as a principal (`query.ts`)

`new QueryEngine(store, policies)` answers reads for one principal (user,
service or AI agent). Every object passes through `PolicySet.redact` first, so
results only contain rows the principal may read, without denied columns and
without PII unless a matching allow rule grants it.

- `get(principal, type, id)`: the redacted object, or `null`. A missing object and
  an unreadable one look the same.
- `search(principal, type, { where, text, orderBy, desc, limit, offset })`: the
  filter, the case-insensitive `text` match over string properties (1-200 chars)
  and the ordering all run on the *redacted* row, so hidden columns cannot be
  probed (filtering an agent's search by `owner` matches nothing). Filters are
  validated against the object type; `limit` is capped at 500.
- `neighbours(principal, type, id, { via })`: readable directly linked objects.
- `traverse(principal, type, id, { via, depth, types, maxNodes })`: breadth-first
  multi-hop walk (depth 1-6, default 2; up to 2000 objects, default 200) over
  link names or inverse names in the direction they imply. Each node carries its
  `depth` and the `path` of link names that reached it; each edge is listed once;
  `truncated` reports the size cap. `types` filters the result, not the walk.
- `paths(principal, from, to, { via, maxDepth, maxPaths })`: simple paths (no
  repeated object), shortest first, by iterative deepening (max 6 hops, 100 paths,
  20,000 neighbour expansions).
- `aggregate(principal, metric, { scope, groupBy, explain })`: runs the canonical
  `MetricEngine` over the principal's readable rows only (a seller's
  `pipeline_value` is the sum of *their* open deals). If the metric's
  properties, its filters, the `groupBy` property or a `scope` filter touch a
  column hidden from the principal on any readable row, the call fails with
  `forbidden` instead of leaking it through a total.

Traversal and path finding never reveal or pass through an object the principal
cannot read; an unreadable start or end object is `not_found`.

## HTTP API and agent tools (`api/ontology.js`, `api/ontology/tools.ts`)

Everything above is reachable under `/api/ontology` (routed in `worker.js`, never x402-gated). The full route table is at the top of `api/ontology.js`. Highlights:

- `GET /api/ontology` catalog, viewer, object counts and audit-chain status.
- `GET|POST /api/ontology/objects/:type[/:id]` search (`where`, `text`, `orderBy`, `limit`, `offset`), upsert, patch (`expectedVersion`), delete; reads are policy-redacted.
- `POST /api/ontology/links`, `GET .../neighbours`, `.../traverse`, `/paths` for links and multi-hop queries.
- `GET /api/ontology/metrics/:name?groupBy=&scope=` governed metric evaluation over readable rows only.
- `POST /api/ontology/actions/:action/:objectId` with `{ params, dryRun }`; denials and commits are audited, dry-runs are not. `GET /api/ontology/audit` lists the hash-chained log.
- `GET /api/ontology/lineage/:ref?direction=upstream|downstream|impact`; admins declare nodes and edges and record provenance.

Owner: a Cumulus ID bearer token owns a portable workspace; otherwise an HttpOnly session cookie does. Writes need a same-origin request. Errors: 400 invalid input, 403 policy denial, 404 unknown object/route, 409 version conflict.

Agents use MCP-style tools: `GET /api/ontology/tools` lists descriptors (`ontology_describe`, `ontology_read_object`, `ontology_search_objects`, `ontology_traverse`, `ontology_get_metric`, `ontology_lineage` and one `ontology_action_<name>` per Action Type); `POST /api/ontology/tools/:name` with `{ args }` invokes one as principal `agent/scalvs-ontology`, so the seeded policies decide what it can see (no PII, no owner column, no Deal rows) and do (`qualify_lead` only).

MCP clients can connect directly: `POST /api/ontology/mcp` is a JSON-RPC 2.0 server (`api/ontology/mcp.ts`) implementing `initialize`, `ping`, `tools/list` and `tools/call` (batches up to 20; notifications get 202). It serves the same tools as the agent principal; policy denials and failed preconditions come back as `isError` tool results, protocol faults as JSON-RPC errors (-32700, -32600, -32601, -32602).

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

Actions:

| Action | Target | Effect | Guard |
| --- | --- | --- | --- |
| `qualify_lead` | Lead | `status = qualified`, `score = score` (0-100) | status is `new` or `contacted` |
| `assign_owner` | Lead | `owner = owner` | lead not converted |
| `advance_deal_stage` | Deal | `stage = stage` | open deal, forward-only transition |

Default policies (`POLICY_RULES`): admins can do everything and read PII; sellers
read and act on leads/deals they own; sales managers assign owners; AI agents
(`kind: 'agent'`) can read leads without PII or the owner column and can qualify
leads; converted leads are locked for `qualify_lead` and `assign_owner`.

## Extending

Add types, links or metrics to `seed.ts` (or register them at runtime) and add a
test in `tests/ontology-registry.test.js` (or `tests/ontology-store.test.js` for
instance behaviour, `tests/ontology-metrics.test.js` for metric values,
`tests/ontology-lineage.test.js` for lineage and impact, `tests/ontology-actions.test.js`
for actions, policies and the audit log, `tests/ontology-api.test.js` and `tests/ontology-mcp.test.js` for the agent surface, `tests/ontology-query.test.js` for search, traversal
and scoped aggregation). New actions go in `ACTION_TYPES`, new rules in
`POLICY_RULES`; prefer a narrow allow rule plus a deny rule over widening an existing one. Never redefine an existing metric
under a new name; update it so the change is versioned.
