// Echo Show home-screen widget (Alexa Widgets). The widget package itself
// (document, datasource, manifest) lives in skill-package*/dataStorePackages/
// and is written by scripts/build-widgets.js from WIDGET_DOC below. At run time
// the skill keeps the widget current by pushing the last question and answer
// to the device data store (Data Store REST API, client-credentials token from
// the skill's own ALEXA_CLIENT_ID / ALEXA_CLIENT_SECRET).
const fs = require('fs');
const path = require('path');
const Alexa = require('ask-sdk-core');
const brain = require('./brain');

const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://alexa.craigblain.dev').replace(/\/+$/, '');
const DATA_DIR = process.env.DATA_DIR || '/data';
const STORE = path.join(DATA_DIR, 'widget.json');
const CLIENT_ID = process.env.ALEXA_CLIENT_ID || '';
const CLIENT_SECRET = process.env.ALEXA_CLIENT_SECRET || '';
const KEY = 'last';
const packageId = (slug) => `${slug}-widget`;

const THEMES = {
  gemini: { from: '#0E1A3A', to: '#2A1850', accent: '#8AB4F8', chip: '#22305C' },
  local: { from: '#082624', to: '#12403C', accent: '#5EEAD4', chip: '#14504A' },
};
const TRY = { gemini: "What's in the news today?", local: 'Give me a fun fact about space' };

/** The widget APL document. Fixed data comes from the package datasource
 * (payload); the last question/answer comes from the device data store. */
function widgetDoc(slug) {
  return {
    type: 'APL',
    version: '2023.1',
    theme: 'dark',
    import: [],
    extensions: [{ name: 'DataStore', uri: 'alexaext:datastore:10' }],
    settings: {
      DataStore: { dataBindings: [{ namespace: slug, key: KEY, dataBindingName: 'last', dataType: 'OBJECT' }] },
    },
    mainTemplate: {
      parameters: ['payload'],
      bind: [{ name: 'hasLast', value: '${last != null && last.q != null && last.q != ""}' }],
      item: {
        type: 'TouchWrapper',
        width: '100vw',
        height: '100vh',
        onPress: [{ type: 'SendEvent', arguments: ['open'], flags: { interactionMode: 'STANDARD' } }],
        item: {
          type: 'Frame',
          width: '100%',
          height: '100%',
          background: { type: 'linear', angle: 135, colorRange: ['${payload.theme.from}', '${payload.theme.to}'], inputRange: [0, 1] },
          item: {
            type: 'Container',
            width: '100%',
            height: '100%',
            paddingLeft: '16dp', paddingRight: '16dp', paddingTop: '14dp', paddingBottom: '14dp',
            items: [
              {
                type: 'Container',
                direction: 'row',
                alignItems: 'center',
                items: [
                  { type: 'Image', source: '${payload.icon}', width: '32dp', height: '32dp', borderRadius: '16dp', scale: 'best-fill' },
                  { type: 'Text', text: '${payload.name}', fontSize: '18dp', fontWeight: '500', color: '#FFFFFF', paddingLeft: '10dp', maxLines: 1, grow: 1, shrink: 1 },
                ],
              },
              {
                type: 'Container',
                grow: 1,
                shrink: 1,
                paddingTop: '10dp',
                items: [
                  { type: 'Text', when: '${hasLast}', text: '“${last.q}”', fontSize: '15dp', color: '${payload.theme.accent}', maxLines: 2 },
                  { type: 'Text', when: '${hasLast}', text: '${last.a}', fontSize: '17dp', lineHeight: 1.25, color: '#FFFFFF', paddingTop: '6dp', maxLines: 4, grow: 1, shrink: 1 },
                  { type: 'Text', when: '${!hasLast}', text: 'Ask me anything.', fontSize: '20dp', color: '#FFFFFF' },
                  { type: 'Text', when: '${!hasLast}', text: 'Say "Alexa, ask ${payload.invocation} …" or tap here.', fontSize: '15dp', color: '#FFFFFFB0', paddingTop: '6dp', maxLines: 3 },
                ],
              },
              {
                type: 'TouchWrapper',
                onPress: [{ type: 'SendEvent', arguments: ['ask', '${payload.example}'], flags: { interactionMode: 'STANDARD' } }],
                item: {
                  type: 'Frame',
                  backgroundColor: '${payload.theme.chip}',
                  borderRadius: '18dp',
                  paddingLeft: '14dp', paddingRight: '14dp', paddingTop: '8dp', paddingBottom: '8dp',
                  item: { type: 'Text', text: 'Try: “${payload.example}”', fontSize: '14dp', color: '#FFFFFF', maxLines: 1 },
                },
              },
              { type: 'Text', when: '${hasLast && last.when != null}', text: '${last.when}', fontSize: '12dp', color: '#FFFFFF80', paddingTop: '6dp', maxLines: 1 },
            ],
          },
        },
      },
    },
  };
}

function widgetDatasource(slug, name, invocation) {
  return {
    payload: {
      name,
      invocation,
      icon: `${PUBLIC_URL}/${slug}/icon.png`,
      theme: THEMES[slug] || THEMES.local,
      example: TRY[slug] || TRY.local,
    },
  };
}

function widgetManifest(slug, name, summary, locales) {
  const meta = {
    targetViewport: 'WIDGET_M',
    metadata: {
      name,
      description: summary,
      keywords: [name.toLowerCase(), 'assistant', 'questions'],
      iconUri: `${PUBLIC_URL}/${slug}/icon.png`,
      previews: [`${PUBLIC_URL}/${slug}/widget-preview.png`],
    },
  };
  return {
    manifest: {
      id: packageId(slug),
      version: '1.0.0',
      installStateChanges: 'INFORM',
      updateStateChanges: 'INFORM',
      presentationDefinitions: [{ url: 'presentations/default.tpl' }],
      appliesTo: "${viewport.mode == 'HUB'}",
    },
    packageVersion: '1.0',
    packageType: 'APL_PACKAGE',
    publishingInformation: { schemaVersion: '1.0', locales: Object.fromEntries(locales.map((l) => [l, [meta]])) },
  };
}

// ---- last answer per Alexa user, so a newly installed widget starts filled in

let store = null;
function load() {
  if (store) return store;
  try { store = JSON.parse(fs.readFileSync(STORE, 'utf8')); } catch { store = {}; }
  return store;
}
function save() {
  try {
    fs.writeFileSync(STORE + '.tmp', JSON.stringify(store), { mode: 0o600 });
    fs.renameSync(STORE + '.tmp', STORE);
  } catch (e) { console.warn('widget store not saved:', e.message); }
}

// ---- Data Store REST API

let tok = { value: '', exp: 0 };
async function token() {
  if (tok.value && Date.now() < tok.exp - 60000) return tok.value;
  const r = await fetch('https://api.amazon.com/auth/o2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: CLIENT_ID, client_secret: CLIENT_SECRET, scope: 'alexa::datastore' }),
    signal: AbortSignal.timeout(5000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`token ${r.status} ${j.error || ''}`);
  tok = { value: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return tok.value;
}

async function push(apiEndpoint, userId, content) {
  if (!CLIENT_ID || !CLIENT_SECRET) return;
  const url = `${(apiEndpoint || 'https://api.amazonalexa.com').replace(/\/+$/, '')}/v1/datastore/commands`;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token()}` },
    body: JSON.stringify({
      commands: [{ type: 'PUT_OBJECT', namespace: brain.META.slug, key: KEY, content }],
      target: { type: 'USER', id: userId },
    }),
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`datastore ${r.status} ${(await r.text()).slice(0, 200)}`);
}

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s);

/** Remember this answer and update the user's widgets. Never throws or waits. */
function remember(h, q, a) {
  const sys = h.requestEnvelope.context?.System || {};
  const userId = sys.user?.userId;
  if (!userId || !q) return;
  const when = new Date().toLocaleString('en-AU', { timeZone: process.env.TZ || 'Australia/Brisbane', weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const content = { q: clip(q, 120), a: clip(a, 280), when };
  load()[userId] = { ...content, api: sys.apiEndpoint, at: Date.now() };
  save();
  push(sys.apiEndpoint, userId, content).catch((e) => console.warn('widget update failed:', e.message));
}

// ---- request handlers

const type = (h) => Alexa.getRequestType(h.requestEnvelope);

const PackageHandler = {
  canHandle: (h) => type(h).startsWith('Alexa.DataStore.'),
  async handle(h) {
    const r = h.requestEnvelope.request;
    const t = type(h);
    console.log(`widget ${t.split('.').pop()}${r.error ? ` ${JSON.stringify(r.error).slice(0, 300)}` : ''}`);
    if (/UsagesInstalled|UpdateRequest/.test(t)) {
      const sys = h.requestEnvelope.context?.System || {};
      const last = load()[sys.user?.userId];
      if (last) {
        await push(sys.apiEndpoint, sys.user.userId, { q: last.q, a: last.a, when: last.when })
          .catch((e) => console.warn('widget fill failed:', e.message));
      }
    }
    return h.responseBuilder.getResponse();
  },
};

module.exports = { widgetDoc, widgetDatasource, widgetManifest, packageId, remember, PackageHandler, configured: () => Boolean(CLIENT_ID && CLIENT_SECRET) };
