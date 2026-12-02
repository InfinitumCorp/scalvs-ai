// What cross-device sync carries, shared by the browser (src/sync.js) and the server (api/sync.js),
// so both sides agree byte for byte on what a synced copy looks like. No DOM, no storage.
//
// Synced: agents, teams and the Context Vault, the things people set up. Not synced: runs,
// forecasts, the simulated wallet, plan and billing (the plan comes from the Cumulus ID entitlement).

export const MAX_BYTES = 256 * 1024;
export const LIMITS = { agents: 500, teams: 100, vault: 500, text: 4000, short: 200, tools: 40, members: 20, products: 20 };
export const COLLECTIONS = ['agents', 'teams', 'vault'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SCHEDULES = new Set(['none', 'hourly', 'daily', 'weekly']);

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const strList = (v, max, each = LIMITS.short) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, max).map((x) => x.slice(0, each)) : []);

function agent(a) {
  if (!a || typeof a !== 'object' || !ID.test(a.id)) return null;
  return {
    id: a.id,
    name: str(a.name, LIMITS.short) || 'Agent',
    template: str(a.template, 64),
    role: str(a.role, LIMITS.short),
    instructions: str(a.instructions, LIMITS.text),
    tools: strList(a.tools, LIMITS.tools),
    memory: a.memory !== false,
    approval: a.approval === true,
    schedule: SCHEDULES.has(a.schedule) ? a.schedule : 'none',
    createdAt: Number.isFinite(a.createdAt) && a.createdAt > 0 ? Math.floor(a.createdAt) : 0,
  };
}

// Members keep their order, and ids of deleted agents stay (the Studio shows them as "deleted").
function team(t) {
  if (!t || typeof t !== 'object' || !ID.test(t.id)) return null;
  const members = strList(t.agentIds, LIMITS.members, 64).filter((id) => ID.test(id));
  return members.length ? { id: t.id, name: str(t.name, LIMITS.short) || 'Team', agentIds: members } : null;
}

function memory(m) {
  if (!m || typeof m !== 'object' || !ID.test(m.id)) return null;
  const text = str(m.text, LIMITS.text).trim();
  return text ? { id: m.id, text, products: strList(m.products, LIMITS.products) } : null;
}

const SHAPE = { agents: agent, teams: team, vault: memory };

const uniqueById = (list) => {
  const seen = new Set();
  return list.filter((x) => x && !seen.has(x.id) && seen.add(x.id));
};

/** Keep only the synced fields, with their expected shapes and sizes. Anything else is dropped. */
export function sanitizeDoc(doc) {
  const d = doc && typeof doc === 'object' ? doc : {};
  const out = {};
  for (const k of COLLECTIONS) out[k] = uniqueById((Array.isArray(d[k]) ? d[k] : []).slice(0, LIMITS[k]).map(SHAPE[k]));
  return out;
}

/** A stable string for comparing two docs (or two items). */
export const fingerprint = (value) => JSON.stringify(value ?? null);

/**
 * Three-way merge of one device's copy with the server's, by item id. `base` is the copy both
 * last agreed on (null the first time this device syncs with this account).
 *
 * - Changed on one side only: that side wins. Changed on both: the server wins.
 * - Added on either side: kept. Deleted on one side and untouched on the other: deleted.
 * - First sync (no base): the server's copy, plus this device's own items that the server lacks,
 *   except untouched starter items (`isSeed`), so a new browser doesn't add a second Atlas and Quill.
 */
export function mergeDocs(local, server, base = null, { isSeed = () => false } = {}) {
  const L = sanitizeDoc(local);
  const S = sanitizeDoc(server);
  const B = base ? sanitizeDoc(base) : null;
  const out = {};
  for (const k of COLLECTIONS) {
    const byId = (list) => new Map(list.map((x) => [x.id, x]));
    const l = byId(L[k]);
    const b = B ? byId(B[k]) : null;
    const same = (x, y) => fingerprint(x) === fingerprint(y);
    const merged = [];
    for (const s of S[k]) {
      const mine = l.get(s.id);
      const was = b?.get(s.id);
      if (!mine) {
        // Missing here: deleted on this device, unless the server changed it since (or it's new there).
        if (was && same(was, s)) continue;
        merged.push(s);
      } else if (was && same(was, s) && !same(was, mine)) {
        merged.push(mine); // only this device changed it
      } else {
        merged.push(s);
      }
    }
    const onServer = new Set(S[k].map((x) => x.id));
    for (const mine of L[k]) {
      if (onServer.has(mine.id)) continue;
      if (b ? b.has(mine.id) : isSeed(k, mine)) continue; // deleted on the server / untouched starter item
      merged.push(mine);
    }
    out[k] = merged;
  }
  // Teams can't point at more agents than exist anywhere; keep ids as the Studio does.
  return sanitizeDoc(out);
}
