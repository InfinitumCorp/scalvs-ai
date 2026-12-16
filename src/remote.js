// Optional cross-device state. localStorage stays the default.
// Sync turns on only after the server reports state: true (DynamoDB configured).

import { getState, normalizeSaved, replaceState, stamp, subscribe } from './store.js';

const PROFILE = 'scalvs.profile';
const MAX_BYTES = 20 * 1024;
let stateOn = false;
let queueOn = false;
let started = false;
let timer = null;
let lastPushed = '';
let pushDelay = 2000;
let unsub = null;

export const remoteStateEnabled = () => stateOn;
export const queueEnabled = () => queueOn;

export function noteServiceFlags(data) {
  if (!data || typeof data !== 'object') return;
  if (data.queue === true) queueOn = true;
  if (data.state === true) stateOn = true;
}

export function enableRemoteState() {
  stateOn = true;
}

export function resetServicesForTests() {
  stateOn = false;
  queueOn = false;
  started = false;
  lastPushed = '';
  clearTimeout(timer);
  unsub?.();
  unsub = null;
}

export function profileId() {
  let id = localStorage.getItem(PROFILE);
  if (!/^[a-f0-9]{32}$/.test(id || '')) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    id = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(PROFILE, id);
  }
  return id;
}

export async function adoptProfile(id) {
  if (!/^[a-f0-9]{32}$/.test(id || '')) return false;
  localStorage.setItem(PROFILE, id);
  lastPushed = ''; // that compared against the previous profile's item
  started = false;
  await startRemoteSync();
  return true;
}

export async function startRemoteSync() {
  if (!stateOn || started) return;
  started = true;
  try {
    const remote = await pull();
    if (remote?.state && Number(remote.updatedAt) > Number(getState().updatedAt || 0)) {
      lastPushed = contentKey(remote.state);
      // Checked like a copy from localStorage; a field it lacks stays as this browser has it.
      const local = getState();
      replaceState(keepPrivate(normalizeSaved(remote.state, local), local));
    }
    if (remote) await scrub(remote);
  } catch { /* keep this browser's copy */ }
  unsub?.();
  unsub = subscribe(() => schedulePush());
}

// Private chats live only in this tab's memory: they are never uploaded, and a pulled copy
// neither brings one in (older builds uploaded them) nor drops the ones open here.
const saved = (runs) => (Array.isArray(runs) ? runs.filter((r) => !r?.private) : []);
const keepPrivate = (next, local) => ({ ...next, runs: [...local.runs.filter((r) => r.private), ...saved(next.runs)] });

// What a push compares: every push gets a new time, so the time itself is left out.
const contentKey = ({ updatedAt, ...rest }) => JSON.stringify(rest);

function schedulePush() {
  if (!stateOn) return;
  clearTimeout(timer);
  timer = setTimeout(() => { push().catch(() => {}); }, pushDelay);
}

async function pull() {
  const res = await fetch(`api/state?profile=${profileId()}`);
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data?.enabled || !data.state) return null;
  return data;
}

// Older builds uploaded private chats. Take them out of the stored copy now rather than at
// the next change; the rest and its time stay, so it is no newer than it was.
async function scrub({ state, updatedAt }) {
  if (!Array.isArray(state.runs) || !state.runs.some((r) => r?.private)) return;
  await write({ ...state, runs: saved(state.runs) }, Number(updatedAt) || 0);
}

const write = (state, updatedAt) => fetch('api/state', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ profile: profileId(), updatedAt, state }),
});

async function push() {
  const state = getState();
  const updatedAt = Date.now();
  const payload = { ...state, runs: saved(state.runs), updatedAt };
  const key = contentKey(payload);
  if (key === lastPushed) return;
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > MAX_BYTES) return;
  stamp(updatedAt);
  const res = await write(payload, updatedAt);
  if (res.ok) lastPushed = key;
}

export function setPushDelayForTests(ms) { pushDelay = ms; }
