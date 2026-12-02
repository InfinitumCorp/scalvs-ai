// Requests the Worker builds for itself (a scheduled automation calling /api/run) can carry who
// they act for. The mark lives in this module's memory, keyed by the Request object, so no header
// or body from outside can claim it.
const owners = new WeakMap();

/** Mark an internal request as acting for a connector owner ("cid:<cid>"). */
export function actFor(request, owner) {
  if (typeof owner === 'string' && owner) owners.set(request, owner);
  return request;
}

/** The owner an internal request acts for, or null for any request from outside. */
export const actingFor = (request) => owners.get(request) ?? null;
