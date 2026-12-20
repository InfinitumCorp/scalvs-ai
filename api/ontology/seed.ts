// SCALVS.ai's own business domain, registered through the governed registry.
// Each metric here is the single canonical definition of that KPI: agents and
// dashboards compute it from this definition instead of writing their own.

import { OntologyRegistry } from './registry.ts';
import type { ObjectTypeInput, LinkTypeInput, MetricInput, RegistryOptions } from './registry.ts';
import { ActionCatalog, PolicySet } from './actions.ts';
import type { ActionTypeInput, PolicyRule } from './actions.ts';

export const DEAL_STAGES = ['prospecting', 'qualification', 'proposal', 'negotiation', 'closed_won', 'closed_lost'];
export const OPEN_DEAL_STAGES = DEAL_STAGES.filter((s) => !s.startsWith('closed_'));
export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'unqualified', 'converted'];

export const OBJECT_TYPES: ObjectTypeInput[] = [
  {
    name: 'Company', primaryKey: 'id', titleProperty: 'name', tags: ['crm'],
    description: 'An organisation SCALVS.ai sells to or works with.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      name: { type: 'string', required: true, min: 1, max: 256 },
      domain: { type: 'string', max: 253 },
      industry: { type: 'string', max: 128 },
      employees: { type: 'integer', min: 0 },
      country: { type: 'string', min: 2, max: 2, description: 'ISO 3166-1 alpha-2' },
      createdAt: { type: 'timestamp' },
    },
  },
  {
    name: 'Contact', primaryKey: 'id', titleProperty: 'name', tags: ['crm', 'pii'],
    description: 'A person at a company.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      name: { type: 'string', required: true, min: 1, max: 256, pii: true },
      email: { type: 'string', max: 320, pii: true },
      phone: { type: 'string', max: 64, pii: true },
      title: { type: 'string', max: 256 },
      companyId: { type: 'string', max: 128 },
      createdAt: { type: 'timestamp' },
    },
  },
  {
    name: 'Lead', primaryKey: 'id', titleProperty: 'name', tags: ['crm', 'pii'],
    description: 'A prospective customer not yet converted to a deal.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      name: { type: 'string', required: true, min: 1, max: 256, pii: true },
      email: { type: 'string', max: 320, pii: true },
      company: { type: 'string', max: 256 },
      source: { type: 'string', max: 128 },
      status: { type: 'enum', values: LEAD_STATUSES, required: true },
      score: { type: 'integer', min: 0, max: 100 },
      owner: { type: 'string', max: 128 },
      campaignId: { type: 'string', max: 128 },
      createdAt: { type: 'timestamp' },
      convertedAt: { type: 'timestamp' },
    },
  },
  {
    name: 'Campaign', primaryKey: 'id', titleProperty: 'name', tags: ['marketing'],
    description: 'A marketing campaign with spend and attributed acquisitions.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      name: { type: 'string', required: true, min: 1, max: 256 },
      channel: { type: 'string', max: 64 },
      status: { type: 'enum', values: ['draft', 'active', 'paused', 'ended'], required: true },
      spend: { type: 'number', min: 0, description: 'Total spend, in the account currency' },
      acquisitions: { type: 'integer', min: 0, description: 'Customers acquired and attributed to this campaign' },
      startsAt: { type: 'timestamp' },
      endsAt: { type: 'timestamp' },
    },
  },
  {
    name: 'Conversation', primaryKey: 'id', tags: ['engagement'],
    description: 'A conversation (email thread, call, chat) with a contact.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      channel: { type: 'enum', values: ['email', 'call', 'chat', 'meeting', 'social'], required: true },
      subject: { type: 'string', max: 512 },
      summary: { type: 'string', max: 8000, pii: true },
      sentiment: { type: 'number', min: -1, max: 1 },
      occurredAt: { type: 'timestamp', required: true },
    },
  },
  {
    name: 'Deal', primaryKey: 'id', titleProperty: 'name', tags: ['crm', 'revenue'],
    description: 'A sales opportunity with a value and a pipeline stage.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      name: { type: 'string', required: true, min: 1, max: 256 },
      amount: { type: 'number', min: 0, required: true, description: 'Deal value, in the account currency' },
      stage: { type: 'enum', values: DEAL_STAGES, required: true },
      owner: { type: 'string', max: 128 },
      companyId: { type: 'string', max: 128 },
      closeDate: { type: 'timestamp' },
      createdAt: { type: 'timestamp' },
    },
  },
  {
    name: 'ContentAsset', primaryKey: 'id', titleProperty: 'title', tags: ['marketing', 'content'],
    description: 'A piece of content (post, article, video, image) produced for campaigns.',
    properties: {
      id: { type: 'string', min: 1, max: 128 },
      title: { type: 'string', required: true, min: 1, max: 512 },
      kind: { type: 'enum', values: ['post', 'article', 'video', 'image', 'email', 'landing_page'], required: true },
      url: { type: 'string', max: 2048 },
      campaignId: { type: 'string', max: 128 },
      publishedAt: { type: 'timestamp' },
    },
  },
];

export const LINK_TYPES: LinkTypeInput[] = [
  { name: 'works_at', inverseName: 'employs', source: 'Contact', target: 'Company', cardinality: 'many-to-one', description: 'Contact works at Company.' },
  { name: 'converted_to', inverseName: 'converted_from', source: 'Lead', target: 'Deal', cardinality: 'one-to-one', description: 'Lead was converted into Deal.' },
  { name: 'targets', inverseName: 'targeted_by', source: 'Campaign', target: 'Lead', cardinality: 'many-to-many', description: 'Campaign targets Lead.' },
  { name: 'with_contact', inverseName: 'conversations', source: 'Conversation', target: 'Contact', cardinality: 'many-to-many', description: 'Conversation held with Contact.' },
];

export const METRICS: MetricInput[] = [
  {
    name: 'pipeline_value', unit: 'currency', owner: 'sales', tags: ['revenue'],
    description: 'Total amount of all open deals (every stage except closed_won and closed_lost).',
    computation: { kind: 'aggregate', objectType: 'Deal', aggregate: 'sum', property: 'amount', where: { stage: { in: OPEN_DEAL_STAGES } } },
  },
  {
    name: 'conversion_rate', unit: 'ratio', owner: 'sales', tags: ['funnel'],
    description: 'Share of leads that converted: converted leads / all leads.',
    computation: {
      kind: 'ratio',
      numerator: { objectType: 'Lead', aggregate: 'count', where: { status: 'converted' } },
      denominator: { objectType: 'Lead', aggregate: 'count' },
    },
  },
  {
    name: 'customer_lifetime_value', unit: 'currency', owner: 'finance', tags: ['revenue'],
    description: 'Average won revenue per customer: sum of closed_won deal amounts / distinct companies with a closed_won deal.',
    computation: {
      kind: 'ratio',
      numerator: { objectType: 'Deal', aggregate: 'sum', property: 'amount', where: { stage: 'closed_won' } },
      denominator: { objectType: 'Deal', aggregate: 'count_distinct', property: 'companyId', where: { stage: 'closed_won', companyId: { exists: true } } },
    },
  },
  {
    name: 'cost_per_acquisition', unit: 'currency', owner: 'marketing', tags: ['marketing'],
    description: 'Campaign spend / customers acquired, over campaigns that are not drafts.',
    computation: {
      kind: 'ratio',
      numerator: { objectType: 'Campaign', aggregate: 'sum', property: 'spend', where: { status: { ne: 'draft' } } },
      denominator: { objectType: 'Campaign', aggregate: 'sum', property: 'acquisitions', where: { status: { ne: 'draft' } } },
    },
  },
];

/** Register SCALVS.ai's domain into a registry (a new one by default). */
export function seedRegistry(registry?: OntologyRegistry, options?: RegistryOptions): OntologyRegistry {
  const reg = registry ?? new OntologyRegistry(options);
  for (const t of OBJECT_TYPES) reg.registerObjectType(t);
  for (const l of LINK_TYPES) reg.registerLinkType(l);
  for (const m of METRICS) reg.registerMetric(m);
  return reg;
}

/** Forward-only deal pipeline; any open stage may be lost. */
export const DEAL_TRANSITIONS: Record<string, string[]> = {
  prospecting: ['qualification', 'closed_lost'],
  qualification: ['proposal', 'closed_lost'],
  proposal: ['negotiation', 'closed_lost'],
  negotiation: ['closed_won', 'closed_lost'],
};

export const ACTION_TYPES: ActionTypeInput[] = [
  {
    name: 'qualify_lead', objectType: 'Lead', tags: ['sales'],
    description: 'Mark a new or contacted lead as qualified and record its qualification score (0-100).',
    parameters: { score: { type: 'integer', min: 0, max: 100, required: true, description: 'Qualification score' } },
    preconditions: { status: { in: ['new', 'contacted'] } },
    set: { status: { value: 'qualified' }, score: { param: 'score' } },
  },
  {
    name: 'assign_owner', objectType: 'Lead', tags: ['sales'],
    description: 'Assign a lead that has not been converted yet to a sales owner.',
    parameters: { owner: { type: 'string', min: 1, max: 128, required: true, description: 'Owner user id' } },
    preconditions: { status: { ne: 'converted' } },
    set: { owner: { param: 'owner' } },
  },
  {
    name: 'advance_deal_stage', objectType: 'Deal', tags: ['sales', 'revenue'],
    description: 'Move a deal one step forward in the pipeline, or mark an open deal as lost.',
    parameters: { stage: { type: 'enum', values: DEAL_STAGES, required: true, description: 'New stage' } },
    preconditions: { stage: { in: OPEN_DEAL_STAGES } },
    transition: { property: 'stage', param: 'stage', allowed: DEAL_TRANSITIONS },
    set: { stage: { param: 'stage' } },
  },
];

/**
 * Default access model. Admins can do everything (and read PII); sellers act on and read
 * their own leads/deals; sales managers assign owners; AI agents can read leads without
 * PII or the owner column and can qualify leads. Converted leads are locked for everyone.
 */
export const POLICY_RULES: PolicyRule[] = [
  { id: 'admin.all', effect: 'allow', roles: ['admin'], pii: true, description: 'Administrators' },
  { id: 'sales.own_leads', effect: 'allow', roles: ['sales'], actions: ['read', 'qualify_lead'], objectTypes: ['Lead'], where: { owner: '$principal.id' }, pii: true },
  { id: 'sales.own_deals', effect: 'allow', roles: ['sales'], actions: ['read', 'advance_deal_stage'], objectTypes: ['Deal'], where: { owner: '$principal.id' } },
  { id: 'manager.assign', effect: 'allow', roles: ['sales_manager'], actions: ['read', 'assign_owner'], objectTypes: ['Lead'], pii: true },
  { id: 'agent.leads', effect: 'allow', principal: { kind: 'agent' }, actions: ['read', 'qualify_lead'], objectTypes: ['Lead'], denyColumns: ['owner'] },
  { id: 'lock.converted_leads', effect: 'deny', actions: ['qualify_lead', 'assign_owner'], objectTypes: ['Lead'], where: { status: 'converted' }, description: 'Converted leads are owned by their deal' },
];

export function seedActions(registry: OntologyRegistry, options?: { now?: () => Date }): ActionCatalog {
  const catalog = new ActionCatalog(registry, options);
  for (const a of ACTION_TYPES) catalog.register(a);
  return catalog;
}

export function seedPolicies(registry: OntologyRegistry): PolicySet {
  return new PolicySet(registry, POLICY_RULES);
}
