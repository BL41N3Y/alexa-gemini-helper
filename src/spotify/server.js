// Family Music: per-person Spotify for each Echo. Same layout as the other skills:
//   /spotify/settings/  (behind the proxy's basic-auth gate)  people, sign-in links, device tests
//   /spotify/connect/<invite>, /spotify/callback  (public)    a family member's own Spotify sign-in
//   /spotify/info, /spotify/icon.png, /spotify/health          public, non-secret
const express = require('express');
const fs = require('fs');
const path = require('path');
const { ExpressAdapter } = require('ask-sdk-express-adapter');
const sp = require('./spotify');
const players = require('./players');
const { buildSkill } = require('./alexa');

const PORT = Number(process.env.PORT || 3000);
const SLUG = (process.env.SKILL_SLUG || 'spotify').replace(/[^a-z0-9-]/gi, '').toLowerCase();
const BASE = `/${SLUG}`;
const NAME = process.env.ASSISTANT_NAME || 'Family Music';
const INVOCATION = process.env.INVOCATION_NAME || 'family music';
const SKILL_ID = (process.env.ALEXA_SKILL_ID || '').trim();
const PUB = path.join(__dirname, '..', 'public');

const app = express();
app.disable('x-powered-by');
const r = express.Router();
const health = (_req, res) => res.json({ ok: true, skill: SLUG, configured: sp.configured() });
app.get('/health', health);
r.get('/health', health);
r.get('/', (_req, res) => res.redirect(302, `${BASE}/settings/`));
const ICON = path.join(PUB, 'icons', `${SLUG}.png`);
r.get('/icon.png', (_req, res) => res.set('cache-control', 'public, max-age=86400').sendFile(fs.existsSync(ICON) ? ICON : path.join(PUB, 'icons', 'default.png')));
r.get('/info', (_req, res) => res.set('access-control-allow-origin', '*').json({
  slug: SLUG, name: NAME, invocation: INVOCATION, provider: 'spotify', configured: sp.configured(),
  summary: 'Plays each person\'s own Spotify on their Echo', settings: `${BASE}/settings/`, icon: `${BASE}/icon.png`,
}));

// --- a family member's own sign-in (public: the invite token is the secret) ---
const page = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title><link rel="icon" href="${BASE}/icon.png"><style>body{font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:60px auto;padding:0 20px;color:#1d2330}
img{width:64px;height:64px;border-radius:50%}.bad{color:#b42318}</style></head><body><img src="${BASE}/icon.png" alt=""><h1>${title}</h1>${body}</body></html>`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
r.get('/connect/:token', (req, res) => {
  const a = sp.configured() && sp.authorizeUrl(req.params.token);
  if (!a) return res.status(404).type('html').send(page('Link expired', '<p class="bad">This sign-in link is unknown or has expired. Ask for a new one.</p>'));
  res.set('cache-control', 'no-store').type('html').send(page(`Connect ${esc(a.name)}'s Spotify`,
    `<p>${esc(NAME)} will play <b>${esc(a.name)}</b>'s own Spotify on the Echo devices assigned to them.</p>
     <p>Sign in with <b>${esc(a.name)}'s</b> Spotify account on the next page. If it shows someone else's account, choose "Not you?".</p>
     <p><a href="${esc(a.url)}" style="display:inline-block;padding:10px 18px;background:#1d2330;color:#fff;border-radius:8px;text-decoration:none">Continue to Spotify</a></p>`));
});
r.get('/callback', async (req, res) => {
  res.set('cache-control', 'no-store');
  if (req.query.error) return res.status(400).type('html').send(page('Not connected', `<p class="bad">Spotify said: ${esc(req.query.error)}.</p>`));
  try {
    const out = await sp.callback(String(req.query.code || ''), String(req.query.state || ''));
    console.log(`spotify: ${out.person} connected as ${out.account.id} (${out.account.product})${out.matches === false ? ' — NOT the expected account' : ''}`);
    res.type('html').send(page('Spotify connected', `<p>Connected <b>${esc(out.person)}</b> as Spotify user <b>${esc(out.account.name)}</b> (${esc(out.account.id)}, ${esc(out.account.product || 'unknown plan')}).</p>
      ${out.matches === false ? '<p class="bad">That isn\'t the Spotify account expected for this person. If it\'s wrong, open the link again and choose "Not you?".</p>' : ''}
      <p>You can close this page.</p>`));
  } catch (e) {
    console.log(`spotify: sign-in failed: ${e.message}`);
    res.status(400).type('html').send(page('Not connected', `<p class="bad">${esc(e.message)}</p>`));
  }
});

// --- settings page + API (gated by the proxy; POSTs must be same-origin JSON) ---
const sameOrigin = (req, res, next) => {
  const origin = req.get('origin');
  const host = req.get('x-forwarded-host') || req.get('host');
  if (!req.is('application/json') || (origin && new URL(origin).host !== host)) return res.status(403).json({ error: 'forbidden' });
  return next();
};
const PAGE = fs.readFileSync(path.join(PUB, 'spotify.html'), 'utf8').replaceAll('__BASE__', BASE).replaceAll('__NAME__', NAME);
r.get('/settings', (req, res, next) => (req.originalUrl.split('?')[0].endsWith('/') ? next() : res.redirect(301, `${BASE}/settings/`)));
r.get('/settings/', (_req, res) => res.set('cache-control', 'no-store').type('html').send(PAGE));
const api = express.Router();
api.use(express.json({ limit: '32kb' }));
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status(e.status && e.status < 500 ? 400 : 502).json({ error: e.message, reason: e.reason }); }
};
api.get('/state', wrap(async () => ({
  configured: sp.configured(), redirect: sp.REDIRECT, skillId: Boolean(SKILL_ID), invocation: INVOCATION, people: sp.publicPeople(),
  players: Object.fromEntries(await Promise.all(players.all().map(async (pl) => [pl.pid, await pl.info()]))),
  echos: sp.echos(),
})));
api.get('/player/url', wrap(async (req) => ({ url: sp.streamUrl(String(req.query.pid)) })));
api.post('/player/restart', sameOrigin, wrap(async (req) => { players.get(String(req.body?.pid))?.restart(); return { ok: true }; }));
api.post('/echos', sameOrigin, wrap(async (req) => ({ echos: sp.setEchos(req.body?.echos) })));
api.post('/player/stop', sameOrigin, wrap(async (req) => { const pl = players.get(String(req.body?.pid)); if (pl) await pl.api('POST', '/player/pause').catch(() => {}); return { ok: true }; }));
api.post('/people', sameOrigin, wrap(async (req) => { const people = sp.setPeople(req.body?.people); players.sync(people); return { people }; }));
api.post('/invite', sameOrigin, wrap(async (req) => sp.invite(String(req.body?.pid))));
api.post('/disconnect', sameOrigin, wrap(async (req) => { sp.disconnect(String(req.body?.pid)); return { people: sp.publicPeople() }; }));
api.get('/devices', wrap(async (req) => ({ devices: await sp.devices(String(req.query.pid)) })));
api.post('/play', sameOrigin, wrap(async (req) => sp.play(String(req.body?.pid), String(req.body?.deviceId), String(req.body?.query || '').trim().slice(0, 200))));
api.post('/pause', sameOrigin, wrap(async (req) => { await sp.pause(String(req.body?.pid), req.body?.deviceId && String(req.body.deviceId)); return { ok: true }; }));
r.use('/settings/api', api);

// Live MP3 of a person's player, for the Echo (signed, expiring link instead of a login).
r.get('/stream/:file', (req, res) => {
  const pid = req.params.file.replace(/\.mp3$/, '');
  const pl = players.get(pid);
  if (!pl || !sp.checkStream(pid, req.query.e, req.query.s)) return res.status(403).end();
  pl.listen(req, res);
});

r.use('/alexa', (req, res, next) => {
  const t0 = Date.now();
  res.on('finish', () => console.log(`${req.method} ${req.originalUrl} -> ${res.statusCode} in ${Date.now() - t0} ms`));
  next();
});
if (SKILL_ID) r.post('/alexa', new ExpressAdapter(buildSkill(SKILL_ID), true, true).getRequestHandlers());
else r.post('/alexa', (_req, res) => res.status(503).json({ error: 'ALEXA_SKILL_ID is not configured' }));
app.use(BASE, r);
players.sync(sp.publicPeople());
app.listen(PORT, () => console.log(`${NAME} (spotify) listening on :${PORT} at ${BASE}/ (spotify app: ${sp.configured() ? 'set' : 'MISSING'}, redirect ${sp.REDIRECT})`));
