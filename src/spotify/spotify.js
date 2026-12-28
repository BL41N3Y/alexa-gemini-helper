// Spotify accounts for the household: OAuth sign-in per person, token refresh,
// and the few Web API calls the skill needs (devices, play, pause).
// Tokens live in DATA_DIR/spotify.json (mode 600) and never leave the server.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const FILE = path.join(process.env.DATA_DIR || '/data', 'spotify.json');
const CID = (process.env.SPOTIFY_CLIENT_ID || '').trim();
const SECRET = (process.env.SPOTIFY_CLIENT_SECRET || '').trim();
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://alexa.craigblain.dev').replace(/\/+$/, '');
const REDIRECT = `${PUBLIC_URL}/spotify/callback`;
const SCOPES = 'user-read-private user-read-email user-read-playback-state user-modify-playback-state user-read-currently-playing';
const API = 'https://api.spotify.com/v1';
const INVITE_MS = 7 * 24 * 3600e3;

let db = null;
function load() {
  if (db) return db;
  try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { db = {}; }
  db.people ||= []; db.invites ||= {}; db.echos ||= {};
  delete db.devices;
  if (!db.secret) { db.secret = crypto.randomBytes(32).toString('hex'); save(); }
  return db;
}
function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const now = Date.now();
  for (const [k, v] of Object.entries(db.invites)) if (v.exp < now) delete db.invites[k];
  fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(`${FILE}.tmp`, FILE);
}
const configured = () => Boolean(CID && SECRET);
const person = (pid) => load().people.find((p) => p.id === pid);
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'person';

/** People without tokens: safe for the settings page. */
function publicPeople() {
  return load().people.map((p) => ({
    id: p.id, name: p.name, spotifyId: p.spotifyId || '', email: p.email || '',
    connected: Boolean(p.token?.refresh), account: p.me || null, connectedAt: p.connectedAt || null,
    matches: p.me && p.spotifyId ? p.me.id === p.spotifyId : null,
  }));
}

/** Replaces the list of people, keeping each existing person's sign-in. */
function setPeople(list) {
  const old = Object.fromEntries(load().people.map((p) => [p.id, p]));
  const seen = new Set();
  db.people = (Array.isArray(list) ? list : []).slice(0, 12).map((x) => {
    const name = String(x.name || '').trim().slice(0, 40);
    if (!name) return null;
    let id = x.id && old[x.id] ? x.id : slugify(name);
    while (seen.has(id)) id += '-2';
    seen.add(id);
    return { ...(old[id] || {}), id, name, spotifyId: String(x.spotifyId || '').trim().slice(0, 64), email: String(x.email || '').trim().slice(0, 120) };
  }).filter(Boolean);
  for (const e of Object.values(db.echos)) if (e.owner && !seen.has(e.owner)) e.owner = '';
  save();
  return publicPeople();
}

function invite(pid) {
  if (!person(pid)) throw new Error('unknown person');
  const token = crypto.randomBytes(24).toString('base64url');
  db.invites[token] = { pid, exp: Date.now() + INVITE_MS };
  save();
  return { url: `${PUBLIC_URL}/spotify/connect/${token}`, expires: db.invites[token].exp };
}

/** Spotify sign-in URL for an invite, or null if it's unknown or expired. */
function authorizeUrl(token) {
  const inv = load().invites[token];
  if (!inv || inv.exp < Date.now() || !person(inv.pid)) return null;
  const q = new URLSearchParams({ client_id: CID, response_type: 'code', redirect_uri: REDIRECT, scope: SCOPES, state: token, show_dialog: 'true' });
  return { url: `https://accounts.spotify.com/authorize?${q}`, name: person(inv.pid).name };
}

async function tokenRequest(params) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${CID}:${SECRET}`).toString('base64')}` },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(8000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Spotify sign-in failed: ${j.error_description || j.error || res.status}`);
  return j;
}

/** Finishes sign-in: swaps the code for tokens and records whose account it is. */
async function callback(code, state) {
  const inv = load().invites[state];
  if (!inv || inv.exp < Date.now()) throw new Error('This sign-in link has expired. Ask for a new one.');
  const p = person(inv.pid);
  if (!p) throw new Error('That person was removed from the list.');
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT });
  const tok = { access: t.access_token, refresh: t.refresh_token, expires: Date.now() + (t.expires_in - 60) * 1000 };
  const meRes = await fetch(`${API}/me`, { headers: { authorization: `Bearer ${tok.access}` } });
  const me = await meRes.json().catch(() => ({}));
  if (!meRes.ok) throw new Error(`Signed in, but Spotify refused the account details (${me.error?.message || meRes.status}). If it says the user isn't registered, add this account under User Management in the Spotify developer app.`);
  p.token = tok;
  p.me = { id: me.id, name: me.display_name || me.id, email: me.email || '', product: me.product || '' };
  p.connectedAt = new Date().toISOString();
  delete db.invites[state];
  save();
  return { person: p.name, account: p.me, matches: p.spotifyId ? p.spotifyId === me.id : null };
}

function disconnect(pid) {
  const p = person(pid);
  if (p) { delete p.token; delete p.me; delete p.connectedAt; save(); }
}

async function accessToken(p) {
  if (!p?.token?.refresh) throw new Error(`${p ? p.name : 'That person'} hasn't connected Spotify yet.`);
  if (p.token.access && p.token.expires > Date.now()) return p.token.access;
  const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: p.token.refresh });
  p.token = { access: t.access_token, refresh: t.refresh_token || p.token.refresh, expires: Date.now() + (t.expires_in - 60) * 1000 };
  save();
  return p.token.access;
}

/** Calls the Web API as a person. Returns parsed JSON, or null for 204. */
async function call(pid, method, url, body) {
  const p = person(pid);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const res = await fetch(`${API}${url}`, {
      method, headers: { authorization: `Bearer ${await accessToken(p)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000),
    });
    if (res.status === 401 && attempt === 0) { p.token.access = null; continue; }
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    const j = text ? (() => { try { return JSON.parse(text); } catch { return { raw: text }; } })() : null;
    if (!res.ok) {
      const err = new Error(`Spotify ${res.status}: ${j?.error?.message || j?.raw?.slice(0, 120) || res.statusText}${j?.error?.reason ? ` (${j.error.reason})` : ''}`);
      err.status = res.status; err.reason = j?.error?.reason;
      throw err;
    }
    return j;
  }
  throw new Error('Spotify sign-in expired');
}

const devices = async (pid) => (await call(pid, 'GET', '/me/player/devices')).devices || [];

/** Plays a search result (or resumes what they had on) on one of their devices. */
async function play(pid, deviceId, query) {
  if (!query) {
    await call(pid, 'PUT', '/me/player', { device_ids: [deviceId], play: true });
    return { playing: 'whatever was playing last' };
  }
  const r = await call(pid, 'GET', `/search?${new URLSearchParams({ q: query, type: 'track', limit: '1' })}`);
  const t = r?.tracks?.items?.[0];
  if (!t) throw new Error(`Nothing found on Spotify for "${query}".`);
  await call(pid, 'PUT', `/me/player/play?device_id=${encodeURIComponent(deviceId)}`, { uris: [t.uri] });
  return { playing: `${t.name} by ${t.artists.map((a) => a.name).join(', ')}` };
}
const pause = (pid, deviceId) => call(pid, 'PUT', `/me/player/pause${deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : ''}`);

/**
 * Pauses anyone else's Spotify that is playing on this Echo through Alexa's own Spotify (a
 * Spotify Connect device with the Echo's name). Left playing, Spotify turns the takeover into a Jam.
 */
async function quietOthersOn(echoName, pid) {
  const want = String(echoName || '').trim().toLowerCase();
  if (!want) return [];
  const others = load().people.filter((p) => p.id !== pid && p.token?.refresh);
  const hits = await Promise.all(others.map(async (p) => {
    try {
      const s = await call(p.id, 'GET', '/me/player');
      if (!s?.is_playing || String(s.device?.name || '').trim().toLowerCase() !== want) return null;
      await pause(p.id, s.device.id);
      return p.id;
    } catch (e) { console.log(`family music: quiet ${p.id} on ${echoName}: ${e.message}`); return null; }
  }));
  return hits.filter(Boolean);
}

// --- Echo devices: recorded the first time each one talks to the skill ---
function seeEcho(id) {
  const e = (load().echos[id] ||= { label: '', owner: '', firstSeen: new Date().toISOString() });
  const first = !e.lastSeen;
  e.lastSeen = new Date().toISOString();
  if (first || Date.now() - (e.savedAt || 0) > 600e3) { e.savedAt = Date.now(); save(); }
  return e;
}
const echoName = (id) => load().echos[id]?.label || '';
const echos = () => Object.entries(load().echos).map(([id, e]) => ({ id, label: e.label, owner: e.owner, firstSeen: e.firstSeen, lastSeen: e.lastSeen, playing: e.playing || '' }))
  .sort((a, b) => (a.firstSeen < b.firstSeen ? -1 : 1));
function setEchos(list) {
  const ids = new Set(load().people.map((p) => p.id));
  for (const x of Array.isArray(list) ? list : []) {
    const e = db.echos[x.id];
    if (!e) continue;
    if (x.remove) { delete db.echos[x.id]; continue; }
    e.label = String(x.label || '').trim().slice(0, 40);
    e.owner = ids.has(x.owner) ? x.owner : '';
  }
  save();
  return echos();
}
function setEchoPlaying(id, pid) { const e = load().echos[id]; if (e) { e.playing = pid || ''; save(); } }

// --- signed, expiring stream links (the Echo fetches these with no login) ---
const sign = (pid, exp) => crypto.createHmac('sha256', load().secret).update(`${pid}:${exp}`).digest('base64url').slice(0, 32);
function streamUrl(pid) {
  const exp = Math.floor(Date.now() / 1000) + 24 * 3600;
  return `${PUBLIC_URL}/spotify/stream/${encodeURIComponent(pid)}.mp3?e=${exp}&s=${sign(pid, exp)}`;
}
function checkStream(pid, e, s) {
  const exp = Number(e);
  if (!exp || exp < Date.now() / 1000 || typeof s !== 'string' || s.length !== 32) return false;
  return crypto.timingSafeEqual(Buffer.from(s), Buffer.from(sign(pid, exp)));
}

/** Best match for a spoken request: "liked songs", a playlist, an artist, an album, else a track. */
async function search(pid, query) {
  const q = query.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/^(my )?(liked|favou?rite|saved) (songs|tracks|music)$/.test(q)) return { kind: 'liked' };
  const want = /\bplaylist\b/.test(q) ? 'playlist' : /\balbum\b/.test(q) ? 'album' : /\b(artist|band)\b/.test(q) ? 'artist' : '';
  const clean = q.replace(/\b(the )?(playlist|album|artist|band|by|songs?|music)\b/g, ' ').replace(/\s+/g, ' ').trim() || q;
  const types = want || 'artist,track,playlist';
  const r = await call(pid, 'GET', `/search?${new URLSearchParams({ q: clean, type: types, limit: '5' })}`);
  const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const first = (k) => (r?.[k]?.items || []).filter(Boolean);
  if (want === 'playlist' || want === 'album') {
    const it = first(`${want}s`)[0];
    if (it) return { uri: it.uri, label: `the ${want} ${it.name}` };
  }
  const artist = first('artists').find((a) => norm(a.name) === norm(clean));
  if (artist || want === 'artist') {
    const a = artist || first('artists')[0];
    if (a) return { uri: a.uri, label: a.name };
  }
  const track = first('tracks')[0];
  if (track) return { uri: track.uri, label: `${track.name} by ${track.artists.map((a) => a.name).join(' and ')}` };
  const pl = first('playlists')[0];
  if (pl) return { uri: pl.uri, label: `the playlist ${pl.name}` };
  return null;
}

/** Moves whatever the person is playing elsewhere (phone, PC) onto their Alexa player. */
async function transferTo(pid, deviceName) {
  const devs = await devices(pid);
  const d = devs.find((x) => x.name === deviceName);
  if (!d) throw new Error(`${deviceName} isn't online in Spotify yet`);
  await call(pid, 'PUT', '/me/player', { device_ids: [d.id], play: true });
}

module.exports = { seeEcho, echos, echoName, quietOthersOn, setEchos, setEchoPlaying, streamUrl, checkStream, search, transferTo, call,
  configured, publicPeople, setPeople, invite, authorizeUrl, callback, disconnect, devices, play, pause, REDIRECT };
