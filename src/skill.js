const Alexa = require('ask-sdk-core');
const brain = require('./brain');
const { carrierFor } = require('./carriers');
const settings = require('./settings');
const screen = require('./screen');
const widget = require('./widget');

const THINKING_NOTICE_MS = Number(process.env.THINKING_NOTICE_MS || 2500);
const REPROMPT = 'Anything else?';
// A short chime before each answer, so it's obvious the skill (not
// Alexa itself) is answering. Turned off with the chime setting.
const CHIME_SSML = `<audio src="${brain.META.chime}"/> `;

const escapeSsml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function show(handlerInput, builder, q, a, extra = {}) {
  if (screen.supportsApl(handlerInput)) {
    builder.addDirective(screen.directive({ q, a, ...extra }));
  } else if (!extra.kind) {
    builder.withSimpleCard(brain.META.name, `${q}\n\n${a}`);
  }
}

/** Says "one moment" if the model is slow; failures here are not fatal. */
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
  const s = settings.get();

  const ctl = new AbortController();
  const deadline = setTimeout(() => ctl.abort(), s.timeoutMs);
  const notice = setTimeout(() => progressive(handlerInput, 'One moment.'), THINKING_NOTICE_MS);
  const t0 = Date.now();
  let reply; let detail = {};
  try {
    detail = await brain.askDetailed(question, history, ctl.signal);
    reply = brain.forSpeech(detail.text);
    console.log(`answered in ${Date.now() - t0} ms (${question.length} chars in, ${reply.length} out)`);
  } catch (e) {
    const timedOut = ctl.signal.aborted;
    console.error(`${brain.PROVIDER} error after ${Date.now() - t0} ms:`, e.message);
    const speech = timedOut
      ? (brain.PROVIDER === 'llama'
        ? 'Sorry, the local model took too long. It may still be loading, so try again in a few seconds.'
        : 'Sorry, Gemini took too long to answer. Try asking a shorter question.')
      : /spending cap|quota|429/i.test(e.message)
        ? "Gemini Assistant here, but Google says this project's Gemini spending cap or quota has been reached. Check the spend settings in Google A I Studio."
        : `Sorry, ${brain.META.name} could not reach ${brain.META.short} just then. Please try again.`;
    show(handlerInput, rb, question, speech, { kind: 'error' });
    return rb.speak(speech).reprompt(REPROMPT).getResponse();
  } finally {
    clearTimeout(deadline);
    clearTimeout(notice);
  }

  history.push({ role: 'user', text: question.slice(0, 1500) }, { role: 'model', text: reply.slice(0, 1500) });
  attrs.history = s.maxHistoryTurns ? history.slice(-s.maxHistoryTurns * 2) : [];
  handlerInput.attributesManager.setSessionAttributes(attrs);

  widget.remember(handlerInput, question, reply);
  rb.speak((s.chime ? CHIME_SSML : '') + escapeSsml(reply));
  show(handlerInput, rb, question, reply, { model: detail.model, searched: detail.grounded });
  if (s.keepOpen) rb.reprompt(REPROMPT);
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
      return h.responseBuilder.speak(`What would you like to ask ${brain.META.name}?`).reprompt('What would you like to ask?').getResponse();
    }
    const question = [carrierFor(name), query].filter(Boolean).join(' ');
    return answer(h, question);
  },
};

const LaunchHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'LaunchRequest',
  handle: (h) => {
    const rb = h.responseBuilder;
    show(h, rb, '', 'What would you like to know?', { kind: 'welcome' });
    return rb.speak(`${brain.META.name} here. What would you like to know?`).reprompt('What would you like to ask?').getResponse();
  },
};

// Tapping an example question on the Echo Show welcome screen.
const TouchHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'Alexa.Presentation.APL.UserEvent'
    && (h.requestEnvelope.request.arguments || [])[0] === 'ask',
  handle: (h) => answer(h, String(h.requestEnvelope.request.arguments[1] || '').slice(0, 300)),
};

// Tapping the home-screen widget (anywhere but its example chip) opens the skill.
const OpenHandler = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'Alexa.Presentation.APL.UserEvent'
    && (h.requestEnvelope.request.arguments || [])[0] === 'open',
  handle: (h) => LaunchHandler.handle(h),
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

// Region diagnostics: which Amazon region and language the request came from,
// a short device tag, and whether a voice ID recognised the speaker.
function regionInfo(locale, sys) {
  let host = '';
  try { host = new URL(sys.apiEndpoint).host; } catch { /* no endpoint */ }
  const region = { 'api.fe.amazonalexa.com': 'FE/AU', 'api.eu.amazonalexa.com': 'EU/UK', 'api.amazonalexa.com': 'NA/US' }[host] || host;
  const dev = sys.device?.deviceId ? sys.device.deviceId.slice(-6) : '';
  const voice = sys.person ? 'voice-id' : 'no-voice-id';
  return ` {${locale || '?'} ${region} dev …${dev} ${voice}}`;
}

// The device time zone needs no extra permission; fetch it in the background
// so the answer is never delayed.
function logTimeZone(sys) {
  const id = sys.device?.deviceId;
  if (!id || !sys.apiEndpoint || !sys.apiAccessToken) return;
  fetch(`${sys.apiEndpoint}/v2/devices/${encodeURIComponent(id)}/settings/System.timeZone`, {
    headers: { Authorization: `Bearer ${sys.apiAccessToken}` },
    signal: AbortSignal.timeout(3000),
  })
    .then(async (res) => console.log(`device …${id.slice(-6)} time zone: ${res.ok ? await res.json() : 'HTTP ' + res.status}`))
    .catch((e) => console.log(`device …${id.slice(-6)} time zone lookup failed: ${e.message}`));
}

const LogRequest = {
  process(h) {
    const r = h.requestEnvelope.request;
    const slot = r.intent?.slots?.query?.value;
    const v = h.requestEnvelope.context?.Viewport;
    const args = r.type.endsWith('UserEvent') ? ` ${JSON.stringify(r.arguments || []).slice(0, 120)}` : '';
    const reason = r.type === 'SessionEndedRequest' && r.reason ? ` (${r.reason})` : '';
    const screenInfo = v ? ` [${v.shape || ''} ${v.pixelWidth}x${v.pixelHeight}${r.source?.type ? ' from ' + r.source.type : ''}]` : '';
    const sys = h.requestEnvelope.context?.System || {};
    const region = regionInfo(r.locale, sys);
    console.log(`request ${r.type}${r.intent ? ' ' + r.intent.name : ''}${slot ? ` "${slot}"` : ''}${args}${reason}${screenInfo}${region}`);
    logTimeZone(sys);
  },
};

function buildSkill(skillId) {
  const b = Alexa.SkillBuilders.custom()
    .addRequestHandlers(
      LaunchHandler, AskHandler, TouchHandler, OpenHandler, widget.PackageHandler, YesHandler, HelpHandler, StopHandler,
      FallbackHandler, SessionEndedHandler,
    )
    .addErrorHandlers(ErrorHandler)
    .addRequestInterceptors(LogRequest)
    .withApiClient(new Alexa.DefaultApiClient());
  if (skillId) b.withSkillId(skillId);
  return b.create();
}

module.exports = { buildSkill, escapeSsml };
