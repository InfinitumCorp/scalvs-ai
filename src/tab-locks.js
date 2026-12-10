// Which open tab is working on what. A tab holds a Web Lock for each run or forecast it is driving;
// the browser releases it when the tab closes, so a lock nobody holds means the work was cut off.
// Without Web Locks (old browsers) every tab assumes it is the only one.

const locks = () => globalThis.navigator?.locks;
const held = new Map(); // name -> release

export const runLock = (id) => `scalvs-run:${id}`;
export const forecastLock = (id) => `scalvs-forecast:${id}`;

export function holdLock(name) {
  if (!locks() || held.has(name)) return;
  let release;
  const done = new Promise((resolve) => { release = resolve; });
  held.set(name, release);
  locks().request(name, () => done).catch(() => {});
}

export function releaseLock(name) {
  held.get(name)?.();
  held.delete(name);
}

/** Runs `work` once this tab has the lock, waiting for whichever tab has it now to finish or close. */
export function withLock(name, work) {
  return locks() ? locks().request(name, work) : work();
}

/** Names some tab (this one included) holds or is waiting for. */
export async function claimedLocks() {
  if (!locks()) return new Set();
  const { held: now = [], pending = [] } = await locks().query();
  return new Set([...now, ...pending].map((l) => l.name));
}
