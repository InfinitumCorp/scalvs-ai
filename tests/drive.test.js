// "Cumulus://Cloud files" as a live agent tool: the person's own token, read-only, text files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driveTools, agentUsesDrive, DRIVE_TOOL } from '../api/_drive.js';
import { buildSystemPrompt } from '../api/run.js';

const env = { CUMULUS_DRIVE_URL: 'https://drive.example.test/' };
const agent = { name: 'Quill', tools: [DRIVE_TOOL] };
const signedIn = new Request('https://scalvs.test/api/run', { headers: { authorization: 'Bearer tok-1' } });

function drive(files = {}, { status = 200 } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization });
    if (status !== 200) return new Response('{}', { status });
    const u = new URL(url);
    if (u.pathname === '/v1/list') return Response.json({ folders: [{ id: 'fo1', name: 'Plans' }], files: Object.values(files), nextFile: null, nextFolder: null });
    const m = u.pathname.match(/^\/v1\/files\/([^/]+)(\/content)?$/);
    const f = m && files[m[1]];
    if (!f) return new Response('{}', { status: 404 });
    return m[2] ? new Response(f.body) : Response.json({ file: f });
  };
  return { fetch, calls };
}

test('off unless Drive is configured, the person is signed in and the agent has the tool', () => {
  assert.equal(agentUsesDrive(agent), true);
  assert.equal(driveTools(signedIn, {}, { agent }).length, 0);
  assert.equal(driveTools(new Request('https://scalvs.test/api/run'), env, { agent }).length, 0);
  assert.equal(driveTools(signedIn, env, { agent: { tools: ['Web search'] } }).length, 0);
  assert.equal(driveTools(signedIn, { CUMULUS_DRIVE_URL: 'http://drive.example.test' }, { agent }).length, 0); // https only
  assert.deepEqual(driveTools(signedIn, env, { agent }).map((t) => t.name), ['cloud_files_list', 'cloud_files_read']);
});

test('lists and reads text files with the person\'s own token; refuses binary, encrypted and large files', async () => {
  const files = {
    f1: { id: 'f1', name: 'notes.md', mediaType: 'text/markdown', size: 12, encrypted: false, body: '# Q3 plan\nShip.' },
    f2: { id: 'f2', name: 'photo.png', mediaType: 'image/png', size: 2048, encrypted: false },
    f3: { id: 'f3', name: 'secret.txt', mediaType: 'text/plain', size: 10, encrypted: true },
    f4: { id: 'f4', name: 'huge.csv', mediaType: 'text/csv', size: 5 * 1024 * 1024, encrypted: false },
  };
  const d = drive(files);
  const [list, read] = driveTools(signedIn, env, { agent, fetch: d.fetch });
  const listing = await list.run({});
  assert.match(listing, /\[folder\] Plans \(id fo1\)/);
  assert.match(listing, /notes\.md \(id f1, text\/markdown, 12 B\)/);
  assert.match(listing, /end-to-end encrypted/);
  assert.match(await read.run({ fileId: 'f1' }), /# Q3 plan\nShip\./);
  assert.match(await read.run({ fileId: 'f2' }), /only text files/);
  assert.match(await read.run({ fileId: 'f3' }), /end-to-end encrypted/);
  assert.match(await read.run({ fileId: 'f4' }), /not read here/);
  assert.match(await read.run({ fileId: '../v1/trash' }), /not valid/);
  assert.ok(d.calls.every((c) => c.auth === 'Bearer tok-1' && c.url.startsWith('https://drive.example.test/v1/')));
  await assert.rejects(read.run({ fileId: 'missing' }), /No such file/);
});

test('a token Drive does not accept gives the agent a clear message', async () => {
  const [list] = driveTools(signedIn, env, { agent, fetch: drive({}, { status: 401 }).fetch });
  await assert.rejects(list.run({}), /refused this sign-in/);
});

test('when the files tool is live it is not also listed as simulated', () => {
  const sim = buildSystemPrompt({ name: 'Quill', tools: [DRIVE_TOOL, 'Slack'] }, [], []);
  const live = buildSystemPrompt({ name: 'Quill', tools: [DRIVE_TOOL, 'Slack'] }, [], [{ name: 'cloud_files_list', label: 'Cumulus://Cloud · list files' }]);
  assert.ok(sim.includes(DRIVE_TOOL));
  assert.ok(!live.includes(DRIVE_TOOL));
  assert.ok(live.includes('Slack'));
});

test('readUpTo stops reading at the byte limit even when the size was misreported', async () => {
  const { readUpTo } = await import('../api/_vault.js');
  let pulled = 0;
  const body = new ReadableStream({
    pull(c) { pulled++; if (pulled > 100) { c.close(); return; } c.enqueue(new Uint8Array(1000).fill(97)); },
  });
  const text = await readUpTo(new Response(body), 2500);
  assert.equal(text.length, 2500);
  assert.ok(pulled < 10, `pulled ${pulled} chunks`);
});

test('a null or non-JSON 200 reply is a readable error, not a crash', async () => {
  for (const body of ['null', 'not json']) {
    const fetch = async () => new Response(body, { status: 200 });
    const [list, read] = driveTools(signedIn, env, { agent, fetch });
    await assert.rejects(list.run({}), /could not be read/);
    await assert.rejects(read.run({ fileId: 'f1' }), /could not be read/);
  }
});
