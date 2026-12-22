// Runtime settings: environment variables give the defaults, and the settings
// page saves overrides to DATA_DIR/settings.json, which take effect at once.
const fs = require('fs');
const path = require('path');

const FILE = path.join(process.env.DATA_DIR || '/data', 'settings.json');

const bool = (v, d) => (v === undefined || v === '' ? d : String(v).toLowerCase() !== 'false');

// key: [env var, type, default, min, max]
const FIELDS = {
  apiKey: ['GEMINI_KEY_TIER', 'choice', 'free', ['free', 'paid']],
  model: ['MODEL|GEMINI_MODEL', 'string', (process.env.PROVIDER || '').toLowerCase() === 'llama' ? 'qwen2.5-1.5b' : 'gemini-flash-latest'],
  grounding: ['GEMINI_GROUNDING', 'bool', true],
  search: ['LOCAL_SEARCH', 'choice', 'auto', ['off', 'auto', 'always']],
  thinkingBudget: ['GEMINI_THINKING_BUDGET', 'optint', '0', -1, 24576],
  maxTokens: ['GEMINI_MAX_TOKENS', 'int', 400, 50, 2048],
  temperature: ['GEMINI_TEMPERATURE', 'float', 0.7, 0, 2],
  timeoutMs: ['GEMINI_TIMEOUT_MS', 'int', 6500, 2000, 7500],
  maxHistoryTurns: ['MAX_HISTORY_TURNS', 'int', 4, 0, 10],
  keepOpen: ['KEEP_SESSION_OPEN', 'bool', true],
  chime: ['CHIME', 'bool', true],
  systemPrompt: ['SYSTEM_PROMPT', 'text', ''],
  userContext: ['USER_CONTEXT', 'text', ''],
  keepWarm: ['KEEP_WARM', 'bool', false],
};

function coerce(key, v) {
  const [, type, def, min, max] = FIELDS[key];
  switch (type) {
    case 'choice': return min.includes(String(v)) ? String(v) : def;
    case 'bool': return bool(v, def);
    case 'int': case 'float': {
      const n = type === 'int' ? parseInt(v, 10) : parseFloat(v);
      if (!Number.isFinite(n)) return def;
      return Math.min(max, Math.max(min, n));
    }
    case 'optint': {
      if (v === undefined || v === null) return def;
      if (String(v).trim() === '') return '';
      const n = parseInt(v, 10);
      return Number.isFinite(n) ? String(Math.min(max, Math.max(min, n))) : def;
    }
    case 'string': return (v === undefined || String(v).trim() === '') ? def : String(v).trim().slice(0, 100);
    default: return v === undefined || v === null ? def : String(v).slice(0, 4000);
  }
}

function defaults() {
  const out = {};
  for (const [k, [env]] of Object.entries(FIELDS)) {
    const name = env.split('|').find((e) => process.env[e] !== undefined);
    out[k] = coerce(k, name ? process.env[name] : undefined);
  }
  return out;
}

let saved = null;
function readSaved() {
  if (saved) return saved;
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { saved = {}; }
  return saved;
}

/** Effective settings: env defaults, then saved overrides, then per-call overrides. */
function get(overrides) {
  const out = defaults();
  for (const src of [readSaved(), overrides || {}]) {
    for (const k of Object.keys(FIELDS)) if (k in src) out[k] = coerce(k, src[k]);
  }
  return out;
}

/** Validates and saves; returns the effective settings. */
function save(input) {
  const clean = {};
  for (const k of Object.keys(FIELDS)) if (input && k in input) clean[k] = coerce(k, input[k]);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(clean, null, 2));
  fs.renameSync(tmp, FILE);
  saved = clean;
  return get();
}

/** Drops all saved overrides, back to the environment defaults. */
function reset() {
  try { fs.unlinkSync(FILE); } catch { /* none saved */ }
  saved = {};
  return get();
}

module.exports = { get, save, reset, defaults, FIELDS, FILE };
