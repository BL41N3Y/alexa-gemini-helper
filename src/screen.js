// Echo Show / Echo Spot screens (APL). One document handles every screen
// kind: answer, welcome (with tappable example questions) and error.
// Layout adapts to round screens and small (Echo Show 5) vs larger hubs.
const brain = require('./brain');

const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://alexa.craigblain.dev').replace(/\/+$/, '');

const THEMES = {
  gemini: { from: '#0E1A3A', to: '#2A1850', accent: '#8AB4F8', chip: '#22305C' },
  local: { from: '#082624', to: '#12403C', accent: '#5EEAD4', chip: '#14504A' },
  default: { from: '#151A22', to: '#262D3A', accent: '#A5B4FC', chip: '#2C3444' },
};

const EXAMPLES = {
  gemini: ["What's happening in the news today?", 'Explain how tides work', 'Suggest a quick dinner with chicken'],
  local: ['Why is the sky blue?', 'Give me a fun fact about space', 'Suggest a quick dinner with chicken'],
};

const DOC = {
  type: 'APL',
  version: '2023.3',
  theme: 'dark',
  settings: { idleTimeout: 60000 },
  resources: [
    { dimensions: { pad: '40dp', iconSize: '56dp', iconRadius: '28dp', titleSize: '24dp', qSize: '22dp', aSize: '30dp', metaSize: '18dp' } },
    { when: '${viewport.shape == "round"}', dimensions: { pad: '56dp', iconSize: '44dp', iconRadius: '22dp', titleSize: '20dp', qSize: '18dp', aSize: '24dp', metaSize: '15dp' } },
    { when: '${viewport.shape != "round" && viewport.height <= 600}', dimensions: { pad: '28dp', iconSize: '44dp', iconRadius: '22dp', titleSize: '20dp', qSize: '19dp', aSize: '26dp', metaSize: '15dp' } },
    { when: '${viewport.width >= 1600}', dimensions: { pad: '64dp', iconSize: '72dp', iconRadius: '36dp', titleSize: '32dp', qSize: '30dp', aSize: '42dp', metaSize: '22dp' } },
  ],
  layouts: {
    Chip: {
      parameters: ['label', 'color'],
      items: {
        type: 'TouchWrapper',
        paddingTop: '10dp',
        onPress: [{ type: 'SendEvent', arguments: ['ask', '${label}'] }],
        item: {
          type: 'Frame',
          backgroundColor: '${color}',
          borderRadius: '28dp',
          paddingLeft: '22dp', paddingRight: '22dp', paddingTop: '12dp', paddingBottom: '12dp',
          item: { type: 'Text', text: '“${label}”', fontSize: '@qSize', color: '#FFFFFF', maxLines: 1 },
        },
      },
    },
  },
  mainTemplate: {
    parameters: ['payload'],
    item: {
      type: 'Frame',
      width: '100vw',
      height: '100vh',
      background: { type: 'linear', angle: 135, colorRange: ['${payload.theme.from}', '${payload.theme.to}'], inputRange: [0, 1] },
      item: {
        type: 'Container',
        width: '100%',
        height: '100%',
        paddingLeft: '@pad', paddingRight: '@pad', paddingTop: '${viewport.shape == "round" ? "48dp" : "24dp"}', paddingBottom: '16dp',
        alignItems: '${viewport.shape == "round" ? "center" : "stretch"}',
        items: [
          {
            type: 'Container',
            direction: 'row',
            alignItems: 'center',
            items: [
              { type: 'Image', source: '${payload.icon}', width: '@iconSize', height: '@iconSize', borderRadius: '@iconRadius', scale: 'best-fill' },
              { type: 'Text', text: '${payload.name}', fontSize: '@titleSize', fontWeight: '500', color: '#FFFFFF', paddingLeft: '14dp', maxLines: 1 },
            ],
          },
          {
            type: 'Text',
            when: '${payload.q}',
            text: '${payload.q}',
            fontSize: '@qSize',
            color: '${payload.theme.accent}',
            paddingTop: '14dp',
            maxLines: 2,
            textAlign: '${viewport.shape == "round" ? "center" : "left"}',
          },
          {
            type: 'ScrollView',
            id: 'answerScroll',
            grow: 1,
            shrink: 1,
            paddingTop: '10dp',
            width: '100%',
            item: {
              type: 'Container',
              items: [
                {
                  type: 'Text',
                  text: '${payload.a}',
                  fontSize: '@aSize',
                  lineHeight: 1.3,
                  color: '${payload.error ? "#FECACA" : "#FFFFFF"}',
                  textAlign: '${viewport.shape == "round" ? "center" : "left"}',
                },
                {
                  type: 'Container',
                  when: '${payload.examples.length > 0}',
                  paddingTop: '8dp',
                  alignItems: '${viewport.shape == "round" ? "center" : "start"}',
                  data: '${payload.examples}',
                  items: [{ type: 'Chip', label: '${data}', color: '${payload.theme.chip}' }],
                },
              ],
            },
          },
          {
            type: 'Text',
            text: '${payload.meta}',
            fontSize: '@metaSize',
            color: '#FFFFFFA0',
            paddingTop: '8dp',
            maxLines: 1,
            textAlign: '${viewport.shape == "round" ? "center" : "left"}',
          },
        ],
      },
    },
  },
  // Long answers scroll by most of a screen at roughly the pace Alexa reads them.
  onMount: [{
    type: 'Sequential',
    repeatCount: '${payload.scrolls}',
    commands: [
      { type: 'Idle', delay: '${payload.scrollEveryMs}' },
      { type: 'Scroll', componentId: 'answerScroll', distance: 0.8 },
    ],
  }],
};

function supportsApl(handlerInput) {
  const ifaces = handlerInput.requestEnvelope.context?.System?.device?.supportedInterfaces || {};
  return Boolean(ifaces['Alexa.Presentation.APL']);
}

/** kind: 'answer' | 'welcome' | 'error'. */
function directive({ kind = 'answer', q = '', a = '', model = '', searched = false } = {}) {
  const slug = brain.META.slug;
  const words = a.split(/\s+/).filter(Boolean).length;
  const meta = kind === 'welcome'
    ? `Say "Alexa, ask ${brain.META.invocation} …" or tap a question`
    : [model, searched ? 'searched the web' : ''].filter(Boolean).join(' · ');
  return {
    type: 'Alexa.Presentation.APL.RenderDocument',
    token: `${slug}-${kind}`,
    document: DOC,
    datasources: {
      payload: {
        name: brain.META.name,
        icon: `${PUBLIC_URL}/${slug}/icon.png`,
        theme: THEMES[slug] || THEMES.default,
        q, a, meta,
        error: kind === 'error',
        examples: kind === 'welcome' ? (EXAMPLES[slug] || EXAMPLES.local) : [],
        // About 2.6 words a second of speech; a screenful is ~35 words on a 5" Show.
        scrolls: words > 40 ? Math.min(5, Math.floor(words / 35) - 1) : 0,
        scrollEveryMs: 11000,
      },
    },
  };
}

module.exports = { supportsApl, directive, DOC, EXAMPLES };
