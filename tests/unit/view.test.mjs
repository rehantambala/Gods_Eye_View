import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json2satrec } from 'satellite.js';
import { demoSatellites } from '../../src/data/demo.js';
import { predictPasses, visibleWindow, isSunlit, sunElevation, skyTrack } from '../../src/passes.js';
import { subsolar, llaToXYZ } from '../../src/geo.js';
import { encodeView, decodeView, SHARED_LAYERS } from '../../src/share.js';
import { createSaved, loadObserver, saveObserver } from '../../src/saved.js';

const T0 = new Date('2026-10-24T12:00:00Z');
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const layers = Object.fromEntries(SHARED_LAYERS.map((l) => [l, l !== 'ships']));

test('the Sun is overhead at the subsolar point and the far side is in shadow', () => {
  const ss = subsolar(T0), far = [-ss.lat, ss.lon > 0 ? ss.lon - 180 : ss.lon + 180];
  assert.ok(sunElevation(ss.lat, ss.lon, T0) > 89.9);
  assert.ok(sunElevation(...far, T0) < -89.9);
  assert.equal(isSunlit(llaToXYZ(ss.lat, ss.lon, 400), T0), true);
  assert.equal(isSunlit(llaToXYZ(...far, 400), T0), false, 'low orbit behind the Earth is eclipsed');
});

test('visible passes happen only in a dark sky, and not every pass is visible', () => {
  const rec = json2satrec(demoSatellites(T0).find((s) => s.OBJECT_NAME.startsWith('ISS')));
  const obs = { lat: 17.39, lon: 78.49 };
  const passes = predictPasses(rec, obs, T0, { hours: 240, limit: 60 });
  const seen = passes.map((p) => [p, visibleWindow(rec, obs, p)]);
  const vis = seen.filter(([, w]) => w);
  assert.ok(vis.length > 0 && vis.length < passes.length, `${vis.length} of ${passes.length}`);
  for (const [p, w] of vis) {
    assert.ok(w.from >= p.rise && w.to <= p.set);
    assert.ok(sunElevation(obs.lat, obs.lon, w.from) <= -6);
  }
  const track = skyTrack(rec, obs, passes[0]);
  assert.ok(Math.abs(Math.max(...track.map((q) => q.el)) - passes[0].maxEl) < 1.5, 'the sky track reaches the predicted height');
});

test('a view survives the round trip through a link', () => {
  const v = { lat: 17.39, lon: -78.49, altKm: 4000, selected: { kind: 'satellite', id: '25544' }, time: T0.getTime(), optics: 2, layers };
  assert.deepEqual(decodeView(encodeView(v)), v);
});

test('damaged links are refused or trimmed to their valid parts', () => {
  for (const h of ['', '#', '#section', '#at=1,2', '#at=x,y,z', '#at=95,0,400', '#at=0,200,400']) assert.equal(decodeView(h), null, h);
  assert.deepEqual(decodeView('#at=10,20,9e9&sel=rocket:1&t=9999-01-01&optics=7'), { lat: 10, lon: 20, altKm: 60000 });
});

test('saved objects persist, toggle off and survive corrupt or missing storage', () => {
  const store = memory(), iss = { kind: 'satellite', id: 25544, label: 'ISS' };
  assert.equal(createSaved(store).toggle(iss), true);
  const again = createSaved(store);
  assert.ok(again.has(iss)); assert.equal(again.has({ ...iss, kind: 'ship' }), false);
  assert.equal(again.toggle(iss), false); assert.equal(createSaved(store).list.length, 0);
  store.setItem('gev-saved', '{bad'); assert.deepEqual(createSaved(store).list, []);
  assert.equal(createSaved(null).toggle(iss), true);
  saveObserver(store, { name: 'Delhi', lat: 28.6, lon: 77.2 }); assert.equal(loadObserver(store).name, 'Delhi');
  store.setItem('gev-observer', '{"name":"x","lat":500,"lon":0}'); assert.equal(loadObserver(store), null);
});
