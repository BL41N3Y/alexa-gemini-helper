// Local models through llama.cpp's OpenAI-compatible server (router mode:
// many models, one loaded in memory at a time). Same interface as gemini.js.
const fs = require('fs');
const path = require('path');
const settings = require('./settings');

const BASE = () => (process.env.LLAMA_URL || 'http://llama:8080').replace(/\/+$/, '').replace(/\/v1$/, '');
const KEY = () => process.env.LLAMA_API_KEY || '';
const headers = () => ({ 'content-type': 'application/json', ...(KEY() ? { authorization: `Bearer ${KEY()}` } : {}) });

const SEARX = () => (process.env.SEARX_URL || 'http://searxng:8080').replace(/\/+$/, '');
// "auto" searches only when the question sounds like it needs current information.
const LIVE_RE = /\b(today|tonight|tomorrow|yesterday|this (morning|afternoon|evening|week|weekend|month|year)|right now|currently|current|latest|recent(ly)?|news|headlines?|weather|forecast|temperature|rain|score|scores|won|win|winning|winner|results?|fixture|ladder|price|prices|cost|stock|shares?|exchange rate|open now|opening hours|election|release date|released|new(est)?|20[2-9]\d)\b/i;
const needsSearch = (mode, q) => mode === 'always' || (mode === 'auto' && LIVE_RE.test(q));

/** Top results from the private SearXNG instance as short "title: snippet" lines. */
async function webSearch(q, signal) {
  const t0 = Date.now();
  const res = await fetch(`${SEARX()}/search?format=json&language=en-AU&safesearch=0&q=${encodeURIComponent(q)}`,
    { headers: { accept: 'application/json', 'accept-language': 'en-AU' }, signal });
  if (!res.ok) throw new Error(`search ${res.status}`);
  const data = await res.json();
  const seen = new Set(); const lines = [];
  for (const r of data.results || []) {
    const text = `${r.title || ''}: ${(r.content || '').replace(/\s+/g, ' ')}`.slice(0, 300);
    if (!r.content || seen.has(r.url)) continue;
    seen.add(r.url); lines.push(`- ${text}`);
    if (lines.length >= 5) break;
  }
  for (const a of (data.answers || []).slice(0, 1)) lines.unshift(`- ${typeof a === 'string' ? a : a.answer || ''}`);
  return { lines, ms: Date.now() - t0 };
}

const searchBlock = (lines) => `Web search results fetched just now for the user's question:\n${lines.join('\n')}\n`
  + 'Use these results for anything current (weather, news, scores, prices) and answer directly from them. '
  + "If they don't contain the answer, say briefly that you couldn't find it.";
const NO_LIVE = "You have no internet access and no live data: if asked about current weather, news, sport scores or prices, say briefly that you can't check live information.";

const DEFAULT_SYSTEM = [
  'You are Local Assistant, a helpful voice assistant running on a private home server,',
  'answering through an Amazon Echo smart speaker.',
  'Your reply is read aloud, so write plain conversational sentences:',
  'no markdown, bullet points, headings, tables, emoji or URLs.',
  'Keep answers short: usually one to three sentences, and never more than about 60 words,',
  'unless the user explicitly asks for something longer.',
  'Spell out symbols and units so they sound natural.',
  'If the question is ambiguous, give the most likely answer briefly rather than asking a question back.',
].join(' ');

function config(overrides) {
  const s = settings.get(overrides);
  return { model: s.model, system: s.systemPrompt || DEFAULT_SYSTEM, extra: s.userContext,
    maxTokens: s.maxTokens, temperature: s.temperature, search: s.search };
}

function nowSentence() {
  const tz = process.env.TZ || 'Australia/Brisbane';
  const d = new Date();
  const local = d.toLocaleString('en-AU', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' });
  return `The current date and time is ${local}, local time in ${tz.replace(/_/g, ' ')}; this is already local time, do not convert it.`;
}

async function chat(model, messages, { maxTokens, temperature, signal }) {
  const res = await fetch(`${BASE()}/v1/chat/completions`, {
    method: 'POST', headers: headers(), signal,
    // enable_thinking=false stops Qwen3-style models spending the whole budget
    // on hidden reasoning (ignored by templates that don't use it).
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature, stream: false,
      chat_template_kwargs: { enable_thinking: false } }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`llama ${res.status}: ${data?.error?.message || res.statusText}`);
    err.status = res.status;
    throw err;
  }
  // Drop reasoning models' <think> blocks and any tool-call markup (LFM2.5
  // sometimes tries to call its own search tool); neither is meant to be spoken.
  const text = (data.choices?.[0]?.message?.content || '')
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    .replace(/<\|tool_call_start\|>[\s\S]*?(<\|tool_call_end\|>|$)/g, '')
    .replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '')
    .trim();
  if (!text) throw new Error(`llama returned no spoken text (${data.choices?.[0]?.message?.tool_calls ? 'tool call' : data.choices?.[0]?.finish_reason || 'empty'})`);
  return { text, timings: data.timings || {}, usage: data.usage || {} };
}

async function askDetailed(question, history, signal, overrides) {
  const c = config(overrides);
  let live = NO_LIVE; let grounded = false; let searchRefused = false;
  if (needsSearch(c.search, question)) {
    try {
      const r = await webSearch(question, AbortSignal.any([signal, AbortSignal.timeout(2500)].filter(Boolean)));
      if (r.lines.length) { live = searchBlock(r.lines); grounded = true; console.log(`search: ${r.lines.length} results in ${r.ms} ms`); }
    } catch (e) { searchRefused = true; console.warn('search failed, answering without it:', e.message); }
  }
  const system = `${c.system} ${nowSentence()} ${live} ${c.extra}`.trim();
  const messages = [
    { role: 'system', content: system },
    ...history.map((h) => ({ role: h.role === 'model' ? 'assistant' : 'user', content: h.text })),
    { role: 'user', content: question },
  ];
  const r = await chat(c.model, messages, { maxTokens: c.maxTokens, temperature: c.temperature, signal });
  return { text: r.text, model: c.model, grounded, searchRefused };
}

async function ask(question, history, signal, overrides) {
  return (await askDetailed(question, history, signal, overrides)).text;
}

async function listModels() {
  const res = await fetch(`${BASE()}/v1/models`, { headers: headers(), signal: AbortSignal.timeout(10000) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`llama ${res.status}: ${data?.error?.message || res.statusText}`);
  return (data.data || []).map((m) => ({ id: m.id, name: m.id, description: '', loaded: m.status?.value === 'loaded' }))
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
}

/** Asks the server to load a model (unloading whatever is in memory). */
async function preload(model) {
  const res = await fetch(`${BASE()}/models/load`, { method: 'POST', headers: headers(),
    body: JSON.stringify({ model }), signal: AbortSignal.timeout(10000) });
  return res.ok;
}

// Model check: loads each model in turn (only one fits in memory), timing the
// cold load and then a typical spoken answer. Run only on request, because it
// unloads whatever model Open WebUI or anything else is using.
const CHECK_FILE = path.join(process.env.DATA_DIR || '/data', 'model-check.json');
const probe = { at: 0, running: false, results: {}, keyTier: 'local', current: null };
try { Object.assign(probe, JSON.parse(fs.readFileSync(CHECK_FILE, 'utf8')), { running: false, current: null }); } catch { /* none saved yet */ }
const TEST_Q = 'In one or two sentences, why is the sky blue?';
const SEARCH_Q = "What's the weather in Brisbane today?";
let searchCtx = null;

async function probeOne(id, alexaLimitMs) {
  const opts = { maxTokens: 80, temperature: 0.2 };
  const t0 = Date.now();
  try {
    await chat(id, [{ role: 'user', content: 'Say OK.' }], { ...opts, maxTokens: 8, signal: AbortSignal.timeout(180000) });
    const coldMs = Date.now() - t0;
    const t1 = Date.now();
    const r = await chat(id, [{ role: 'system', content: DEFAULT_SYSTEM }, { role: 'user', content: TEST_Q }],
      { ...opts, signal: AbortSignal.timeout(60000) });
    const ms = Date.now() - t1;
    const tps = r.timings.predicted_per_second || 0;
    const status = ms <= alexaLimitMs * 0.6 ? 'ok' : ms <= alexaLimitMs ? 'slow' : 'tooslow';
    const out = { status, ms, coldMs, tps: Math.round(tps * 10) / 10, sample: r.text.slice(0, 160) };
    if (searchCtx) {
      // Same model answering with real search results in the prompt, plus the search time itself.
      const t2 = Date.now();
      const rs = await chat(id, [{ role: 'system', content: `${DEFAULT_SYSTEM} ${nowSentence()} ${searchBlock(searchCtx.lines)}` },
        { role: 'user', content: SEARCH_Q }], { ...opts, signal: AbortSignal.timeout(60000) });
      out.searchMs = Date.now() - t2 + searchCtx.ms;
      out.search = out.searchMs <= alexaLimitMs ? 'yes' : 'tooslow';
      out.searchSample = rs.text.slice(0, 160);
    }
    return out;
  } catch (e) {
    return { status: 'error', ms: Date.now() - t0, detail: e.message.slice(0, 120) };
  }
}

function startProbe(_tier, force) {
  if (probe.running || !force) return;
  probe.running = true;
  probe.results = {};
  (async () => {
    try {
      const ids = (await listModels()).map((m) => m.id);
      try { searchCtx = await webSearch(SEARCH_Q, AbortSignal.timeout(8000)); if (!searchCtx.lines.length) searchCtx = null; }
      catch (e) { searchCtx = null; console.warn('model check: search unavailable:', e.message); }
      const limit = settings.get().timeoutMs;
      for (const id of ids) {
        probe.current = id;
        probe.results = { ...probe.results, [id]: await probeOne(id, limit) };
        console.log(`model check: ${id} ${probe.results[id].status} warm ${probe.results[id].ms} ms, cold ${probe.results[id].coldMs} ms`);
      }
      probe.at = Date.now();
      try { fs.writeFileSync(CHECK_FILE, JSON.stringify({ at: probe.at, results: probe.results })); } catch (e) { console.warn('could not save model check:', e.message); }
    } catch (e) {
      console.warn('model check failed:', e.message);
    } finally {
      probe.running = false;
      probe.current = null;
      preload(settings.get().model).catch(() => {});
    }
  })();
}

function probeState() {
  return { checkedAt: probe.at || null, running: probe.running, keyTier: 'local', current: probe.current, results: probe.results };
}

/** Optional: keep the chosen model loaded so Alexa's first question isn't a cold start. */
let warmTimer = null;
function keepWarm(enabled) {
  clearInterval(warmTimer);
  warmTimer = null;
  if (!enabled) return;
  const tick = async () => {
    if (probe.running) return;
    try {
      const model = settings.get().model;
      const m = (await listModels()).find((x) => x.id === model);
      if (m && !m.loaded) { console.log(`keep warm: loading ${model}`); await preload(model); }
    } catch (e) { console.warn('keep warm:', e.message); }
  };
  tick();
  warmTimer = setInterval(tick, 60 * 1000);
}

const keyFor = () => KEY();
const keysConfigured = () => ({ local: Boolean(KEY()) });

module.exports = { ask, askDetailed, listModels, startProbe, probeState, preload, keepWarm,
  forSpeech: require('./gemini').forSpeech, config, keyFor, keysConfigured, DEFAULT_SYSTEM };
