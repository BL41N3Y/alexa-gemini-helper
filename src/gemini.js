// Minimal client for the Gemini generateContent REST endpoint (no SDK needed).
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

function config() {
  const env = process.env;
  return {
    key: env.GEMINI_API_KEY || '',
    model: env.GEMINI_MODEL || 'gemini-flash-latest',
    system: env.SYSTEM_PROMPT || DEFAULT_SYSTEM,
    extra: env.USER_CONTEXT || '',
    grounding: (env.GEMINI_GROUNDING || 'true').toLowerCase() !== 'false',
    thinkingBudget: env.GEMINI_THINKING_BUDGET ?? '0',
    maxTokens: Number(env.GEMINI_MAX_TOKENS || 400),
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
let groundingBlockedUntil = 0;

/**
 * Asks Gemini. history = [{role:'user'|'model', text}], oldest first.
 * Resolves to the reply text; throws on API errors or when signal aborts.
 */
async function ask(question, history, signal) {
  const c = config();
  const ground = c.grounding && Date.now() >= groundingBlockedUntil;
  try {
    return await request(c, question, history, signal, ground);
  } catch (e) {
    if (!ground || e.status !== 429 || signal?.aborted) throw e;
    groundingBlockedUntil = Date.now() + GROUNDING_BACKOFF_MS;
    console.warn('Google Search grounding refused (429); answering without it for 10 minutes');
    return request(c, question, history, signal, false);
  }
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
    generationConfig: { maxOutputTokens: c.maxTokens, temperature: 0.7 },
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

module.exports = { ask, forSpeech, config };
