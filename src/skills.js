// Skills: reusable instructions invoked with "/" at the start of a Command Center task, the way
// OpenBot bots take /skills. "/summarize <text>" runs the chosen agent or team with the Summarize
// skill's instructions added to its system prompt. The browser sends only the skill id; the server
// (api/run.js) looks the instructions up here, so a request can't pass off arbitrary text as a skill.
// "/skills" (or "/help") lists them. Shared by src/ and api/.

export const SKILLS = [
  { id: 'summarize', name: 'Summarize', hint: 'Key points, decisions and open questions',
    instructions: 'Summarize the material for a busy executive: a one-sentence bottom line, then up to 7 key points, then decisions made and open questions. Keep facts exact; do not add anything that is not in the material.' },
  { id: 'brief', name: 'Brief', hint: 'One-page brief with a recommendation',
    instructions: 'Write a one-page brief: Situation, Key facts, Options (with trade-offs), Recommendation, Next steps with owners. Mark every assumption as an assumption.' },
  { id: 'email', name: 'Email', hint: 'Draft an email for approval',
    instructions: 'Draft an email: a clear subject line, a short greeting, the ask in the first two sentences, supporting detail, and a specific call to action. Plain, polite, no filler. It is a draft for the user to approve; never claim it was sent.' },
  { id: 'reply', name: 'Reply', hint: 'Answer a message you paste',
    instructions: 'The task contains a message the user received. Draft a reply that answers every question in it, commits only to what the user can do, and stays under 150 words unless more is needed. It is a draft for approval; never claim it was sent.' },
  { id: 'plan', name: 'Plan', hint: 'Step-by-step plan with owners and dates',
    instructions: 'Turn the goal into a plan: milestones, then numbered steps with an owner placeholder, an effort estimate and a dependency for each, then risks with mitigations. End with the first three actions to take today.' },
  { id: 'research', name: 'Research', hint: 'Sourced research notes',
    instructions: 'Research the question. Separate what is established from what is contested, cite sources for every factual claim when sources are available, and say plainly what you could not verify. End with a short answer.' },
  { id: 'swot', name: 'SWOT', hint: 'Strengths, weaknesses, opportunities, threats',
    instructions: 'Produce a SWOT analysis as four short sections with 3-6 specific bullets each, then three strategic implications that follow from combining them.' },
  { id: 'review', name: 'Review', hint: 'Critical review with fixes',
    instructions: 'Review the material critically: list problems by severity (critical, major, minor), each with the exact place, why it matters and a concrete fix. Note what is good in one line at the end. If it is code, check correctness, security and edge cases first.' },
  { id: 'translate', name: 'Translate', hint: 'Translate, keeping tone and format',
    instructions: 'Translate the text. If the task names a target language use it; otherwise translate into English (or into Russian if the text is already English). Keep meaning, tone, names, numbers and formatting; output only the translation.' },
  { id: 'post', name: 'Post', hint: 'Social post drafts',
    instructions: 'Write three alternative social media posts about the topic: one for LinkedIn (under 150 words), one for X (under 280 characters) and one for Telegram. No invented facts or statistics. They are drafts for approval; never claim they were published.' },
  { id: 'actions', name: 'Action items', hint: 'Owner, task and due date from notes',
    instructions: 'List every action item in the material as a table: owner (the name given, or "unassigned"), task, due date (the date given, or "none stated"), and the short quote it comes from. Do not invent owners or dates. End with items that look agreed but have no owner.' },
  { id: 'compare', name: 'Compare', hint: 'Options side by side, with a verdict',
    instructions: 'Compare the options in a table: criteria as rows, options as columns. Use only facts from the material and mark every estimate as an estimate. Then give a verdict in two sentences that names the single factor that decides it.' },
  { id: 'explain', name: 'Explain', hint: 'Plain-language explanation for a newcomer',
    instructions: 'Explain the topic to someone new to it: a one-sentence summary, then up to three short paragraphs in plain words (one analogy at most), then a glossary of terms a newcomer would not know. Do not simplify the facts themselves.' },
  { id: 'checklist', name: 'Checklist', hint: 'Pre-flight checklist with stop conditions',
    instructions: 'Turn the task into a checklist grouped as Before, During and After. Each item is one action someone can verify with yes or no. Mark the items that block everything after them with "STOP IF:" and the condition.' },
  { id: 'risks', name: 'Risks', hint: 'Risk register: likelihood, impact, owner, mitigation',
    instructions: 'Build a risk register as a table with columns: risk, likelihood (low/medium/high), impact (low/medium/high), early warning sign, mitigation, owner (the name given, or "unassigned"). Rank by likelihood times impact. Do not invent risks the material does not support; mark any you infer as inferred.' },
  { id: 'decide', name: 'Decide', hint: 'Decision record: context, options, decision, reversibility',
    instructions: 'Write a decision record: the decision question, context in three sentences or fewer, the options considered, the chosen option and why, what would change the decision, whether it is reversible and at what cost, and who must approve. If no decision has been made, say so and state what is needed to make it.' },
  { id: 'standup', name: 'Standup', hint: 'Yesterday, today, blockers',
    instructions: 'Write a standup update in three parts: Done (since last update), Next (today), Blockers (with who can unblock each). Keep each bullet to one line with a concrete item; say "none" where a part is empty. Do not invent progress that the material does not show.' },
];

const BY_ID = new Map(SKILLS.map((s) => [s.id, s]));

/** The skill with this id, or null. */
export const skillById = (id) => (typeof id === 'string' && BY_ID.get(id.toLowerCase())) || null;

/**
 * A "/" command at the start of a task.
 *   { list: true }                          for "/skills" or "/help"
 *   { skill, task }                         for "/<skill> rest of the task"
 *   { unknown: name }                       for an unknown "/name"
 *   null                                    when the task does not start with "/name"
 */
export function parseSkill(text) {
  const m = /^\/([a-z][\w-]{0,30})(?=\s|$|:)[\s:]*([\s\S]*)$/i.exec(String(text ?? '').trimStart());
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (name === 'skills' || name === 'help') return { list: true };
  const skill = skillById(name);
  return skill ? { skill, task: m[2].trim() } : { unknown: name };
}

/** The system-prompt block for a skill id (server side), or ''. */
export function skillBlock(id) {
  const skill = skillById(id);
  return skill ? `\n\nSkill requested by the user (/${skill.id}, ${skill.name}): ${skill.instructions}` : '';
}

/** One line per skill, for "/skills". */
export const skillsHelp = () => SKILLS.map((s) => `/${s.id} — ${s.hint}`).join('\n');
