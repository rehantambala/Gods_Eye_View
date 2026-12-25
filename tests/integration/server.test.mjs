// Integration tests for server.mjs against local mock upstream services.
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));   // decoded, so folders with spaces work
const hits = [];
let mode = { opensky: 'ok' }, lastAnthropicBody = null, lastChatBody = null;
const OMM = (id, name) => ({ OBJECT_NAME: name, NORAD_CAT_ID: id, EPOCH: '2026-10-24T00:00:00', MEAN_MOTION: 15.5, ECCENTRICITY: 0.0005, INCLINATION: 51.6, RA_OF_ASC_NODE: 10, ARG_OF_PERICENTER: 20, MEAN_ANOMALY: 30, BSTAR: 0.0001, MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0 });
const mock = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); hits.push(u.pathname + u.search);
  const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (u.pathname === '/NORAD/elements/gp.php') {
    const g = u.searchParams.get('GROUP');
    if (g === 'stations') return json(200, [OMM(25544, 'ISS (ZARYA)'), OMM(48274, 'CSS (TIANHE)')]);
    if (g === 'visual') return json(200, [OMM(25544, 'ISS (ZARYA)'), OMM(20580, 'HST')]);
    if (g === 'starlink') return json(200, [OMM(44713, 'STARLINK-1007')]);
    return json(404, { error: 'no group' });
  }
  if (u.pathname === '/api/states/all') {
    if (mode.opensky === 'down') return json(503, { error: 'down' });
    return json(200, { time: 1, states: [
      ['abc123', 'BAW12  ', 'United Kingdom', 1, 1, -0.45, 51.47, 10668, false, 230, 90, 0],
      ['def456', 'AIC101 ', 'India', 1, 1, 78.43, 17.24, 0, true, 0, 0, 0],
      ['nopos1', 'X', 'Nowhere', 1, 1, null, null, null, false, null, null, 0],
    ] });
  }
  if (u.pathname.startsWith('/v2/lat/')) return json(200, { ac: [{ hex: 'aa11', flight: 'UAE5 ', lat: 25.2, lon: 55.3, alt_baro: 35000, gs: 480, track: 270 }, { hex: 'bb22', flight: 'GND1', lat: 25.25, lon: 55.36, alt_baro: 'ground', gs: 5, track: 0 }] });
  if (u.pathname === '/v1/messages') {
    let raw = ''; for await (const c of req) raw += c; lastAnthropicBody = { headers: req.headers, body: JSON.parse(raw) };
    return json(200, { content: [{ type: 'text', text: 'Mock reply.' }] });
  }
  if (u.pathname === '/v1/chat/completions') {
    let raw = ''; for await (const c of req) raw += c; lastChatBody = { headers: req.headers, body: JSON.parse(raw) };
    const last = lastChatBody.body.messages[lastChatBody.body.messages.length - 1];
    if (last.role === 'tool') return json(200, { choices: [{ message: { role: 'assistant', content: 'Free reply: ' + JSON.parse(last.content).reply } }] });
    return json(200, { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_command', arguments: '{"command":"track the ISS"}' } }] } }] });
  }
  if (u.pathname === '/api/ais/v1/vessels') {
    hits.push('dt-headers:' + req.headers['digitraffic-user'] + ':' + req.headers['accept-encoding']);
    return json(200, [{ mmsi: 230000001, name: 'VIKING GRACE ', shipType: 60, destination: 'TURKU' }, { mmsi: 230000002, name: 'ARKADIA', shipType: 80 }]);
  }
  if (u.pathname === '/api/ais/v1/locations') {
    if (mode.digitraffic === 'down') return json(503, {});
    const now = Date.now();
    return json(200, { type: 'FeatureCollection', features: [
      { mmsi: 230000001, type: 'Feature', geometry: { type: 'Point', coordinates: [22.25, 60.43] }, properties: { mmsi: 230000001, sog: 18.4, cog: 245.1, heading: 246, navStat: 0, timestampExternal: now - 60e3 } },
      { mmsi: 230000002, type: 'Feature', geometry: { type: 'Point', coordinates: [24.95, 60.15] }, properties: { mmsi: 230000002, sog: 0, cog: 0, heading: 511, timestampExternal: now - 120e3 } },
      { mmsi: 230000003, type: 'Feature', geometry: { type: 'Point', coordinates: [25.0, 60.0] }, properties: { mmsi: 230000003, sog: 9, cog: 90, heading: 90, timestampExternal: now - 3 * 3600e3 } },
      { mmsi: 230000004, type: 'Feature', geometry: null, properties: { mmsi: 230000004 } },
    ] });
  }
  if (u.pathname === '/v1/models') return json(200, { data: [{ id: 'qwen2.5:7b' }] });
  json(404, {});
});
const servers = [];
async function startApp(env) {
  const probe = http.createServer(); await new Promise((r) => probe.listen(0, r)); const port = probe.address().port; await new Promise((r) => probe.close(r));   // a free port
  return new Promise((resolve, reject) => {
    const dist = mkdtempSync(join(tmpdir(), 'gev-dist-'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>GEV TEST INDEX</title>');
    writeFileSync(join(dist, 'app.js'), 'console.log(1)');
    const base = `http://127.0.0.1:${mock.address().port}`;
    const p = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), DIST_DIR: dist + '/', CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, ANTHROPIC_BASE: base, DIGITRAFFIC_BASE: base, ...env } });
    servers.push(p);
    let out = '';
    p.stdout.on('data', (d) => { out += d; if (out.includes('localhost:' + port)) resolve(`http://127.0.0.1:${port}`); });
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (c) => reject(new Error('server exited ' + c + ': ' + out)));
    setTimeout(() => reject(new Error('server did not start: ' + out)), 8000);
  });
}
let app;
before(async () => { await new Promise((r) => mock.listen(0, '127.0.0.1', r)); app = await startApp({}); });
after(() => { servers.forEach((p) => p.kill()); mock.close(); });

test('serves the built client and its assets', async () => {
  const r = await fetch(app + '/');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/html/); assert.match(await r.text(), /GEV TEST INDEX/);
  const js = await fetch(app + '/app.js'); assert.equal(js.status, 200); assert.match(js.headers.get('content-type'), /javascript/);
});
test('unknown paths fall back to the client (single-page routing)', async () => {
  assert.match(await (await fetch(app + '/some/route')).text(), /GEV TEST INDEX/);
});
test('path traversal cannot read files outside the build', async () => {
  for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/%2e%2e/etc/passwd']) {
    const r = await fetch(app + p); const t = await r.text();
    assert.ok(!/"name"\s*:\s*"gods-eye-view"/.test(t) && !/root:/.test(t), `${p} leaked content`);
  }
});
test('satellite groups are merged, de-duplicated and classified', async () => {
  const r = await fetch(app + '/api/tle?groups=visual,stations,starlink,not-a-group');
  assert.equal(r.status, 200);
  const list = await r.json();
  const byId = Object.fromEntries(list.map((o) => [o.NORAD_CAT_ID, o]));
  assert.equal(list.length, 4, 'ISS appears once');
  assert.equal(byId[25544].cls, 'station', 'specific group wins over "visual"');
  assert.equal(byId[20580].cls, 'other'); assert.equal(byId[44713].cls, 'starlink');
  assert.ok(!hits.some((h) => h.includes('not-a-group')), 'unknown groups are never requested upstream');
});
test('satellite catalogue is cached between requests', async () => {
  const before = hits.filter((h) => h.includes('gp.php')).length;
  await fetch(app + '/api/tle?groups=stations'); await fetch(app + '/api/tle?groups=stations');
  assert.equal(hits.filter((h) => h.includes('gp.php')).length, before, 'no new upstream calls');
});
test('aircraft state vectors are converted to feet and knots', async () => {
  const list = await (await fetch(app + '/api/aircraft')).json();
  assert.equal(list.length, 2, 'positions without coordinates are dropped');
  const baw = list.find((a) => a.id === 'abc123');
  assert.equal(baw.callsign, 'BAW12');
  assert.ok(Math.abs(baw.altFt - 35000) < 1, `altitude ${baw.altFt} ft`);
  assert.ok(Math.abs(baw.gsKt - 447.1) < 0.5, `speed ${baw.gsKt} kn`);
  assert.equal(list.find((a) => a.id === 'def456').onGround, true);
});
test('aircraft fall back to adsb.lol when OpenSky is unavailable', async () => {
  mode.opensky = 'down';
  const app2 = await startApp({});
  const list = await (await fetch(app2 + '/api/aircraft')).json();
  assert.ok(list.some((a) => a.id === 'aa11' && a.callsign === 'UAE5' && a.altFt === 35000), 'fallback data used');
  assert.equal(list.find((a) => a.id === 'bb22').onGround, true, '"ground" altitude means on the ground');
  mode.opensky = 'ok';
});
test('ships: live Baltic vessels from Digitraffic without any key', async () => {
  const list = await (await fetch(app + '/api/ships')).json();
  assert.deepEqual(list.map((v) => v.mmsi).sort(), [230000001, 230000002], 'stale reports and missing positions are dropped');
  const a = list.find((v) => v.mmsi === 230000001), b = list.find((v) => v.mmsi === 230000002);
  assert.equal(a.name, 'VIKING GRACE'); assert.equal(a.type, 'Passenger'); assert.equal(a.lat, 60.43); assert.equal(a.lon, 22.25); assert.equal(a.sog, 18.4); assert.equal(a.source, 'digitraffic');
  assert.equal(b.type, 'Tanker'); assert.equal(b.heading, null, 'heading 511 means not available');
  assert.ok(hits.includes('dt-headers:gods-eye-view:gzip'), 'identifies the app and asks for compression, as Digitraffic requires');
  const h = await (await fetch(app + '/api/health')).json();
  assert.deepEqual(h.ship_sources, ['digitraffic']);
});
test('ships: a Digitraffic outage gives an empty list, not an error', async () => {
  mode.digitraffic = 'down';
  const appD = await startApp({});
  const r = await fetch(appD + '/api/ships');
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), []);
  mode.digitraffic = 'ok';
  const appOff = await startApp({ DIGITRAFFIC: 'off' });
  assert.deepEqual(await (await fetch(appOff + '/api/ships')).json(), []);
});
test('command relay refuses without an API key', async () => {
  const r = await fetch(app + '/api/command', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) });
  assert.equal(r.status, 501);
});
test('command relay forwards tools in the Messages API shape', async () => {
  const app3 = await startApp({ ANTHROPIC_API_KEY: 'test-key', ANTHROPIC_MODEL: 'claude-haiku-5-5' });
  const r = await fetch(app3 + '/api/command', { method: 'POST', body: JSON.stringify({ system: 'S', messages: [{ role: 'user', content: 'fly to london' }], tools: [{ name: 'fly_to', description: 'd', inputSchema: { type: 'object', properties: { place: { type: 'string' } } } }, { name: 'get_status', description: 'd' }] }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).content[0].text, 'Mock reply.');
  const { headers, body } = lastAnthropicBody;
  assert.equal(headers['x-api-key'], 'test-key'); assert.equal(headers['anthropic-version'], '2023-06-01');
  assert.equal(body.model, 'claude-haiku-5-5'); assert.equal(body.system, 'S');
  assert.deepEqual(body.tools[0].input_schema.properties.place, { type: 'string' });
  assert.deepEqual(body.tools[1].input_schema, { type: 'object', properties: {} }, 'missing schema becomes an empty object schema');
});
test('upstream failures return 502 with a JSON error', async () => {
  const app4 = await startApp({ CELESTRAK_BASE: 'http://127.0.0.1:9' });
  const r = await fetch(app4 + '/api/tle?groups=stations');
  assert.equal(r.status, 502); assert.ok((await r.json()).error);
});

test('health endpoint reports status for hosting checks', async () => {
  const h = await (await fetch(app + '/api/health')).json();
  assert.equal(h.ok, true); assert.equal(h.assistant, false); assert.equal(typeof h.uptime_s, 'number');
});
test('security headers are set on every response', async () => {
  for (const p of ['/', '/api/health']) {
    const r = await fetch(app + p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.ok(r.headers.get('referrer-policy'));
  }
});
test('command relay validates input, caps body size and rate-limits per address', async () => {
  const app5 = await startApp({ ANTHROPIC_API_KEY: 'k', COMMAND_RATE: '3' });
  const post = (body) => fetch(app5 + '/api/command', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) });
  assert.equal((await fetch(app5 + '/api/command')).status, 405, 'GET refused');
  assert.equal((await post('{not json')).status, 400, 'invalid JSON');
  assert.equal((await post({ messages: [{ role: 'system', content: 'x' }] })).status, 400, 'bad role refused');
  assert.equal((await post({ messages: [{ role: 'user', content: 'x' }] })).status, 200, 'third request allowed');
  const r = await post({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(r.status, 429, 'fourth request in the window is limited');
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  const app6 = await startApp({ ANTHROPIC_API_KEY: 'k' });
  assert.equal((await fetch(app6 + '/api/command', { method: 'POST', body: 'x'.repeat(12.5e6) })).status, 413, 'oversized body refused');
  assert.equal((await fetch(app6 + '/api/command', { method: 'POST', body: JSON.stringify({ messages: Array.from({ length: 41 }, () => ({ role: 'user', content: 'x' })) }) })).status, 400, 'too many turns');
  assert.equal(lastAnthropicBody.body.model, 'claude-haiku-5-5', 'client cannot choose the model');
});

test('free providers: the relay translates a full tool round trip for an OpenAI-compatible service', async () => {
  const base = `http://127.0.0.1:${mock.address().port}/v1`;
  const appG = await startApp({ GROQ_API_KEY: 'groq-key', LLM_BASE_URL: base });
  const h = await (await fetch(appG + '/api/health')).json();
  assert.equal(h.assistant, true); assert.equal(h.provider, 'Groq');
  const tools = [{ name: 'run_command', description: 'd', inputSchema: { type: 'object', properties: { command: { type: 'string' } } } }];
  const first = await (await fetch(appG + '/api/command', { method: 'POST', body: JSON.stringify({ system: 'S', messages: [{ role: 'user', content: 'watch the station' }], tools }) })).json();
  assert.deepEqual(first.content, [{ type: 'tool_use', id: 'c1', name: 'run_command', input: { command: 'track the ISS' } }], 'tool call returned in the Messages shape');
  assert.equal(lastChatBody.headers.authorization, 'Bearer groq-key');
  assert.equal(lastChatBody.body.tools[0].function.name, 'run_command');
  const second = await (await fetch(appG + '/api/command', { method: 'POST', body: JSON.stringify({ system: 'S', tools, messages: [
    { role: 'user', content: 'watch the station' }, { role: 'assistant', content: first.content },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', content: '{"reply":"Tracking ISS (ZARYA)"}' }] }] }) })).json();
  assert.equal(second.content[0].text, 'Free reply: Tracking ISS (ZARYA)');
  assert.equal(lastChatBody.body.messages.at(-1).tool_call_id, 'c1');
});
test('free providers: Ollama needs no key, and health reports whether it is running', async () => {
  const appO = await startApp({ LLM_PROVIDER: 'ollama', OLLAMA_BASE: `http://127.0.0.1:${mock.address().port}/v1` });
  const h = await (await fetch(appO + '/api/health')).json();
  assert.equal(h.assistant, true); assert.equal(h.provider, 'Ollama (local)');
  const r = await fetch(appO + '/api/command', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) });
  assert.equal(r.status, 200); assert.equal(lastChatBody.headers.authorization, undefined, 'no key sent');
  const appDown = await startApp({ LLM_PROVIDER: 'ollama', OLLAMA_BASE: 'http://127.0.0.1:9/v1' });
  assert.equal((await (await fetch(appDown + '/api/health')).json()).assistant, false, 'not running means not available');
  const r2 = await fetch(appDown + '/api/command', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) });
  assert.equal(r2.status, 502); assert.match((await r2.json()).error, /Ollama/);
});
test('free providers: a provider without its key is reported in health, not used', async () => {
  const appM = await startApp({ LLM_PROVIDER: 'gemini' });
  const h = await (await fetch(appM + '/api/health')).json();
  assert.equal(h.assistant, false); assert.match(h.assistant_problem, /GEMINI_API_KEY/);
  assert.equal((await fetch(appM + '/api/command', { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }) })).status, 501);
});

test('satellites: a disk copy survives a restart and covers a refusal; a refusal is not retried at once', async () => {
  const { mkdtempSync, readFileSync, writeFileSync, rmSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'gev-cache-')); let hits = 0, refuse = false;
  const up = http.createServer((q, r) => { hits++; r.writeHead(refuse ? 403 : 200, { 'content-type': 'application/json' }); r.end(refuse ? '{}' : JSON.stringify([{ NORAD_CAT_ID: 25544, OBJECT_NAME: 'ISS', MEAN_MOTION: 15.5 }])); });
  await new Promise((r) => up.listen(0, '127.0.0.1', r));
  const env = { CELESTRAK_BASE: `http://127.0.0.1:${up.address().port}`, GEV_CACHE: dir }, get = (a, g) => fetch(`${a}/api/tle?groups=${g}`), stop = () => servers.at(-1).kill();
  try {
    const a = await startApp(env); assert.equal((await (await get(a, 'stations')).json()).length, 1); stop();
    const b = await startApp(env); assert.equal((await (await get(b, 'stations')).json()).length, 1); assert.equal(hits, 1, 'the restart reads the disk'); stop();
    const file = join(dir, 'tle-stations.json'), old = JSON.parse(readFileSync(file, 'utf8')); old.t -= 5 * 3600e3; writeFileSync(file, JSON.stringify(old)); refuse = true;
    const c = await startApp(env); assert.equal((await get(c, 'stations')).status, 200, 'the older copy is used');
    assert.equal((await get(c, 'geo')).status, 502); assert.equal((await get(c, 'geo')).status, 502); assert.equal(hits, 3, 'a refused group is not asked for again at once'); stop();
  } finally { up.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('ships: a refused aisstream key is reported in health', async () => {
  const { WebSocketServer } = await import('ws'); const wss = new WebSocketServer({ port: 0 }); await new Promise((r) => wss.on('listening', r));
  wss.on('connection', (c) => c.on('message', () => { c.send(JSON.stringify({ error: 'Api Key Is Not Valid' })); c.close(); }));
  const a = await startApp({ AISSTREAM_KEY: 'test', AISSTREAM_BASE: `ws://127.0.0.1:${wss.address().port}` });
  let h; for (let i = 0; i < 20; i++) { h = await (await fetch(a + '/api/health')).json(); if (h.ais_problem) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.match(h.ais_problem, /Not Valid/); servers.at(-1).kill(); wss.close();
});

test('ships: a stream that closes without a word is reported too', async () => {
  const { WebSocketServer } = await import('ws'); const wss = new WebSocketServer({ port: 0 }); await new Promise((r) => wss.on('listening', r));
  wss.on('connection', (c) => c.on('message', () => c.terminate()));
  const a = await startApp({ AISSTREAM_KEY: 'test', AISSTREAM_BASE: `ws://127.0.0.1:${wss.address().port}` });
  let h; for (let i = 0; i < 20; i++) { h = await (await fetch(a + '/api/health')).json(); if (h.ais_problem) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.match(h.ais_problem, /without sending data/); servers.at(-1).kill(); wss.close();
});

test('security: other websites, forged hosts and odd requests are refused; the page has a content policy', async () => {
  const raw = (path, headers, method = 'GET') => new Promise((ok, no) => { const u = new URL(app), r = http.request({ host: u.hostname, port: u.port, path, method, headers }, (x) => { x.resume(); ok(x.statusCode); }); r.on('error', no); r.end(); });
  const host = new URL(app).host;
  assert.equal(await raw('/api/command', { host, origin: 'https://evil.example', 'content-type': 'text/plain' }, 'POST'), 403, 'another site cannot spend the key');
  assert.equal(await raw('/api/health', { host: 'evil.example' }), 403, 'DNS rebinding');
  assert.notEqual(await raw('/api/command', { host, origin: 'http://' + host }, 'POST'), 403, 'the page itself is allowed');
  assert.equal(await raw('/%E0%A4%A', { host }), 400); assert.equal(await raw('/', { host }, 'DELETE'), 405);
  for (const g of ['constructor', '__proto__', '../../etc/passwd']) assert.deepEqual(await (await fetch(`${app}/api/tle?groups=${encodeURIComponent(g)}`)).json(), [], g);
  const csp = (await fetch(app)).headers.get('content-security-policy'); assert.match(csp, /script-src 'self';/); assert.match(csp, /object-src 'none'/);
});
test('security: a total limit protects the key even when addresses are forged', async () => {
  const a = await startApp({ TRUST_PROXY: '1', COMMAND_TOTAL: '3' }), got = [];
  for (let i = 0; i < 5; i++) got.push((await fetch(a + '/api/command', { method: 'POST', headers: { 'x-forwarded-for': `10.0.0.${i}` }, body: '{}' })).status);
  assert.deepEqual(got.slice(3), [429, 429]); assert.ok(!got.slice(0, 3).includes(429));
});
