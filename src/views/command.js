import { getState } from '../store.js';
import { TEMPLATES } from '../data.js';
import { startRun, approve, reject, stopRun, isLive, mediaFor, chainOf, inputsOf, startScalvsAgentRun, SCALVS_AGENT_ID, startSearchRun, SEARCH_AGENT_ID, teamAgentIds } from '../runner.js';
import { mentionIn, conjureQuestion, searchQuestion } from '../mentions.js';
import { parseSkill, skillsHelp } from '../skills.js';
import { update, uid } from '../store.js';
import { MODES, PERSONALITIES, composerExtras, bindExtras, takeAttachments, attachState, shareRun, speak, createAutomation } from '../grok.js';
import { esc, md, statusLabel, toast } from '../ui.js';
import { setDraft } from '../forecaster.js';

let target = null;   // "agent:<id>" | "team:<id>"
let taskDraft = '';

function resolveTarget() {
  const s = getState();
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  if (q.get('agent')) target = `agent:${q.get('agent')}`;
  if (q.get('team')) target = `team:${q.get('team')}`;
  const valid = (t) => {
    if (!t) return false;
    const [kind, id] = t.split(':');
    return kind === 'agent' ? s.agents.some((a) => a.id === id) : s.teams.some((x) => x.id === id);
  };
  if (!valid(target)) target = s.agents[0] ? `agent:${s.agents[0].id}` : null;
}

/** The hash without ?agent= and ?team= (an open ?run= stays). */
export function withoutTarget(hash) {
  const [path, query] = hash.split('?');
  const q = new URLSearchParams(query || '');
  q.delete('agent');
  q.delete('team');
  return `${path}${q.toString() ? `?${q}` : ''}`;
}

function exampleFor() {
  if (!target) return 'Describe an outcome…';
  const s = getState();
  const [kind, id] = target.split(':');
  const agent = kind === 'agent' ? s.agents.find((a) => a.id === id) : s.agents.find((a) => a.id === teamAgentIds(id)[0]);
  const tpl = TEMPLATES.find((t) => t.id === agent?.template);
  return tpl ? `e.g. ${tpl.example}` : 'Describe an outcome…';
}

const selectedRun = () => {
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('run');
  return id ? getState().runs.find((r) => r.id === id) || null : null;
};

const ICON = {
  send: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><rect x="6" y="6" width="12" height="12" fill="currentColor"/></svg>',
};

function message(r, st, i) {
  const busy = st.status === 'running';
  const label = st.status === 'done' ? '' : (Object.hasOwn(statusLabel, st.status) ? statusLabel[st.status] : undefined);
  const tools = st.output && !busy ? `
    <div class="msg-tools">
      <button class="tool" data-action="copy" data-id="${esc(r.id)}" data-step="${i}" aria-label="Copy ${esc(st.name)}'s answer">Copy</button>
      <button class="tool" data-action="speak" data-id="${esc(r.id)}" data-step="${i}" aria-label="Read ${esc(st.name)}'s answer aloud">Read aloud</button>
      ${r.private ? '' : `<button class="tool" data-action="share" data-id="${esc(r.id)}" aria-label="Create a share link for this chat">Share</button>`}
      ${r.private ? '' : `<button class="tool" data-action="automate" data-id="${esc(r.id)}" aria-label="Run this task on a schedule">Automate</button>`}
      <button class="tool" data-action="regenerate" data-id="${esc(r.id)}" aria-label="Regenerate this answer">Regenerate</button>
      ${r.private ? '' : `<button class="tool" data-action="remember" data-id="${esc(r.id)}" data-step="${i}" aria-label="Save this answer to memory">Remember</button>`}
      ${st.status === 'done' && !r.private ? `<button class="tool" data-action="forecast" data-id="${esc(r.id)}" data-step="${i}" aria-label="Forecast reactions to ${esc(st.name)}'s answer">Forecast this</button>` : ''}
    </div>` : '';
  return `
  <div class="msg agent ${esc(st.status)}">
    <div class="who">${esc(st.name)}${label ? ` <span class="muted">· ${esc(label)}</span>` : ''}${st.mode === 'demo' ? ' <span class="muted">· demo</span>' : ''}</div>
    ${busy && !st.output ? '<div class="typing" aria-label="Working"><span></span><span></span><span></span></div>' : ''}
    ${st.thinking ? `<details class="thinking"><summary>Thought process</summary><div class="prose small" translate="no">${md(st.thinking)}</div></details>` : ''}
    ${media(r, i, st)}
    ${st.output ? `<div translate="no" class="prose${busy ? ' streaming' : ''}" ${busy ? 'aria-live="polite" aria-busy="true"' : ''}>${md(st.output)}</div>` : ''}
    ${tools}
  </div>`;
}

function media(r, i, st) {
  const m = mediaFor(r.id, i);
  // An image is shown and downloadable only as a data:image or https URL (never javascript:).
  const img = typeof m.image === 'string' && /^(data:image\/|https:\/\/)/i.test(m.image) ? `<figure class="gen-image"><img src="${esc(m.image)}" alt="Generated image"><figcaption><a class="tool" href="${esc(m.image)}" download="scalvs-image.jpg">Download</a></figcaption></figure>` : (st.hasImage ? '<p class="small muted">Generated image (not kept after reload).</p>' : '');
  const shots = (m.shots || []).length ? `<div class="shots" aria-label="Browser screenshots">${m.shots.map((x, k) => `<figure><img src="${esc(x.image)}" alt="Browser step ${k + 1}: ${esc(x.title || x.url)}" loading="lazy"><figcaption class="small muted">${k + 1}. ${esc(x.title || x.url)}</figcaption></figure>`).join('')}</div>` : (st.shotCount ? `<p class="small muted">${st.shotCount} browser screenshots (not kept after reload).</p>` : '');
  return img + shots;
}

function thread(r) {
  return `
  <div class="thread">
    ${r.private ? '<p class="small muted center">Private chat: not saved after you leave this page, never shared.</p>' : ''}
    <div class="msg user"><div class="bubble">${r.kind ? `<span class="mode-tag">${esc(MODES.find((x) => x.id === r.kind)?.label || r.kind)}</span> ` : ''}<span translate="no">${esc(r.task)}</span>${r.attached?.length ? `<div class="small muted">Attached: <span translate="no">${r.attached.map(esc).join(', ')}</span></div>` : ''}</div></div>
    ${r.steps.map((st, i) => (st.status === 'queued' ? `<div class="msg agent queued"><div class="who">${esc(st.name)} <span class="muted">· Up next</span></div></div>` : message(r, st, i))).join('')}
    ${r.error ? `<p class="error small">${esc(r.error)}</p>` : ''}
    ${r.status === 'awaiting_approval' ? `
    <div class="approval">
      <span class="small">${esc(r.steps[r.current]?.name || 'This agent')} asks for your approval before continuing.</span>
      <div class="row gap"><button class="btn primary sm" data-action="approve" data-id="${esc(r.id)}">Approve</button>
      <button class="btn sm" data-action="reject" data-id="${esc(r.id)}">Reject</button></div>
    </div>` : ''}
  </div>`;
}

function composer(s, running, live, followUp = false) {
  return `
  <form id="run-form" class="composer">
    ${composerExtras('top')}
    <textarea name="task" rows="1" maxlength="6000" required placeholder="${followUp ? 'Ask a follow-up' : 'Give your agents a task'}" title="${esc(exampleFor())}" aria-label="Task">${esc(taskDraft)}</textarea>
    <div class="composer-bar">
      <select name="target" aria-label="Agent or team" class="pill-select">
        ${s.agents.length ? `<optgroup label="Agents">${s.agents.map((a) => `<option value="agent:${esc(a.id)}" ${target === `agent:${a.id}` ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</optgroup>` : ''}
        ${s.teams.length ? `<optgroup label="Teams">${s.teams.map((t) => `<option value="team:${esc(t.id)}" ${target === `team:${t.id}` ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>` : ''}
      </select>
      ${composerExtras('bar')}
      ${running
        ? `<button class="send" type="button" data-action="stop" data-id="${esc(running.id)}" aria-label="Stop task">${ICON.stop}</button>`
        : `<button class="send" type="submit" aria-label="Run task" ${s.agents.length ? '' : 'disabled'}>${ICON.send}</button>`}
    </div>
  </form>
  <p class="fine" role="status">${live === true ? 'Live AI drafts. Rewards are simulated in this prototype.' : live === false ? 'Demo mode. Answers are simulated.' : '&nbsp;'}</p>`;
}

export function render() {
  resolveTarget();
  const s = getState();
  const live = isLive();
  const r = selectedRun();
  const running = r && r.status === 'running' ? r : null;

  if (!r) {
    return `
    <section class="home">
      <h1 class="hero-title">What should your agents do?</h1>
      ${composer(s, null, live)}
      ${s.agents.length ? '' : '<p class="small muted center">Create an agent in <a href="#/studio">Agents</a> first.</p>'}
    </section>`;
  }
  return `
  <section class="chat">
    ${chainOf(r.id).map(thread).join('')}
    <div class="dock">${composer(s, running, live, true)}</div>
  </section>`;
}

export function bind(root, rerender) {
  bindExtras(root, rerender, (text) => {
    const ta = root.querySelector('textarea[name=task]');
    if (ta) { ta.value = text; taskDraft = text; ta.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  root.addEventListener('input', (e) => {
    if (e.target.name === 'task') {
      taskDraft = e.target.value;
      e.target.style.height = 'auto';
      e.target.style.height = `${Math.min(e.target.scrollHeight, 240)}px`;
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.name === 'target') {
      target = e.target.value;
      // "Run" in Studio opens #/command?agent=… (or ?team=…): the address must not override a later pick.
      history.replaceState(null, '', withoutTarget(location.hash));
      rerender();
    }
  });
  root.addEventListener('keydown', (e) => {
    if (e.target.name === 'task' && e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.target.form.requestSubmit();
    }
  });
  root.addEventListener('submit', (e) => {
    if (e.target.id !== 'run-form') return;
    e.preventDefault();
    const fd = new FormData(e.target);
    const task = String(fd.get('task')).trim();
    if (!task) return;
    const cidToken = () => (typeof window !== 'undefined' && window.CumulusID?.token?.()) || '';
    const mention = mentionIn(task);
    const open = selectedRun();
    // The lock applies to every kind of run; a private chat's follow-ups stay private, even while it is still working.
    const isPrivate = Boolean(open?.private || attachState.private);
    // "@conjure <question>": Conjure prediction modeling, in Forecasts.
    if (mention === 'conjure') {
      // A forecast is saved (and synced), so nothing from a private chat goes there.
      if (isPrivate) { toast('Private chats cannot be forecast'); return; }
      const question = conjureQuestion(task);
      if (!question) { toast('Write a question after @conjure.'); return; }
      setDraft({ seed: '', question, product: 'SCALVS.ai' });
      taskDraft = '';
      location.hash = '#/forecast';
      return;
    }
    const parent = open && open.status !== 'running' && open.status !== 'awaiting_approval' ? open : null;
    const followUp = { parentId: parent?.id, private: isPrivate || undefined };
    // "@scalvs <task>" or "@scalus <task>": the SCALVS agent on OpenClaw answers.
    if (mention === 'scalvs') {
      const res = startScalvsAgentRun({ task, opts: followUp, token: cidToken() });
      if (res.error) { toast(res.error); return; }
      taskDraft = '';
      location.hash = `#/command?run=${res.run.id}`;
      return;
    }
    // "@search <question>": SCALVS Search reads the live web and answers with numbered sources.
    if (mention === 'search') {
      const res = startSearchRun({ task: searchQuestion(task), opts: followUp });
      if (res.error) { toast(res.error); return; }
      taskDraft = '';
      location.hash = `#/command?run=${res.run.id}`;
      return;
    }
    // "/skill <task>": run the chosen agent or team with that skill's instructions ("/skills" lists them).
    // An unknown "/word" (a path, a subreddit...) is just text: it goes out as a normal task.
    const parsed = parseSkill(task);
    const slash = parsed?.skill || parsed?.list ? parsed : null;
    if (slash?.list) { toast(`Skills: ${skillsHelp().replace(/\n/g, ' · ')}`); return; }
    if (slash && !slash.task) { toast(`Write the task after /${slash.skill.id}.`); return; }
    const s = getState();
    const [kind, id] = String(fd.get('target')).split(':');
    const agentIds = kind === 'team' ? teamAgentIds(id) : [id]; // a deleted member is skipped, as Studio promises
    const title = kind === 'team' ? s.teams.find((t) => t.id === id)?.name : undefined;
    const opts = takeAttachments();
    if (slash) opts.skill = slash.skill.id;
    if (followUp.parentId) opts.parentId = followUp.parentId;
    if (followUp.private) opts.private = true;
    const res = startRun({ task: slash ? slash.task : task, agentIds, title, opts });
    // A refused run (no credits, say) gives the attached images and files back.
    if (res.error) { Object.assign(attachState, { images: opts.images, files: opts.files }); toast(res.error); return; }
    taskDraft = '';
    location.hash = `#/command?run=${res.run.id}`;
  });
  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const { action, id } = el.dataset;
    if (action === 'approve') approve(id);
    else if (action === 'reject') reject(id);
    else if (action === 'stop') { stopRun(id); toast('Run stopped'); }
    else if (action === 'forecast') {
      const run = getState().runs.find((x) => x.id === id);
      if (run?.private) { toast('Private chats cannot be forecast'); return; }
      const out = run?.steps[Number(el.dataset.step)]?.output || '';
      setDraft({ seed: out.slice(0, 60000), question: `How will people react to this, and what happens next? (${run.task.slice(0, 160)})`, product: 'SCALVS.ai' });
      location.hash = '#/forecast';
    }
    else if (action === 'regenerate') {
      const run = getState().runs.find((x) => x.id === id);
      if (!run) return;
      if (run.steps[0]?.agentId === SEARCH_AGENT_ID) {
        const again = startSearchRun({ task: run.task, opts: { parentId: run.parentId, private: run.private } });
        if (again.error) { toast(again.error); return; }
        location.hash = `#/command?run=${again.run.id}`;
        return;
      }
      if (run.steps[0]?.agentId === SCALVS_AGENT_ID) {
        const again = startScalvsAgentRun({ task: run.task, opts: { parentId: run.parentId, private: run.private }, token: window.CumulusID?.token?.() || '' });
        if (again.error) { toast(again.error); return; }
        location.hash = `#/command?run=${again.run.id}`;
        return;
      }
      const res = startRun({ task: run.task, agentIds: run.steps.map((st) => st.agentId), title: run.title, opts: { ...inputsOf(run.id), mode: run.kind || 'auto', skill: run.skill, parentId: run.parentId, private: run.private } });
      if (res.error) { toast(res.error); return; }
      location.hash = `#/command?run=${res.run.id}`;
    }
    else if (action === 'remember') {
      const run = getState().runs.find((x) => x.id === id);
      const out = run?.steps[Number(el.dataset.step)]?.output || '';
      if (!out) return;
      const text = `From "${run.task.slice(0, 80)}": ${out.replace(/\s+/g, ' ').slice(0, 380)}`;
      update((st) => { st.vault.unshift({ id: uid('mem'), text, products: ['SCALVS.ai'] }); });
      toast('Saved to memory (Connect → Nexus Context Vault)');
    }
    else if (action === 'speak') {
      const run = getState().runs.find((x) => x.id === id);
      speak(run?.steps[Number(el.dataset.step)]?.output || '');
    }
    else if (action === 'share') {
      const run = getState().runs.find((x) => x.id === id);
      if (run) shareRun(run);
    }
    else if (action === 'automate') {
      const run = getState().runs.find((x) => x.id === id);
      if (run) createAutomation(run);
    }
    else if (action === 'copy') {
      const run = getState().runs.find((x) => x.id === id);
      const text = run?.steps[Number(el.dataset.step)]?.output || '';
      navigator.clipboard?.writeText(text).then(() => toast('Copied'), () => toast('Copy failed'));
    }
  });
}

