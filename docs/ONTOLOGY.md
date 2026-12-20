# SCALVS.ai Ontology

A Databricks "Unity Ontology"-style semantic layer: define once how SCALVS.ai's
business data connects and how its metrics are calculated, so AI agents stop
guessing where to look and how to compute an answer.

Status: the **registry** and the **domain seed** are built and tested. Object
storage and link cardinality enforcement, lineage and impact analysis, governed
actions with policies and audit log, the query engine and the HTTP / agent
surface are being added one piece at a time; this document grows with them.

Code lives in `api/ontology/` (server-only: `src/` is copied to the public
`dist/`). It is TypeScript using only erasable syntax, so Node 24 and Wrangler
run it directly, like `api/_conjure-engine.ts`.

| File | What it does |
| --- | --- |
| `api/ontology/registry.ts` | `OntologyRegistry`: object types, link types, metrics, write validation, versions, snapshots |
| `api/ontology/seed.ts` | SCALVS.ai's domain registered through the registry |
| `tests/ontology-registry.test.js` | Registry tests (part of `npm test`) |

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
test in `tests/ontology-registry.test.js`. Never redefine an existing metric
under a new name; update it so the change is versioned.
