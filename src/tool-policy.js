// Per-tool policy for connector and app tool calls: allow, ask (human approval, the existing
// awaiting_approval flow in src/runner.js), or deny. A small first-match rule list, the first step toward
// the CEL-style policy language in the OpenBot parity list. Pure logic, no DOM and no network.
// What is enforced today: only `deny`, on connector writes (api/connectors.js, both the agent write path and the
// person's own POST /call). `allow` and `ask` change nothing yet; making them skip or force the approval flow in
// src/runner.js is a behaviour change that needs a decision on the default effects.
//
// A rule is { effect, app?, tool?, mode? }:
//   effect: 'allow' | 'ask' | 'deny'
//   app:    exact app id (e.g. 'gmail'), optional
//   tool:   exact tool name, or a prefix ending in '*' (e.g. 'send_*'), optional
//   mode:   'read' | 'write', optional
// Rules are checked in order and the first match wins. With no match, a write (or a call with no mode,
// which is treated as a write) asks, and a read is allowed. An unknown effect denies, so a bad rule fails closed.

export const POLICY_EFFECTS = ['allow', 'ask', 'deny'];
export const POLICY_MODES = ['read', 'write'];

const matchesTool = (pattern, tool) => {
  if (pattern === undefined) return true;
  if (pattern.endsWith('*')) return String(tool ?? '').startsWith(pattern.slice(0, -1));
  return pattern === tool;
};

// Returns 'allow', 'ask' or 'deny' for a call of { app, tool, mode } under the given rules.
export function evaluateToolPolicy(rules, call = {}) {
  const mode = POLICY_MODES.includes(call.mode) ? call.mode : 'write';
  for (const rule of Array.isArray(rules) ? rules : []) {
    if (!rule || typeof rule !== 'object') continue;
    if (rule.app !== undefined && rule.app !== call.app) continue;
    if (!matchesTool(rule.tool, call.tool)) continue;
    if (rule.mode !== undefined && rule.mode !== mode) continue;
    return POLICY_EFFECTS.includes(rule.effect) ? rule.effect : 'deny';
  }
  return mode === 'write' ? 'ask' : 'allow';
}

// Checks a rule list before it is stored. Returns the list of problems (empty when the list is valid).
export function validateToolPolicy(rules) {
  const problems = [];
  if (!Array.isArray(rules)) return ['policy must be an array of rules'];
  rules.forEach((rule, i) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      problems.push(`rule ${i} must be an object`);
      return;
    }
    if (!POLICY_EFFECTS.includes(rule.effect)) problems.push(`rule ${i} has effect "${rule.effect}", expected allow, ask or deny`);
    if (rule.app !== undefined && (typeof rule.app !== 'string' || !rule.app)) problems.push(`rule ${i} app must be a non-empty string`);
    if (rule.tool !== undefined && (typeof rule.tool !== 'string' || !rule.tool)) problems.push(`rule ${i} tool must be a non-empty string`);
    if (rule.mode !== undefined && !POLICY_MODES.includes(rule.mode)) problems.push(`rule ${i} mode must be read or write`);
  });
  return problems;
}
