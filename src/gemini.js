// Minimal client for the Gemini generateContent REST endpoint (no SDK needed).
const settings = require('./settings');

const API = 'https://generativelanguage.googleapis.com/v1beta';

const DEFAULT_SYSTEM = [
  'You are Gemini, answering through an Amazon Echo smart speaker with a small screen.',
  'Your reply is read aloud, so write plain conversational sentences:',
  'no markdown, bullet points, headings, tables, emoji, URLs or citations.',
  'Keep answers short: usually one to three sentences, and never more than about 80 words,',
  'unless the user explicitly asks for something longer such as a story or a list.',
  'If a list is needed, say it as a sentence. Spell out symbols and units so they sound natural.',
  'If the question is ambiguous, give the most likely answer briefly rather than asking a question back.',
].join(' ');

/** API key for a tier: GEMINI_API_KEY_FREE / _PAID (GEMINI_API_KEY as a fallback). */
function keyFor(tier) {
  return process.env[`GEMINI_API_KEY_${String(tier).toUpperCase()}`] || process.env.GEMINI_API_KEY || '';
}
const keysConfigured = () => ({ free: Boolean(keyFor('free')), paid: Boolean(process.env.GEMINI_API_KEY_PAID) });

/** Effective Gemini settings; overrides are used by the settings page's test. */
function config(overrides) {
  const s = settings.get(overrides);
  return {
    tier: s.apiKey,
    key: keyFor(s.apiKey),
    model: s.model,
    system: s.systemPrompt || DEFAULT_SYSTEM,
    extra: s.userContext,
    grounding: s.grounding,
    thinkingBudget: s.thinkingBudget,
    maxTokens: s.maxTokens,
    temperature: s.temperature,
  };
}

/** Strips markdown and other things that sound bad when spoken. */
function forSpeech(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_`~#>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Some keys (e.g. the free tier) can't use Google Search grounding: requests
// with it fail with 429 while plain ones work. After such a failure, skip
// grounding for a while instead of failing every question.
const GROUNDING_BACKOFF_MS = 10 * 60 * 1000;
const groundingBlockedUntil = {}; // per key tier

/**
 * Asks Gemini. history = [{role:'user'|'model', text}], oldest first.
 * Resolves to { text, model, grounded, searchRefused }; throws on API errors
 * or when signal aborts.
 */
async function askDetailed(question, history, signal, overrides) {
  const c = config(overrides);
  const ground = c.grounding && Date.now() >= (groundingBlockedUntil[c.tier] || 0);
  const blocked = c.grounding && !ground;
  try {
    const text = await request(c, question, history, signal, ground);
    return { text, model: c.model, grounded: ground, searchRefused: blocked };
  } catch (e) {
    if (!ground || e.status !== 429 || signal?.aborted) throw e;
    groundingBlockedUntil[c.tier] = Date.now() + GROUNDING_BACKOFF_MS;
    console.warn(`Google Search grounding refused (429) on the ${c.tier} key; answering without it for 10 minutes`);
    const text = await request(c, question, history, signal, false);
    return { text, model: c.model, grounded: false, searchRefused: true };
  }
}

/** Asks Gemini and resolves to the reply text. */
async function ask(question, history, signal, overrides) {
  return (await askDetailed(question, history, signal, overrides)).text;
}

// Text models this key can call, for the settings page (cached 10 minutes).
const SKIP = /tts|image|audio|live|embedding|banana|lyria|veo|robotics|computer|transcribe|deep-research|antigravity|aqa/i;
const modelCache = {}; // per key tier
async function listModels(tier = 'free') {
  const cached = modelCache[tier];
  if (cached && Date.now() - cached.at < 10 * 60 * 1000 && cached.list.length) return cached.list;
  const key = keyFor(tier);
  if (!key) throw new Error(`No ${tier} Gemini API key is set (GEMINI_API_KEY_${tier.toUpperCase()})`);
  const list = [];
  let pageToken = '';
  do {
    const url = `${API}/models?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const res = await fetch(url, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(10000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${data?.error?.message || res.statusText}`);
    for (const m of data.models || []) {
      const id = m.name.replace(/^models\//, '');
      if (!(m.supportedGenerationMethods || []).includes('generateContent') || SKIP.test(id)) continue;
      list.push({ id, name: m.displayName || id, description: m.description || '' });
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  list.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  modelCache[tier] = { at: Date.now(), list };
  return list;
}

async function request(c, question, history, signal, ground) {
  if (!c.key) throw new Error('GEMINI_API_KEY is not set');

  const tz = process.env.TZ || 'Australia/Brisbane';
  const d = new Date();
  const local = d.toLocaleString('en-AU', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' });
  const offset = new Intl.DateTimeFormat('en-AU', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(d).find((p) => p.type === 'timeZoneName')?.value || '';
  const now = `${local} local time in ${tz.replace(/_/g, ' ')} (${offset}; UTC is ${d.toISOString().slice(11, 16)}). `
    + 'This is already the user\'s local time: do not convert it';
  const live = ground
    ? 'Use Google Search for anything current, such as weather, news, sport, prices or opening hours.'
    : 'You have no internet access and no live data. If asked about current weather, news, sport scores, '
      + 'prices, traffic or anything else that changes day to day, say briefly that you cannot check live '
      + 'information right now, rather than guessing.';
  const system = `${c.system} The current date and time is ${now}. ${live} ${c.extra}`.trim();

  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [
      ...history.map((h) => ({ role: h.role, parts: [{ text: h.text }] })),
      { role: 'user', parts: [{ text: question }] },
    ],
    generationConfig: { maxOutputTokens: c.maxTokens, temperature: c.temperature },
  };
  if (c.thinkingBudget !== '') {
    body.generationConfig.thinkingConfig = { thinkingBudget: Number(c.thinkingBudget) };
  }
  if (ground) body.tools = [{ google_search: {} }];

  const res = await fetch(`${API}/models/${encodeURIComponent(c.model)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': c.key },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || res.statusText;
    const err = new Error(`Gemini ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts || [])
    .filter((p) => p.text && !p.thought)
    .map((p) => p.text)
    .join(' ');
  if (!text.trim()) {
    const why = cand?.finishReason || data.promptFeedback?.blockReason || 'empty reply';
    throw new Error(`Gemini returned no text (${why})`);
  }
  return text.trim();
}

// Free / paid labels. The Gemini API doesn't publish which models a key's
// tier includes, so each model gets a tiny 1-token request with this key:
//   ok            -> the key can use it (free, if the key is a free-tier key)
//   paid          -> 429 with a quota limit of 0: not in the free tier
//   quota         -> 429 with a real limit: free, but today's allowance is used
//   busy / slow   -> reachable but overloaded (503) or too slow for Alexa
//   unavailable   -> 404/400, e.g. retired for new users
// The key counts as free-tier if any model comes back "paid".
const PROBE_TTL_MS = 24 * 60 * 60 * 1000;
const probes = {}; // per key tier
const probeFor = (tier) => (probes[tier] ||= { at: 0, running: false, results: {}, keyTier: 'unknown' });

// Does the model accept the Google Search tool? yes / no / paid (key refused it).
async function searchSupport(key, id) {
  try {
    const res = await fetch(`${API}/models/${encodeURIComponent(id)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Say OK.' }] }], tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: 16 } }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return 'yes';
    if (res.status === 429 || res.status === 403) return 'paid';
    if (res.status === 400) return 'no';
    return 'unknown';
  } catch { return 'unknown'; }
}

async function probeOne(key, id) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${API}/models/${encodeURIComponent(id)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Say OK.' }] }], generationConfig: { maxOutputTokens: 16 } }),
      signal: AbortSignal.timeout(8000),
    });
    const ms = Date.now() - t0;
    if (res.ok) return { status: ms > 6000 ? 'slow' : 'ok', ms, search: await searchSupport(key, id) };
    const data = await res.json().catch(() => ({}));
    const msg = data?.error?.message || '';
    if (res.status === 429) {
      const limits = (data?.error?.details || []).flatMap((d) => d.violations || []).map((v) => String(v.quotaValue));
      const zero = limits.includes('0') || /limit:\s*0\b/.test(msg);
      return { status: zero ? 'paid' : 'quota', ms };
    }
    if (res.status === 503) return { status: 'busy', ms };
    if (res.status === 403) return { status: 'paid', ms };
    if (res.status === 404 || /no longer available|not found|not supported/i.test(msg)) return { status: 'unavailable', ms };
    return { status: 'error', ms, detail: `${res.status} ${msg.slice(0, 80)}` };
  } catch (e) {
    return { status: 'slow', ms: Date.now() - t0 };
  }
}

/** Starts a background check of every listed model (unless fresh or running). */
function startProbe(tier = 'free', force = false) {
  const key = keyFor(tier);
  const probe = probeFor(tier);
  if (!key || probe.running || (!force && Date.now() - probe.at < PROBE_TTL_MS)) return;
  probe.running = true;
  (async () => {
    try {
      const ids = (await listModels(tier)).map((m) => m.id);
      const results = {};
      let next = 0;
      const worker = async () => {
        while (next < ids.length) {
          const id = ids[next++];
          results[id] = await probeOne(key, id);
          probe.results = { ...probe.results, [id]: results[id] };
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      const statuses = Object.values(results).map((r) => r.status);
      Object.assign(probe, { at: Date.now(), running: false, results,
        keyTier: statuses.includes('paid') ? 'free' : statuses.includes('ok') ? 'paid' : 'unknown' });
      console.log(`model check (${tier} key): billing ${probe.keyTier === 'paid' ? 'enabled' : probe.keyTier}, ${statuses.filter((x) => x === 'ok').length}/${ids.length} usable`);
    } catch (e) {
      console.warn('model check failed:', e.message);
      probe.running = false;
    }
  })();
}

function probeState(tier = 'free') {
  const probe = probeFor(tier);
  return { checkedAt: probe.at || null, running: probe.running, keyTier: probe.keyTier, results: probe.results };
}

module.exports = { ask, askDetailed, listModels, startProbe, probeState, forSpeech, config, keyFor, keysConfigured, DEFAULT_SYSTEM };
