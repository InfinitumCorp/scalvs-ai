// Agent runtime on the client: sequences agents, streams output, handles
// approvals and stops, meters prototype credits. Draft completion never
// settles rewards.

import { getState, update, uid, plan, subscribe, refresh } from './store.js';
import { holdLock, releaseLock, claimedLocks, runLock } from './tab-locks.js';
import { REWARD_RULES, TEMPLATES } from './data.js';
import { noteServiceFlags, queueEnabled } from './remote.js';
import { postQueued } from './queue.js';
import { enabledPlugins } from './grok.js';

let liveStatus = null; // null = unknown, true = live model, false = demo
const API_URL = 'api/run'; // relative, so the app also works from a subfolder
const controllers = new Map(); // runId -> AbortController for the active step
// Attachments, screenshots and generated images are large: kept in memory for
// this tab only (never written to localStorage). Keyed by run id / step key.
const runOpts = new Map();
const media = new Map();
export const mediaFor = (runId, i) => media.get(`${runId}:${i}`) || {};

// While this tab is working on a run it holds the run's lock, so other tabs leave the run alone.
function claim(runId, controller) {
  holdLock(runLock(runId));
  controllers.set(runId, controller);
}
// A new run: locked before it is saved, so no other tab ever sees it unowned; the controller is
// registered after, because saving first takes up other tabs' changes, which don't have this run yet.
function saveAndClaim(run, controller) {
  holdLock(runLock(run.id));
  update((st) => { st.runs.unshift(run); });
  controllers.set(run.id, controller);
}
function unclaim(runId) {
  controllers.delete(runId);
  releaseLock(runLock(runId));
}

// Stop, Clear history or Reset in another tab ends the work this tab is doing for that run.
subscribe((state, info) => {
  if (!info?.external) return;
  for (const [runId, controller] of controllers) {
    if (state.runs.find((r) => r.id === runId)?.status !== 'running' && !isPrivate(runId)) {
      controller.abort();
      unclaim(runId);
    }
  }
});
const isPrivate = (runId) => getState().runs.some((r) => r.id === runId && r.private);

export async function checkLive() {
  try {
    const res = await fetch(API_URL, { method: 'GET' });
    const data = await res.json();
    liveStatus = Boolean(data.live);
    noteServiceFlags(data);
  } catch {
    liveStatus = false;
  }
  return liveStatus;
}
export const isLive = () => liveStatus;

function findAgent(id) {
  return getState().agents.find((a) => a.id === id);
}

/**
 * A team's members that still exist, in order. Deleting an agent says "Teams using it will skip it":
 * a team that still lists it runs its other members ([] when the team is unknown or none are left).
 */
export function teamAgentIds(teamId) {
  const team = getState().teams.find((t) => t.id === teamId);
  return Array.isArray(team?.agentIds) ? team.agentIds.filter((id) => findAgent(id)) : [];
}

function vaultFor(agent) {
  if (!agent.memory) return [];
  return getState().vault.filter((m) => m.products.includes('SCALVS.ai')).map((m) => m.text);
}

// ---------- demo runner (no API key) ----------
function demoOutput(agent, task, previous) {
  const tpl = TEMPLATES.find((t) => t.id === agent.template) || TEMPLATES[0];
  const short = task.length > 90 ? `${task.slice(0, 87)}…` : task;
  const base = previous ? `Building on the previous agent's draft.\n\n` : '';
  const plans = {
    research: ['Define the question and criteria', 'Collect and compare sources', 'Summarize findings with confidence levels'],
    writer: ['Identify audience and goal', 'Outline the key points', 'Draft, then tighten to the house voice'],
    coder: ['Clarify inputs and edge cases', 'Implement with tests in mind', 'Explain usage and trade-offs'],
    sales: ['Research the account', 'Find a relevant hook', 'Draft outreach and queue it for approval'],
    ops: ['Map the current process', 'Break it into checkable steps', 'Add owners and a cadence'],
    support: ['Understand the customer issue', 'Check policy', 'Draft a reply and flag escalation needs'],
  }[tpl.id];
  return `${base}**Plan:** ${plans.join(' → ')}\n\n### Result for: ${short}\n\n` +
    `- ${plans[0]}: done using ${agent.tools.slice(0, 2).join(' and ') || 'built-in reasoning'}.\n` +
    `- ${plans[1]}: completed.\n` +
    `- ${plans[2]}: ready for review.\n\n` +
    `*Demo mode: simulated response. Add ANTHROPIC_API_KEY or GEMINI_API_KEY to the deployment to have ${agent.name} produce real work.*`;
}

const abortError = () => new DOMException('Stopped', 'AbortError');

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(abortError());
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(abortError()); }, { once: true });
});

// Reads the server's SSE stream, calling onText with the text so far.
// Succeeds only on an explicit "done" event; anything else is a failure.
export async function readStream(res, onText = () => {}, onExtra = () => {}) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  let full = '';
  let finished = false;
  const handle = (events) => {
    for (const evt of events) {
      if (evt?.type === 'text' && typeof evt.text === 'string') { full += evt.text; onText(full); }
      else if (evt?.type === 'thinking' || evt?.type === 'shot' || evt?.type === 'sources') onExtra(evt);
      else if (evt?.type === 'error') { reader.cancel().catch(() => {}); throw new Error(evt.error || 'The model stream failed. Please retry.'); }
      else if (evt?.type === 'done') finished = true;
    }
  };
  // parseSse keeps the unfinished tail between reads, so a CRLF or an event split across chunks
  // is joined before it is parsed; a last event without its blank line is still read at the end.
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const out = parseSse(rest + decoder.decode(value, { stream: true }));
    rest = out.rest;
    handle(out.events);
  }
  handle(parseSse(`${rest}${decoder.decode()}\n\n`).events);
  if (!finished) throw new Error('The model stream ended early. Please retry.');
  return full;
}

// The /api/run request body. geoRouting is sent only when the visitor turned it on.
export function agentPayload(agent, task, previous, geoRouting = false, opts = {}) {
  return {
    agent: { name: agent.name, role: agent.role, instructions: agent.instructions, tools: agent.tools },
    context: vaultFor(agent),
    task,
    previous,
    stream: true,
    mode: opts.mode,
    personality: opts.personality,
    ...(opts.skill ? { skill: opts.skill } : {}),
    images: opts.images,
    files: opts.files,
    plugins: enabledPlugins(),
    history: opts.history,
    ...(geoRouting === true ? { geoRouting: true } : {}),
  };
}

async function callAgent(agent, task, previous, { signal, onText = () => {}, opts = {} } = {}) {
  const extra = { shots: [] };
  const onExtra = (evt) => {
    if (evt.type === 'thinking') extra.thinking = evt.text;
    else if (evt.type === 'sources') extra.sources = evt.sources;
    else if (evt.type === 'shot') extra.shots.push({ url: evt.url, title: evt.title, image: evt.image });
  };
  if (opts.mode === 'imagine') {
    const res = await fetch('api/imagine', { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: task }) });
    const data = (await res.json().catch(() => null)) || {};
    if (!res.ok || !data.image) throw new Error((typeof data.error === 'string' && data.error) || `Image generation failed (${res.status})`);
    extra.image = data.image;
    return { output: `Image for: *${task.slice(0, 200)}*`, mode: 'live', extra };
  }
  // The Cumulus ID token lets the run use the account's connected apps (api/connectors.js).
  const token = typeof window !== 'undefined' ? window.CumulusID?.token?.() : null;
  if (liveStatus !== false && queueEnabled() && !opts.mode) {
    const queued = await postQueued('run', { ...agentPayload(agent, task, previous, getState().geoRouting === true, opts), stream: false }, { signal, token });
    if (queued) {
      if (queued.res.status === 503) liveStatus = false;
      else {
        if (!queued.res.ok) throw new Error(queued.data.error || `Request failed (${queued.res.status})`);
        const output = queued.data.output;
        if (queued.data.mode !== 'live' || typeof output !== 'string' || !output.trim()) {
          throw new Error(queued.data.error || 'The model returned no valid output. Please retry.');
        }
        onText(output);
        liveStatus = true;
        return { output, mode: 'live', extra };
      }
    }
  }
  if (liveStatus !== false) {
    const res = await fetch(API_URL, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(agentPayload(agent, task, previous, getState().geoRouting === true, opts)),
    });
    // Only the server's own "no model configured" answer (503 with mode "demo") switches to demo;
    // another 503 (an overloaded edge or mirror) is a failed run to retry, not demo for the session.
    const unavailable = res.status === 503 ? await res.clone().json().catch(() => ({})) : null;
    if (unavailable?.mode === 'demo') {
      liveStatus = false;
    } else {
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) || {};
        throw new Error((typeof data.error === 'string' && data.error) || `Request failed (${res.status})`);
      }
      let output;
      if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
        output = await readStream(res, onText, onExtra);
      } else {
        const data = (await res.json().catch(() => null)) || {}; // an HTML page from a proxy is a failed run, not a SyntaxError
        if (data.mode !== 'live') throw new Error('The model returned no valid output. Please retry.');
        output = data.output;
        if (data.thinking) extra.thinking = data.thinking;
        if (data.sources) extra.sources = data.sources;
        if (data.shots) extra.shots = data.shots;
      }
      if (typeof output !== 'string' || !output.trim()) {
        throw new Error('The model returned no valid output. Please retry.');
      }
      liveStatus = true;
      return { output, mode: 'live', extra };
    }
  }
  // Demo mode: stream a simulated answer a few words at a time.
  await sleep(400 + Math.random() * 400, signal);
  const text = demoOutput(agent, task, previous);
  const words = text.split(/(\s+)/);
  let out = '';
  for (let i = 0; i < words.length; i += 6) {
    out += words.slice(i, i + 6).join('');
    onText(out);
    await sleep(40, signal);
  }
  return { output: text, mode: 'demo', extra };
}

// ---------- run lifecycle ----------
const isActive = (r) => r.status === 'running' || r.status === 'awaiting_approval';

export function creditUsage() {
  const s = getState();
  const reserved = s.runs
    .filter(isActive)
    .reduce((sum, r) => sum + r.steps.filter(step => step.status === 'queued').length * REWARD_RULES.creditsPerRun, 0);
  return { used: s.wallet.creditsUsed, reserved, available: Math.max(0, plan().credits - s.wallet.creditsUsed - reserved) };
}

// The conversation a follow-up continues: each earlier run's task and final answer.
export function chainOf(runId) {
  const runs = getState().runs;
  const chain = [];
  for (let r = runs.find((x) => x.id === runId); r && chain.length < 12; r = runs.find((x) => x.id === r.parentId)) chain.unshift(r);
  return chain;
}
function historyFor(parentId) {
  if (!parentId) return [];
  return chainOf(parentId).flatMap((r) => {
    const answer = [...r.steps].reverse().find((st) => st.output)?.output || '';
    return [{ role: 'user', content: r.task }, ...(answer ? [{ role: 'assistant', content: answer.slice(0, 4000) }] : [])];
  });
}

// A run's mode, skill and conversation. They live in memory; after a reload (approving a team's next
// step) they are rebuilt from the saved run.
const optsFor = (run) => runOpts.get(run.id) || { mode: run.kind, skill: run.skill, private: run.private, history: historyFor(run.parentId) };

/** What a run was sent besides its task (attachments, personality), for Regenerate. Kept until reload. */
export function inputsOf(runId) {
  const { images, files, personality } = runOpts.get(runId) || {};
  return { images, files, personality };
}

export function startRun({ task, agentIds, title, opts = {} }) {
  if (typeof task !== 'string' || !task.trim() || task.length > 6000) return { error: 'Enter a task between 1 and 6000 characters.' };
  if (!Array.isArray(agentIds) || !agentIds.length || agentIds.some(id => !findAgent(id))) return { error: 'Choose existing agents for every team step.' };
  task = task.trim();
  const steps = agentIds.map(findAgent).filter(Boolean);
  if (!steps.length) return { error: 'Choose an agent or team.' };
  const needed = steps.length * REWARD_RULES.creditsPerRun;
  if (needed > creditUsage().available) {
    return { error: `Not enough AI credits this month on the ${plan().label} plan. Upgrade in Earnings → Plans.` };
  }
  const run = {
    id: uid('run'),
    title: title || steps.map((a) => a.name).join(' → '),
    task,
    status: 'running',
    createdAt: Date.now(),
    current: 0,
    steps: steps.map((a) => ({ agentId: a.id, name: a.name, status: 'queued', output: '', mode: null })),
    kind: opts.mode && opts.mode !== 'auto' ? opts.mode : undefined,
    skill: opts.skill || undefined,
    parentId: opts.parentId || undefined,
    private: opts.private || undefined,
    attached: [...(opts.images || []).map(() => 'image'), ...(opts.files || []).map((f) => f.name)],
  };
  runOpts.set(run.id, { ...opts, history: historyFor(opts.parentId) });
  holdLock(runLock(run.id)); // before it is saved, so no other tab ever sees it unowned
  update((st) => {
    st.runs.unshift(run);
    let finished = 0;
    st.runs = st.runs.filter(r => isActive(r) || finished++ < 40);
  });
  advance(run.id);
  return { run };
}

function mutateRun(id, fn) {
  update((st) => {
    const run = st.runs.find((r) => r.id === id);
    if (run) fn(run, st);
  });
}

async function advance(runId) {
  refresh(); // Stop in another tab must be seen before the next step is charged
  const run = getState().runs.find((r) => r.id === runId);
  if (!run || run.status !== 'running') return;
  const idx = run.current;
  if (idx >= run.steps.length) { releaseLock(runLock(runId)); return complete(runId); }

  const step = run.steps[idx];
  const agent = findAgent(step.agentId);
  if (!agent) {
    mutateRun(runId, (r) => { r.status = 'failed'; r.error = 'Agent was deleted.'; r.steps[idx].status = 'failed'; });
    releaseLock(runLock(runId));
    return;
  }
  // Check again after approvals or a plan change. Never charge beyond the limit.
  if (getState().wallet.creditsUsed + REWARD_RULES.creditsPerRun > plan().credits) {
    mutateRun(runId, r => { r.status = 'failed'; r.error = 'Not enough AI credits to continue this run.'; r.steps[idx].status = 'failed'; });
    releaseLock(runLock(runId));
    return;
  }
  mutateRun(runId, (r, st) => {
    r.steps[idx].status = 'running';
    st.wallet.creditsUsed += REWARD_RULES.creditsPerRun;
  });

  const previous = idx > 0 ? run.steps[idx - 1].output : undefined;
  const controller = new AbortController();
  claim(runId, controller);
  const stillRunning = (r) => !controller.signal.aborted && r.status === 'running' && r.steps[idx].status === 'running';

  // Throttle streamed text into state (each update re-renders and persists).
  let pending = null;
  let timer = null;
  const flush = () => {
    timer = null;
    if (pending == null) return;
    const text = pending;
    pending = null;
    mutateRun(runId, (r) => { if (stillRunning(r)) r.steps[idx].output = text; });
  };
  const onText = (text) => { pending = text; if (!timer) timer = setTimeout(flush, 80); };

  try {
    const { output, mode, extra = {} } = await callAgent(agent, run.task, previous, { signal: controller.signal, onText, opts: { ...optsFor(run), ...(idx > 0 ? { images: [], files: [] } : {}) } });
    if (extra.image || extra.shots?.length) media.set(`${runId}:${idx}`, { image: extra.image, shots: extra.shots });
    clearTimeout(timer);
    let next = false;
    mutateRun(runId, (r) => {
      if (!stillRunning(r)) return;
      r.steps[idx].output = output;
      r.steps[idx].mode = mode;
      if (extra.thinking) r.steps[idx].thinking = extra.thinking.slice(0, 20000);
      if (extra.sources?.length) r.steps[idx].sources = extra.sources.slice(0, 10);
      if (extra.image) r.steps[idx].hasImage = true;
      if (extra.shots?.length) r.steps[idx].shotCount = extra.shots.length;
      if (agent.approval) {
        r.steps[idx].status = 'awaiting_approval';
        r.status = 'awaiting_approval';
      } else {
        r.steps[idx].status = 'done';
        r.current = idx + 1;
        next = true;
      }
    });
    if (next) advance(runId);
  } catch (err) {
    clearTimeout(timer);
    if (controller.signal.aborted || err?.name === 'AbortError') return; // stopRun already updated state
    mutateRun(runId, (r) => {
      if (!stillRunning(r)) return;
      r.steps[idx].status = 'failed';
      r.status = 'failed';
      r.error = err?.message || 'The agent step failed. Please retry.';
    });
  } finally {
    if (controllers.get(runId) === controller) unclaim(runId);
  }
}

// Stops a running or approval-pending run. The started step keeps its credit
// charge; queued steps are released.
export function stopRun(runId, reason) {
  const target = getState().runs.find(r => r.id === runId);
  if (!target || !isActive(target)) return;
  controllers.get(runId)?.abort();
  unclaim(runId);
  mutateRun(runId, (r) => {
    r.steps.forEach((st) => {
      if (st.status === 'running' || st.status === 'queued' || st.status === 'awaiting_approval') st.status = 'stopped';
    });
    r.status = 'stopped';
    r.finishedAt = Date.now();
    if (reason) r.error = reason;
  });
}

// A run saved as "running" that no open tab is working on was cut off by a reload or a closed tab.
// Fail it so it no longer holds credit reservations.
export async function recoverInterrupted() {
  const orphans = getState().runs.filter((r) => r.status === 'running' && !controllers.has(r.id)).map((r) => r.id);
  if (!orphans.length) return;
  const claimed = await claimedLocks();
  refresh(); // the tab that had a run may have finished it just before letting go
  const dead = new Set(orphans.filter((id) => !controllers.has(id) && !claimed.has(runLock(id))));
  if (!getState().runs.some((r) => dead.has(r.id) && r.status === 'running')) return;
  update((st) => {
    st.runs.forEach((r) => {
      if (!dead.has(r.id) || r.status !== 'running') return;
      r.status = 'failed';
      r.error = 'Interrupted by a page reload.';
      r.finishedAt = Date.now();
      r.steps.forEach((s) => { if (s.status === 'running' || s.status === 'queued') s.status = 'failed'; });
    });
  });
}

export function approve(runId) {
  refresh(); // another tab may have approved or rejected it a moment ago
  const pending = getState().runs.find(r => r.id === runId);
  if (pending?.status !== 'awaiting_approval' || pending.steps[pending.current]?.status !== 'awaiting_approval') return;
  holdLock(runLock(runId));
  mutateRun(runId, (r) => {
    r.steps[r.current].status = 'done';
    r.current += 1;
    r.status = 'running';
  });
  advance(runId);
}

export function reject(runId) {
  refresh(); // another tab may have approved or rejected it a moment ago
  const pending = getState().runs.find(r => r.id === runId);
  if (pending?.status !== 'awaiting_approval' || pending.steps[pending.current]?.status !== 'awaiting_approval') return;
  mutateRun(runId, (r) => {
    r.steps[r.current].status = 'rejected';
    r.status = 'rejected';
  });
}

function complete(runId) {
  mutateRun(runId, (r) => {
    // Draft completion is not evidence of a verified contribution or external action.
    r.status = 'completed';
    r.verified = false;
    r.finishedAt = Date.now();
  });
}

export function clearFinished() {
  update((st) => { st.runs = st.runs.filter(isActive); });
}

// "@search <question>": SCALVS Search reads the live web behind /api/search (the same streaming
// endpoint as the Search page) and answers with numbered sources. Shown as a one-step run in the
// same chat thread, streamed as it arrives. No credits are charged and nothing is verified.
export const SEARCH_AGENT_ID = 'scalvs-search';

/** Server-sent events out of a text buffer: returns the parsed events and the unfinished tail. */
// CRLF framing (some proxies re-frame streams) is accepted, and an event's data: lines are joined.
export function parseSse(buffer) {
  const events = [];
  buffer = buffer.replace(/\r\n?/g, '\n');
  let cut;
  while ((cut = buffer.indexOf('\n\n')) !== -1) {
    const data = buffer.slice(0, cut).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    buffer = buffer.slice(cut + 2);
    if (!data) continue;
    try { const evt = JSON.parse(data); if (evt && typeof evt === 'object') events.push(evt); } catch { /* skip a malformed event */ }
  }
  return { events, rest: buffer };
}

/** The answer, then the numbered sources, as Markdown. */
export function searchRunText(answer, sources = []) {
  const list = (Array.isArray(sources) ? sources : []).filter((s) => s && /^https?:\/\//.test(String(s.url || '')));
  const lines = list.map((s, i) => `${s.n ?? i + 1}. [${String(s.title || s.url).replace(/[[\]]/g, '')}](${s.url})`);
  const text = String(answer || '').trim() || (lines.length ? 'No written answer came back. These are the sources found:' : '');
  return lines.length ? `${text}\n\n**Sources**\n${lines.join('\n')}` : text;
}

export function startSearchRun({ task, opts = {}, depth = 'quick' }) {
  const q = typeof task === 'string' ? task.trim() : '';
  if (!q || q.length > 500) return { error: 'Enter a question between 1 and 500 characters after @search.' };
  const run = {
    id: uid('run'),
    title: 'SCALVS Search',
    task: q,
    status: 'running',
    createdAt: Date.now(),
    current: 0,
    steps: [{ agentId: SEARCH_AGENT_ID, name: 'SCALVS Search', status: 'running', output: '', mode: 'live' }],
    parentId: opts.parentId || undefined,
    private: opts.private || undefined,
    attached: [],
  };
  const ctrl = new AbortController();
  saveAndClaim(run, ctrl);
  (async () => {
    let answer = '';
    let sources = [];
    let failure = '';
    let finished = false;
    try {
      const res = await fetch('api/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ q, depth: depth === 'pro' ? 'pro' : 'quick' }),
        signal: ctrl.signal,
      });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('event-stream') || !res.body) {
        const data = (await res.json().catch(() => null)) || {};
        throw new Error((typeof data.error === 'string' && data.error) || `Search failed (${res.status}).`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (let last = false; !last;) {
        const { done, value } = await reader.read();
        last = done;
        // At the end, flush the decoder and close a final event that had no blank line after it.
        const text = done ? `${buffer}${decoder.decode()}\n\n` : buffer + decoder.decode(value, { stream: true });
        const parsed = parseSse(text);
        buffer = parsed.rest;
        let changed = false;
        for (const evt of parsed.events) {
          if (evt.type === 'sources' && Array.isArray(evt.sources)) { sources = evt.sources; changed = true; }
          else if (evt.type === 'text' && typeof evt.text === 'string') { answer += evt.text; changed = true; }
          else if (evt.type === 'error') failure = String(evt.message || 'Search failed.');
          else if (evt.type === 'done') finished = true;
        }
        if (changed) mutateRun(run.id, (r) => { if (r.status === 'running') r.steps[0].output = searchRunText(answer, sources); });
      }
      if (failure) throw new Error(failure);
      if (!finished || !answer.trim()) throw new Error('No answer came back. Please retry.');
      mutateRun(run.id, (r) => {
        if (r.status !== 'running') return;
        r.steps[0].status = 'done'; r.steps[0].output = searchRunText(answer, sources);
        r.status = 'completed'; r.verified = false; r.finishedAt = Date.now();
      });
    } catch (err) {
      const stopped = ctrl.signal.aborted;
      mutateRun(run.id, (r) => {
        if (r.status !== 'running') return;
        r.steps[0].status = stopped ? 'stopped' : 'failed'; r.status = stopped ? 'stopped' : 'failed'; r.finishedAt = Date.now();
        if (!stopped) r.error = err.message || 'Search failed. Please retry.';
      });
    } finally {
      unclaim(run.id);
    }
  })();
  return { run };
}

// "@scalvs <task>" (or "@scalus"): one answer from the SCALVS agent, which runs on an OpenClaw
// gateway behind /api/openclaw. Shown as a one-step run so it lives in the same chat thread.
// Needs the person's Cumulus ID token; the gateway token never leaves the server.
export const SCALVS_AGENT_ID = 'scalvs-openclaw';
export function startScalvsAgentRun({ task, opts = {}, token }) {
  if (typeof task !== 'string' || !task.trim() || task.length > 6000) return { error: 'Enter a task between 1 and 6000 characters.' };
  if (!token) return { error: 'Sign in with Cumulus ID to use @scalvs.' };
  const run = {
    id: uid('run'),
    title: 'SCALVS agent',
    task: task.trim(),
    status: 'running',
    createdAt: Date.now(),
    current: 0,
    steps: [{ agentId: SCALVS_AGENT_ID, name: 'SCALVS agent', status: 'running', output: '', mode: 'live' }],
    parentId: opts.parentId || undefined,
    private: opts.private || undefined,
    attached: [],
  };
  const ctrl = new AbortController();
  saveAndClaim(run, ctrl);
  (async () => {
    try {
      const res = await fetch('api/openclaw', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ text: run.task }),
        signal: ctrl.signal,
      });
      const data = (await res.json().catch(() => null)) || {};
      if (res.status === 401) throw new Error('Sign in with Cumulus ID to use @scalvs.');
      if (!res.ok || !data.mention) throw new Error((typeof data.error === 'string' && data.error) || 'Write a task after @scalvs.');
      mutateRun(run.id, (r) => { if (r.status !== 'running') return; r.steps[0].status = 'done'; r.steps[0].output = String(data.text || ''); r.status = 'completed'; r.verified = false; r.finishedAt = Date.now(); });
    } catch (err) {
      const stopped = ctrl.signal.aborted;
      mutateRun(run.id, (r) => { if (r.status !== 'running') return; r.steps[0].status = stopped ? 'stopped' : 'failed'; r.status = stopped ? 'stopped' : 'failed'; r.finishedAt = Date.now(); if (!stopped) r.error = err.message; });
    } finally {
      unclaim(run.id);
    }
  })();
  return { run };
}
