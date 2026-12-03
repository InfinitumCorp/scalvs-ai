// Pluggable LLM provider registry: parse + validate entries from AI_PROVIDERS_JSON /
// AI_PROVIDERS_FILE. Keys are NEVER stored in the JSON: an entry names an env var
// (apiKeyEnv) and the key is read from process.env at call time. Never log key values.

export const KINDS = ['openai', 'anthropic', 'gemini'];
export const DEFAULT_PRIORITY = 20; // Google is 10; the legacy built-in chain runs after the registry
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/; // upper-case only, so a pasted key (sk-..., AIza...) can never pass
const SECRET_FIELDS = /^(apikey|api_key|key|token|secret|password|authorization|bearer|accesstoken|access_token)$/i;
const SECRET_HEADERS = /^(authorization|proxy-authorization|x-api-key|api-key|x-goog-api-key)$/i;

const warned = new Set();
function warnOnce(msg) { if (!warned.has(msg)) { warned.add(msg); console.warn(`[ai-providers] ${msg}`); } }
export const resetRegistryWarnings = () => warned.clear();

function modelList(v, label, name) {
  if (v == null || v === 'auto') return 'auto';
  if (Array.isArray(v) && v.every((m) => typeof m === 'string' && m.trim())) return v.map((m) => m.trim());
  throw new Error(`"${label}" must be "auto" or a list of model ids (${name})`);
}

/** Validate one raw entry. Returns a normalised provider or throws an Error naming the problem (never a secret). */
export function validateEntry(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('entry is not an object');
  const name = typeof e.name === 'string' ? e.name.trim() : '';
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(name)) throw new Error('"name" must be 1-32 letters, digits, - or _');
  for (const k of Object.keys(e)) if (SECRET_FIELDS.test(k)) throw new Error(`${name}: field "${k}" would hold a literal key; use apiKeyEnv (the NAME of an env var)`);
  if (!KINDS.includes(e.kind)) throw new Error(`${name}: "kind" must be one of ${KINDS.join(', ')}`);
  if (e.apiKeyEnv != null && !ENV_NAME.test(String(e.apiKeyEnv))) throw new Error(`${name}: "apiKeyEnv" must be an upper-case env var NAME, not a key`);
  const headers = {};
  for (const [h, v] of Object.entries(e.headers || {})) {
    if (SECRET_HEADERS.test(h)) throw new Error(`${name}: header "${h}" is reserved; the key comes from apiKeyEnv`);
    headers[h] = String(v);
  }
  let baseUrl = '';
  if (e.kind !== 'gemini') {
    let u; try { u = new URL(String(e.baseUrl)); } catch { throw new Error(`${name}: "baseUrl" is not a valid URL`); }
    const local = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error(`${name}: "baseUrl" must be https (http only for localhost)`);
    if (u.username || u.password || u.search) throw new Error(`${name}: "baseUrl" must not carry credentials or a query string`);
    baseUrl = u.href.replace(/\/+$/, '');
  }
  const priority = e.priority == null ? DEFAULT_PRIORITY : Number(e.priority);
  if (!Number.isFinite(priority)) throw new Error(`${name}: "priority" must be a number`);
  return {
    name: name.toLowerCase(), kind: e.kind, baseUrl, apiKeyEnv: e.apiKeyEnv ? String(e.apiKeyEnv) : '',
    smart: modelList(e.smart, 'smart', name), fast: modelList(e.fast, 'fast', name), priority, headers, enabled: e.enabled !== false,
  };
}

/** Parse a JSON array of entries; bad entries are skipped with one warning each. */
export function parseProviders(text, source = 'AI_PROVIDERS_JSON') {
  if (!text || !String(text).trim()) return [];
  let raw;
  try { raw = JSON.parse(text); } catch { warnOnce(`${source} is not valid JSON; ignored`); return []; }
  if (!Array.isArray(raw)) { warnOnce(`${source} must be a JSON array; ignored`); return []; }
  const out = []; const seen = new Set();
  raw.forEach((entry, i) => {
    try {
      const p = validateEntry(entry);
      if (seen.has(p.name)) throw new Error(`${p.name}: duplicate name`);
      seen.add(p.name); out.push(p);
    } catch (err) { warnOnce(`${source}[${i}] skipped: ${err.message}`); }
  });
  return out;
}

/** Entries from env AI_PROVIDERS_JSON plus the file named by AI_PROVIDERS_FILE (Node only). */
export async function loadProviders(env = process.env) {
  const list = parseProviders(env.AI_PROVIDERS_JSON, 'AI_PROVIDERS_JSON');
  if (env.AI_PROVIDERS_FILE) {
    try {
      const { readFile } = await import('node:fs/promises');
      const names = new Set(list.map((p) => p.name));
      for (const p of parseProviders(await readFile(env.AI_PROVIDERS_FILE, 'utf8'), 'AI_PROVIDERS_FILE')) if (!names.has(p.name)) list.push(p);
    } catch { warnOnce('AI_PROVIDERS_FILE could not be read; ignored'); }
  }
  return list;
}
