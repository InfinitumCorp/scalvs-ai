// ODIN client and the optional model engine. Tokens stay in headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftProduct } from '../src/mil/drafts.js';
import { configuredSecret, publicHttpsUrl, sameSecret } from '../src/mil/guards.js';
import { draftWithModel, modelConfig } from '../src/mil/model.js';
import { odinStatus, packageForOdin, parseInbound, submitToOdin } from '../src/mil/odin.js';
import { parseTasking } from '../src/mil/tasking.js';

const TOKEN = 'odin-outbound-token';
const mission = 'Defend the harbor with the forces already named.';
const tasking = parseTasking({ mission }).tasking;
const product = draftProduct('coa', tasking).product;

test('secrets match only when they are the same configured token', () => {
  assert.equal(sameSecret(TOKEN, TOKEN), true);
  assert.equal(sameSecret(TOKEN, 'odin-outbound-tokex'), false);
  assert.equal(sameSecret(TOKEN, 'short'), false);
  assert.equal(sameSecret(TOKEN, TOKEN + 'x'), false);
  assert.equal(configuredSecret('short'), null);
  assert.equal(configuredSecret(TOKEN), TOKEN);
  assert.equal(configuredSecret('has space in token'), null);
});

test('operator URLs are https, with http only on loopback, and never carry credentials', () => {
  assert.equal(publicHttpsUrl('https://odin.example/v1').ok, true);
  assert.equal(publicHttpsUrl('http://127.0.0.1:9/v1').ok, true);
  assert.equal(publicHttpsUrl('http://localhost/v1').ok, true);
  assert.equal(publicHttpsUrl('http://169.254.169.254/latest').ok, false);
  assert.equal(publicHttpsUrl('http://evil.test/v1').ok, false);
  assert.equal(publicHttpsUrl('https://user:pass@odin.example/').ok, false);
  assert.equal(publicHttpsUrl('javascript:alert(1)').ok, false);
  assert.equal(publicHttpsUrl('').ok, false);
});

test('ODIN status reports the host and not the token or the path', () => {
  const status = odinStatus({ ODIN_URL: 'https://odin.example/secret-path', ODIN_TOKEN: TOKEN });
  assert.equal(status.configured, true);
  assert.equal(status.host, 'odin.example');
  assert.equal(JSON.stringify(status).includes(TOKEN), false);
  assert.equal(JSON.stringify(status).includes('secret-path'), false);
  assert.equal(odinStatus({ ODIN_URL: 'http://evil.test' }).urlAccepted, false);
  assert.equal(odinStatus({}).configured, false);
});

test('a staff package has the schema and disclaimer and no token', () => {
  const pkg = packageForOdin([product]);
  assert.equal(pkg.schema, 'scalvs-mil/1');
  assert.equal(pkg.kind, 'staff-draft');
  assert.match(pkg.disclaimer, /NOT AN ORDER/);
  assert.equal(JSON.stringify(pkg).includes(TOKEN), false);
  assert.equal(pkg.products[0].id, product.id);
});

test('submit posts to ODIN and keeps the draft local when ODIN does not accept it', async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls += 1;
    assert.equal(url, 'https://odin.example/v1/staff-drafts');
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(init.body.includes(TOKEN), false);
    return Response.json({ id: 'odin-42' });
  };
  const sent = await submitToOdin([product], { ODIN_URL: 'https://odin.example/secret-path', ODIN_TOKEN: TOKEN }, fetchImpl);
  assert.equal(sent.ok, true);
  assert.equal(sent.odinRef, 'odin-42');
  assert.equal(calls, 1);
  const refused = await submitToOdin([product], { ODIN_URL: 'https://odin.example', ODIN_TOKEN: TOKEN }, async () => new Response('no', { status: 503 }));
  assert.equal(refused.ok, false);
  assert.equal(refused.keptLocal, true);
  let called = false;
  const blocked = await submitToOdin([product], { ODIN_URL: 'http://169.254.169.254/latest', ODIN_TOKEN: TOKEN }, async () => { called = true; return Response.json({}); });
  assert.equal(blocked.ok, false);
  assert.equal(called, false);
  const down = await submitToOdin([product], { ODIN_URL: 'https://odin.example', ODIN_TOKEN: TOKEN }, async () => { throw new Error('down'); });
  assert.equal(down.keptLocal, true);
  assert.equal(down.error.includes(TOKEN), false);
});

test('inbound ODIN packets are tasking or a decision, and other schemas are rejected', () => {
  const task = parseInbound({
    schema: 'scalvs-mil/1', kind: 'tasking', odinRef: 'odin-task-1', mission,
  });
  assert.equal(task.ok, true);
  assert.equal(task.tasking.source, 'odin');
  assert.equal(task.tasking.odinRef, 'odin-task-1');
  assert.equal(parseInbound({ schema: 'other', kind: 'tasking' }).ok, false);
  assert.equal(parseInbound({ schema: 'scalvs-mil/1', kind: 'order' }).ok, false);
  const decision = parseInbound({
    schema: 'scalvs-mil/1', kind: 'decision', productId: product.id,
    commander: { id: 'cdr.1', name: 'Commander One', role: 'commander' }, decision: 'approved',
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.decision, 'approved');
});

test('the model engine is optional, and its key is not part of the prompt body', async () => {
  assert.equal(modelConfig({}).ok, false);
  assert.equal(modelConfig({ MIL_MODEL_URL: 'http://evil.test/v1' }).code, 'bad_model_url');
  const key = 'model-key-not-in-body';
  let seen;
  const template = draftProduct('intel', tasking).product;
  const content = JSON.stringify({ title: template.title, sections: template.sections });
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return Response.json({ choices: [{ message: { content } }] });
  };
  const built = await draftWithModel(parseTasking({ mission, products: ['intel'] }).tasking, {
    MIL_MODEL_URL: 'http://127.0.0.1:9/v1', MIL_MODEL_API_KEY: key,
  }, fetchImpl);
  assert.equal(built.ok, true, built.error);
  assert.equal(seen.url, 'http://127.0.0.1:9/v1/chat/completions');
  assert.equal(seen.init.headers.authorization, `Bearer ${key}`);
  assert.equal(seen.init.body.includes(key), false);
  assert.equal(built.products[0].engine, 'model');
  assert.ok(built.products[0].sections.some((section) => section.id === 'engine-note'));
  const rejected = await draftWithModel(tasking, {
    MIL_MODEL_URL: 'https://model.example/v1', MIL_MODEL_API_KEY: key,
  }, async () => Response.json({ choices: [{ message: { content: 'not json' } }] }));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 422);
});

test('an ODIN receipt that is null or not an object keeps the draft local instead of throwing', async () => {
  for (const body of ['null', '42', '"x"', '[]']) {
    const out = await submitToOdin([product], { ODIN_URL: 'https://odin.example', ODIN_TOKEN: TOKEN }, async () => new Response(body));
    assert.equal(out.ok, false, body);
    assert.equal(out.keptLocal, true, body);
    assert.equal(out.code, 'odin_receipt', body);
  }
});

test('a model draft whose message content is an array of text parts is accepted', async () => {
  const intelTasking = parseTasking({ mission, products: ['intel'] }).tasking;
  const template = draftProduct('intel', intelTasking).product;
  const json = JSON.stringify({ title: template.title, sections: template.sections });
  const half = Math.floor(json.length / 2);
  const content = [{ type: 'text', text: json.slice(0, half) }, { type: 'text', text: json.slice(half) }];
  const built = await draftWithModel(intelTasking, {
    MIL_MODEL_URL: 'https://model.example/v1', MIL_MODEL_API_KEY: 'k',
  }, async () => Response.json({ choices: [{ message: { content } }] }));
  assert.equal(built.ok, true, built.error);
  const empty = await draftWithModel(intelTasking, {
    MIL_MODEL_URL: 'https://model.example/v1', MIL_MODEL_API_KEY: 'k',
  }, async () => Response.json({ choices: [{ message: { content: [{ type: 'image' }] } }] }));
  assert.equal(empty.status, 502);
});
