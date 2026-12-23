// One Spotify Connect player (go-librespot) per person, each turned into a live MP3
// stream that an Echo can play through the Alexa AudioPlayer interface.
//
//   go-librespot --(raw PCM, FIFO)--> pacer (real time, silence when idle) --> ffmpeg --> MP3 --> listeners
//
// The pacer reads the FIFO at exactly real-time speed, which also paces go-librespot
// (its writes block when the pipe is full), and fills gaps with silence so the Echo's
// stream never stalls while Spotify is paused or between tracks.
const { spawn, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const DATA = process.env.DATA_DIR || '/data';
const BIN = process.env.LIBRESPOT_BIN || 'go-librespot';
const RATE = 44100 * 2 * 2;              // bytes per second of s16le stereo 44.1 kHz
const TICK_MS = 50;
const MAX_BUFFER = RATE * 2;             // read ahead at most 2 s from the FIFO
const PRIME_BYTES = 48 * 1024;           // ~2 s of 192 kbps MP3 sent to a new listener at once (fills the Echo's buffer)
const BITRATE = process.env.STREAM_BITRATE || '192k';

const players = new Map();               // pid -> player
let nextPort = 3700;

const deviceId = (pid) => crypto.createHash('sha1').update(`family-music:${pid}`).digest('hex');

function yaml(o, ind = '') {
  return Object.entries(o).map(([k, v]) => (v && typeof v === 'object'
    ? `${ind}${k}:\n${yaml(v, `${ind}  `)}` : `${ind}${k}: ${JSON.stringify(v)}`)).join('\n');
}

class Player {
  constructor(person) {
    this.pid = person.id;
    this.name = person.name;
    this.port = nextPort++;
    this.dir = path.join(DATA, 'librespot', this.pid);
    this.fifo = `/tmp/glr-${this.pid}.pcm`;
    this.listeners = new Set();
    this.buf = [];
    this.bufLen = 0;
    this.ring = [];
    this.ringLen = 0;
    this.log = [];
    this.restarts = 0;
    this.lastAudio = 0;
  }

  note(line) {
    const s = `${new Date().toISOString().slice(11, 19)} ${line}`;
    this.log.push(s); if (this.log.length > 40) this.log.shift();
  }

  start() {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'config.yml'), `${yaml({
      log_level: 'info',
      device_name: `${this.name} (Alexa)`,
      device_type: 'speaker',
      device_id: deviceId(this.pid),
      audio_backend: 'pipe',
      audio_output_pipe: this.fifo,
      audio_output_pipe_format: 's16le',
      audio_output_pipe_wait_for_reader: true,
      bitrate: 320,
      initial_volume: 100,
      ignore_last_volume: true,
      volume_steps: 100,
      zeroconf_enabled: false,
      credentials: { type: 'device_auth' },
      server: { enabled: true, address: '127.0.0.1', port: this.port },
    })}\n`);
    try { fs.unlinkSync(this.fifo); } catch { /* none */ }
    execFileSync('mkfifo', [this.fifo]);
    // O_RDWR: never blocks on open and never sees EOF when the writer closes.
    const fd = fs.openSync(this.fifo, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    this.sock = new net.Socket({ fd, readable: true, writable: false });
    this.sock.on('data', (c) => {
      this.buf.push(c); this.bufLen += c.length; this.lastAudio = Date.now();
      if (this.bufLen > MAX_BUFFER) this.sock.pause();
    });
    this.sock.on('error', (e) => this.note(`fifo error: ${e.message}`));
    this.spawnDaemon();
    this.t0 = process.hrtime.bigint(); this.sent = 0n;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  spawnDaemon() {
    this.proc = spawn(BIN, ['--config_dir', this.dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    const onLine = (d) => String(d).split('\n').filter(Boolean).forEach((l) => {
      // Strip go-librespot's logfmt noise to the message; keep pairing lines whole.
      const msg = (l.match(/msg="([^"]*)"/) || [])[1] || l;
      this.note(msg.slice(0, 200));
    });
    this.proc.stdout.on('data', onLine);
    this.proc.stderr.on('data', onLine);
    this.proc.on('exit', (code) => {
      this.note(`player exited (${code}), restarting`);
      this.restarts += 1;
      if (!this.stopping) setTimeout(() => this.spawnDaemon(), Math.min(30000, 2000 * this.restarts));
    });
  }

  /** Moves exactly real-time worth of PCM (or silence) into the encoder. */
  tick() {
    const due = (process.hrtime.bigint() - this.t0) * BigInt(RATE) / 1000000000n;
    let need = Number(due - this.sent) & ~3;
    if (need <= 0) return;
    if (need > RATE) { this.sent = due - BigInt(RATE / 10); need = RATE / 10 & ~3; } // fell behind (e.g. GC): skip ahead
    const out = Buffer.alloc(need);      // zero-filled = silence
    let off = 0;
    while (off < need && this.buf.length) {
      const c = this.buf[0];
      const n = Math.min(c.length, need - off);
      c.copy(out, off, 0, n); off += n;
      if (n === c.length) this.buf.shift(); else this.buf[0] = c.subarray(n);
      this.bufLen -= n;
    }
    this.sent += BigInt(need);
    if (this.bufLen < MAX_BUFFER / 2 && this.sock.isPaused()) this.sock.resume();
    if (this.enc) this.enc.stdin.write(out);
  }

  startEncoder() {
    if (this.enc) return;
    this.enc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0',
      '-c:a', 'libmp3lame', '-b:a', BITRATE, '-f', 'mp3', 'pipe:1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.enc.stdin.on('error', () => {});
    this.enc.stderr.on('data', (d) => this.note(`ffmpeg: ${String(d).trim().slice(0, 160)}`));
    this.enc.stdout.on('data', (c) => {
      this.ring.push(c); this.ringLen += c.length;
      while (this.ringLen - this.ring[0].length > PRIME_BYTES) this.ringLen -= this.ring.shift().length;
      for (const res of this.listeners) {
        if (res.writableLength > 1024 * 1024) { res.destroy(); continue; } // listener stuck
        res.write(c);
      }
    });
    this.enc.on('exit', () => { this.enc = null; this.ring = []; this.ringLen = 0; });
  }

  stopEncoderSoon() {
    clearTimeout(this.encTimer);
    this.encTimer = setTimeout(() => { if (!this.listeners.size && this.enc) this.enc.stdin.end(); }, 60000);
  }

  /** Attaches an HTTP response as a listener of the live MP3 stream. */
  listen(req, res) {
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'no-store', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    if (req.method === 'HEAD') return res.end();
    this.startEncoder();
    clearTimeout(this.encTimer);
    for (const c of this.ring) res.write(c);
    this.listeners.add(res);
    this.note(`listener +1 (${this.listeners.size}) ${req.get('user-agent') || ''}`.slice(0, 160));
    const done = () => {
      if (!this.listeners.delete(res)) return;
      this.note(`listener -1 (${this.listeners.size})`);
      if (!this.listeners.size) this.stopEncoderSoon();
    };
    res.on('close', done); req.on('close', done);
  }

  /** Restarts go-librespot (e.g. for a fresh pairing code); the exit handler respawns it. */
  restart() { this.restarts = 0; this.note('restart requested'); this.proc?.kill(); }

  async api(method, p, body) {
    const res = await fetch(`http://127.0.0.1:${this.port}${p}`, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 204) return null;
    const text = await res.text();
    if (!res.ok) { const e = new Error(`player ${p} ${res.status}: ${text.slice(0, 160)}`); e.status = res.status; throw e; }
    try { return text ? JSON.parse(text) : null; } catch { return text; }
  }

  /** Signed-in state, pairing code if waiting, and what is playing. */
  async info() {
    const out = { pid: this.pid, deviceName: `${this.name} (Alexa)`, deviceId: deviceId(this.pid), listeners: this.listeners.size,
      audio: Date.now() - this.lastAudio < 3000, log: this.log.slice(-12) };
    try {
      out.ready = (await this.api('GET', '/'))?.playback_ready ?? false;
      out.pairing = await this.api('GET', '/auth/code').catch(() => null);
      const st = await this.api('GET', '/status').catch(() => null);
      if (st) {
        out.username = st.username || '';
        out.playing = st.track ? { name: st.track.name, artists: (st.track.artist_names || []).join(', '), paused: st.paused, stopped: st.stopped } : null;
      }
    } catch (e) { out.error = e.message; }
    return out;
  }
}

/** Starts a player for every person (and stops players for removed people). */
function sync(people) {
  const ids = new Set(people.map((p) => p.id));
  for (const [pid, pl] of players) {
    if (!ids.has(pid)) { pl.stopping = true; clearInterval(pl.timer); pl.proc?.kill(); pl.enc?.kill(); players.delete(pid); }
  }
  people.forEach((p) => {
    if (players.has(p.id)) return;
    const pl = new Player(p);
    players.set(p.id, pl);
    try { pl.start(); } catch (e) { pl.note(`start failed: ${e.message}`); }
  });
}

module.exports = { sync, get: (pid) => players.get(pid), all: () => [...players.values()], deviceId };
