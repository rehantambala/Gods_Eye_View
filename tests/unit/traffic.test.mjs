import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoAircraft, demoShips } from '../../src/data/demo.js';
import { haversine } from '../../src/geo.js';

test('aircraft move at their ground speed along great circles', () => {
  const ac = demoAircraft(300); ac.tick(0);
  const before = ac.list.map((a) => ({ lat: a.lat, lon: a.lon, flown: a.flown, gs: a.gsKt, from: a.from }));
  ac.tick(60);
  let checked = 0;
  ac.list.forEach((a, i) => {
    if (a.from !== before[i].from) return; // re-routed on arrival
    const moved = haversine(before[i].lat, before[i].lon, a.lat, a.lon), expected = (before[i].gs * 1.852 * 60) / 3600;
    assert.ok(Math.abs(moved - expected) < expected * 0.01 + 0.05, `aircraft ${i}: ${moved.toFixed(2)} km vs ${expected.toFixed(2)} km`);
    checked++;
  });
  assert.ok(checked > 290);
});

test('aircraft parameters are realistic', () => {
  const ac = demoAircraft(); ac.tick(0);
  for (const a of ac.list) {
    assert.ok(a.gsKt >= 430 && a.gsKt <= 500, 'cruise speed');
    assert.ok(a.altFt >= 28000 && a.altFt <= 41000, 'cruise altitude');
    assert.ok(a.dist >= 700, 'route length');
    assert.ok(a.lat >= -90 && a.lat <= 90 && a.lon >= -180 && a.lon <= 180, 'valid coordinates');
    assert.ok(a.track >= 0 && a.track < 360, 'track in range');
  }
});

test('flights re-route on arrival', () => {
  const ac = demoAircraft(50); ac.tick(0);
  const routes = ac.list.map((a) => a.from[0] + a.to[0]);
  for (let h = 0; h < 30; h++) ac.tick(3600);
  const changed = ac.list.filter((a, i) => a.from[0] + a.to[0] !== routes[i]).length;
  assert.ok(changed > 40, `${changed} of 50 flights started a new route in 30 hours`);
});

test('vessels stay near their lanes and move at service speed', () => {
  const sh = demoShips(200); sh.tick(0);
  const p0 = sh.list.map((v) => [v.lat, v.lon]);
  sh.tick(600);
  sh.list.forEach((v, i) => {
    const moved = haversine(p0[i][0], p0[i][1], v.lat, v.lon), expected = (v.sogKt * 1.852 * 600) / 3600;
    assert.ok(moved <= expected * 1.05 + 0.5, `vessel ${i} moved ${moved.toFixed(2)} km, expected at most ${expected.toFixed(2)}`);
    assert.ok(v.sogKt >= 11 && v.sogKt <= 20, 'service speed');
  });
});

test('generation is deterministic', () => {
  const a = demoAircraft(20), b = demoAircraft(20); a.tick(0); b.tick(0);
  assert.deepEqual(a.list.map((x) => x.callsign), b.list.map((x) => x.callsign));
});
