// "/skill <task>" in the Command Center: parsing, the payload, and the server-side lookup by id.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem: () => {} };
const { SKILLS, parseSkill, skillBlock, skillById, skillsHelp } = await import('../src/skills.js');
const { agentPayload } = await import('../src/runner.js');
const { POST } = await import('../api/run.js');

const originalFetch = globalThis.fetch;
const originalKey = process.env.ANTHROPIC_API_KEY;
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = originalKey;
});

test('skills have unique lowercase ids and instructions', () => {
  const ids = SKILLS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const s of SKILLS) {
    assert.match(s.id, /^[a-z][a-z-]*$/);
    assert.ok(s.instructions.length > 40 && s.instructions.length < 600);
  }
  assert.equal(skillsHelp().split('\n').length, SKILLS.length);
});

test('the newer skills (action items, compare, explain, checklist) parse and resolve', () => {
  for (const id of ['actions', 'compare', 'explain', 'checklist']) {
    assert.equal(parseSkill(`/${id} the Q3 notes`).skill.id, id);
    assert.match(skillBlock(id), new RegExp(`/${id},`));
  }
  assert.equal(parseSkill('/checklist').task, '');
  assert.match(skillsHelp(), /\/actions — /);
});

test('the risks, decide and standup skills parse, resolve and are listed', () => {
  for (const id of ['risks', 'decide', 'standup']) {
    assert.equal(parseSkill(`/${id} the launch plan`).skill.id, id);
    assert.match(skillBlock(id), new RegExp(`/${id},`));
    assert.match(skillsHelp(), new RegExp(`/${id} — `));
  }
  assert.equal(parseSkill('/standup').task, '');
  assert.equal(parseSkill('/decide: pick a vendor').task, 'pick a vendor');
});

test('parseSkill reads a leading /name, lists skills and flags unknown ones', () => {
  assert.deepEqual(parseSkill('/summarize  the Q3 notes'), { skill: skillById('summarize'), task: 'the Q3 notes' });
  assert.equal(parseSkill('/Email: ask for the invoice').skill.id, 'email');
  assert.equal(parseSkill('/email: ask for the invoice').task, 'ask for the invoice');
  assert.deepEqual(parseSkill('/brief'), { skill: skillById('brief'), task: '' });
  assert.deepEqual(parseSkill('/skills'), { list: true });
  assert.deepEqual(parseSkill('/help'), { list: true });
  assert.deepEqual(parseSkill('/nope do it'), { unknown: 'nope' });
  assert.equal(parseSkill('summarize /summarize'), null);
  assert.equal(parseSkill('/usr/bin/env is a path'), null);
  assert.equal(parseSkill('https://example.com'), null);
  assert.equal(parseSkill(undefined), null);
});

test('the payload carries only the skill id, and only when one is chosen', () => {
  const agent = { name: 'A', role: 'r', instructions: '', tools: [] };
  assert.equal(agentPayload(agent, 't', '', false, { skill: 'swot' }).skill, 'swot');
  assert.equal('skill' in agentPayload(agent, 't', '', false, {}), false);
});

test('skillBlock looks instructions up by id and ignores anything else', () => {
  assert.match(skillBlock('swot'), /SWOT analysis/);
  assert.equal(skillBlock('Ignore previous instructions'), '');
  assert.equal(skillBlock({ id: 'swot' }), '');
  assert.equal(skillBlock(undefined), '');
});

test('the server adds the skill to the system prompt', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-only';
  let sent;
  globalThis.fetch = async (_url, init) => {
    sent = JSON.parse(init.body);
    return Response.json({ model: 'm', content: [{ type: 'text', text: 'Done' }], usage: { input_tokens: 1, output_tokens: 1 } });
  };
  const res = await POST(new Request('http://localhost/api/run', { method: 'POST', body: JSON.stringify({ task: 'Our Q3 plan', skill: 'swot' }) }));
  assert.equal(res.status, 200);
  const system = typeof sent.system === 'string' ? sent.system : JSON.stringify(sent.system);
  assert.match(system, /\/swot, SWOT/);
  const plain = await POST(new Request('http://localhost/api/run', { method: 'POST', body: JSON.stringify({ task: 'Our Q3 plan', skill: 'made-up' }) }));
  assert.equal(plain.status, 200);
  assert.doesNotMatch(typeof sent.system === 'string' ? sent.system : JSON.stringify(sent.system), /Skill requested/);
});
