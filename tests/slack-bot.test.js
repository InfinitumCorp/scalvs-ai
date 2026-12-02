// Slack channel: signed requests only, allowed workspaces only, mentions and DMs from people, once.
import { test } from 'node:test';
import assert from 'node:assert/strict';

for (const k of ['ANTHROPIC_API_KEY', 'OPEN_WEIGHTS_URL', 'OPENCLAW_URL', 'XAI_API_KEY', 'SLACK_BOT_TOKEN', 'SLACK_SIGNING_SECRET', 'SLACK_ALLOWED_TEAMS']) delete process.env[k];
const slack = await import('../api/slack-bot.js');

function makeEnv(extra = {}) {
  const m = new Map();
  return {
    CONNECT: { get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } },
    SLACK_BOT_TOKEN: 'xoxb-test', SLACK_SIGNING_SECRET: 'signing', SLACK_ALLOWED_TEAMS: 'T1, T2',
    ...extra,
  };
}
async function send(env, body, { secret = 'signing', ts = Math.floor(Date.now() / 1000), retry, ctx } = {}) {
  const raw = JSON.stringify(body);
  const headers = { 'content-type': 'application/json', 'x-slack-request-timestamp': String(ts), 'x-slack-signature': await slack.signature(secret, ts, raw) };
  if (retry) headers['x-slack-retry-num'] = '1';
  return slack.POST(new Request('https://scalvs.test/api/slack/events', { method: 'POST', headers, body: raw }), env, ctx);
}
const mention = (id, text, team = 'T1', extra = {}) => ({ type: 'event_callback', team_id: team, event_id: id, event: { type: 'app_mention', text, channel: 'C1', ts: '100.1', ...extra } });
function capture() {
  const sent = [];
  slack.useSlackFetch(async (url, init) => { sent.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) }); return new Response('{"ok":true}'); });
  return sent;
}

test('off without its secrets; bad, old or missing signatures are refused', async () => {
  capture();
  assert.equal((await send(makeEnv({ SLACK_BOT_TOKEN: '' }), mention('E1', 'hi'))).status, 404);
  assert.equal((await send(makeEnv(), mention('E1', 'hi'), { secret: 'wrong' })).status, 404);
  assert.equal((await send(makeEnv(), mention('E1', 'hi'), { ts: Math.floor(Date.now() / 1000) - 600 })).status, 404);
  const res = await slack.POST(new Request('https://scalvs.test/api/slack/events', { method: 'POST', body: '{}' }), makeEnv());
  assert.equal(res.status, 404);
});

test('url_verification echoes the challenge', async () => {
  const res = await send(makeEnv(), { type: 'url_verification', challenge: 'abc123' });
  assert.equal((await res.json()).challenge, 'abc123');
});

test('a mention in an allowed workspace is answered in its thread, once', async () => {
  const env = makeEnv();
  let sent = capture();
  const waits = [];
  const res = await send(env, mention('E2', '<@U0BOT> what is new?'), { ctx: { waitUntil: (p) => waits.push(p) } });
  assert.equal(res.status, 200);
  await Promise.all(waits);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://slack.com/api/chat.postMessage');
  assert.equal(sent[0].auth, 'Bearer xoxb-test');
  assert.equal(sent[0].body.channel, 'C1');
  assert.equal(sent[0].body.thread_ts, '100.1');
  sent = capture();
  await send(env, mention('E2', '<@U0BOT> what is new?'));
  await send(env, mention('E3', '<@U0BOT> again'), { retry: true });
  assert.equal(sent.length, 0, 'repeated event ids and Slack retries are ignored');
});

test('other workspaces, bots and non-DM messages get nothing', async () => {
  const sent = capture();
  const env = makeEnv();
  await send(env, mention('E4', 'hi', 'T9'));
  await send(env, mention('E5', 'hi', 'T1', { bot_id: 'B1' }));
  await send(env, { type: 'event_callback', team_id: 'T1', event_id: 'E6', event: { type: 'message', channel_type: 'channel', text: 'hi', channel: 'C1', ts: '1' } });
  await send(env, { type: 'event_callback', team_id: 'T1', event_id: 'E7', event: { type: 'message', channel_type: 'im', subtype: 'message_changed', text: 'hi', channel: 'D1', ts: '1' } });
  assert.equal(sent.length, 0);
  await send(env, { type: 'event_callback', team_id: 'T2', event_id: 'E8', event: { type: 'message', channel_type: 'im', text: 'hello', channel: 'D1', ts: '5.5' } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.channel, 'D1');
});

test('questionOf strips mentions', () => {
  assert.equal(slack.questionOf('<@U0BOT> hi <@U1|bob> there'), 'hi  there');
  assert.deepEqual([...slack.allowedTeams(makeEnv())], ['T1', 'T2']);
});

test('fitSlack marks long answers as cut', () => {
  assert.equal(slack.fitSlack('short'), 'short');
  const long = slack.fitSlack('z'.repeat(20000));
  assert.ok(long.length <= 12000);
  assert.match(long, /Answer cut short/);
});
