import test from 'node:test';
import assert from 'node:assert/strict';

function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}
globalThis.localStorage = fakeStorage();
const { enabledPlugins, setPlugin, PLUGINS, takeAttachments, attachState, pluginsPanel } = await import('../src/grok.js');

test('enabledPlugins returns defaults when nothing is stored or storage is corrupt', () => {
  const defaults = ['calculator', 'weather', 'currency', 'clock'];
  globalThis.localStorage = fakeStorage();
  assert.deepEqual(enabledPlugins(), defaults);
  globalThis.localStorage = fakeStorage({ 'scalvs.plugins': '{not json' });
  assert.deepEqual(enabledPlugins(), defaults);
  globalThis.localStorage = fakeStorage({ 'scalvs.plugins': '{"a":1}' });
  assert.deepEqual(enabledPlugins(), defaults);
});

test('enabledPlugins drops unknown ids but keeps an explicit empty list', () => {
  globalThis.localStorage = fakeStorage({ 'scalvs.plugins': JSON.stringify(['wikipedia', 'bogus']) });
  assert.deepEqual(enabledPlugins(), ['wikipedia']);
  globalThis.localStorage = fakeStorage({ 'scalvs.plugins': '[]' });
  assert.deepEqual(enabledPlugins(), []);
});

test('setPlugin adds and removes, without duplicates, persisting to storage', () => {
  globalThis.localStorage = fakeStorage();
  setPlugin('wikipedia', true);
  setPlugin('wikipedia', true);
  assert.deepEqual(enabledPlugins(), ['calculator', 'weather', 'currency', 'clock', 'wikipedia']);
  setPlugin('weather', false);
  assert.ok(!enabledPlugins().includes('weather'));
  assert.equal(enabledPlugins().filter((i) => i === 'wikipedia').length, 1);
});

test('setPlugin survives blocked storage', () => {
  globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.doesNotThrow(() => setPlugin('reader', true));
  assert.equal(enabledPlugins().length, 4);
});

test('pluginsPanel checks exactly the enabled plug-ins', () => {
  globalThis.localStorage = fakeStorage({ 'scalvs.plugins': JSON.stringify(['clock']) });
  const html = pluginsPanel();
  assert.match(html, /1 on/);
  assert.equal((html.match(/ checked/g) || []).length, 1);
  for (const p of PLUGINS) assert.ok(html.includes(`data-plugin="${p.id}"`));
});

test('takeAttachments hands over attachments once and clears them', () => {
  attachState.images = ['img'];
  attachState.files = ['f'];
  const first = takeAttachments();
  assert.deepEqual(first.images, ['img']);
  assert.deepEqual(first.files, ['f']);
  const second = takeAttachments();
  assert.deepEqual(second.images, []);
  assert.deepEqual(second.files, []);
  assert.equal(second.mode, 'auto');
});
