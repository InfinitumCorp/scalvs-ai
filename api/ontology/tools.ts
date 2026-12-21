// MCP-style agent tool surface for the ontology workspace.
//
// Tools are plain JSON-Schema descriptors (name, description, inputSchema) and one
// invokeTool() dispatcher. Agents act as AGENT_PRINCIPAL (kind 'agent', no roles): the
// seeded policies let them read and qualify Leads but hide `owner` and refuse anything
// else, so an agent can work the pipeline without seeing PII or reassigning records.
// Each catalog action is also exposed as `ontology_action_<name>` by ActionRunner.
//
// Server-only, erasable TypeScript (Node type stripping / Workers bundling).

import { OntologyError } from './registry.ts';
import type { OntologyRegistry } from './registry.ts';
import { ActionRunner } from './actions.ts';
import type { Principal, ToolDescriptor } from './actions.ts';
import { QueryEngine } from './query.ts';
import type { Filter } from './registry.ts';
import type { Workspace } from './workspace.ts';

/** The principal every agent tool call runs as unless a caller overrides it. */
export const AGENT_PRINCIPAL: Principal = { id: 'agent/scalvs-ontology', roles: [], kind: 'agent' };

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const TOOLS: ToolDescriptor[] = [
  {
    name: 'ontology_describe',
    description: 'Describe the ontology: object types and their properties, link types, metrics and actions.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'ontology_read_object',
    description: 'Read one object by type and id. Properties the caller may not see are omitted.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['type', 'id'],
      properties: { type: { type: 'string' }, id: { type: 'string' } },
    },
  },
  {
    name: 'ontology_search_objects',
    description: 'Search objects of one type: filter, free-text match, order and paginate. Rows are policy-redacted.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['type'],
      properties: {
        type: { type: 'string' },
        where: { type: 'object', description: 'Property filter (e.g. { "status": "new" })' },
        text: { type: 'string', description: 'Case-insensitive substring over visible string properties' },
        orderBy: { type: 'string' },
        desc: { type: 'boolean' },
        limit: { type: 'integer', minimum: 0, maximum: 500 },
        offset: { type: 'integer', minimum: 0 },
      },
    },
  },
  {
    name: 'ontology_traverse',
    description: 'Walk links from an object, optionally restricted to link names and target object types.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['type', 'id'],
      properties: {
        type: { type: 'string' }, id: { type: 'string' },
        via: { type: 'array', items: { type: 'string' } },
        depth: { type: 'integer', minimum: 1, maximum: 6 },
        types: { type: 'array', items: { type: 'string' } },
        maxNodes: { type: 'integer', minimum: 1, maximum: 2000 },
      },
    },
  },
  {
    name: 'ontology_get_metric',
    description: 'Evaluate a metric, optionally grouped by a property and scoped by per-type filters.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['name'],
      properties: {
        name: { type: 'string' },
        groupBy: { type: 'string' },
        scope: { type: 'object', description: 'objectType -> filter applied to every term of that type' },
      },
    },
  },
  {
    name: 'ontology_lineage',
    description: 'Lineage for a node, object type or field: upstream dependencies, downstream dependents, or impact.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['ref'],
      properties: {
        ref: { type: 'string', description: 'node id, Type, or Type.property' },
        direction: { type: 'string', enum: ['upstream', 'downstream', 'impact'], default: 'downstream' },
        depth: { type: 'integer', minimum: 1, maximum: 32 },
        kinds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
];

function describe(registry: OntologyRegistry, ws: Workspace): Record<string, unknown> {
  return {
    objectTypes: registry.listObjectTypes().map((t) => ({
      name: t.name, primaryKey: t.primaryKey, titleProperty: t.titleProperty ?? t.primaryKey,
      description: t.description, properties: t.properties, version: t.version,
    })),
    linkTypes: registry.listLinkTypes().map((l) => ({
      name: l.name, source: l.source, target: l.target, cardinality: l.cardinality,
      inverseName: l.inverseName, directional: l.directional ?? true, description: l.description,
    })),
    metrics: registry.listMetrics().map((m) => ({ name: m.name, description: m.description, unit: m.unit })),
    actions: ws.catalog.list().map((a) => ({ name: a.name, objectType: a.objectType, description: a.description })),
  };
}

export interface InvokeOptions {
  now?: () => Date;
}

/**
 * Invoke one tool as `principal`. Returns the tool's result (plain JSON data); throws
 * OntologyError for unknown tools, bad input, policy denials and failed preconditions.
 * Action tools default to dryRun false (the descriptor documents the flag).
 */
export async function invokeTool(ws: Workspace, principal: Principal, name: unknown, rawArgs: unknown = {}, options: InvokeOptions = {}): Promise<unknown> {
  if (typeof name !== 'string' || !name) throw new OntologyError('invalid_params', 'tool name is required');
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  if (!isPlain(args)) throw new OntologyError('invalid_params', 'tool arguments must be an object');
  const engine = new QueryEngine(ws.store, ws.policies, options.now ? { now: options.now } : {});
  const runner = new ActionRunner(ws.store, ws.catalog, ws.policies, ws.audit);

  if (name.startsWith('ontology_action_')) {
    const action = name.slice('ontology_action_'.length);
    if (!ws.catalog.get(action)) throw new OntologyError('not_found', `unknown tool ${name}`);
    if (typeof args.objectId !== 'string' && typeof args.objectId !== 'number') throw new OntologyError('invalid_params', 'objectId is required');
    if (args.expectedVersion !== undefined && (!Number.isInteger(args.expectedVersion) || (args.expectedVersion as number) < 1)) {
      throw new OntologyError('invalid_params', 'expectedVersion must be a positive integer');
    }
    const out = await runner.apply(principal, action, args.objectId, args.params ?? {}, {
      dryRun: args.dryRun === true,
      ...(args.expectedVersion !== undefined ? { expectedVersion: args.expectedVersion as number } : {}),
    });
    // The plan and the patched object carry raw rows; redact them for the caller so an
    // agent never sees a column its policies hide (e.g. Lead.owner).
    const hide = (row: Record<string, unknown> | null) => (row ? ws.policies.redact(principal, out.plan.objectType, row) : null);
    return {
      plan: { ...out.plan, before: hide(out.plan.before), after: hide(out.plan.after) },
      object: out.object ? engine.get(principal, out.object.type, out.object.id) : null,
      audit: out.audit,
    };
  }

  switch (name) {
    case 'ontology_describe':
      return describe(ws.store.registry, ws);
    case 'ontology_read_object': {
      const hit = engine.get(principal, String(args.type ?? ''), String(args.id ?? ''));
      if (!hit) throw new OntologyError('not_found', `${String(args.type)} ${String(args.id)} not found`);
      return hit;
    }
    case 'ontology_search_objects': {
      const opts: Record<string, unknown> = {};
      for (const k of ['where', 'text', 'orderBy', 'desc', 'limit', 'offset']) if (args[k] !== undefined) opts[k] = args[k];
      return engine.search(principal, String(args.type ?? ''), opts as { where?: Filter });
    }
    case 'ontology_traverse': {
      const opts: Record<string, unknown> = {};
      for (const k of ['via', 'depth', 'types', 'maxNodes']) if (args[k] !== undefined) opts[k] = args[k];
      return engine.traverse(principal, String(args.type ?? ''), String(args.id ?? ''), opts);
    }
    case 'ontology_get_metric': {
      if (typeof args.name !== 'string' || !args.name) throw new OntologyError('invalid_params', 'name is required');
      const opts: Record<string, unknown> = {};
      for (const k of ['groupBy', 'scope']) if (args[k] !== undefined) opts[k] = args[k];
      return engine.aggregate(principal, args.name, opts);
    }
    case 'ontology_lineage': {
      if (typeof args.ref !== 'string' || !args.ref) throw new OntologyError('invalid_params', 'ref is required');
      const direction = args.direction === undefined ? 'downstream' : args.direction;
      if (direction === 'impact') return ws.lineage.impact(args.ref, { ...(args.depth !== undefined ? { depth: args.depth as number } : {}) });
      if (direction !== 'upstream' && direction !== 'downstream') throw new OntologyError('invalid_params', 'direction must be upstream, downstream or impact');
      const opts: Record<string, unknown> = {};
      for (const k of ['depth', 'kinds']) if (args[k] !== undefined) opts[k] = args[k];
      return direction === 'upstream' ? ws.lineage.upstream(args.ref, opts) : ws.lineage.downstream(args.ref, opts);
    }
    default:
      throw new OntologyError('not_found', `unknown tool ${name}`);
  }
}

/** All tool descriptors: the built-in read/metric/lineage tools plus one per catalog action. */
export function toolDescriptors(ws: Workspace): ToolDescriptor[] {
  const runner = new ActionRunner(ws.store, ws.catalog, ws.policies, ws.audit);
  return [...TOOLS, ...runner.toolDescriptors()];
}
