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
  if (wasScheduled && isScheduled && scheduleKey(before) === scheduleKey(after)) return null;
  const agent = after || before;
  const t = token();
  const res = await fetchFn(`api/automations/agent/${encodeURIComponent(agent.id)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify({
      schedule: isScheduled ? after.schedule : 'none',
      hour,
      agent: { name: agent.name, role: agent.role, instructions: agent.instructions, tools: agent.tools },
    }),
  });
  const data = (await res.json().catch(() => null)) || {};
  if (!res.ok) throw new Error((typeof data.error === 'string' && data.error) || `Could not update the schedule (${res.status})`);
  return data;
}
