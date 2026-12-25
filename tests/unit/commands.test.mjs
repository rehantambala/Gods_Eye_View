import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localCommand, toolDefs, executeTool, SAT_CLASSES } from '../../src/commands.js';

function mockApp() {
  const calls = [];
  const rec = (name, ret) => (...args) => { calls.push([name, ...args]); return typeof ret === 'function' ? ret(...args) : ret; };
  const app = {
    calls, flyTo: rec('flyTo'), setOptics: rec('setOptics'), setLayer: rec('setLayer'), setSatFilter: rec('setSatFilter'), setTimeScale: rec('setTimeScale'),
    openPanel: rec('openPanel'), layerVisible: rec('layerVisible', true), track: rec('track', (q) => (q.includes('nothing') ? null : { label: q.toUpperCase() })),
    search: rec('search', []), countIn: rec('countIn', { count: 3 }), status: rec('status', { ok: 1 }),
    passes: rec('passes', (s, p) => ({ satellite: 'ISS', observer: p || 'Here', passes: [{ rise: '17:04', zone: 'UTC', max_elevation: 38, duration_min: 6.1 }], simulated: true })),
  };
  return app;
}
const CASES = [
  ['night vision', 'setOptics', 'NVG'], ['NVG', 'setOptics', 'NVG'], ['thermal', 'setOptics', 'FLIR'], ['switch to infrared', 'setOptics', 'FLIR'],
  ['crt', 'setOptics', 'CRT'], ['normal view', 'setOptics', 'NORMAL'], ['hide ships', 'setLayer', 'ships'], ['show aircraft', 'setLayer', 'aircraft'],
  ['hide planes', 'setLayer', 'aircraft'], ['hide the satellites', 'setLayer', 'satellites'], ['show city labels', 'setLayer', 'labels'], ['hide graticule', 'setLayer', 'graticule'],
  ['only starlink', 'setSatFilter', ['starlink']], ['show only gps', 'setSatFilter', ['nav']], ['just stations', 'setSatFilter', ['station', 'science']],
  ['show all', 'setSatFilter', ['all']], ['pause', 'setTimeScale', 0], ['real time', 'setTimeScale', 1], ['speed 600', 'setTimeScale', 600], ['60x', 'setTimeScale', 60],
  ['fly to Hyderabad', 'flyTo', 17.39], ['go to the strait of malacca', 'flyTo', 3.0], ['zoom to tokyo', 'flyTo', 35.68], ['singapore', 'flyTo', 1.35], ['reset', 'flyTo', 20],
  ['track the ISS', 'track', 'iss'], ['follow starlink-sim 0001', 'track', 'starlink-sim 0001'], ['where is hubble', 'track', 'hubble'],
  ['stats', 'openPanel', 'stats'], ['layers', 'openPanel', 'layers'],
];
for (const [input, fn, arg] of CASES) {
  test(`"${input}" calls ${fn}`, () => {
    const app = mockApp();
    const reply = localCommand(app, input);
    assert.ok(typeof reply === 'string' && reply.length > 0, 'gives a reply');
    const call = app.calls.find((c) => c[0] === fn);
    assert.ok(call, `called ${fn}; calls were ${JSON.stringify(app.calls)}`);
    if (Array.isArray(arg)) assert.deepEqual(call[1], arg); else assert.equal(call[1], arg);
  });
}
test('pass questions are answered locally', () => {
  const app = mockApp();
  const r = localCommand(app, 'when is the next pass of the ISS over London');
  assert.match(r, /rises 17:04 UTC/);
  assert.deepEqual(app.calls.find((c) => c[0] === 'passes').slice(1), ['iss', 'london']);
});
test('unknown places and objects are reported, not guessed', () => {
  assert.equal(localCommand(mockApp(), 'fly to atlantis'), null);
  assert.match(localCommand(mockApp(), 'track nothing at all'), /No object matches/);
});
test('free-form questions fall through to the assistant', () => {
  for (const q of ['how many aircraft are over India right now?', 'which satellite is highest?', 'explain what a sun-synchronous orbit is']) assert.equal(localCommand(mockApp(), q), null, q);
});
test('tool schemas are well formed', () => {
  const tools = toolDefs();
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length, 'unique names');
  for (const t of tools) {
    assert.match(t.name, /^[a-z_]{3,40}$/); assert.ok(t.description.length > 20);
    if (t.inputSchema) {
      assert.equal(t.inputSchema.type, 'object');
      for (const r of t.inputSchema.required || []) assert.ok(r in t.inputSchema.properties, `${t.name}.${r} declared`);
    }
  }
});
test('executeTool dispatches every tool and rejects unknown ones', () => {
  const app = mockApp();
  const inputs = { fly_to: { place: 'london' }, track_object: { query: 'iss' }, search_objects: { query: 'x' }, count_in_region: { lat: 0, lon: 0, radius_km: 100, kind: 'aircraft' },
    set_layer: { layer: 'ships', visible: false }, set_satellite_filter: { classes: ['all'] }, set_optics: { mode: 'nvg' }, set_time_scale: { multiplier: 60 }, predict_passes: { satellite: 'iss', place: 'london' }, open_panel: { panel: 'stats' }, get_status: {} };
  for (const t of toolDefs()) assert.doesNotThrow(() => executeTool(app, t.name, inputs[t.name]), t.name);
  assert.throws(() => executeTool(app, 'delete_everything', {}), /Unknown tool/);
  assert.throws(() => executeTool(app, 'fly_to', { place: 'atlantis' }), /Unknown place/);
  assert.ok(SAT_CLASSES.includes('starlink'));
});

test('fly_to: coordinates decide between places that share a name', async () => {
  const { executeTool } = await import('../../src/commands.js'); const texas = { lat: 28.85, lon: -96.92 }, app = { resolvePlace: () => texas, flyTo() {} };
  assert.equal(executeTool(app, 'fly_to', { place: 'Victoria', lat: -1, lon: 33 }).lat, -1);
  assert.equal(executeTool(app, 'fly_to', { place: 'Victoria', lat: 28, lon: -97 }).lat, 28.85); assert.equal(executeTool(app, 'fly_to', { place: 'Victoria' }).lat, 28.85);
});
