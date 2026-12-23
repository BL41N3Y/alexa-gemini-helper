// Writes skill-package-spotify (manifest + interaction models). Names come from argv:
//   node scripts/build-spotify-model.js Craig Kelcie Zac
const fs = require('fs');
const path = require('path');
const names = process.argv.slice(2);
if (!names.length) { console.error('usage: build-spotify-model.js <name> [name...]'); process.exit(1); }
const dir = path.join(__dirname, '..', 'skill-package-spotify');
const URL = 'https://alexa.craigblain.dev/spotify/alexa';
const LOCALES = ['en-AU', 'en-US', 'en-GB'];
const ep = { uri: URL, sslCertificateType: 'Wildcard' };
const locale = {
  name: 'Family Music',
  summary: 'Plays each family member\'s own Spotify on the Echo you are talking to, so different rooms can play different Spotify accounts at once.',
  description: 'Family Music plays each person\'s own Spotify account on the Echo you are talking to. Each family member has a private Spotify player on a home server, and the skill streams it to that Echo, so several rooms can play different accounts at the same time while Drop In, groups and routines keep working.\n\nTry:\n- "Alexa, ask Family Music to play Zac\'s Spotify"\n- "Alexa, ask Family Music to play Taylor Swift" (uses the Spotify of whoever this Echo is assigned to)\n- While it plays: "Alexa, pause", "Alexa, resume", "Alexa, next".',
  examplePhrases: [`Alexa, ask family music to play ${names[0]}'s spotify`, 'Alexa, ask family music to play Taylor Swift', 'Alexa, open family music'],
  keywords: ['spotify', 'music', 'family'],
};
const manifest = { manifest: {
  manifestVersion: '1.0',
  publishingInformation: {
    locales: Object.fromEntries(LOCALES.map((l) => [l, locale])),
    category: 'STREAMING_SERVICE', isAvailableWorldwide: true, distributionCountries: [],
    testingInstructions: `Say: Alexa, ask Family Music to play ${names[0]}'s Spotify. Requires the home server's players to be signed in.`,
  },
  privacyAndCompliance: { allowsPurchases: false, usesPersonalInfo: false, isChildDirected: false, isExportCompliant: true, containsAds: false,
    locales: Object.fromEntries(LOCALES.map((l) => [l, {}])) },
  apis: { custom: { endpoint: ep, regions: { NA: { endpoint: ep }, EU: { endpoint: ep }, FE: { endpoint: ep } }, interfaces: [{ type: 'AUDIO_PLAYER' }] } },
} };
fs.writeFileSync(path.join(dir, 'skill.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const person = ['{person} spotify', '{person} music', 'play {person} spotify', 'play {person} music', 'play {person}', 'start {person} spotify',
  'put on {person} spotify', 'resume {person} spotify', 'switch to {person} spotify', 'play spotify for {person}', 'play music for {person}', '{person}'];
const model = { interactionModel: { languageModel: {
  invocationName: 'family music',
  intents: [
    { name: 'PlayPersonIntent', slots: [{ name: 'person', type: 'PERSON' }], samples: person },
    { name: 'PlayIntent', slots: [{ name: 'query', type: 'AMAZON.SearchQuery' }], samples: ['play {query}', 'put on {query}', 'listen to {query}', 'shuffle {query}'] },
    ...['PauseIntent', 'ResumeIntent', 'NextIntent', 'PreviousIntent', 'StartOverIntent', 'LoopOnIntent', 'LoopOffIntent', 'ShuffleOnIntent', 'ShuffleOffIntent',
      'RepeatIntent', 'StopIntent', 'CancelIntent', 'HelpIntent', 'FallbackIntent', 'NavigateHomeIntent'].map((n) => ({ name: `AMAZON.${n}`, samples: [] })),
  ],
  types: [{ name: 'PERSON', values: names.map((n) => ({ id: n.toLowerCase(), name: { value: n,
    synonyms: [`${n}'s`, `${n}s`, `${n.toLowerCase()}'s`].filter((v, i, a) => a.indexOf(v) === i) } })) }],
} } };
for (const l of LOCALES) fs.writeFileSync(path.join(dir, 'interactionModels', 'custom', `${l}.json`), `${JSON.stringify(model, null, 2)}\n`);
console.log(`wrote skill-package-spotify for ${names.join(', ')}`);
