// Picks the answering backend for this deployment: PROVIDER=gemini (default)
// or PROVIDER=llama. One codebase runs both Alexa skills.
const PROVIDER = (process.env.PROVIDER || 'gemini').toLowerCase() === 'llama' ? 'llama' : 'gemini';
const impl = PROVIDER === 'llama' ? require('./llama') : require('./gemini');

const META = {
  gemini: { slug: 'gemini', name: 'Gemini Assistant', short: 'Gemini', invocation: 'gemini assistant',
    chime: 'soundbank://soundlibrary/ui/gameshow/amzn_ui_sfx_gameshow_neutral_response_01' },
  llama: { slug: 'local', name: 'Local Assistant', short: 'the local model', invocation: 'local assistant',
    chime: 'soundbank://soundlibrary/ui/gameshow/amzn_ui_sfx_gameshow_positive_response_01' },
}[PROVIDER];
if (process.env.SKILL_SLUG) META.slug = process.env.SKILL_SLUG.replace(/[^a-z0-9-]/gi, '').toLowerCase();
if (process.env.INVOCATION_NAME) META.invocation = process.env.INVOCATION_NAME;
if (process.env.ASSISTANT_NAME) META.name = process.env.ASSISTANT_NAME;

module.exports = { ...impl, PROVIDER, META };
