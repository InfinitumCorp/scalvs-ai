// Agent Studio schedules (hourly, daily, weekly) run on the server's automations cron
// (api/automations.js): saving or deleting an agent keeps its one automation in step.
// Signed in, it belongs to the Cumulus ID; otherwise to this browser.

/** Changes that matter to a scheduled run. */
export const scheduleKey = (a) => (a ? JSON.stringify([a.schedule || 'none', a.name, a.role, a.instructions, (a.tools || []).includes('Web search')]) : JSON.stringify(['none']));

/**
 * Tell the server about an agent's schedule after a save or delete (`after` null when deleted).
 * Does nothing when neither version was scheduled (and no earlier update for it failed). Returns the server's answer, or throws with its message.
 */
export async function syncAgentSchedule(before, after, { fetch: fetchFn = (...a) => globalThis.fetch(...a), token = () => (typeof window !== 'undefined' && window.CumulusID?.token?.()) || null, hour = new Date().getUTCHours() } = {}) {
  const wasScheduled = before && before.schedule && before.schedule !== 'none';
  const isScheduled = after && after.schedule && after.schedule !== 'none';
  const agent = after || before;
  // Neither version scheduled sends nothing, unless switching to "none" did not reach the server
  // (offline): its automation is still running there until a save sends "none" again.
  if (!wasScheduled && !isScheduled && !(agent && unsent.has(agent.id))) return null;
  // An unchanged save is skipped, unless the last attempt for this agent failed (offline, signed
  // out): its local schedule then says "daily" while the server has nothing, and an unchanged
  // save is the only way to send it again.
  if (wasScheduled && isScheduled && scheduleKey(before) === scheduleKey(after) && !unsent.has(agent.id)) return null;
  const t = token();
  let res;
  try {
    res = await send(fetchFn, agent, t, isScheduled ? after.schedule : 'none', hour);
  } catch (err) { remember(agent.id, true); pendingRemoval(agent.id, !after, t); throw err; }
  const data = (await res.json().catch(() => null)) || {};
  remember(agent.id, !res.ok);
  // A deleted agent whose removal failed keeps its server automation running; retryRemovals()
  // sends it again later. Other 4xx answers would only repeat, so they are not kept.
  pendingRemoval(agent.id, !after && retryable(res.status), t);
  if (!res.ok) throw new Error((typeof data.error === 'string' && data.error) || `Could not update the schedule (${res.status})`);
  return data;
}

// Agents whose last schedule update did not reach the server (kept for this browser).
const UNSENT_KEY = 'scalvs.schedule.unsent';
const unsent = new Set((() => {
  try { const v = JSON.parse(globalThis.localStorage?.getItem(UNSENT_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
})());
function remember(id, failed) {
  if (failed === unsent.has(id)) return;
  if (failed) unsent.add(id); else unsent.delete(id);
  try { globalThis.localStorage?.setItem(UNSENT_KEY, JSON.stringify([...unsent].slice(-200))); } catch { /* storage blocked */ }
}

function send(fetchFn, agent, t, schedule, hour) {
  return fetchFn(`api/automations/agent/${encodeURIComponent(agent.id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify({
      schedule,
      hour,
      agent: { name: agent.name, role: agent.role, instructions: agent.instructions, tools: agent.tools },
    }),
  });
}

// Deleted agents whose schedule removal never reached the server (offline). The agent is gone,
// so no later save can resend it: retryRemovals() does, for the same sign-in state
// (signed in: the account's automation; signed out: this browser's).
const REMOVALS_KEY = 'scalvs.schedule.removals';
const removals = new Map((() => {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(REMOVALS_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === 'string').map((x) => [x.id, Boolean(x.signedIn)]) : [];
  } catch { return []; }
})());
function saveRemovals() {
  try { globalThis.localStorage?.setItem(REMOVALS_KEY, JSON.stringify([...removals].slice(-200).map(([id, signedIn]) => ({ id, signedIn })))); } catch { /* storage blocked */ }
}
function pendingRemoval(id, pending, t) {
  if (pending) removals.set(id, Boolean(t));
  else if (!removals.delete(id)) return;
  saveRemovals();
}

// 5xx: the server could not save it; 401: the sign-in lapsed and comes back refreshed.
const retryable = (status) => status >= 500 || status === 401;

let retrying = null;
/**
 * Send the removals that failed earlier (call at load, after sign-in, and when back online).
 * `agentIds`: the agents that exist now; one of them coming back (sync, undo) is not removed.
 * Returns how many removals reached the server.
 */
export function retryRemovals(agentIds, { fetch: fetchFn = (...a) => globalThis.fetch(...a), token = () => (typeof window !== 'undefined' && window.CumulusID?.token?.()) || null } = {}) {
  if (!removals.size) return Promise.resolve(0);
  if (retrying) return retrying;
  retrying = (async () => {
    const t = token();
    const alive = new Set(agentIds || []);
    let done = 0;
    for (const [id, signedIn] of [...removals]) {
      if (alive.has(id)) { pendingRemoval(id, false); continue; }
      if (signedIn !== Boolean(t)) continue;
      try {
        const res = await send(fetchFn, { id }, t, 'none', 0);
        if (retryable(res.status)) continue;
        pendingRemoval(id, false);
        remember(id, false);
        if (res.ok) done++;
      } catch { break; /* still offline */ }
    }
    return done;
  })().finally(() => { retrying = null; });
  return retrying;
}
