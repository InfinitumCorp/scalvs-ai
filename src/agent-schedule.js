// Agent Studio schedules (hourly, daily, weekly) run on the server's automations cron
// (api/automations.js): saving or deleting an agent keeps its one automation in step.
// Signed in, it belongs to the Cumulus ID; otherwise to this browser.

/** Changes that matter to a scheduled run. */
export const scheduleKey = (a) => (a ? JSON.stringify([a.schedule || 'none', a.name, a.role, a.instructions, (a.tools || []).includes('Web search')]) : JSON.stringify(['none']));

/**
 * Tell the server about an agent's schedule after a save or delete (`after` null when deleted).
 * Does nothing when neither version was scheduled. Returns the server's answer, or throws with its message.
 */
export async function syncAgentSchedule(before, after, { fetch: fetchFn = (...a) => globalThis.fetch(...a), token = () => (typeof window !== 'undefined' && window.CumulusID?.token?.()) || null, hour = new Date().getUTCHours() } = {}) {
  const wasScheduled = before && before.schedule && before.schedule !== 'none';
  const isScheduled = after && after.schedule && after.schedule !== 'none';
  if (!wasScheduled && !isScheduled) return null;
  const agent = after || before;
  // An unchanged save is skipped, unless the last attempt for this agent failed (offline, signed
  // out): its local schedule then says "daily" while the server has nothing, and an unchanged
  // save is the only way to send it again.
  if (wasScheduled && isScheduled && scheduleKey(before) === scheduleKey(after) && !unsent.has(agent.id)) return null;
  const t = token();
  let res;
  try {
    res = await send(fetchFn, agent, t, isScheduled ? after.schedule : 'none', hour);
  } catch (err) { remember(agent.id, true); throw err; }
  const data = (await res.json().catch(() => null)) || {};
  remember(agent.id, !res.ok);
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
