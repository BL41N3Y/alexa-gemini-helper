// Writes the Alexa interaction model JSON (paste it into the developer
// console's JSON Editor). Usage: node scripts/build-model.js [invocation name]
const fs = require('fs');
const path = require('path');
const { CARRIERS, intentName } = require('../src/carriers');

const invocationName = (process.argv[2] || process.env.INVOCATION_NAME || 'gemini assistant').toLowerCase();

const model = {
  interactionModel: {
    languageModel: {
      invocationName,
      intents: [
        ...CARRIERS.map(([suffix, spoken]) => ({
          name: intentName(suffix),
          slots: [{ name: 'query', type: 'AMAZON.SearchQuery' }],
          samples: [`${spoken} {query}`],
        })),
        { name: 'AMAZON.FallbackIntent', samples: [] },
        { name: 'AMAZON.HelpIntent', samples: [] },
        { name: 'AMAZON.StopIntent', samples: ["that's all", "that's it", 'i am done', 'goodbye'] },
        { name: 'AMAZON.CancelIntent', samples: [] },
        { name: 'AMAZON.YesIntent', samples: [] },
        { name: 'AMAZON.NoIntent', samples: ['no thanks', 'nothing else', 'no that is all'] },
        { name: 'AMAZON.NavigateHomeIntent', samples: [] },
      ],
      types: [],
    },
  },
};

const pkg = process.argv[3] || 'skill-package';
const out = path.join(__dirname, '..', pkg, 'interactionModels', 'custom');
fs.mkdirSync(out, { recursive: true });
for (const locale of ['en-AU', 'en-US', 'en-GB']) {
  fs.writeFileSync(path.join(out, `${locale}.json`), JSON.stringify(model, null, 2) + '\n');
}
console.log(`invocation "${invocationName}", ${model.interactionModel.languageModel.intents.length} intents -> ${out}`);
