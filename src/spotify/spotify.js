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
  db.people ||= []; db.invites ||= {}; db.devices ||= {};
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
  for (const [dev, pid] of Object.entries(db.devices)) if (!seen.has(pid)) delete db.devices[dev];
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

module.exports = { configured, publicPeople, setPeople, invite, authorizeUrl, callback, disconnect, devices, play, pause, REDIRECT };
