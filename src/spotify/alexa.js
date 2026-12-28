// Family Music Alexa skill: plays a person's own Spotify on the Echo that heard the request.
// "Alexa, ask family music to play Zac's Spotify"  -> Zac's player, streamed to this Echo
// "Alexa, ask family music to play Teenage Dirtbag" -> this Echo's owner's Spotify
// While it plays, "Alexa, pause / resume / next / previous" come here as AudioPlayer intents.
const Alexa = require('ask-sdk-core');
const sp = require('./spotify');
const players = require('./players');

const NAME = process.env.ASSISTANT_NAME || 'Family Music';
const deviceOf = (h) => h.requestEnvelope.context?.System?.device?.deviceId || '';
const people = () => sp.publicPeople();
const personNamed = (word) => {
  const w = String(word || '').toLowerCase().replace(/[’`]/g, "'").replace(/\s+(spotify|music)$/, '').trim();
  const forms = [w, w.replace(/'s$/, ''), w.replace(/'$/, ''), w.replace(/s$/, '')];
  return people().find((p) => forms.includes(p.name.toLowerCase()) || forms.includes(p.id));
};
const listNames = () => people().map((p) => p.name).join(', ').replace(/, ([^,]*)$/, ' or $1');

/** Who this Echo plays when nobody is named: the person playing now, else its owner. */
function defaultPerson(dev) {
  const e = sp.echos().find((x) => x.id === dev);
  const pid = e?.playing || e?.owner;
  return pid ? people().find((p) => p.id === pid) : null;
}

function playDirective(rb, p, subtitle) {
  return rb.addAudioPlayerPlayDirective('REPLACE_ALL', sp.streamUrl(p.id), `${p.id}:${Date.now()}`, 0, null,
    { title: `${p.name}'s Spotify`, subtitle: subtitle || NAME });
}

/** Gets the person's player going (optionally on something new) and streams it to this Echo. */
async function startFor(h, p, query) {
  const rb = h.responseBuilder;
  const pl = players.get(p.id);
  const info = pl ? await pl.info() : null;
  if (!info?.username) {
    return rb.speak(`${p.name}'s Spotify player isn't signed in yet. Finish setting it up on the ${NAME} settings page.`).getResponse();
  }
  let said = `${p.name}'s Spotify`;
  try {
    const name = sp.echoName(deviceOf(h));
    const quiet = await sp.quietOthersOn(name, p.id);
    if (quiet.length) console.log(`family music: paused ${quiet.join(', ')} on ${name}`);
    if (query) {
      const hit = await sp.search(p.id, query);
      if (!hit) return rb.speak(`I couldn't find ${query} on Spotify.`).reprompt('What should I play?').getResponse();
      if (hit.kind === 'liked') {
        await pl.api('POST', '/player/play', { uri: `spotify:user:${info.username}:collection` });
        said = `${p.name}'s liked songs`;
      } else {
        await pl.api('POST', '/player/play', { uri: hit.uri });
        said = hit.label;
      }
    } else if (info.playing && !info.playing.stopped) {
      if (info.playing.paused) await pl.api('POST', '/player/resume');
    } else {
      // Nothing on the Alexa player: pull over what they're playing elsewhere, else their liked songs.
      try { await sp.transferTo(p.id, info.deviceName); } catch {
        await pl.api('POST', '/player/play', { uri: `spotify:user:${info.username}:collection` });
        said = `${p.name}'s liked songs`;
      }
    }
  } catch (e) {
    console.log(`family music: start ${p.id} failed: ${e.message}`);
    return rb.speak(`Spotify didn't respond for ${p.name}. Please try again.`).getResponse();
  }
  sp.setEchoPlaying(deviceOf(h), p.id);
  console.log(`family music: ${p.id} -> echo ${deviceOf(h).slice(-8)} (${query || 'resume'})`);
  const speech = query ? `Playing ${said} on ${p.name}'s Spotify.` : `Playing ${said}.`;
  return playDirective(rb.speak(speech), p, query ? said : undefined).getResponse();
}

async function control(h, action) {
  const p = defaultPerson(deviceOf(h));
  const pl = p && players.get(p.id);
  if (pl) {
    const path = { pause: '/player/pause', resume: '/player/resume', next: '/player/next', prev: '/player/prev', startover: '/player/seek' }[action];
    await pl.api('POST', path, action === 'startover' ? { position: 0 } : undefined).catch((e) => console.log(`family music: ${action} ${p.id}: ${e.message}`));
  }
  return p;
}

const isIntent = (h, ...names) => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' && names.includes(Alexa.getIntentName(h.requestEnvelope));
const isType = (h, ...types) => types.includes(Alexa.getRequestType(h.requestEnvelope));
const slot = (h, n) => Alexa.getSlotValue(h.requestEnvelope, n) || '';

const Launch = {
  canHandle: (h) => isType(h, 'LaunchRequest'),
  handle: async (h) => {
    const p = defaultPerson(deviceOf(h));
    if (p) return startFor(h, p);
    return h.responseBuilder.speak(`This Echo isn't assigned to anyone yet. Say, play ${people()[0]?.name || 'Craig'}'s Spotify, or assign it on the ${NAME} settings page.`)
      .reprompt(`Whose Spotify? ${listNames()}?`).getResponse();
  },
};

const PlayPerson = {
  canHandle: (h) => isIntent(h, 'PlayPersonIntent'),
  handle: async (h) => {
    const p = personNamed(slot(h, 'person'));
    if (!p) return h.responseBuilder.speak(`Whose Spotify? I know ${listNames()}.`).reprompt(`Whose Spotify? ${listNames()}?`).getResponse();
    const q = slot(h, 'query');
    return startFor(h, p, q || undefined);
  },
};

const Play = {
  canHandle: (h) => isIntent(h, 'PlayIntent'),
  handle: async (h) => {
    let q = slot(h, 'query').trim();
    // "play zac's spotify" can land here too: treat "<name>('s) spotify|music" as a person.
    const m = q.match(/^(\S+?)(?:'s|s)?\s+(spotify|music)$/i);
    const named = m && personNamed(m[1]);
    if (named) return startFor(h, named);
    const forM = q.match(/^(.*)\s+(?:for|on)\s+(\S+?)(?:'s)?(?:\s+spotify)?$/i);
    if (forM && personNamed(forM[2])) return startFor(h, personNamed(forM[2]), forM[1]);
    const p = defaultPerson(deviceOf(h));
    if (!p) return h.responseBuilder.speak(`Whose Spotify should play ${q}? Say, for example, play ${q} for ${people()[0]?.name || 'Craig'}.`).reprompt('Whose Spotify?').getResponse();
    if (!q) return startFor(h, p);
    return startFor(h, p, q);
  },
};

const Pause = {
  canHandle: (h) => isIntent(h, 'AMAZON.PauseIntent', 'AMAZON.StopIntent', 'AMAZON.CancelIntent'),
  handle: async (h) => { await control(h, 'pause'); return h.responseBuilder.addAudioPlayerStopDirective().getResponse(); },
};
const Resume = {
  canHandle: (h) => isIntent(h, 'AMAZON.ResumeIntent'),
  handle: async (h) => {
    const p = defaultPerson(deviceOf(h));
    if (!p) return h.responseBuilder.speak('Nothing to resume. Say, play, and someone\'s name.').getResponse();
    await control(h, 'resume');
    return playDirective(h.responseBuilder, p).getResponse();
  },
};
const Skip = {
  canHandle: (h) => isIntent(h, 'AMAZON.NextIntent', 'AMAZON.PreviousIntent', 'AMAZON.StartOverIntent'),
  handle: async (h) => {
    const n = Alexa.getIntentName(h.requestEnvelope);
    await control(h, n === 'AMAZON.NextIntent' ? 'next' : n === 'AMAZON.PreviousIntent' ? 'prev' : 'startover');
    return h.responseBuilder.getResponse(); // the stream keeps playing; Spotify changes track inside it
  },
};
const Unsupported = {
  canHandle: (h) => isIntent(h, 'AMAZON.LoopOnIntent', 'AMAZON.LoopOffIntent', 'AMAZON.ShuffleOnIntent', 'AMAZON.ShuffleOffIntent', 'AMAZON.RepeatIntent'),
  handle: async (h) => {
    const n = Alexa.getIntentName(h.requestEnvelope);
    const p = defaultPerson(deviceOf(h));
    const pl = p && players.get(p.id);
    if (pl && /Shuffle/.test(n)) { await pl.api('POST', '/player/shuffle_context', { shuffle_context: n.endsWith('OnIntent') }).catch(() => {}); return h.responseBuilder.speak(n.endsWith('OnIntent') ? 'Shuffle on.' : 'Shuffle off.').getResponse(); }
    if (pl && /Loop/.test(n)) { await pl.api('POST', '/player/repeat_context', { repeat_context: n.endsWith('OnIntent') }).catch(() => {}); return h.responseBuilder.speak(n.endsWith('OnIntent') ? 'Repeat on.' : 'Repeat off.').getResponse(); }
    return h.responseBuilder.speak('Sorry, I can\'t do that yet.').getResponse();
  },
};
const Help = {
  canHandle: (h) => isIntent(h, 'AMAZON.HelpIntent', 'AMAZON.FallbackIntent', 'AMAZON.NavigateHomeIntent'),
  handle: (h) => h.responseBuilder.speak(`Say, play, then someone's name and Spotify, like play ${people()[0]?.name || 'Craig'}'s Spotify. Or play a song, artist or playlist on this Echo's Spotify. Whose Spotify?`)
    .reprompt(`Whose Spotify? ${listNames()}?`).getResponse(),
};

// Hardware buttons and touch controls: no speech allowed in these responses.
const Buttons = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope).startsWith('PlaybackController.'),
  handle: async (h) => {
    const t = Alexa.getRequestType(h.requestEnvelope).split('.')[1];
    const rb = h.responseBuilder;
    if (t === 'PauseCommandIssued') { await control(h, 'pause'); return rb.addAudioPlayerStopDirective().getResponse(); }
    if (t === 'PlayCommandIssued') { const p = await control(h, 'resume'); return p ? playDirective(rb, p).getResponse() : rb.getResponse(); }
    if (t === 'NextCommandIssued') await control(h, 'next');
    if (t === 'PreviousCommandIssued') await control(h, 'prev');
    return rb.getResponse();
  },
};
// AudioPlayer lifecycle events need an empty answer.
const Events = {
  canHandle: (h) => Alexa.getRequestType(h.requestEnvelope).startsWith('AudioPlayer.') || isType(h, 'SessionEndedRequest', 'System.ExceptionEncountered'),
  handle: (h) => {
    const t = Alexa.getRequestType(h.requestEnvelope);
    if (t === 'AudioPlayer.PlaybackFailed' || t === 'System.ExceptionEncountered') console.log(`family music: ${t} ${JSON.stringify(h.requestEnvelope.request.error || {})}`);
    if (t === 'AudioPlayer.PlaybackStopped') { const p = defaultPerson(deviceOf(h)); if (p) players.get(p.id)?.api('POST', '/player/pause').catch(() => {}); }
    return h.responseBuilder.getResponse();
  },
};

const Errors = {
  canHandle: () => true,
  handle: (h, err) => {
    console.log(`family music error: ${err.stack || err.message}`);
    if (Alexa.getRequestType(h.requestEnvelope).startsWith('AudioPlayer.') || Alexa.getRequestType(h.requestEnvelope).startsWith('PlaybackController.')) return h.responseBuilder.getResponse();
    return h.responseBuilder.speak('Sorry, something went wrong with Family Music.').getResponse();
  },
};

/** Records every Echo that talks to the skill so it can be named and assigned on the settings page. */
const SeeDevice = {
  process(h) {
    const dev = deviceOf(h);
    if (dev) sp.seeEcho(dev);
    console.log(`family music: ${Alexa.getRequestType(h.requestEnvelope)}${Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' ? ` ${Alexa.getIntentName(h.requestEnvelope)}` : ''} from echo ${dev.slice(-8)}`);
  },
};

function buildSkill(skillId) {
  return Alexa.SkillBuilders.custom()
    .withSkillId(skillId)
    .addRequestInterceptors(SeeDevice)
    .addRequestHandlers(Launch, PlayPerson, Play, Pause, Resume, Skip, Unsupported, Help, Buttons, Events)
    .addErrorHandlers(Errors)
    .create();
}

module.exports = { buildSkill, personNamed };
