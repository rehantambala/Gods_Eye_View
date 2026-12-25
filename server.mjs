// Production server: serves the built app from ./dist and proxies the live data feeds.
//
//   GET  /api/tle?groups=stations,starlink   CelesTrak GP elements (OMM JSON), cached 2 h
//   GET  /api/aircraft                       OpenSky state vectors (adsb.lol fallback), cached 10 s
//   GET  /api/ships                          AIS positions: aisstream.io worldwide (needs AISSTREAM_KEY) and
//                                            Fintraffic Digitraffic for the Baltic (no key; CC BY 4.0), cached 30 s
//   POST /api/command                        assistant relay for the command console (optional; see llm.mjs)
//
// Environment: HOST (default 127.0.0.1: this computer only; 0.0.0.0 to publish), PORT, AISSTREAM_KEY, OPENSKY_CLIENT_ID, OPENSKY_CLIENT_SECRET
// Assistant:   LLM_PROVIDER (ollama | groq | openrouter | gemini | anthropic | openai | none), LLM_API_KEY, LLM_MODEL,
//              LLM_BASE_URL, LLM_TOOLS (compact | all). Provider keys GROQ_API_KEY, GEMINI_API_KEY,
//              OPENROUTER_API_KEY and ANTHROPIC_API_KEY are also recognised.
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import WebSocket from 'ws';
import { resolveProvider, relay, relayStream, reachable } from './llm.mjs';

// settings from .env, when there is one; variables already set win. GEV_ENV=none ignores the file.
if (process.env.GEV_ENV !== 'none') for (const f of ['.env.local', '.env']) try { process.loadEnvFile(fileURLToPath(new URL('./' + f, import.meta.url))); } catch { /* not there */ }

const PORT = Number(process.env.PORT || 8787), HOST = process.env.HOST || '127.0.0.1';
const LOCAL = /^(127\.|localhost$|::1$)/.test(HOST);
// Upstream bases are configurable so the test suite can substitute local mock services.
const UP = {
  celestrak: process.env.CELESTRAK_BASE || 'https://celestrak.org',
  opensky: process.env.OPENSKY_BASE || 'https://opensky-network.org',
  adsb: process.env.ADSB_BASE || 'https://api.adsb.lol',
  digitraffic: process.env.DIGITRAFFIC_BASE || 'https://meri.digitraffic.fi',
};
const DIST = process.env.DIST_DIR || fileURLToPath(new URL('./dist/', import.meta.url));
const UA = { 'User-Agent': 'gods-eye-view/1.0 (+https://github.com/rehantambala)' };

const cache = new Map(), pending = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  // several pages asking at once share one download; a slow one is answered from the last copy meanwhile
  let p = pending.get(key);
  if (!p) { p = fn().then((v) => { cache.set(key, { t: Date.now(), v }); return v; }).finally(() => pending.delete(key)); pending.set(key, p); }
  if (hit && Date.now() - hit.t < ttlMs * 5) { p.catch(() => {}); return hit.v; }
  return p;
}

// ---------- satellites ----------
// CelesTrak refuses repeated downloads, so each group is also kept on disk: a restart does not fetch it again, and
// a refusal falls back to the last good copy. Off when the base is overridden (tests), unless GEV_CACHE names a folder.
const STORE = process.env.GEV_CACHE || (process.env.CELESTRAK_BASE ? '' : fileURLToPath(new URL('./node_modules/.cache/gods-eye-view/', import.meta.url)));
const TLE_TTL = 2 * 3600e3, TLE_KEEP = 14 * 86400e3, TLE_PAUSE = 30 * 60e3;
const refusedAt = new Map();   // group → when it was last refused
async function tleGroup(g) {
  const file = STORE && join(STORE, `tle-${g}.json`);
  let old = null;
  if (file) try { old = JSON.parse(await readFile(file, 'utf8')); } catch { /* none yet */ }
  if (old && Date.now() - old.t < TLE_TTL) return old.rows;
  try {
    if (Date.now() - (refusedAt.get(g) || 0) < TLE_PAUSE) throw new Error('CelesTrak refused recently; waiting before asking again');
    const r = await fetch(`${UP.celestrak}/NORAD/elements/gp.php?GROUP=${encodeURIComponent(g)}&FORMAT=json`, { headers: UA, signal: AbortSignal.timeout(20000) });
    if (r.status === 403) refusedAt.set(g, Date.now());
    if (!r.ok) throw new Error('CelesTrak HTTP ' + r.status);
    const rows = await r.json();
    if (file && rows.length) try { await mkdir(STORE, { recursive: true }); await writeFile(file, JSON.stringify({ t: Date.now(), rows })); } catch { /* read-only disk */ }
    return rows;
  } catch (e) {
    if (old && Date.now() - old.t < TLE_KEEP) return old.rows;
    throw e;
  }
}
const GROUP_CLASS = {
  stations: 'station', visual: 'other', starlink: 'starlink', oneweb: 'oneweb', iridium: 'comms', 'iridium-NEXT': 'comms',
  'gps-ops': 'nav', galileo: 'nav', 'glo-ops': 'nav', beidou: 'nav', geo: 'geo', weather: 'weather', resource: 'eo',
  science: 'science', 'cosmos-2251-debris': 'debris', 'iridium-33-debris': 'debris', active: 'other',
};
async function tle(groups) {
  const byId = new Map(); let failed = null;
  const known = [...new Set(groups)].filter((g) => Object.hasOwn(GROUP_CLASS, g)), got = new Map(), queue = known.slice();
  const load = async () => { for (let g; (g = queue.shift());) got.set(g, await cached('tle:' + g, STORE ? 10 * 60e3 : TLE_TTL, () => tleGroup(g)).catch((e) => { failed = e; return []; })); };   // still fetch and keep the other groups
  await Promise.all([load(), load(), load()]);
  for (const g of known) {
    const rows = got.get(g);
    for (const o of rows) {
      const prev = byId.get(o.NORAD_CAT_ID);
      // the most specific group wins (e.g. a Starlink in "visual" stays "starlink")
      if (!prev || prev.cls === 'other') byId.set(o.NORAD_CAT_ID, { ...o, cls: GROUP_CLASS[g] });
    }
  }
  if (failed) throw failed;   // an incomplete catalogue would hide satellites: the page uses its own instead
  return [...byId.values()];
}

// ---------- aircraft ----------
let openskyToken = null;
async function openskyAuth() {
  if (!process.env.OPENSKY_CLIENT_ID) return null;
  if (openskyToken && openskyToken.exp > Date.now()) return openskyToken.v;
  const r = await fetch('https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: process.env.OPENSKY_CLIENT_ID, client_secret: process.env.OPENSKY_CLIENT_SECRET }),
  });
  if (!r.ok) return null;
  const j = await r.json();
  openskyToken = { v: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return openskyToken.v;
}
// OpenSky allows about 100 full downloads a day without an account, so it is asked once a minute and left alone after a refusal
let openskyWait = 0;
async function aircraft() {
  return cached('aircraft', process.env.OPENSKY_CLIENT_ID ? 15e3 : 60e3, async () => {
    try {
      if (Date.now() < openskyWait) throw new Error('OpenSky daily limit reached');
      const tok = await openskyAuth();
      const r = await fetch(`${UP.opensky}/api/states/all`, { signal: AbortSignal.timeout(12000), headers: { ...UA, ...(tok ? { Authorization: 'Bearer ' + tok } : {}) } });
      if (r.status === 429) openskyWait = Date.now() + Math.min(6 * 3600, Math.max(300, Number(r.headers.get('x-rate-limit-retry-after-seconds')) || 1800)) * 1000;
      if (!r.ok) throw new Error('OpenSky HTTP ' + r.status);
      const j = await r.json();
      return (j.states || []).filter((s) => s[5] != null && s[6] != null).map((s) => ({
        id: s[0], callsign: (s[1] || '').trim(), country: s[2], lon: s[5], lat: s[6],
        altFt: s[7] != null ? s[7] * 3.28084 : null, onGround: s[8], gsKt: s[9] != null ? s[9] * 1.94384 : null, track: s[10],
      }));
    } catch (e) {
      // fallback: adsb.lol community feed, sampled around a set of hubs
      const hubs = [[51.5, -0.1], [40.7, -74], [34, -118], [25.2, 55.3], [19, 73], [28.6, 77.2], [1.35, 104], [35.7, 139.7], [48.9, 2.4], [-23.5, -46.6]];
      const seen = new Map();
      const hub = async ([la, lo]) => {
        try {
          const r = await fetch(`${UP.adsb}/v2/lat/${la}/lon/${lo}/dist/250`, { headers: UA, signal: AbortSignal.timeout(8000) });
          if (!r.ok) return;
          for (const a of (await r.json()).ac || []) {
            if (a.lat == null) continue;
            seen.set(a.hex, { id: a.hex, callsign: (a.flight || '').trim(), lat: a.lat, lon: a.lon, altFt: typeof a.alt_baro === 'number' ? a.alt_baro : 0, gsKt: a.gs, track: a.track, onGround: a.alt_baro === 'ground' });
          }
        } catch { /* skip hub */ }
      };
      const left = hubs.slice(), next = async () => { while (left.length) await hub(left.shift()); };
      await Promise.all([next(), next(), next(), next()]);
      if (!seen.size) throw e;
      return [...seen.values()];
    }
  });
}

// ---------- ships (AIS relay) ----------
const ships = new Map();
const AIS_ENDS = Date.UTC(2027, 0, 1);   // announced on aisstream.io; AISSTREAM_BASE can name a compatible replacement
let aisTries = 0, aisProblem = '';
function startAis() {
  if (!process.env.AISSTREAM_KEY) return console.log('AISSTREAM_KEY not set: live vessels come from the Baltic feed only.');
  if (!process.env.AISSTREAM_BASE && Date.now() > AIS_ENDS) { aisProblem = 'aisstream.io closed on 31 December 2026'; return console.log(aisProblem + '; live vessels come from the Baltic feed only.'); }
  const ws = new WebSocket(process.env.AISSTREAM_BASE || 'wss://stream.aisstream.io/v0/stream');
  let heard = false;
  ws.on('open', () => ws.send(JSON.stringify({ APIKey: process.env.AISSTREAM_KEY, BoundingBoxes: [[[-90, -180], [90, 180]]], FilterMessageTypes: ['PositionReport', 'ShipStaticData'] })));
  ws.on('message', (buf) => {
    try {
      const m = JSON.parse(buf);
      if (m.error) { if (aisProblem !== m.error) console.warn('aisstream.io refused:', m.error); aisProblem = String(m.error).slice(0, 200); return; }
      heard = true;
      if (aisProblem || aisTries) { aisProblem = ''; aisTries = 0; }
      const mmsi = m.MetaData?.MMSI; if (!mmsi) return;
      const cur = ships.get(mmsi) || { mmsi };
      if (m.MessageType === 'PositionReport') {
        const p = m.Message.PositionReport;
        Object.assign(cur, { lat: p.Latitude, lon: p.Longitude, sog: p.Sog, cog: p.Cog, t: Date.now(), name: (m.MetaData.ShipName || cur.name || '').trim() });
      } else if (m.MessageType === 'ShipStaticData') {
        const s = m.Message.ShipStaticData;
        cur.name = (s.Name || cur.name || '').trim(); cur.type = shipType(s.Type);
      }
      ships.set(mmsi, cur);
    } catch { /* ignore malformed frames */ }
  });
  ws.on('close', () => {
    if (!aisProblem && !heard) { aisProblem = 'the worldwide ship feed (aisstream.io) closed the connection without sending data'; console.warn(aisProblem); }
    setTimeout(startAis, Math.min(300, 5 * 2 ** aisTries++) * 1000);
  });
  ws.on('error', (e) => console.warn('AIS', e.message));
}
const shipType = (t) => (t >= 80 && t < 90 ? 'Tanker' : t >= 70 && t < 80 ? 'Cargo' : t >= 60 && t < 70 ? 'Passenger' : t === 30 ? 'Fishing' : t >= 40 && t < 50 ? 'High-speed craft' : 'Vessel');
setInterval(() => { const cut = Date.now() - 30 * 60e3; for (const [k, v] of ships) if (!v.t || v.t < cut) ships.delete(k); }, 60e3);

// Fintraffic Digitraffic: live AIS for Finnish and nearby Baltic waters, free and without a key.
// Data: Fintraffic / digitraffic.fi, licence CC BY 4.0. Compression is mandatory; the header identifies the app.
const DT_HEADERS = { ...UA, 'Digitraffic-User': 'gods-eye-view', 'Accept-Encoding': 'gzip' };
async function digitraffic() {
  if (process.env.DIGITRAFFIC === 'off') return [];
  const meta = await cached('dt:vessels', 3600e3, async () => {
    const r = await fetch(`${UP.digitraffic}/api/ais/v1/vessels`, { headers: DT_HEADERS });
    if (!r.ok) throw new Error('Digitraffic vessels HTTP ' + r.status);
    const m = new Map();
    for (const v of await r.json()) m.set(v.mmsi, v);
    return m;
  }).catch(() => new Map());
  return cached('dt:locations', 30e3, async () => {
    const r = await fetch(`${UP.digitraffic}/api/ais/v1/locations`, { headers: DT_HEADERS });
    if (!r.ok) throw new Error('Digitraffic locations HTTP ' + r.status);
    const j = await r.json(), cut = Date.now() - 30 * 60e3, out = [];
    for (const f of j.features || []) {
      const p = f.properties || {}, c = (f.geometry && f.geometry.coordinates) || [];
      const mmsi = f.mmsi ?? p.mmsi, t = p.timestampExternal ?? 0;
      if (mmsi == null || !isFinite(c[0]) || !isFinite(c[1]) || (t && t < cut)) continue;
      const m = meta.get(mmsi) || {};
      out.push({ mmsi, lat: c[1], lon: c[0], sog: p.sog, cog: p.cog, heading: p.heading === 511 ? null : p.heading, name: (m.name || '').trim(), type: shipType(m.shipType), destination: (m.destination || '').trim() || undefined, t, source: 'digitraffic' });
    }
    return out;
  });
}
async function allShips() {
  const merged = new Map();
  try { for (const v of await digitraffic()) merged.set(v.mmsi, v); } catch (e) { console.warn('Digitraffic', e.message); }
  for (const v of ships.values()) if (v.lat != null) merged.set(v.mmsi, { ...v, source: 'aisstream' });
  return [...merged.values()];
}

// ---------- command relay ----------
// The relay spends the server owner's API key, so it is limited: fixed model and token budget,
// validated message shapes, a body-size cap and a per-address rate limit.
const COMMAND_LIMIT = Number(process.env.COMMAND_RATE || 60);      // requests per address per window
const MAX_BODY = 12e6;   // four pictures of about 1,500 pixels, with the conversation
const COMMAND_WINDOW = Number(process.env.COMMAND_WINDOW_S || 600) * 1000;
const COMMAND_TOTAL = Number(process.env.COMMAND_TOTAL || COMMAND_LIMIT * 5);   // for all addresses together, so a forged address cannot drain the key
const buckets = new Map(), everyone = { n: 0, t: Date.now() };
function allow(ip) {
  const now = Date.now(), b = buckets.get(ip) || { n: 0, t: now };
  if (now - b.t > COMMAND_WINDOW) { b.n = 0; b.t = now; }
  b.n++; buckets.set(ip, b);
  if (now - everyone.t > COMMAND_WINDOW) { everyone.n = 0; everyone.t = now; }
  if (b.n <= COMMAND_LIMIT && ++everyone.n > COMMAND_TOTAL) return Math.ceil((everyone.t + COMMAND_WINDOW - now) / 1000);
  return b.n <= COMMAND_LIMIT ? 0 : Math.ceil((b.t + COMMAND_WINDOW - now) / 1000);
}
setInterval(() => { const cut = Date.now() - COMMAND_WINDOW; for (const [k, b] of buckets) if (b.t < cut) buckets.delete(k); }, 60e3).unref();
const BLOCK_TYPES = new Set(['text', 'image', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking']);   // thinking must be returned unchanged between tool calls
function validMessages(m) {
  if (!Array.isArray(m) || !m.length || m.length > 40) return false;
  return m.every((x) => x && (x.role === 'user' || x.role === 'assistant') &&
    (typeof x.content === 'string' ? x.content.length <= 300000 : Array.isArray(x.content) && x.content.length <= 16 && x.content.every((c) => c && BLOCK_TYPES.has(c.type) && (c.type !== 'image' || (c.source?.type === 'base64' && /^image\/(jpeg|png|webp|gif)$/.test(c.source.media_type) && typeof c.source.data === 'string')))));
}
const PROVIDER = resolveProvider();
if (!PROVIDER) console.log('No assistant configured: commands are understood by the built-in interpreter only.');
else if (PROVIDER.problem) console.warn(`Assistant ${PROVIDER.label} is not usable: ${PROVIDER.problem}.`);
else console.log(`Assistant: ${PROVIDER.label}, model ${PROVIDER.model} (${PROVIDER.cost}).`);
const usable = () => PROVIDER && !PROVIDER.problem;
async function command(body, emit, signal) {
  if (!usable()) return { status: 501, json: { error: PROVIDER ? PROVIDER.problem : 'no assistant configured' } };
  if (!validMessages(body.messages)) return { status: 400, json: { error: 'messages must be 1-40 user/assistant turns' } };
  const tools = (Array.isArray(body.tools) ? body.tools.slice(0, 16) : []).map((t) => ({ name: String(t.name).slice(0, 64), description: String(t.description || '').slice(0, 1024), input_schema: t.inputSchema || { type: 'object', properties: {} } }));
  signal = AbortSignal.any([AbortSignal.timeout(120000), ...(signal ? [signal] : [])]);
  try {
    const ask = { system: String(body.system || '').slice(0, 20000), messages: body.messages, tools };
    return emit ? await relayStream(PROVIDER, ask, emit, { signal }) : await relay(PROVIDER, ask);
  } catch (e) {
    return { status: 502, json: { error: `${PROVIDER.label} could not be reached: ${e.message}` } };
  }
}

// ---------- http ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
// The page may load code only from this server, and may talk only to the services it uses
const CSP = ["default-src 'self'", "script-src 'self'", "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'", "font-src 'self' data:", "img-src 'self' data: blob: https://*.wikimedia.org https://*.wikipedia.org",
  "connect-src 'self' data: https://*.wikipedia.org https://api.open-meteo.com", "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'self'"].join('; ');
const SECURITY = { 'content-security-policy': CSP, 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'SAMEORIGIN', 'permissions-policy': 'camera=(), geolocation=(self), microphone=(self)' };
const send = (res, status, data, type = 'application/json', extra = {}) => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...SECURITY, ...extra });
  res.end(type === 'application/json' ? JSON.stringify(data) : data);
};
const clientIp = (req) => (process.env.TRUST_PROXY ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '') || req.socket.remoteAddress;
/** Other websites open in the same browser must not be able to use this server, or the keys behind it. */
function foreign(req) {
  const host = String(req.headers.host || ''), name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (LOCAL && !/^(localhost|127\.\d+\.\d+\.\d+|::1)$/.test(name)) return true;   // DNS rebinding
  if (req.headers['sec-fetch-site'] === 'cross-site' && req.method !== 'GET') return true;
  const o = req.headers.origin; if (!o) return false;
  try { return new URL(o).host !== host; } catch { return true; }
}
const started = Date.now();

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (foreign(req)) return send(res, 403, { error: 'requests from other sites are not allowed' });
    if (url.pathname === '/api/tle') return send(res, 200, await tle((url.searchParams.get('groups') || 'stations').split(',')));
    if (url.pathname === '/api/aircraft') return send(res, 200, await aircraft());
    if (url.pathname === '/api/ships') return send(res, 200, await allShips());
    if (url.pathname === '/api/health') return send(res, 200, { ok: true, uptime_s: Math.round((Date.now() - started) / 1000), ships: ships.size, ais: !!process.env.AISSTREAM_KEY, ais_problem: aisProblem || undefined, ship_sources: [...(process.env.DIGITRAFFIC === 'off' ? [] : ['digitraffic']), ...(process.env.AISSTREAM_KEY ? ['aisstream'] : [])], assistant: !!(usable() && (await reachable(PROVIDER))), provider: PROVIDER ? PROVIDER.label : null, ...(PROVIDER && PROVIDER.problem ? { assistant_problem: PROVIDER.problem } : {}) });
    if (url.pathname === '/api/command') {
      if (req.method !== 'POST') return send(res, 405, { error: 'POST only' }, 'application/json', { allow: 'POST' });
      const wait = allow(clientIp(req));
      if (wait) return send(res, 429, { error: 'Too many commands; try again later.' }, 'application/json', { 'retry-after': String(wait) });
      let raw = ''; req.setEncoding('utf8');   // whole characters only, however the bytes are split
      for await (const c of req) { raw += c; if (raw.length > MAX_BODY) return send(res, 413, { error: 'request too large' }); }
      let body;
      try { body = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'invalid JSON' }); }
      if (body.stream === true && usable()) {
        // one JSON object per line: { text } as the answer is written, then { message } or { error, status }
        const stop = new AbortController(); res.on('close', () => stop.abort());
        const line = (o) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(o) + '\n'); };
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no', ...SECURITY });
        const out = await command(body, (text) => line({ text }), stop.signal);
        line(out.status === 200 ? { message: out.json } : { error: typeof out.json.error === 'string' ? out.json.error : 'the assistant failed', status: out.status });
        return res.end();
      }
      const out = await command(body);
      return send(res, out.status, out.json);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'GET only' }, 'application/json', { allow: 'GET, HEAD' });
    let p; try { p = normalize(join(DIST, decodeURIComponent(url.pathname))); } catch { return send(res, 400, { error: 'bad address' }); }
    if (!p.startsWith(DIST)) return send(res, 403, { error: 'forbidden' });
    if (!(await stat(p).catch(() => null))?.isFile()) p = join(DIST, 'index.html');
    // hashed build assets never change, so they can be cached for a year
    const immutable = /\/assets\/.+-[A-Za-z0-9_-]{8,}\.(js|css|woff2|png|svg|jpg)$|\/textures\/[\w-]+-8k\.jpg$/.test(p);
    send(res, 200, await readFile(p), TYPES[extname(p)] || 'application/octet-stream', immutable ? { 'cache-control': 'public, max-age=31536000, immutable' } : {});
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}).listen(PORT, HOST, () => console.log(`God's Eye View on http://localhost:${PORT}`));

startAis();
