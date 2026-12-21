// Alexa's AMAZON.SearchQuery slot can't stand alone in a sample utterance: it
// needs a carrier phrase before it, and that phrase is not included in the slot
// value. To pass the user's whole question to Gemini we give each common
// leading word its own intent and put the word back in front of the slot text.
//
// Each entry: [intent suffix, spoken carrier, text prepended to the query].
// The prepended text is null when the carrier is just filler ("please").
const CARRIERS = [
  ['What', 'what', 'what'],
  ['Whats', "what's", "what's"],
  ['Who', 'who', 'who'],
  ['Whos', "who's", "who's"],
  ['Why', 'why', 'why'],
  ['How', 'how', 'how'],
  ['Hows', "how's", "how's"],
  ['Where', 'where', 'where'],
  ['Wheres', "where's", "where's"],
  ['When', 'when', 'when'],
  ['Which', 'which', 'which'],
  ['Is', 'is', 'is'],
  ['Are', 'are', 'are'],
  ['Was', 'was', 'was'],
  ['Were', 'were', 'were'],
  ['Do', 'do', 'do'],
  ['Does', 'does', 'does'],
  ['Did', 'did', 'did'],
  ['Can', 'can', 'can'],
  ['Could', 'could', 'could'],
  ['Would', 'would', 'would'],
  ['Will', 'will', 'will'],
  ['Should', 'should', 'should'],
  ['Have', 'have', 'have'],
  ['Has', 'has', 'has'],
  ['If', 'if', 'if'],
  ['I', 'i', 'I'],
  ['Im', "i'm", "I'm"],
  ['My', 'my', 'my'],
  ['Lets', "let's", "let's"],
  ['Tell', 'tell', 'tell'],
  ['Give', 'give', 'give'],
  ['Help', 'help', 'help'],
  ['Explain', 'explain', 'explain'],
  ['Describe', 'describe', 'describe'],
  ['Compare', 'compare', 'compare'],
  ['Write', 'write', 'write'],
  ['Make', 'make', 'make'],
  ['Plan', 'plan', 'plan'],
  ['List', 'list', 'list'],
  ['Suggest', 'suggest', 'suggest'],
  ['Recommend', 'recommend', 'recommend'],
  ['Translate', 'translate', 'translate'],
  ['Define', 'define', 'define'],
  ['Summarise', 'summarise', 'summarise'],
  ['Summarize', 'summarize', 'summarize'],
  ['Find', 'find', 'find'],
  ['Convert', 'convert', 'convert'],
  ['Calculate', 'calculate', 'calculate'],
  ['Brainstorm', 'brainstorm', 'brainstorm'],
  ['The', 'the', 'the'],
  ['A', 'a', 'a'],
  ['An', 'an', 'an'],
  ['About', 'about', 'about'],
  ['Please', 'please', null],
  ['Question', 'question', null],
  ['Ask', 'ask', null],
];

const PREFIX = 'Ask';
const SUFFIX = 'Intent';

const intentName = (suffix) => `${PREFIX}${suffix}${SUFFIX}`;
const bySuffix = new Map(CARRIERS.map(([s, , p]) => [intentName(s), p]));

/** Returns the prepended word for an intent, undefined if not one of ours. */
function carrierFor(name) {
  return bySuffix.has(name) ? bySuffix.get(name) : undefined;
}

module.exports = { CARRIERS, intentName, carrierFor };
