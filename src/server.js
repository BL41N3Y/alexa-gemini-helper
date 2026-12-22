const express = require('express');
const { ExpressAdapter } = require('ask-sdk-express-adapter');
const path = require('path');
const { buildSkill } = require('./skill');
const settings = require('./settings');
const gemini = require('./brain');

const PORT = Number(process.env.PORT || 3000);
const SKILL_ID = (process.env.ALEXA_SKILL_ID || '').trim();
const hasKey = gemini.PROVIDER === 'llama' ? true : Boolean(gemini.keyFor('free') || process.env.GEMINI_API_KEY_PAID);

const app = express();
app.disable('x-powered-by');

// Log every hit on /alexa with its status, including requests the SDK rejects
// (bad signature, stale timestamp, wrong skill id), so failures are visible.
app.use('/alexa', (req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => console.log(`${req.method} /alexa -> ${res.statusCode} in ${Date.now() - t0} ms`));
  next();
});

app.get('/', (_req, res) => res.type('text').send('Gemini Helper: an Alexa skill endpoint.\n'));
app.get('/health', (_req, res) => res.json({ ok: true, configured: hasKey && Boolean(SKILL_ID) }));

// Settings page. Reached only through the reverse proxy's basic-auth gate on
// /settings; POSTs must also be same-origin JSON (blocks cross-site requests
// that would ride on the browser's saved basic-auth login).
const sameOrigin = (req, res, next) => {
  const origin = req.get('origin');
  const host = req.get('x-forwarded-host') || req.get('host');
  if (!req.is('application/json') || (origin && new URL(origin).host !== host)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  return next();
};
const api = express.Router();
api.use(express.json({ limit: '32kb' }));
api.get('/state', (_req, res) => res.json({
  settings: settings.get(),
  defaults: settings.defaults(),
  defaultSystemPrompt: gemini.DEFAULT_SYSTEM,
  info: {
    provider: gemini.PROVIDER,
    name: gemini.META.name,
    invocationName: gemini.META.invocation,
    geminiKey: hasKey,
    keys: gemini.keysConfigured(),
    skillId: Boolean(SKILL_ID),
  },
}));
api.get('/models', async (req, res) => {
  const tier = req.query.key === 'paid' ? 'paid' : 'free';
  try {
    const models = await gemini.listModels(tier);
    gemini.startProbe(tier, req.query.recheck === '1');
    res.json({ tier, models, check: gemini.probeState(tier) });
  } catch (e) { res.status(502).json({ error: e.message }); }
});
api.post('/test', sameOrigin, async (req, res) => {
  const question = String(req.body?.question || '').trim().slice(0, 500);
  if (!question) return res.status(400).json({ error: 'Type a question to test.' });
  const s = settings.get(req.body?.settings);
  const t0 = Date.now();
  try {
    const r = await gemini.askDetailed(question, [], AbortSignal.timeout(s.timeoutMs), req.body?.settings);
    return res.json({ ok: true, ms: Date.now() - t0, text: gemini.forSpeech(r.text), model: r.model,
      grounded: r.grounded, searchRefused: r.searchRefused, withinLimit: Date.now() - t0 <= s.timeoutMs });
  } catch (e) {
    const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
    return res.json({ ok: false, ms: Date.now() - t0, error: timedOut
      ? `No answer within ${s.timeoutMs} ms, so Alexa would say it took too long.` : e.message });
  }
});
api.post('/save', sameOrigin, (req, res) => {
  const saved = settings.save(req.body?.settings || {});
  if (gemini.PROVIDER === 'llama') { gemini.keepWarm(saved.keepWarm); if (saved.keepWarm) gemini.preload(saved.model).catch(() => {}); }
  console.log(`settings saved: key=${saved.apiKey} model=${saved.model} grounding=${saved.grounding}`);
  res.json({ settings: saved });
});
api.post('/reset', sameOrigin, (_req, res) => res.json({ settings: settings.reset() }));
app.use('/settings/api', api);
app.get('/settings', (req, res, next) => (req.path === '/settings' && !req.originalUrl.endsWith('/') ? res.redirect(301, '/settings/') : next()));
app.get('/settings/', (_req, res) => {
  res.set('cache-control', 'no-store').sendFile(path.join(__dirname, 'public', 'settings.html'));
});

if (SKILL_ID) {
  // Signature and timestamp verification on (Amazon requires both); the skill
  // itself rejects requests whose applicationId is not SKILL_ID, so nobody else
  // can point their skill at this endpoint and spend the Gemini key.
  const adapter = new ExpressAdapter(buildSkill(SKILL_ID), true, true);
  app.post('/alexa', adapter.getRequestHandlers());
} else {
  app.post('/alexa', (_req, res) => res.status(503).json({ error: 'ALEXA_SKILL_ID is not configured' }));
}

if (gemini.PROVIDER === 'llama') gemini.keepWarm(settings.get().keepWarm);

app.listen(PORT, () => {
  console.log(`${gemini.META.name} (${gemini.PROVIDER}) listening on :${PORT} (skill id: ${SKILL_ID ? 'set' : 'MISSING'}, gemini key: ${hasKey ? 'set' : 'MISSING'})`);
});
