const express = require('express');
const { ExpressAdapter } = require('ask-sdk-express-adapter');
const { buildSkill } = require('./skill');

const PORT = Number(process.env.PORT || 3000);
const SKILL_ID = (process.env.ALEXA_SKILL_ID || '').trim();
const hasKey = Boolean(process.env.GEMINI_API_KEY);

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

if (SKILL_ID) {
  // Signature and timestamp verification on (Amazon requires both); the skill
  // itself rejects requests whose applicationId is not SKILL_ID, so nobody else
  // can point their skill at this endpoint and spend the Gemini key.
  const adapter = new ExpressAdapter(buildSkill(SKILL_ID), true, true);
  app.post('/alexa', adapter.getRequestHandlers());
} else {
  app.post('/alexa', (_req, res) => res.status(503).json({ error: 'ALEXA_SKILL_ID is not configured' }));
}

app.listen(PORT, () => {
  console.log(`gemini-helper listening on :${PORT} (skill id: ${SKILL_ID ? 'set' : 'MISSING'}, gemini key: ${hasKey ? 'set' : 'MISSING'})`);
});
