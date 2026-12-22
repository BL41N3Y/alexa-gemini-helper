const test = require('node:test');
const assert = require('node:assert');

process.env.GEMINI_API_KEY_FREE = 'free-key';
process.env.GEMINI_API_KEY_PAID = 'paid-key';
let lastKey;
const SKILL = 'amzn1.ask.skill.test';
let lastBody;
let lastSystem;
const defaultFetch = async (url, opts) => {
  lastBody = JSON.parse(opts.body); lastKey = opts.headers['x-goog-api-key'];
  return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '**Paris** is the capital.' }] } }] }) };
};
global.fetch = defaultFetch;
const { buildSkill } = require('../src/skill');

const env = (request, { appId = SKILL, screen = true, attrs = {} } = {}) => ({
  version: '1.0',
  session: { new: false, sessionId: 's', application: { applicationId: appId }, attributes: attrs, user: { userId: 'u' } },
  context: { System: { application: { applicationId: appId }, user: { userId: 'u' }, device: { deviceId: 'd',
    supportedInterfaces: screen ? { 'Alexa.Presentation.APL': {} } : {} }, apiEndpoint: 'https://api.amazonalexa.com', apiAccessToken: 't' } },
  request: { requestId: 'r1', timestamp: new Date().toISOString(), locale: 'en-AU', ...request },
});
const intent = (name, query) => ({ type: 'IntentRequest', intent: { name, confirmationStatus: 'NONE', slots: { query: { name: 'query', value: query } } } });

test('prepends carrier, strips markdown, renders APL, keeps session open', async () => {
  const r = await buildSkill(SKILL).invoke(env(intent('AskWhatIntent', 'is the capital of France')));
  assert.equal(lastBody.contents.at(-1).parts[0].text, 'what is the capital of France');
  assert.match(r.response.outputSpeech.ssml, /<speak><audio src="soundbank:[^"]+"\/> Paris is the capital\.<\/speak>/);
  assert.equal(r.response.directives[0].type, 'Alexa.Presentation.APL.RenderDocument');
  assert.equal(r.response.shouldEndSession, false);
  assert.equal(r.sessionAttributes.history.length, 2);
});

test('filler carrier adds nothing; history sent; card without screen', async () => {
  const attrs = { history: [{ role: 'user', text: 'hi' }, { role: 'model', text: 'hello' }] };
  const r = await buildSkill(SKILL).invoke(env(intent('AskPleaseIntent', 'tell me a joke'), { screen: false, attrs }));
  assert.equal(lastBody.contents.length, 3);
  assert.equal(lastBody.contents.at(-1).parts[0].text, 'tell me a joke');
  assert.equal(r.response.card.type, 'Simple');
});

test('rejects other skill ids', async () => {
  await assert.rejects(buildSkill(SKILL).invoke(env(intent('AskWhatIntent', 'x'), { appId: 'amzn1.ask.skill.evil' })));
});

test('escapes ssml', async () => {
  global.fetch = async () => ({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'A & B < C' }] } }] }) });
  const r = await buildSkill(SKILL).invoke(env(intent('AskIsIntent', 'a less than c')));
  assert.match(r.response.outputSpeech.ssml, /A &amp; B &lt; C/);
});

test('falls back to no grounding when search is refused with 429', async () => {
  const calls = [];
  global.fetch = async (url, opts) => {
    const b = JSON.parse(opts.body); calls.push(Boolean(b.tools)); lastSystem = b.systemInstruction.parts[0].text;
    if (b.tools) return { ok: false, status: 429, statusText: 'Too Many Requests', json: async () => ({ error: { message: 'quota' } }) };
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Paris.' }] } }] }) };
  };
  const r = await buildSkill(SKILL).invoke(env(intent('AskWhatIntent', 'is the capital of France')));
  assert.deepEqual(calls, [true, false]);
  assert.match(lastSystem, /no live data/);
  assert.match(r.response.outputSpeech.ssml, /Paris\./);
  await buildSkill(SKILL).invoke(env(intent('AskWhatIntent', 'is the capital of Spain')));
  assert.deepEqual(calls, [true, false, false]);
});

test('uses the free key by default and the paid key when chosen', async () => {
  const gemini = require('../src/gemini');
  global.fetch = async (url, opts) => { lastKey = opts.headers['x-goog-api-key'];
    return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }; };
  await gemini.ask('q', [], null, { grounding: false });
  assert.equal(lastKey, 'free-key');
  await gemini.ask('q', [], null, { grounding: false, apiKey: 'paid' });
  assert.equal(lastKey, 'paid-key');
});

test('Echo Show: answer screen carries icon, model and theme', async () => {
  global.fetch = defaultFetch;
  const r = await buildSkill(SKILL).invoke(env(intent('AskWhatIntent', 'is the capital of France')));
  const d = r.response.directives[0];
  const p = d.datasources.payload;
  assert.equal(d.token, 'gemini-answer');
  assert.equal(p.a, 'Paris is the capital.');
  assert.equal(p.q, 'what is the capital of France');
  assert.match(p.icon, /^https:\/\/.+\/gemini\/icon\.png$/);
  assert.match(p.meta, /gemini/);
  assert.equal(p.examples.length, 0);
  assert.ok(p.theme.accent);
});

test('Echo Show: welcome screen with tappable examples; tap asks the question', async () => {
  global.fetch = defaultFetch;
  const w = await buildSkill(SKILL).invoke(env({ type: 'LaunchRequest' }));
  const p = w.response.directives[0].datasources.payload;
  assert.equal(w.response.directives[0].token, 'gemini-welcome');
  assert.ok(p.examples.length >= 3);
  const t = await buildSkill(SKILL).invoke(env({ type: 'Alexa.Presentation.APL.UserEvent', token: 'gemini-welcome', arguments: ['ask', p.examples[1]] }));
  assert.equal(lastBody.contents.at(-1).parts[0].text, p.examples[1]);
  assert.match(t.response.outputSpeech.ssml, /Paris/);
  assert.equal(t.response.directives[0].token, 'gemini-answer');
});

test('Echo Show: no screen directive on Echo Dot launch', async () => {
  global.fetch = defaultFetch;
  const w = await buildSkill(SKILL).invoke(env({ type: 'LaunchRequest' }, { screen: false }));
  assert.equal((w.response.directives || []).length, 0);
  assert.equal(w.response.card, undefined);
});
