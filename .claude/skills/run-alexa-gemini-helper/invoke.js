// Runs inside alexa-dev: builds an Alexa request envelope and calls the real skill
// handler (real Gemini / llama / SearXNG calls), skipping Amazon's signature check.
const { buildSkill } = require('/app/src/skill');
const argv = process.argv.slice(2);
const flag = (f) => { const i = argv.indexOf(f); if (i < 0) return false; argv.splice(i, 1); return true; };
const opt = (f, d) => { const i = argv.indexOf(f); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const json = flag('--json'), launch = flag('--launch'), screen = !flag('--no-screen');
const intent = opt('--intent', 'AskWhatIntent'); const words = argv.join(' ');
const SKILL = process.env.ALEXA_SKILL_ID || 'amzn1.ask.skill.dev';
const request = launch ? { type: 'LaunchRequest' }
  : { type: 'IntentRequest', intent: { name: intent, confirmationStatus: 'NONE', slots: { query: { name: 'query', value: words } } } };
const env = {
  version: '1.0',
  session: { new: launch, sessionId: 'dev', application: { applicationId: SKILL }, attributes: {}, user: { userId: 'dev' } },
  context: { System: { application: { applicationId: SKILL }, user: { userId: 'dev' }, apiEndpoint: 'https://api.amazonalexa.com', apiAccessToken: 'x',
    device: { deviceId: 'dev', supportedInterfaces: screen ? { 'Alexa.Presentation.APL': { runtime: { maxVersion: '2023.3' } } } : {} } },
    Viewport: screen ? { shape: 'RECTANGLE', pixelWidth: 960, pixelHeight: 480, dpi: 160 } : undefined },
  request: { requestId: 'dev-1', timestamp: new Date().toISOString(), locale: 'en-AU', ...request },
};
const t0 = Date.now();
buildSkill(SKILL).invoke(env).then((r) => {
  if (json) return console.log(JSON.stringify(r, null, 2));
  const say = (r.response.outputSpeech?.ssml || '').replace(/<[^>]+>/g, '').trim();
  const d = r.response.directives?.[0];
  console.log(`speech (${Date.now() - t0} ms): ${say}`);
  console.log(`screen: ${d ? `${d.type} token=${d.token}` : r.response.card ? 'card' : 'none'} | end session: ${r.response.shouldEndSession}`);
}).catch((e) => { console.error('invoke failed:', e.message); process.exit(1); });
