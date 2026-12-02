// Requests the Worker builds for itself (a scheduled automation calling /api/run) can carry who
// they act for. The mark lives in this module's memory, keyed by the Request object, so no header
// or body from outside can claim it.
const owners = new WeakMap();
const stillOns = new WeakMap();

/**
 * Mark an internal request as acting for a connector owner ("cid:<cid>").
 * `stillOn` (optional, from a scheduled automation run) is an async check that says whether the
 * automation is still switched on; the run consults it before each connector write.
 */
export function actFor(request, owner, { stillOn } = {}) {
  if (typeof owner === 'string' && owner) owners.set(request, owner);
  if (typeof stillOn === 'function') stillOns.set(request, stillOn);
  return request;
}

/** The owner an internal request acts for, or null for any request from outside. */
export const actingFor = (request) => owners.get(request) ?? null;

/**
 * Whether the automation behind an internal request is still switched on. True when the request has no
 * such check (not an automation run). A check that fails counts as off, so a broken read stops writes.
 */
export async function automationStillOn(request) {
  const check = stillOns.get(request);
  if (!check) return true;
  try { return Boolean(await check()); } catch { return false; }
}
