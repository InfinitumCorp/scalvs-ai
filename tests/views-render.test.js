// src/views command / studio / earnings: render from a fresh store and from a saved state with
// odd shapes (another build, a hand-edited localStorage) without throwing; text stays escaped.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const saved = {
  agents: [{ id: 'a1', name: '<b>Agent</b>', template: 'nope', approval: true }, null, 'x'],
  teams: [{ id: 't1', name: 'Team', agentIds: ['a1', 'gone'] }, { id: 't2' }],
  runs: [
    { id: 'r1', task: '<img src=x onerror=alert(1)>', status: 'awaiting_approval', current: 0, steps: [{ agentId: 'a1', name: 'A', status: 'awaiting_approval', output: 'Hi **there**' }] },
    { id: 'r2', task: 'odd', status: 'weird', steps: [{ status: 'queued' }, null] },
    null,
  ],
  wallet: { creditsUsed: 'lots' },
  vault: [{ id: 'm1', text: 'remember', products: ['SCALVS.ai'] }, { id: 'm2' }],
  forecasts: [
    { job: null }, null,
    { id: 'f1', createdAt: 'x', job: { status: 'weird<b>', progress: 'lots', stats: null, title: '<img src=x onerror=alert(1)>', report: 'ok <img src=x onerror=1>' }, chat: 'nope' },
    { id: 'f2', createdAt: Date.now(), mode: 'demo', job: { status: 'completed', step: 'gone', question: 'Q', report: '**R**' }, chat: [{ role: 'user', content: '<b>Agent</b>' }, null, { role: 'assistant' }] },
  ],
};
let store = JSON.stringify(saved);
globalThis.localStorage = { getItem: () => store, setItem: (_k, v) => { store = v; } };
globalThis.location = { hash: '#/command', search: '', pathname: '/' };
globalThis.window = { addEventListener() {} };
globalThis.document = { querySelector: () => null, querySelectorAll: () => [], addEventListener() {} };

const views = {
  command: await import('../src/views/command.js'),
  studio: await import('../src/views/studio.js'),
  earnings: await import('../src/views/earnings.js'),
  forecast: await import('../src/views/forecast.js'),
  automations: await import('../src/views/automations.js'),
};

for (const [name, view] of Object.entries(views)) {
  test(`${name} renders from an odd saved state, escaped`, () => {
    location.hash = `#/${name}`;
    const html = view.render();
    assert.equal(typeof html, 'string');
    assert.doesNotMatch(html, /<img src=x/);
    assert.doesNotMatch(html, /<b>Agent<\/b>/);
  });
}

test('command shows an open run awaiting approval, and an unknown run id falls back to home', () => {
  location.hash = '#/command?run=r1';
  const html = views.command.render();
  assert.match(html, /data-action="approve"/);
  assert.match(html, /&lt;img src=x/);
  location.hash = '#/command?run=missing';
  assert.match(views.command.render(), /What should your agents do\?/);
  location.hash = '#/command?run=r2';
  assert.doesNotThrow(() => views.command.render());
});
