// End-to-end tests of the built page in headless Chromium.
//   demo mode: dist-artifact/gods-eye-view.html (run `npm run build:artifact` first)
//   live mode: dist/ served by server.mjs against local mock feeds (run `npm run build` first)
import { test, before, after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { launch, sleep, waitFor } from './browser.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));   // decoded, so folders with spaces work
let browser;
const frames = (page, n) => page.evaluate(() => GEV._state.frames).then((f0) => waitFor(page, (t) => GEV._state.frames >= t, 30000, f0 + n));
const IGNORE = /fonts\.googleapis|fonts\.gstatic|ERR_TUNNEL|ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|Failed to load resource/;
async function openDemo(width = 1280, height = 800, extra = '') {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push(m.text()); });
  let html = readFileSync(ROOT + 'dist-artifact/gods-eye-view.html', 'utf8').replace("voice: false }", 'voice: false, testing: true, ' + extra + ' }');
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>' + html + '</body></html>', { waitUntil: 'load' });
  await waitFor(page, () => window.GEV && window.GEV._state.frames > 5, 60000);
  return { page, errors };
}
before(async () => { browser = await launch(); });
after(async () => {   // Chrome sometimes never confirms that it closed; do not wait for ever
  const chrome = browser.process(); await Promise.race([browser.close().catch(() => {}), sleep(4000)]);
  if (chrome && chrome.exitCode === null) chrome.kill('SIGKILL');
});

test('the page boots on the embedded catalogue and draws every layer', async () => {
  const { page, errors } = await openDemo();
  const s = await page.evaluate(() => ({ mode: document.getElementById('mode').textContent, sats: GEV._objects('satellite').length, ac: GEV._objects('aircraft').length, ships: GEV._objects('ship').length, boot: document.getElementById('boot').classList.contains('done'), iss: GEV.search('iss', 'satellite')[0], airline: GEV._objects('aircraft')[0].airline }));
  assert.equal(s.mode, 'SNAPSHOT'); assert.ok(s.boot, 'boot screen dismissed');
  assert.ok(s.sats > 15000, `${s.sats} satellites`); assert.equal(s.ac, 2400); assert.equal(s.ships, 1100);
  assert.equal(s.iss.label, 'ISS (ZARYA)'); assert.equal(s.iss.simulated, false);
  assert.ok(s.iss.altitude_km > 380 && s.iss.altitude_km < 450, `ISS at ${s.iss.altitude_km} km`);
  assert.equal(typeof s.airline, 'string', 'aircraft fly real airline routes');
  assert.deepEqual(errors, []);
  await page.close();
});

test('generated mode still works without the catalogue', async () => {
  const { page, errors } = await openDemo(1280, 800, "mode: 'demo',");
  const s = await page.evaluate(() => ({ mode: document.getElementById('mode').textContent, sats: GEV._objects('satellite').length }));
  assert.equal(s.mode, 'DEMO'); assert.ok(s.sats > 1500);
  assert.match(await page.evaluate(() => GEV.run('track the ISS')), /Tracking ISS/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('plain-English questions are answered on the page without an assistant', async () => {
  const { page, errors } = await openDemo();
  assert.match(await page.evaluate(() => document.getElementById('aiState').textContent), /Built-in/);
  const france = await page.evaluate(() => GEV.run('How many planes are over France right now?'));
  assert.match(france, /^\d+ aircraft over France/);
  const marked = await page.evaluate(() => ({ n: GEV._state.highlight.list.length, strip: !document.getElementById('results').hidden, chips: document.querySelectorAll('#results .rlist button').length }));
  assert.ok(marked.n > 0 && marked.strip && marked.chips > 0, JSON.stringify(marked));
  await page.evaluate(() => document.querySelector('#results .rlist button').click()); await sleep(200);
  assert.equal(await page.evaluate(() => GEV._state.selected.kind), 'aircraft', 'a result chip selects the object');
  const above = await page.evaluate(() => GEV.run('what is above me'));
  assert.match(above, /satellites are more than 10° above the horizon at your location/);
  assert.match(await page.evaluate(() => GEV.run('when does the ISS pass over Delhi')), /next rises over Delhi at \d\d:\d\d IST/);
  assert.match(await page.evaluate(() => GEV.run('only chinese satellites')), /Chinese satellites only/);
  assert.equal(await page.evaluate(() => [...GEV._state.ownerFilter].join()), 'PRC');
  await page.evaluate(() => GEV.run('show all satellites'));
  assert.equal(await page.evaluate(() => GEV._state.ownerFilter), null);
  const t0 = await page.evaluate(() => GEV._state.simTime);
  assert.match(await page.evaluate(() => GEV.run('fast forward 3 hours and switch to night vision')), /forward 3 hours\. .*Night vision on/);
  const dt = (await page.evaluate(() => GEV._state.simTime)) - t0;
  assert.ok(dt > 3 * 3600e3 - 5000 && dt < 3 * 3600e3 + 60000, `moved ${dt} ms`);
  assert.equal(await page.evaluate(() => GEV._state.optics), 1);
  const nope = await page.evaluate(() => GEV.run('banana'));
  assert.match(nope, /could not work out/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('the guide walks through the interface and closes', async () => {
  const { page, errors } = await openDemo();
  await page.click('#tourBtn'); await sleep(500);
  const titles = [];
  for (let k = 0; k < 8; k++) {
    const h = await page.evaluate(() => document.querySelector('.tour-card h3')?.textContent);
    if (!h) break; titles.push(h);
    await page.evaluate(() => document.querySelector('.tour-card .go').click()); await sleep(450);
  }
  assert.equal(titles.length, 6, titles.join(' | '));
  assert.equal(await page.evaluate(() => !!document.querySelector('.tour-card')), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test('the globe is actually rendered (pixel check)', async () => {
  const { page } = await openDemo();
  await sleep(1500);
  const px = await page.evaluate(() => {
    const c = document.getElementById('scene'), g = document.createElement('canvas'); g.width = 64; g.height = 64;
    const x = g.getContext('2d'); x.drawImage(c, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data; let centre = 0, corner = 0, n = 0;
    for (let y = 24; y < 40; y++) for (let xx = 24; xx < 40; xx++) { const i = (y * 64 + xx) * 4; centre += d[i] + d[i + 1] + d[i + 2]; n++; }
    for (let y = 0; y < 8; y++) for (let xx = 0; xx < 8; xx++) { const i = (y * 64 + xx) * 4; corner += d[i] + d[i + 1] + d[i + 2]; }
    return { centre: centre / n / 3, corner: corner / 64 / 3 };
  });
  assert.ok(px.centre > px.corner + 15, `globe brighter than space: centre ${px.centre.toFixed(1)}, corner ${px.corner.toFixed(1)}`);
  await page.close();
});

test('real-time clock stays on the wall clock; fast-forward advances time', async () => {
  const { page } = await openDemo();
  await sleep(6000);
  const drift = await page.evaluate(() => Math.abs(GEV._state.simTime - Date.now()));
  assert.ok(drift < 1000, `drift ${drift} ms after 6 s`);
  const t0 = await page.evaluate(() => { GEV.setTimeScale(600); return GEV._state.simTime; });
  await sleep(3000);
  const adv = (await page.evaluate(() => GEV._state.simTime)) - t0;
  assert.ok(adv > 600 * 1000, `advanced ${(adv / 1000).toFixed(0)} s of simulated time in 3 s`);
  await page.close();
});

test('tracking the ISS selects it, opens the dossier and turns the camera towards it', async () => {
  const { page } = await openDemo();
  const reply = await page.evaluate(() => GEV.run('track the ISS'));
  assert.match(reply, /Tracking ISS/);
  const angle = () => page.evaluate(() => { const s = GEV._state.selected, c = GEV._camera.position; const n = Math.hypot(...s.xyz) * c.length(); return Math.acos((s.xyz[0] * c.x + s.xyz[1] * c.y + s.xyz[2] * c.z) / n); });
  const a0 = await angle(); await sleep(3500); const a1 = await angle();
  assert.ok(a1 < a0 || a1 < 0.05, `camera angle to target ${a0.toFixed(3)} -> ${a1.toFixed(3)} rad`);
  const d = await page.evaluate(() => ({ hidden: document.getElementById('dossier').hidden, name: document.getElementById('dName').textContent, rows: document.getElementById('dRows').querySelectorAll('dt').length }));
  assert.equal(d.hidden, false); assert.match(d.name, /ISS/); assert.ok(d.rows >= 7, `${d.rows} fields`);
  await page.close();
});

test('clicking an aircraft on the globe selects it', async () => {
  const { page } = await openDemo();
  try {
  await page.evaluate(() => GEV.flyTo(48, 5, 2500)); await sleep(1500);
  await waitFor(page, () => !GEV._state.flight, 15000); await sleep(300);   // the camera must be at rest before aiming
  const target = await page.evaluate(() => { const o = GEV._objects('aircraft').map((a) => ({ a, s: GEV._screen(a) })).find((x) => x.s.visible && x.s.x > 300 && x.s.x < 1000 && x.s.y > 150 && x.s.y < 650); return o ? { ...o.s, id: o.a.id } : null; });
  assert.ok(target, 'an aircraft is on screen');
  await page.mouse.click(target.x, target.y);
  await sleep(400);
  const sel = await page.evaluate(() => GEV._state.selected && { kind: GEV._state.selected.kind });
  assert.ok(sel, `something selected; the element under the click was ${await page.evaluate((x, y) => { const e = document.elementFromPoint(x, y); return e && (e.id || e.tagName); }, target.x, target.y)}`); assert.equal(sel.kind, 'aircraft');

  } finally { await page.close(); }
});

test('search finds objects by name and Enter selects the first match', async () => {
  const { page } = await openDemo();
  await page.keyboard.press('/'); await sleep(300);
  await page.keyboard.type('hubble'); await sleep(300);
  const first = await page.evaluate(() => document.querySelector('#qRes .nm')?.textContent);
  assert.equal(first, 'HST', 'the Hubble Space Telescope is catalogued as HST');
  await page.keyboard.press('Enter'); await sleep(300);
  assert.equal(await page.evaluate(() => GEV._state.selected.label), 'HST');
  await page.close();
});

test('pass predictions are listed and follow the observer', async () => {
  const { page } = await openDemo();
  await page.evaluate(() => GEV.run('track the ISS')); await page.keyboard.press('p'); await sleep(500);
  const hyd = await page.evaluate(() => [...document.querySelectorAll('.pass .when')].map((e) => e.textContent));
  assert.ok(hyd.length >= 2, 'passes listed for Hyderabad');
  await page.evaluate(() => { const i = document.getElementById('obs'); i.value = 'London'; i.dispatchEvent(new Event('change')); }); await sleep(500);
  const lon = await page.evaluate(() => [...document.querySelectorAll('.pass .when')].map((e) => e.textContent));
  assert.notDeepEqual(lon, hyd, 'different observer, different passes');
  assert.equal(await page.evaluate(() => GEV._state.observer.name), 'London');
  await page.close();
});

test('keyboard shortcuts: pause, optics, layers panel, escape', async () => {
  const { page } = await openDemo();
  await page.keyboard.press('Space'); await sleep(200);
  assert.equal(await page.evaluate(() => GEV._state.timeScale), 0);
  await page.keyboard.press('2'); await frames(page, 3);
  assert.equal(await page.evaluate(() => GEV._state.optics), 1);
  const green = await page.evaluate(() => { const c = document.getElementById('scene'), g = document.createElement('canvas'); g.width = g.height = 32; const x = g.getContext('2d'); x.drawImage(c, 0, 0, 32, 32); const d = x.getImageData(8, 8, 16, 16).data; let r = 0, gg = 0, b = 0; for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; } return { r, g: gg, b }; });
  assert.ok(green.g > green.r * 1.5 && green.g > green.b * 1.5, 'night vision renders green');
  await page.keyboard.press('l'); await sleep(300);
  assert.equal(await page.evaluate(() => document.getElementById('flyout').hidden), false);
  await page.keyboard.press('Escape'); await sleep(200);
  assert.equal(await page.evaluate(() => document.getElementById('flyout').hidden), true);
  await page.close();
});

test('layer and class toggles change what is drawn', async () => {
  const { page } = await openDemo();
  const n0 = await page.evaluate(() => GEV._state.frames);
  await page.evaluate(() => GEV.run('only starlink')); await sleep(800);
  const s = await page.evaluate(() => ({ classes: [...GEV._state.satFilter], ac: GEV.layerVisible('aircraft') }));
  assert.deepEqual(s.classes, ['starlink']);
  await page.evaluate(() => GEV.run('hide aircraft')); await frames(page, 2);
  assert.equal(await page.evaluate(() => GEV.layerVisible('aircraft')), false);
  assert.ok((await page.evaluate(() => GEV._state.frames)) > n0, 'still rendering');
  await page.close();
});

test('phone layout: no horizontal scroll and controls do not overlap', async () => {
  const { page, errors } = await openDemo(390, 844);
  try {
  await page.evaluate(() => GEV.run('track the ISS')); await sleep(800);
  // the strip slides in; measure where it comes to rest
  await page.evaluate(() => Promise.all(document.getElementById('dossier').getAnimations().map((a) => a.finished)));
  const r = await page.evaluate(() => {
    const box = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width }; };
    return { overflow: document.documentElement.scrollWidth > innerWidth + 1, rail: box('rail'), clock: box('clock'), console: box('cmdForm'), dossier: box('dossier') };
  });
  const overlap = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
  assert.equal(r.overflow, false);
  assert.ok(!overlap(r.rail, r.console) && !overlap(r.rail, r.clock) && !overlap(r.dossier, r.console), JSON.stringify(r));
  assert.ok(r.dossier.r <= 390 && r.console.r <= 390, JSON.stringify(r));
  assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

// Measures script work only: drawing is switched off so that software rendering on a
// small test machine does not compete for the same processor.
test('script work per frame stays within budget', async () => {
  const { page } = await openDemo(1280, 800, 'noRender: true,');
  await frames(page, 120);
  const ms1 = await page.evaluate(() => GEV._state.cpuMs);
  await page.evaluate(() => GEV.setTimeScale(3600)); await frames(page, 120);
  const ms2 = await page.evaluate(() => GEV._state.cpuMs);
  const eng = await page.evaluate(() => ({ ready: GEV._engine.ready, work: GEV._engine.workMs, lat: GEV._engine.latency }));
  console.log(`  script per frame: ${ms1.toFixed(2)} ms at 1x, ${ms2.toFixed(2)} ms at 3600x (${await page.evaluate(() => GEV._state.sats.length)} satellites, ${await page.evaluate(() => GEV._objects('aircraft').length + GEV._objects('ship').length)} surface objects); worker ${eng.work.toFixed(1)} ms per catalogue step, ${eng.lat.toFixed(0)} ms round trip`);
  assert.equal(eng.ready, true, 'the propagation worker is running');
  assert.ok(ms1 < 8 && ms2 < 16, `budget exceeded: ${ms1.toFixed(1)} / ${ms2.toFixed(1)} ms (one frame at 60 fps is 16.7 ms)`);
  // once paused, the drawn positions settle on an exact propagation of the same instant
  await page.evaluate(() => GEV.setTimeScale(0)); await frames(page, 40);
  const err = await page.evaluate(() => { let worst = 0; for (let i = 0; i < GEV._state.sats.length; i += 97) { if (!GEV._state.sats[i].ok) continue; const p = GEV._sat_drawn(i), q = GEV._sat_exact(i); worst = Math.max(worst, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 6371); } return worst; });
  assert.ok(err < 1, `worst drawn position ${err.toFixed(2)} km from the exact one`);
  await page.close();
});

test('live mode uses the server feeds when they are reachable', { skip: !existsSync(ROOT + 'dist/index.html') && 'run npm run build first' }, async () => {
  const OMM = (id, name) => ({ OBJECT_NAME: name, NORAD_CAT_ID: id, EPOCH: new Date().toISOString().replace('Z', ''), MEAN_MOTION: 15.5, ECCENTRICITY: 0.0005, INCLINATION: 51.6, RA_OF_ASC_NODE: 10, ARG_OF_PERICENTER: 20, MEAN_ANOMALY: 30, BSTAR: 0.0001, MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0 });
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); res.writeHead(200, { 'content-type': 'application/json' });
    if (u.pathname === '/NORAD/elements/gp.php') return res.end(JSON.stringify(u.searchParams.get('GROUP') === 'stations' ? [OMM(25544, 'ISS (ZARYA)')] : [OMM(40000 + u.searchParams.get('GROUP').length, 'SAT ' + u.searchParams.get('GROUP').toUpperCase())]));
    if (u.pathname === '/v1/messages') {
      let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
        const m = JSON.parse(body), last = m.messages[m.messages.length - 1];
        const reply = Array.isArray(last.content) && last.content[0].type === 'tool_result'
          ? { content: [{ type: 'text', text: 'Done: ' + JSON.parse(last.content[0].content).reply }] }
          : { content: [{ type: 'tool_use', id: 't1', name: 'run_command', input: { command: 'track the ISS' } }] };
        res.end(JSON.stringify({ role: 'assistant', ...reply }));
      });
      return;
    }
    if (u.pathname === '/api/ais/v1/vessels') return res.end(JSON.stringify([{ mmsi: 230000001, name: 'VIKING GRACE', shipType: 60 }]));
    if (u.pathname === '/api/ais/v1/locations') return res.end(JSON.stringify({ type: 'FeatureCollection', features: [{ mmsi: 230000001, geometry: { type: 'Point', coordinates: [22.25, 60.43] }, properties: { mmsi: 230000001, sog: 18, cog: 245, heading: 246, timestampExternal: Date.now() } }] }));
    if (u.pathname === '/api/states/all') return res.end(JSON.stringify({ states: [['abc123', 'BAW12', 'United Kingdom', 1, 1, -0.45, 51.47, 10668, false, 230, 90, 0], ['def456', 'AIC101', 'India', 1, 1, 78.43, 17.24, 9000, false, 220, 45, 0]] }));
    res.end('[]');
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 19500 + Math.floor(Math.random() * 400);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, ANTHROPIC_BASE: base, ANTHROPIC_API_KEY: 'test-key', DIGITRAFFIC_BASE: base } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 5 && GEV._objects('aircraft').length > 0, 60000);
    const s = await page.evaluate(() => ({ mode: document.getElementById('mode').textContent, sats: GEV._objects('satellite').map((x) => x.label), ac: GEV._objects('aircraft').map((a) => a.callsign) }));
    assert.equal(s.mode, 'LIVE');
    assert.ok(s.sats.includes('ISS (ZARYA)'), 'live satellite present');
    assert.deepEqual(s.ac.sort(), ['AIC101', 'BAW12']);
    assert.match(await page.evaluate(() => GEV.run('track the ISS')), /ZARYA/);
    // vessels: the live Baltic report is shown, and generated vessels fill other seas but not the Baltic
    await waitFor(page, () => GEV._objects('ship').some((v) => v.source === 'digitraffic'), 20000);
    const v = await page.evaluate(() => { const l = GEV._objects('ship'); const baltic = (x) => x.lon >= 9 && x.lon <= 31 && x.lat >= 53 && x.lat <= 66.5; return { live: l.filter((x) => !x.simulated).map((x) => x.name), genInBaltic: l.filter((x) => x.simulated && baltic(x)).length, gen: l.filter((x) => x.simulated).length }; });
    assert.deepEqual(v.live, ['VIKING GRACE']); assert.equal(v.genInBaltic, 0); assert.ok(v.gen > 500, `${v.gen} generated vessels elsewhere`);
    assert.match(await page.evaluate(() => GEV.run('track viking grace')), /VIKING GRACE/);
    assert.match(await page.evaluate(() => document.getElementById('dRows').textContent), /Fintraffic Digitraffic/);
    // a request the built-in parser cannot read goes to the assistant, which may use the built-in commands as a tool
    await waitFor(page, () => /Claude/.test(document.getElementById('aiState').textContent), 10000);
    const r = await page.evaluate(() => GEV.run('could you keep an eye on the space station for me'));
    assert.match(r, /^Done: Tracking ISS \(ZARYA\)/);
  } finally { await page.close(); srv.kill(); mock.close(); }
});

test('a free local assistant (Ollama, OpenAI-compatible) answers what the built-in interpreter cannot', { skip: !existsSync(ROOT + 'dist/index.html') && 'run npm run build first' }, async () => {
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); res.writeHead(200, { 'content-type': 'application/json' });
    if (u.pathname === '/v1/models') return res.end('{"data":[{"id":"qwen2.5:7b"}]}');
    if (u.pathname === '/v1/chat/completions') {
      let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
        const m = JSON.parse(body), last = m.messages[m.messages.length - 1];
        res.end(JSON.stringify({ choices: [{ message: last.role === 'tool'
          ? { role: 'assistant', content: 'Done: ' + JSON.parse(last.content).reply }
          : { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'track the ISS' }) } }] } }] }));
      });
      return;
    }
    res.end('[]');
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 19900 + Math.floor(Math.random() * 90);
  // upstream feeds point at the mock, which returns nothing, so the page falls back to its embedded snapshot
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, LLM_PROVIDER: 'ollama', OLLAMA_BASE: base + '/v1', DIGITRAFFIC: 'off' } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 5 && GEV._objects('satellite').length > 0, 90000);
    await waitFor(page, () => /Ollama \(local\) connected/.test(document.getElementById('aiState').textContent), 10000);
    const r = await page.evaluate(() => GEV.run('could you keep an eye on the space station for me'));
    assert.match(r, /^Done: Tracking ISS \(ZARYA\)/);
  } finally { await page.close(); srv.kill(); mock.close(); }
});

test('photographs and summaries appear for selected objects and places; the clock shows IST and switches to UTC', async () => {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  const errors = [], asked = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !IGNORE.test(m.text())) errors.push(m.text()); });
  // Wikipedia is replaced by a local fixture so the test does not depend on the network
  await page.setRequestInterception(true);
  const photo = readFileSync(ROOT + 'tests/fixtures/photo.jpg');
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (u.hostname === 'en.wikipedia.org' && u.pathname.startsWith('/api/rest_v1/page/summary/')) {
      const t = decodeURIComponent(u.pathname.split('/').pop()).replace(/_/g, ' '); asked.push(t);
      return req.respond({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ type: 'standard', title: t, extract: `${t}: summary text.`, thumbnail: { source: 'https://upload.wikimedia.org/x/photo.jpg', width: 800, height: 450 }, content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/' + t.replace(/ /g, '_') } } }) });
    }
    if (u.hostname === 'upload.wikimedia.org') return req.respond({ status: 200, contentType: 'image/jpeg', headers: { 'access-control-allow-origin': '*' }, body: photo });
    if (u.hostname.endsWith('wikipedia.org')) return req.respond({ status: 404, body: '{}' });
    req.continue();
  });
  await page.evaluateOnNewDocument(() => { try { localStorage.removeItem('gev-zone'); } catch { /* opaque origin */ } });
  const html = readFileSync(ROOT + 'dist-artifact/gods-eye-view.html', 'utf8').replace("voice: false }", 'voice: false, testing: true, media: true }');
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body>' + html + '</body></html>', { waitUntil: 'load' });
  await waitFor(page, () => window.GEV && GEV._state.frames > 5, 60000);
  try {
    // clock
    await frames(page, 3);
    assert.match(await page.evaluate(() => document.getElementById('utc').textContent), /^\d\d:\d\d:\d\d IST$/);
    const ist = await page.evaluate(() => document.getElementById('utc').textContent.slice(0, 5));
    const expect = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(11, 16);
    assert.ok(Math.abs((+ist.slice(0, 2) * 60 + +ist.slice(3)) - (+expect.slice(0, 2) * 60 + +expect.slice(3))) <= 1 || Math.abs((+ist.slice(0, 2) * 60 + +ist.slice(3)) - (+expect.slice(0, 2) * 60 + +expect.slice(3))) >= 1439, `IST ${ist} vs expected ${expect}`);
    await page.click('#zoneBtn'); await frames(page, 2);
    assert.match(await page.evaluate(() => document.getElementById('utc').textContent), / UTC$/);
    await page.click('#zoneBtn'); await frames(page, 2);
    // selected satellite: its own article and photograph
    await page.evaluate(() => GEV.run('track the ISS'));
    await waitFor(page, () => document.getElementById('dMedia').classList.contains('ready'), 10000);
    const d = await page.evaluate(() => ({ ext: document.getElementById('dExtract').textContent, link: document.getElementById('dWiki').href, alt: document.getElementById('dImg').alt }));
    assert.match(d.ext, /^International Space Station: /); assert.match(d.link, /International_Space_Station$/);
    // a Starlink satellite shows the constellation and says so
    await page.evaluate(() => GEV._objects('satellite').find((s) => /^STARLINK/.test(s.label)) && GEV.run('track ' + GEV._objects('satellite').find((s) => /^STARLINK/.test(s.label)).label));
    await waitFor(page, () => /constellation/.test(document.getElementById('dNote').textContent), 10000);
    // a place: the place card replaces the dossier
    await page.click('#dClear');
    await page.evaluate(() => GEV.run('fly to India'));
    await waitFor(page, () => !document.getElementById('placeCard').hidden && document.getElementById('pMedia').classList.contains('ready'), 10000);
    const p = await page.evaluate(() => ({ name: document.getElementById('pName').textContent, kind: document.getElementById('pKind').textContent, rows: document.getElementById('pRows').textContent }));
    assert.equal(p.name, 'India'); assert.equal(p.kind, 'Country'); assert.match(p.rows, /Aircraft over it\d/);
    assert.ok(asked.includes('India') && asked.includes('Starlink'));
    await page.click('#pClose'); assert.equal(await page.evaluate(() => document.getElementById('placeCard').hidden), true);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('without Wikipedia a plate drawn from the data stands in for the photograph', async () => {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (req) => (/wikipedia|wikimedia/.test(req.url()) ? req.abort() : req.continue()));
  const html = readFileSync(ROOT + 'dist-artifact/gods-eye-view.html', 'utf8').replace("voice: false }", 'voice: false, testing: true, media: true }');
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body>' + html + '</body></html>', { waitUntil: 'load' });
  await waitFor(page, () => window.GEV && GEV._state.frames > 5, 60000);
  try {
    assert.match(await page.evaluate(() => GEV.run('track the ISS')), /Tracking ISS/);
    // the drawn plate stands in for the photograph
    await frames(page, 3);
    const m = await page.evaluate(() => ({ hidden: document.getElementById('dMedia').hidden, ready: document.getElementById('dMedia').classList.contains('ready'), note: document.getElementById('dNote').textContent }));
    assert.equal(m.hidden, false); assert.equal(m.ready, false); assert.match(m.note, /orbital elements/);
    assert.equal(await page.evaluate(() => document.getElementById('dossier').hidden), false, 'the dossier still shows');
  } finally { await page.close(); }
});

test('realistic Earth: imagery loads, the country under the pointer is named, lights switch by country, routes are drawn', async () => {
  const { page, errors } = await openDemo();
  try {
    await waitFor(page, () => { const u = GEV._globe.uniforms; return ['dayMap', 'lightsMap', 'maskMap', 'cloudMap'].every((k) => u[k].value.image && u[k].value.image.complete !== false && u[k].value.image.width > 0) && u.hasIds.value === 1; }, 30000);
    // point at India and read the tip
    // hide the moving objects so the pointer rests on the ground
    await page.evaluate(() => { GEV.setLayer('satellites', false); GEV.setLayer('aircraft', false); GEV.setLayer('ships', false); GEV.flyTo(22, 79, 6000); }); await sleep(3500);
    await page.mouse.move(640, 400); await sleep(600); await page.mouse.move(642, 402); await sleep(900);
    const tip = await page.evaluate(() => document.getElementById('tip').textContent);
    assert.match(tip, /India/, `tip reads "${tip}"`);
    const r = await page.evaluate(() => GEV.run('turn off the lights in india'));
    assert.match(r, /Lights off in India/);
    assert.equal(await page.evaluate(() => GEV._globe.lightsOn(GEV._gaz().resolve('india'))), false);
    await page.evaluate(() => GEV.run('lights on everywhere'));
    assert.equal(await page.evaluate(() => GEV._globe.lightsOn(GEV._gaz().resolve('india'))), true);
    // a route question draws the arc and frames both ends
    const f = await page.evaluate(() => GEV.run('planes from delhi to london'));
    assert.match(f, /flights? from Delhi to London in the air/);
    assert.match(f, /great-circle route/);
    assert.ok((await page.evaluate(() => GEV._state.highlight.list.length)) >= 1);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

// These open the built page from disk, where the address and browser storage work as they do for a visitor.
async function openFile(hash = '') {
  const page = await browser.newPage(); await page.setViewport({ width: 1280, height: 800 });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(pathToFileURL(ROOT + 'dist-artifact/gods-eye-view.html').href + hash, { waitUntil: 'load' });
  await waitFor(page, () => window.GEV && GEV._state.frames > 3 && document.getElementById('boot').classList.contains('done'), 60000);
  return { page, errors };
}

test('new: a shared link restores the view; saved objects survive a reload', async () => {
  const { page, errors } = await openFile('#at=48.000,5.000,3000&sel=satellite:25544&t=2026-10-26T06:00:00.000Z&optics=1&layers=satellites,borders');
  const s = await page.evaluate(() => ({ sel: GEV._state.selected?.id, time: GEV._state.simTime, optics: GEV._state.optics, ac: GEV.layerVisible('aircraft'), sat: GEV.layerVisible('satellites'), lat: GEV.status().camera.lat }));
  assert.equal(s.sel, '25544'); assert.equal(s.optics, 1); assert.equal(s.ac, false); assert.equal(s.sat, true);
  assert.ok(Math.abs(s.time - Date.parse('2026-10-26T06:00:00Z')) < 60000); assert.ok(Math.abs(s.lat - 48) < 0.5, `latitude ${s.lat}`);
  await page.evaluate(() => { document.getElementById('dSave').click(); document.getElementById('shareBtn').click(); }); await sleep(300);
  assert.match(await page.evaluate(() => location.hash), /sel=satellite%3A25544/);
  await page.reload({ waitUntil: 'load' }); await waitFor(page, () => window.GEV && GEV._state.frames > 3, 60000);
  await page.evaluate(() => GEV.openPanel('saved'));
  assert.equal(await page.evaluate(() => document.querySelector('#flyout .savedrow .nm').textContent), 'ISS (ZARYA)');
  await page.click('#flyout [data-rm]');
  assert.match(await page.evaluate(() => document.getElementById('flyout').textContent), /Nothing saved yet/);
  assert.deepEqual(errors, []); await page.close();
});

test('new: suggestions, keyboard activation, focus and help', async () => {
  const { page, errors } = await openDemo();
  await page.focus('#rail [data-panel=layers]'); await page.keyboard.press('Space');
  assert.deepEqual(await page.evaluate(() => [GEV._state.panel, GEV._state.timeScale]), ['layers', 1], 'Space presses the focused button and does not pause');
  await page.focus('#flyout [data-layer=ships]'); await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(() => [GEV.layerVisible('ships'), document.activeElement.dataset.layer]), [false, 'ships']);
  await page.focus('#cmd'); await page.keyboard.type('hubb'); await waitFor(page, () => !document.getElementById('suggest').hidden, 5000);
  assert.ok(await page.evaluate(() => document.querySelectorAll('#suggest [role=option]').length) >= 2);
  const at = await page.evaluate(() => [...document.querySelectorAll('#suggest .nm')].findIndex((e) => e.textContent === 'track Hubble'));
  for (let i = 0; i <= at; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter'); await sleep(200);
  assert.equal(await page.evaluate(() => GEV._state.selected.label), 'HST');
  await page.keyboard.type('hide ships'); await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => [document.getElementById('suggest').hidden, document.getElementById('cmd').value]), [true, 'hide ships'], 'Escape closes the list and keeps the text');
  await page.evaluate(() => document.activeElement.blur()); await page.keyboard.press('?');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'helpClose');
  await page.keyboard.press('Enter'); assert.equal(await page.evaluate(() => document.getElementById('help').hidden), true);
  assert.deepEqual(errors, []); await page.close();
});

test('new: choosing a pass moves time to it; on a phone the panel is not covered', async () => {
  const { page, errors } = await openDemo(390, 844);
  await page.evaluate(() => { GEV.track('iss'); GEV.openPanel('passes'); }); await sleep(400);
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('dossier')).display), 'none');
  assert.match(await page.evaluate(() => document.getElementById('passIn').textContent), /^(\d+:)?\d\d:\d\d$/);
  await page.evaluate(() => document.querySelectorAll('[data-pass]')[1].click()); await sleep(400);
  assert.match(await page.evaluate(() => document.getElementById('passLabel').textContent), /Overhead now/);
  await page.evaluate(() => document.getElementById('now').click());
  assert.ok(Math.abs(await page.evaluate(() => GEV._state.simTime - Date.now())) < 1000);
  const r = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth > innerWidth + 1, rail: document.getElementById('rail').getBoundingClientRect().right, mode: document.getElementById('mode').getClientRects().length }));
  assert.ok(!r.wide && r.rail <= 390 && r.mode, JSON.stringify(r));
  assert.deepEqual(errors, []); await page.close();
});

test('sky: the camera visits the Moon and comes back, and the panel agrees with the scene', async () => {
  const { page, errors } = await openDemo(1000, 640);
  assert.match(await page.evaluate(() => GEV.run('show me the moon')), /Off to the Moon/);
  await waitFor(page, () => !GEV._state.flight, 30000); await frames(page, 2);
  const m = await page.evaluate(() => ({ focus: GEV._state.focus, off: GEV._controls.target.distanceTo(GEV._sky.position), near: GEV._camera.position.distanceTo(GEV._sky.position), dist: GEV._sky.position.length() * 6371 }));
  assert.equal(m.focus, 'moon'); assert.ok(m.off < 1e-3 && m.near < 3, JSON.stringify(m)); assert.ok(m.dist > 356000 && m.dist < 407000, `${m.dist} km`);
  await page.evaluate(() => GEV.setTimeScale(3600)); await frames(page, 4);
  assert.ok(await page.evaluate(() => GEV._camera.position.distanceTo(GEV._sky.position)) < 3, 'the camera keeps up when time runs fast');
  await page.evaluate(() => { GEV.setTimeScale(1); GEV.openPanel('sky'); });
  assert.match(await page.evaluate(() => document.getElementById('flyout').textContent), /Sun and Moon.*% lit.*Next solar eclipse/s);
  await page.evaluate(() => GEV.track('iss')); await waitFor(page, () => !GEV._state.flight, 30000); await frames(page, 2);
  const e = await page.evaluate(() => ({ focus: GEV._state.focus, target: GEV._controls.target.length(), d: GEV._camera.position.length(), follow: GEV._state.follow }));
  assert.ok(e.focus === 'earth' && e.target < 1e-6 && e.d < 14 && e.follow, JSON.stringify(e));
  assert.deepEqual(errors, []); await page.close();
});

test('sky: sunrise from orbit shows the Sun, an eclipse stops time, and the interface can be hidden', async () => {
  const { page, errors } = await openDemo(1000, 640);
  await page.evaluate(() => GEV.view('sun')); await waitFor(page, () => !GEV._state.flight, 30000); await frames(page, 2);
  assert.equal(await page.evaluate(() => GEV._sky.sunClear), 1);
  await page.keyboard.press('u'); assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('clock')).visibility), 'hidden');
  await page.keyboard.press('Escape'); assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('clock')).visibility), 'visible');
  assert.match(await page.evaluate(() => GEV.run('show the next eclipse')), /Moved to the next solar eclipse/); await frames(page, 2);
  const s = await page.evaluate(() => ({ rate: GEV._state.timeScale, line: GEV._sky.position.clone().normalize().dot(GEV._sky.sun) }));
  assert.equal(s.rate, 0); assert.ok(s.line > 0.9996, `alignment ${s.line}`);
  assert.deepEqual(errors, []); await page.close();
});

test('answers: a model reply streams into the panel; without a model, weather and encyclopedia answers appear', async () => {
  const mock = http.createServer((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[]}'); }
    if (req.url !== '/v1/chat/completions') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('[]'); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const d = (content, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\n`);
    d('The **first** part. '); setTimeout(() => { d('<img src=x onerror=1>The end.', 'stop'); res.end('data: [DONE]\n\n'); }, 2500);
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 19700 + Math.floor(Math.random() * 90);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, LLM_PROVIDER: 'ollama', OLLAMA_BASE: base + '/v1', DIGITRAFFIC: 'off' } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage(); await page.setRequestInterception(true);
  page.on('request', (q) => { const u = new URL(q.url()), json = (o) => q.respond({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(o) });
    if (u.hostname === 'api.open-meteo.com') return json({ current: { weather_code: 0, temperature_2m: 20, apparent_temperature: 19, relative_humidity_2m: 40, wind_speed_10m: 5 } });
    if (u.hostname === 'en.wikipedia.org') return json({ query: { pages: { 1: { index: 1, title: 'Telescope', extract: 'A telescope is a device.', fullurl: 'https://en.wikipedia.org/wiki/Telescope' } } } });
    return u.hostname === '127.0.0.1' || u.protocol !== 'https:' ? q.continue() : q.abort(); });
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 3 && GEV._state.assistant === 'server', 60000);
    await page.evaluate(() => { window.__r = GEV.run('why do cats purr'); });
    await waitFor(page, () => document.querySelector('#aBody strong')?.textContent === 'first', 2400);
    assert.equal(await page.evaluate(() => /The end/.test(document.getElementById('aBody').textContent)), false, 'text shows before the reply is finished');
    assert.match(await page.evaluate(() => window.__r), /The end\.$/); await sleep(300);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#aBody img').length), 0, 'HTML in a reply stays text');
    await page.evaluate(() => { GEV._state.assistant = 'off'; });
    assert.match(await page.evaluate(() => GEV.run('weather in London')), /London: clear sky, 20 °C/);
    assert.match(await page.evaluate(() => GEV.run('who invented the telescope')), /telescope is a device/);
    assert.match(await page.evaluate(() => document.getElementById('aSrc').textContent), /Wikipedia: Telescope/);
  } finally { await page.close(); srv.kill(); mock.close(); }
});

test('live: aircraft stay live when the satellite catalogue is refused', async () => {
  const mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); res.writeHead(u.pathname.includes('gp.php') ? 403 : 200, { 'content-type': 'application/json' });
    res.end(u.pathname === '/api/states/all' ? JSON.stringify({ states: [['abc123', 'BAW12', 'United Kingdom', 1, 1, -0.45, 51.47, 10668, false, 230, 90, 0]] }) : '[]');
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 19800 + Math.floor(Math.random() * 90);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, DIGITRAFFIC: 'off', LLM_PROVIDER: 'none' } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 5 && GEV._objects('aircraft').length > 0, 60000);
    const s = await page.evaluate(() => ({ mode: GEV._state.dataMode, ac: GEV._objects('aircraft').map((a) => a.callsign), sats: GEV._objects('satellite').length, src: GEV._state.feeds.satellites }));
    assert.equal(s.mode, 'live'); assert.deepEqual(s.ac, ['BAW12']); assert.ok(s.sats > 10000); assert.match(s.src, /snapshot/);
  } finally { await page.close(); srv.kill(); mock.close(); }
});

test('answers: pictures, text files, long questions and follow-ups reach the model', async () => {
  const seen = [];
  const mock = http.createServer((req, res) => {
    if (req.url !== '/v1/chat/completions') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(req.url === '/v1/models' ? '{"data":[]}' : '[]'); }
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { seen.push(JSON.parse(b).messages); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: 'Reply ' + seen.length }, finish_reason: 'stop' }] })); });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 19900 + Math.floor(Math.random() * 90);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, LLM_PROVIDER: 'ollama', OLLAMA_BASE: base + '/v1', DIGITRAFFIC: 'off' } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 3 && GEV._state.assistant === 'server', 60000);
    await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 3000; c.height = 1000; c.getContext('2d').fillRect(0, 0, 3000, 1000);
      const png = await new Promise((r) => c.toBlob(r)), dt = new DataTransfer(); dt.items.add(new File([png], 'photo.png', { type: 'image/png' })); dt.items.add(new File(['a,b'], 'data.csv', { type: 'text/csv' })); dt.items.add(new File(['K=1'], '.env', { type: 'text/plain' }));
      dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true }));
    });
    await waitFor(page, () => document.querySelectorAll('#files span').length === 2, 8000);
    await page.focus('#cmd'); await page.keyboard.type('line one'); await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift'); await page.keyboard.type('line two'); await page.keyboard.press('Enter');
    await waitFor(page, () => /Reply 1/.test(document.getElementById('aBody').textContent), 10000);
    const c = seen[0].at(-1).content; assert.match(c[0].image_url.url, /^data:image\/jpeg;base64,/); assert.match(c[1].text, /^line one\nline two/); assert.match(c[1].text, /data\.csv[^]*a,b/); assert.ok(!/K=1/.test(c[1].text));
    assert.equal(await page.evaluate(() => document.getElementById('files').hidden), true);
    await page.evaluate(() => GEV.run('why is that?'));
    assert.equal(seen[1].filter((m) => m.role === 'assistant').at(-1).content, 'Reply 1', 'the follow-up carries the conversation');
    assert.match(await page.evaluate(() => document.getElementById('aPast').textContent), /line one[^]*Reply 1/);
    assert.ok(await page.evaluate(() => Math.abs(document.querySelector('#aScroll .acontent').getBoundingClientRect().top - document.getElementById('aScroll').getBoundingClientRect().top) < 12), 'the newest answer is in view');
    await page.setViewport({ width: 390, height: 844 }); await frames(page, 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('clip').getBoundingClientRect().right <= innerWidth));
  } finally { await page.close(); srv.kill(); mock.close(); }
});

test('live: the page opens at once and changes over when a slow satellite catalogue arrives', async () => {
  const OMM = { OBJECT_NAME: 'ISS (ZARYA)', NORAD_CAT_ID: 25544, EPOCH: new Date().toISOString().replace('Z', ''), MEAN_MOTION: 15.5, ECCENTRICITY: 0.0005, INCLINATION: 51.6, RA_OF_ASC_NODE: 10, ARG_OF_PERICENTER: 20, MEAN_ANOMALY: 30, BSTAR: 0.0001, MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0 };
  let release; const gate = new Promise((r) => (release = r));
  const mock = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'); if (u.pathname.includes('gp.php')) await gate;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(u.pathname.includes('gp.php') ? JSON.stringify([OMM]) : u.pathname === '/api/states/all' ? JSON.stringify({ states: [['abc123', 'BAW12', 'United Kingdom', 1, 1, -0.45, 51.47, 10668, false, 230, 90, 0]] }) : '[]');
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 20000 + Math.floor(Math.random() * 90);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, DIGITRAFFIC: 'off', LLM_PROVIDER: 'none' } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 5 && GEV._objects('satellite').length > 10000, 60000);
    await page.evaluate(() => GEV.track('iss')); release();
    await waitFor(page, () => GEV._objects('satellite').length === 1, 20000); await frames(page, 3);
    const s = await page.evaluate(() => ({ sel: GEV._state.selected && GEV._state.selected === GEV._state.sats[0], src: GEV._state.feeds.satellites }));
    assert.ok(s.sel, 'the tracked satellite stays selected'); assert.match(s.src, /CelesTrak, 1/);
  } finally { release(); await page.close(); srv.kill(); mock.close(); }
});

test('sky: no black squares straight below the camera', async () => {
  const { page, errors } = await openDemo(720, 450); await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 }); await frames(page, 3);
  const bad = await page.evaluate(async () => {
    const out = [], k = document.createElement('canvas'), c = document.getElementById('scene'); k.width = k.height = 120; const g = k.getContext('2d', { willReadFrequently: true });
    for (let i = 0; i < 40; i++) {
      const la = (i * 37) % 120 - 60, lo = (i * 71) % 360 - 180, R = 1.188, a = la * Math.PI / 180, o = lo * Math.PI / 180;
      GEV._state.flight = null; GEV._camera.position.set(R * Math.cos(a) * Math.cos(o), R * Math.sin(a), -R * Math.cos(a) * Math.sin(o));
      const f = GEV._state.frames; while (GEV._state.frames < f + 3) await new Promise(requestAnimationFrame);
      g.drawImage(c, c.width / 2 - 60, c.height / 2 - 60, 120, 120, 0, 0, 120, 120); const d = g.getImageData(0, 0, 120, 120).data; let n = 0;
      for (let j = 0; j < d.length; j += 4) if (d[j] + d[j + 1] + d[j + 2] === 0) n++;
      if (n > 4800) out.push([la, lo, n]);
    }
    return out;
  });
  assert.deepEqual(bad, []); assert.deepEqual(errors, []); await page.close();
});

test('security: the content policy blocks nothing the page needs, and hostile names stay text', async () => {
  const mock = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); res.writeHead(200, { 'content-type': 'application/json' });
    res.end(u.pathname === '/api/states/all' ? JSON.stringify({ states: [['abc123', '<img src=x onerror=window.__pwn=1>', '"><script>window.__pwn=1</script>', 1, 1, -0.45, 51.47, 10668, false, 230, 90, 0]] }) : '[]'); });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`, port = 20100 + Math.floor(Math.random() * 90);
  const srv = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { GEV_ENV: 'none', PATH: process.env.PATH, PORT: String(port), CELESTRAK_BASE: base, OPENSKY_BASE: base, ADSB_BASE: base, DIGITRAFFIC: 'off', LLM_PROVIDER: 'none' } });
  await new Promise((r) => srv.stdout.on('data', (d) => String(d).includes('localhost') && r()));
  const page = await browser.newPage(), blocked = []; page.on('console', (m) => /Content Security Policy/i.test(m.text()) && blocked.push(m.text()));
  try {
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await waitFor(page, () => window.GEV && GEV._state.frames > 5 && GEV._objects('aircraft').length > 0 && GEV._engine.ready, 60000);
    await page.evaluate(() => { GEV.track('img'); for (const p of ['search', 'saved', 'passes', 'stats', 'sky']) GEV.openPanel(p); }); await sleep(500);
    assert.equal(await page.evaluate(() => window.__pwn), undefined); assert.ok(await page.evaluate(() => document.fonts.check('14px Geist')));
    assert.deepEqual(blocked, []);
  } finally { await page.close(); srv.kill(); mock.close(); }
});
