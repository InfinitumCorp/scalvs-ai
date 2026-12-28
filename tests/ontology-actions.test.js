// Ontology governed actions: action-type validation, typed params, RBAC/ABAC row and
// column policies, preconditions/transitions, dry-run, hash-chained append-only audit log,
// KV persistence and agent tool descriptors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OntologyError } from '../api/ontology/registry.ts';
import { OntologyStore } from '../api/ontology/store.ts';
import { seedRegistry, seedActions, seedPolicies, ACTION_TYPES } from '../api/ontology/seed.ts';
import {
  ActionCatalog, ActionRunner, AuditLog, PolicySet, GENESIS_HASH, loadAudit, saveAudit, auditKey, canonicalJson, entryHash,
} from '../api/ontology/actions.ts';

const fixedClock = () => { let t = Date.UTC(2026, 11, 20, 12, 0, 0); return () => new Date((t += 1000)); };
const code = (c) => (e) => e instanceof OntologyError && e.code === c;
const memKv = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); } }; };

const admin = { id: 'u-admin', roles: ['admin'] };
const alice = { id: 'alice', roles: ['sales'] };
const bob = { id: 'bob', roles: ['sales'] };
const manager = { id: 'mia', roles: ['sales_manager'] };
const agent = { id: 'agent/sales-copilot', roles: [], kind: 'agent' };

function make() {
  const now = fixedClock();
  const reg = seedRegistry(undefined, { now });
  const store = new OntologyStore(reg, { now });
  store.upsertObject('Lead', { id: 'L1', name: 'Ada', email: 'ada@example.com', status: 'new', owner: 'alice' });
  store.upsertObject('Lead', { id: 'L2', name: 'Ben', status: 'contacted', owner: 'bob' });
  store.upsertObject('Lead', { id: 'L3', name: 'Cy', status: 'converted', owner: 'alice' });
  store.upsertObject('Deal', { id: 'D1', name: 'Acme', amount: 1000, stage: 'prospecting', owner: 'alice' });
  const audit = new AuditLog({ now });
  const runner = new ActionRunner(store, seedActions(reg, { now }), seedPolicies(reg), audit);
  return { reg, store, audit, runner, now };
}

test('action types are validated against the registry on registration', () => {
  const { reg } = make();
  const c = new ActionCatalog(reg);
  assert.equal(c.register(ACTION_TYPES[0]).version, 1);
  assert.equal(c.register(ACTION_TYPES[0]).version, 2, 're-registration bumps the version');
  const bad = (input, re) => assert.throws(() => c.register(input), (e) => code('invalid_action')(e) && re.test(e.message));
  bad({ name: 'x', objectType: 'Nope', description: 'd', set: { a: { value: 1 } } }, /unknown object type Nope/);
  bad({ name: 'Bad Name', objectType: 'Lead', description: 'd', set: { status: { value: 'new' } } }, /snake_case/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', set: { nope: { value: 1 } } }, /nope: not a property of Lead/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', set: { id: { value: 'z' } } }, /primary key cannot be changed/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', set: { status: { value: 'bogus' } } }, /expected one of/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', parameters: { s: { type: 'string' } }, set: { score: { param: 's' } } }, /is string but Lead.score is integer/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', set: { owner: { param: 'missing' } } }, /unknown parameter missing/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', preconditions: { color: 'red' }, set: { owner: { value: 'a' } } }, /color is not a property of Lead/);
  bad({ name: 'x', objectType: 'Deal', description: 'd', parameters: { stage: { type: 'enum', values: ['proposal'] } },
    transition: { property: 'stage', param: 'stage', allowed: { proposal: ['moon'] } }, set: { stage: { param: 'stage' } } }, /every state must be a Deal.stage value/);
  bad({ name: 'x', objectType: 'Lead', description: 'd', set: { owner: { value: 'a' } }, sneaky: 1 }, /unknown field "sneaky"/);
  const copy = ActionCatalog.fromJSON(JSON.parse(JSON.stringify(c.toJSON())), reg);
  assert.equal(copy.get('qualify_lead').version, 2, 'round-trip keeps versions');
});

test('typed parameters are validated and normalised', async () => {
  const { runner } = make();
  for (const [params, re] of [
    [{}, /score: required/],
    [{ score: 101 }, /above maximum 100/],
    [{ score: 'high' }, /expected finite number/],
    [{ score: 50, extra: true }, /extra: not a parameter/],
    ['nope', /parameters must be an object/],
  ]) {
    await assert.rejects(runner.apply(admin, 'qualify_lead', 'L1', params), (e) => code('invalid_params')(e) && re.test(e.message));
  }
  await assert.rejects(runner.apply(admin, 'no_such_action', 'L1', {}), code('not_found'));
  await assert.rejects(runner.apply(admin, 'qualify_lead', 'L404', { score: 1 }), code('not_found'));
  await assert.rejects(runner.apply({ id: '', roles: [] }, 'qualify_lead', 'L1', { score: 1 }), code('invalid_principal'));
});

test('committed action patches the object, bumps its version and appends a chained audit entry', async () => {
  const { runner, store, audit } = make();
  const rev = store.revision;
  const { object, audit: entry, plan } = await runner.apply(alice, 'qualify_lead', 'L1', { score: 80 });
  assert.equal(object.data.status, 'qualified');
  assert.equal(object.data.score, 80);
  assert.equal(object.version, 2);
  assert.equal(store.revision, rev + 1);
  assert.deepEqual(plan.changes, [{ property: 'score', from: null, to: 80 }, { property: 'status', from: 'new', to: 'qualified' }]);
  assert.equal(entry.seq, 1);
  assert.equal(entry.prevHash, GENESIS_HASH);
  assert.match(entry.hash, /^[0-9a-f]{64}$/);
  assert.equal(entry.outcome, 'committed');
  assert.equal(entry.actor, 'alice');
  assert.equal(entry.objectVersion, 2);
  const second = await runner.apply(manager, 'assign_owner', 'L1', { owner: 'bob' });
  assert.equal(second.audit.prevHash, entry.hash, 'each entry chains to the previous hash');
  assert.deepEqual(await audit.verify(), { ok: true, brokenAt: null });
});

test('dry-run returns the planned change without committing anything', async () => {
  const { runner, store, audit } = make();
  const rev = store.revision;
  const { plan, object, audit: entry } = await runner.apply(alice, 'advance_deal_stage', 'D1', { stage: 'qualification' }, { dryRun: true });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.allowed, true);
  assert.deepEqual(plan.changes, [{ property: 'stage', from: 'prospecting', to: 'qualification' }]);
  assert.equal(plan.after.stage, 'qualification');
  assert.equal(object, null);
  assert.equal(entry, null);
  assert.equal(store.revision, rev, 'no write');
  assert.equal(store.getObject('Deal', 'D1').data.stage, 'prospecting');
  assert.equal(audit.length, 0, 'dry runs are not audited');
  // A dry run also reports what would block a real run.
  const blocked = runner.plan(alice, 'advance_deal_stage', 'D1', { stage: 'closed_won' });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reasons.join(), /prospecting -> closed_won is not allowed/);
});

test('RBAC/ABAC row policies deny, the denial is audited, and deny overrides allow', async () => {
  const { runner, store, audit } = make();
  // bob is a seller but L1 is alice's lead (row-level ABAC on owner = $principal.id).
  await assert.rejects(runner.apply(bob, 'qualify_lead', 'L1', { score: 10 }), (e) => code('forbidden')(e) && /no policy allows bob/.test(e.message));
  // sellers cannot assign owners at all (RBAC).
  await assert.rejects(runner.apply(alice, 'assign_owner', 'L1', { owner: 'alice' }), code('forbidden'));
  // even an admin cannot touch a converted lead: the deny rule wins.
  await assert.rejects(runner.apply(admin, 'assign_owner', 'L3', { owner: 'bob' }), (e) => code('forbidden')(e) && /denied by lock.converted_leads/.test(e.message));
  assert.equal(store.getObject('Lead', 'L1').version, 1, 'nothing was written');
  const denied = audit.entries({ outcome: 'denied' });
  assert.equal(denied.length, 3);
  assert.deepEqual(denied.map((e) => e.actor), ['bob', 'alice', 'u-admin']);
  assert.deepEqual(denied[0].changes, [], 'denied entries record no changes');
  // A denied plan does not leak the object's contents.
  const p = runner.plan(bob, 'qualify_lead', 'L1', { score: 10 });
  assert.equal(p.before, null);
  assert.equal(p.after, null);
  assert.deepEqual(p.changes, []);
  assert.deepEqual(await audit.verify(), { ok: true, brokenAt: null });
});

test('preconditions and state transitions reject with an audited entry', async () => {
  const { runner, store, audit } = make();
  await runner.apply(alice, 'qualify_lead', 'L1', { score: 60 });
  await assert.rejects(runner.apply(alice, 'qualify_lead', 'L1', { score: 70 }), (e) => code('precondition_failed')(e) && /precondition failed/.test(e.message));
  await assert.rejects(runner.apply(alice, 'advance_deal_stage', 'D1', { stage: 'negotiation' }), (e) => code('precondition_failed')(e) && /not allowed/.test(e.message));
  await assert.rejects(runner.apply(alice, 'advance_deal_stage', 'D1', { stage: 'prospecting' }), /already prospecting/);
  for (const stage of ['qualification', 'proposal', 'negotiation', 'closed_won']) await runner.apply(alice, 'advance_deal_stage', 'D1', { stage });
  assert.equal(store.getObject('Deal', 'D1').data.stage, 'closed_won');
  await assert.rejects(runner.apply(alice, 'advance_deal_stage', 'D1', { stage: 'closed_lost' }), code('precondition_failed'));
  assert.deepEqual(audit.entries({ outcome: 'rejected' }).map((e) => e.action), ['qualify_lead', 'advance_deal_stage', 'advance_deal_stage', 'advance_deal_stage']);
  assert.equal(audit.entries({ objectType: 'Deal', outcome: 'committed' }).length, 4);
  // expectedVersion guards against acting on a stale read.
  await assert.rejects(runner.apply(manager, 'assign_owner', 'L2', { owner: 'alice' }, { expectedVersion: 7 }), code('version_conflict'));
});

test('column-level policies: denied columns block writes and are hidden on read, PII gated', async () => {
  const { reg, store, runner } = make();
  const policies = new PolicySet(reg, [
    { id: 'agent.leads', effect: 'allow', principal: { kind: 'agent' }, actions: ['read', 'qualify_lead', 'assign_owner'], objectTypes: ['Lead'], denyColumns: ['owner'] },
  ]);
  const r2 = new ActionRunner(store, runner.catalog, policies, new AuditLog());
  await assert.rejects(r2.apply(agent, 'assign_owner', 'L2', { owner: 'x' }), (e) => code('forbidden')(e) && /forbids writing owner/.test(e.message));
  const ok = await r2.apply(agent, 'qualify_lead', 'L2', { score: 40 });
  assert.equal(ok.object.data.status, 'qualified', 'actions not touching denied columns still run');
  const lead = store.getObject('Lead', 'L1').data;
  assert.deepEqual(Object.keys(policies.redact(agent, 'Lead', lead)).sort(), ['id', 'status'], 'owner hidden, pii (name, email) hidden');
  const seeded = seedPolicies(reg);
  assert.equal(seeded.redact(alice, 'Lead', lead).email, 'ada@example.com', 'owner seller reads pii on own lead');
  assert.equal(seeded.redact(bob, 'Lead', lead), null, 'row-level: not your lead');
  assert.equal(seeded.redact({ id: 'x', roles: [] }, 'Lead', lead), null, 'default deny');
  assert.equal(seeded.redact(manager, 'Lead', lead).owner, 'alice');
  // Unknown principal attributes in a row filter never match.
  const p = new PolicySet(reg, [{ id: 'region', effect: 'allow', actions: ['read'], objectTypes: ['Company'], where: { country: '$principal.country' } }]);
  assert.equal(p.redact({ id: 'z', roles: [] }, 'Company', { id: 'C1', name: 'Acme', country: 'DE' }), null);
  assert.ok(p.redact({ id: 'z', roles: [], attributes: { country: 'DE' } }, 'Company', { id: 'C1', name: 'Acme', country: 'DE' }));
  // Policy rules are validated.
  assert.throws(() => p.add({ id: 'bad', effect: 'allow', where: { x: 1 } }), (e) => code('invalid_policy')(e) && /need objectTypes/.test(e.message));
  assert.throws(() => p.add({ id: 'bad', effect: 'allow', objectTypes: ['Lead'], denyColumns: ['nope'] }), /nope is not a property of Lead/);
  assert.throws(() => p.add({ id: 'region', effect: 'allow' }), /duplicate rule id/);
  assert.throws(() => p.add({ id: 'd', effect: 'deny', pii: true }), /only on allow rules/);
  assert.equal(PolicySet.fromJSON(JSON.parse(JSON.stringify(seeded.toJSON())), reg).list().length, seeded.list().length);
});

test('audit log is immutable and tampering is detected', async () => {
  const { runner, audit } = make();
  await runner.apply(alice, 'qualify_lead', 'L1', { score: 90 });
  await assert.rejects(runner.apply(bob, 'qualify_lead', 'L1', { score: 1 }), code('forbidden'));
  await runner.apply(alice, 'advance_deal_stage', 'D1', { stage: 'qualification' });
  const [first] = audit.entries();
  assert.throws(() => { first.outcome = 'denied'; }, TypeError, 'entries are frozen');
  assert.throws(() => { first.changes[0].to = 1; }, TypeError, 'deeply frozen');
  assert.equal(audit.length, 3);

  const snap = JSON.parse(JSON.stringify(audit.toJSON()));
  const edited = structuredClone(snap); edited.entries[1].actor = 'alice';
  assert.deepEqual(await AuditLog.verifyEntries(edited.entries), { ok: false, brokenAt: 2, reason: 'entry content does not match its hash' });
  await assert.rejects(AuditLog.fromJSON(edited), code('tampered'));
  const rehashed = structuredClone(snap);
  rehashed.entries[0].params.score = 1; // attacker recomputes entry 1's hash, entry 2's prevHash no longer matches
  const { entryHash } = await import('../api/ontology/actions.ts');
  rehashed.entries[0].hash = await entryHash(rehashed.entries[0]);
  assert.equal((await AuditLog.verifyEntries(rehashed.entries)).brokenAt, 2);
  const dropped = structuredClone(snap); dropped.entries.splice(1, 1);
  assert.match((await AuditLog.verifyEntries(dropped.entries)).reason, /sequence gap/);
  const truncated = structuredClone(snap); truncated.entries.pop();
  await assert.rejects(AuditLog.fromJSON(truncated), /head does not match/);
  assert.equal((await AuditLog.fromJSON(snap)).head, audit.head);
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}');
});

test('audit log persists to KV append-only: stale or rewritten copies are refused', async () => {
  const { runner, audit } = make();
  const kv = memKv();
  await runner.apply(alice, 'qualify_lead', 'L1', { score: 55 });
  assert.deepEqual(await saveAudit(kv, 'acme', audit), { entries: 1, head: audit.head });
  assert.ok(kv.m.has(auditKey('acme')));
  const reloaded = await loadAudit(kv, 'acme');
  assert.equal(reloaded.head, audit.head);
  await runner.apply(manager, 'assign_owner', 'L2', { owner: 'alice' });
  assert.equal((await saveAudit(kv, 'acme', audit)).entries, 2, 'appending is fine');
  await assert.rejects(saveAudit(kv, 'acme', reloaded), code('version_conflict'), 'a stale shorter copy cannot overwrite');
  const forked = await loadAudit(kv, 'acme');
  const other = await AuditLog.fromJSON(JSON.parse(JSON.stringify((await AuditLog.fromJSON({ format: 'scalvs-ontology-audit', formatVersion: 1, head: GENESIS_HASH, entries: [] })).toJSON())));
  for (let i = 0; i < 3; i += 1) await other.append({ actor: 'mallory', actorKind: 'user', action: 'assign_owner', actionVersion: 1, objectType: 'Lead', objectId: 'L1', params: {}, outcome: 'committed', reasons: [], changes: [], objectVersion: 1 });
  await assert.rejects(saveAudit(kv, 'acme', other), (e) => code('version_conflict')(e) && /not a prefix/.test(e.message), 'a different chain cannot replace the stored one');
  assert.equal(forked.length, 2);
  kv.m.set(auditKey('acme'), '{garbage');
  await assert.rejects(saveAudit(kv, 'acme', audit), code('tampered'), 'never overwrite an unreadable log');
  assert.equal(await loadAudit(memKv(), 'acme'), null);
});

test('concurrent appends keep a single linear chain', async () => {
  const log = new AuditLog({ now: fixedClock() });
  const base = { actor: 'a', actorKind: 'user', action: 'x', actionVersion: 1, objectType: 'Lead', objectId: 'L1', params: {}, outcome: 'committed', reasons: [], changes: [], objectVersion: 1 };
  const out = await Promise.all(Array.from({ length: 20 }, (_, i) => log.append({ ...base, objectId: `L${i}` })));
  assert.deepEqual(out.map((e) => e.seq), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual(await log.verify(), { ok: true, brokenAt: null });
});

test('agent tool descriptors expose each action with a JSON Schema input', () => {
  const { runner } = make();
  const tools = runner.toolDescriptors();
  assert.deepEqual(tools.map((t) => t.name), ['ontology_action_advance_deal_stage', 'ontology_action_assign_owner', 'ontology_action_qualify_lead']);
  const q = tools.find((t) => t.name === 'ontology_action_qualify_lead');
  assert.deepEqual(q.inputSchema.properties.params.properties.score, { description: 'Qualification score', type: 'integer', minimum: 0, maximum: 100 });
  assert.deepEqual(q.inputSchema.properties.params.required, ['score']);
  assert.match(q.description, /dryRun/);
  const adv = tools.find((t) => t.name === 'ontology_action_advance_deal_stage');
  assert.ok(adv.inputSchema.properties.params.properties.stage.enum.includes('closed_won'));
  assert.throws(() => new ActionRunner(new OntologyStore(seedRegistry()), runner.catalog, runner.policies, runner.audit), /share one registry/);
});

test('canonical JSON and entry hash ignore key order, undefined fields and the hash field itself', async () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: undefined }], c: null } }), '{"a":{"c":null,"d":[2,{"y":1}]},"b":1}');
  const e1 = { seq: 1, actor: 'a', prevHash: GENESIS_HASH };
  const e2 = { prevHash: GENESIS_HASH, actor: 'a', seq: 1, hash: 'ignored' };
  const h = await entryHash(e1);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(await entryHash(e2), h);
  assert.notEqual(await entryHash({ ...e1, actor: 'b' }), h);
});

test('audit snapshot rejects reordered entries, a dropped tail and a forged head', async () => {
  const log = new AuditLog({ now: fixedClock() });
  const base = { actor: 'a', actorKind: 'user', action: 'x', actionVersion: 1, objectType: 'Lead', objectId: 'L1', params: {}, outcome: 'committed', reasons: [], changes: [], objectVersion: 1 };
  for (let i = 0; i < 3; i += 1) await log.append({ ...base, objectId: `L${i}` });
  const snap = JSON.parse(JSON.stringify(log.toJSON()));
  const swapped = { ...snap, entries: [snap.entries[1], snap.entries[0], snap.entries[2]] };
  assert.equal((await AuditLog.verifyEntries(swapped.entries)).ok, false);
  await assert.rejects(AuditLog.fromJSON(swapped), code('tampered'));
  const dropped = { ...snap, entries: snap.entries.slice(0, 2) };
  await assert.rejects(AuditLog.fromJSON(dropped), code('tampered'));
  await assert.rejects(AuditLog.fromJSON({ ...snap, head: GENESIS_HASH }), code('tampered'));
  assert.equal((await AuditLog.fromJSON(snap)).length, 3);
});
