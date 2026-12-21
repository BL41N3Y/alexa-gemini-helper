const Alexa = require('ask-sdk-core');
const gemini = require('./gemini');
const { carrierFor } = require('./carriers');

const MAX_HISTORY = Number(process.env.MAX_HISTORY_TURNS || 4) * 2;
const DEADLINE_MS = Number(process.env.GEMINI_TIMEOUT_MS || 6500);
const THINKING_NOTICE_MS = Number(process.env.THINKING_NOTICE_MS || 2500);
const KEEP_OPEN = (process.env.KEEP_SESSION_OPEN || 'true').toLowerCase() !== 'false';
const REPROMPT = 'Anything else?';
// A short chime before each Gemini answer, so it's obvious the skill (not
// Alexa itself) is answering. Set CHIME=false to turn off.
const CHIME = (process.env.CHIME || 'true').toLowerCase() !== 'false'
  ? '<audio src="soundbank://soundlibrary/ui/gameshow/amzn_ui_sfx_gameshow_neutral_response_01"/> '
  : '';

const escapeSsml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const APL_DOC = {
  type: 'APL',
  version: '2023.3',
  theme: 'dark',
  mainTemplate: {
    parameters: ['payload'],
    items: [{
      type: 'Container',
      width: '100vw',
      height: '100vh',
      paddingLeft: '32dp',
      paddingRight: '32dp',
      paddingTop: '20dp',
      paddingBottom: '16dp',
      items: [
        { type: 'Text', text: '${payload.q}', fontSize: '20dp', color: '#8AB4F8', maxLines: 2 },
        {
          type: 'ScrollView',
          grow: 1,
          shrink: 1,
          paddingTop: '10dp',
          item: { type: 'Text', text: '${payload.a}', fontSize: '26dp', color: '#FFFFFF' },
        },
      ],
    }],
  },
};

function hasScreen(handlerInput) {
  const ifaces = Alexa.getSupportedInterfaces(handlerInput.requestEnvelope) || {};
  return Boolean(ifaces['Alexa.Presentation.APL']);
}

function show(handlerInput, builder, q, a) {
  if (hasScreen(handlerInput)) {
    builder.addDirective({
      type: 'Alexa.Presentation.APL.RenderDocument',
      token: 'geminiAnswer',
      document: APL_DOC,
      datasources: { payload: { q, a } },
    });
  } else {
    builder.withSimpleCard('Gemini', `${q}\n\n${a}`);
  }
}

/** Says "one moment" if Gemini is slow; failures here are not fatal. */
function progressive(handlerInput, speech) {
  try {
    const client = handlerInput.serviceClientFactory.getDirectiveServiceClient();
    return client.enqueue({
      header: { requestId: handlerInput.requestEnvelope.request.requestId },
      directive: { type: 'VoicePlayer.Speak', speech },
    }).catch((e) => console.warn('progressive response failed:', e.message));
  } catch (e) {
    console.warn('progressive response unavailable:', e.message);
    return Promise.resolve();
  }
}

async function answer(handlerInput, question) {
  const attrs = handlerInput.attributesManager.getSessionAttributes();
  const history = Array.isArray(attrs.history) ? attrs.history : [];
  const rb = handlerInput.responseBuilder;

  const ctl = new AbortController();
  const deadline = setTimeout(() => ctl.abort(), DEADLINE_MS);
  const notice = setTimeout(() => progressive(handlerInput, 'One moment.'), THINKING_NOTICE_MS);
  const t0 = Date.now();
  let reply;
  try {
    reply = gemini.forSpeech(await gemini.ask(question, history, ctl.signal));
    console.log(`answered in ${Date.now() - t0} ms (${question.length} chars in, ${reply.length} out)`);
  } catch (e) {
    const timedOut = ctl.signal.aborted;
    console.error(`gemini error after ${Date.now() - t0} ms:`, e.message);
    const speech = timedOut
      ? 'Sorry, Gemini took too long to answer. Try asking a shorter question.'
      : /spending cap|quota|429/i.test(e.message)
        ? "Gemini Helper here, but Google says this project's Gemini spending cap or quota has been reached. Check the spend settings in Google A I Studio."
        : 'Sorry, Gemini Helper could not reach Gemini just then. Please try again.';
    return rb.speak(speech).reprompt(REPROMPT).getResponse();
  } finally {
    clearTimeout(deadline);
    clearTimeout(notice);
  }

  history.push({ role: 'user', text: question.slice(0, 1500) }, { role: 'model', text: reply.slice(0, 1500) });
  attrs.history = history.slice(-MAX_HISTORY);
  handlerInput.attributesManager.setSessionAttributes(attrs);

  rb.speak(CHIME + escapeSsml(reply));
  show(handlerInput, rb, question, reply);
  if (KEEP_OPEN) rb.reprompt(REPROMPT);
  else rb.withShouldEndSession(true);
  return rb.getResponse();
}

const AskHandler = {
  canHandle(h) {
    return Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
      && carrierFor(Alexa.getIntentName(h.requestEnvelope)) !== undefined;
  },
  handle(h) {
    const name = Alexa.getIntentName(h.requestEnvelope);
    const query = (Alexa.getSlotValue(h.requestEnvelope, 'query') || '').trim();
    if (!query) {
      return h.responseBuilder.speak('What would you like to ask Gemini?').reprompt('What would you like to ask?').getResponse();
    }
    const question = [carrierFor(name), query].filter(Boolean).join(' ');
    return answer(h, question);
  },
};

const LaunchHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'LaunchRequest',
  handle: (h) => h.responseBuilder
    .speak('Gemini here. What would you like to know?')
    .reprompt('What would you like to ask Gemini?')
    .getResponse(),
};

const YesHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
    && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.YesIntent',
  handle: (h) => h.responseBuilder.speak('Go ahead.').reprompt('What would you like to ask?').getResponse(),
};

const HelpHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
    && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.HelpIntent',
  handle: (h) => h.responseBuilder
    .speak('Ask me anything, for example: what should I cook with chicken and rice, or explain how tides work. Say stop when you are done.')
    .reprompt('What would you like to ask?')
    .getResponse(),
};

const StopHandler = {
  canHandle(h) {
    if (Alexa.getRequestType(h.requestEnvelope) !== 'IntentRequest') return false;
    return ['AMAZON.StopIntent', 'AMAZON.CancelIntent', 'AMAZON.NoIntent']
      .includes(Alexa.getIntentName(h.requestEnvelope));
  },
  handle: (h) => h.responseBuilder.speak('Bye.').withShouldEndSession(true).getResponse(),
};

const FallbackHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest'
    && Alexa.getIntentName(h.requestEnvelope) === 'AMAZON.FallbackIntent',
  handle: (h) => h.responseBuilder
    .speak("Sorry, I didn't catch that. Try starting with what, how, or tell me.")
    .reprompt('What would you like to ask?')
    .getResponse(),
};

const SessionEndedHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'SessionEndedRequest',
  handle(h) {
    const r = h.requestEnvelope.request;
    if (r.error) console.warn('session ended with error:', r.reason, r.error.type, r.error.message);
    return h.responseBuilder.getResponse();
  },
};

const ErrorHandler = {
  canHandle: () => true,
  handle(h, error) {
    console.error('handler error:', error.stack || error.message);
    return h.responseBuilder.speak('Sorry, something went wrong.').reprompt(REPROMPT).getResponse();
  },
};

const LogRequest = {
  process(h) {
    const r = h.requestEnvelope.request;
    const slot = r.intent?.slots?.query?.value;
    console.log(`request ${r.type}${r.intent ? ' ' + r.intent.name : ''}${slot ? ` "${slot}"` : ''}`);
  },
};

function buildSkill(skillId) {
  const b = Alexa.SkillBuilders.custom()
    .addRequestHandlers(
      LaunchHandler, AskHandler, YesHandler, HelpHandler, StopHandler,
      FallbackHandler, SessionEndedHandler,
    )
    .addErrorHandlers(ErrorHandler)
    .addRequestInterceptors(LogRequest)
    .withApiClient(new Alexa.DefaultApiClient());
  if (skillId) b.withSkillId(skillId);
  return b.create();
}

module.exports = { buildSkill, escapeSsml };
