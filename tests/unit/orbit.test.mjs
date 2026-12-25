import { test } from 'node:test';
import assert from 'node:assert/strict';
import { json2satrec, propagate, gstime, eciToGeodetic } from 'satellite.js';
import { demoSatellites } from '../../src/data/demo.js';
import { predictPasses, lookAngles, footprintRadius, groundTrack, regime, subPoint, fastEcf } from '../../src/passes.js';
import { llaToXYZ } from '../../src/geo.js';

const T0 = new Date('2026-10-24T12:00:00Z');
const sats = demoSatellites(T0);
const byName = (n) => sats.find((s) => s.OBJECT_NAME.startsWith(n));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tolerance ${tol})`);

test('demo catalogue is deterministic and complete', () => {
  assert.deepEqual(demoSatellites(T0).map((s) => s.OBJECT_NAME), sats.map((s) => s.OBJECT_NAME));
  assert.equal(sats.length, 1619);
  assert.equal(new Set(sats.map((s) => s.NORAD_CAT_ID)).size, sats.length, 'unique NORAD ids');
});

test('every demo element set propagates for a week inside its shell', () => {
  const shells = { station: [370, 440], science: [500, 530], starlink: [540, 575], oneweb: [1190, 1240], comms: [770, 820], nav: [18900, 23400], geo: [35700, 35870], eo: [490, 830], debris: [500, 1700] };
  for (const s of sats) {
    const rec = json2satrec(s);
    for (const h of [0, 24, 72, 168]) {
      const p = subPoint(rec, new Date(T0.getTime() + h * 3600e3));
      assert.ok(p, `${s.OBJECT_NAME} propagates at +${h} h`);
      const [lo, hi] = shells[s.cls];
      assert.ok(p.alt >= lo && p.alt <= hi, `${s.OBJECT_NAME} altitude ${p.alt.toFixed(0)} km within ${lo}-${hi}`);
    }
  }
});

test('orbital periods follow Kepler’s third law', () => {
  const period = (s) => (2 * Math.PI) / json2satrec(s).no; // minutes
  near(period(byName('ISS')), 92.9, 0.6, 'ISS-like orbit');
  near(period(byName('GPS')), 717.9, 3, 'GPS half sidereal day');
  near(period(byName('GEO')), 1436.1, 2, 'geostationary sidereal day');
});

test('a geostationary object stays fixed over the ground', () => {
  const rec = json2satrec(byName('GEO-SIM 1'));
  const a = subPoint(rec, T0), b = subPoint(rec, new Date(T0.getTime() + 6 * 3600e3));
  near(a.lat, 0, 0.2, 'equatorial'); near(((a.lon - b.lon + 540) % 360) - 180, 0, 0.5, 'longitude drift over 6 h');
});

test('orbital speed matches vis-viva at LEO and GEO', () => {
  const mu = 398600.4418;
  for (const n of ['ISS', 'GEO-SIM 1']) {
    const p = subPoint(json2satrec(byName(n)), T0);
    near(p.vel, Math.sqrt(mu / (6378.137 + p.alt)), 0.05, n + ' speed');
  }
});

test('pass prediction agrees with a brute-force scan', () => {
  const rec = json2satrec(byName('ISS'));
  const obs = { lat: 17.39, lon: 78.49 };
  const passes = predictPasses(rec, obs, T0, { hours: 24, minEl: 10, limit: 10 });
  assert.ok(passes.length >= 2, 'at least two passes in 24 h');
  // brute force at 2 s resolution
  const runs = []; let inRun = false, start = 0, maxEl = -90;
  for (let t = T0.getTime(); t <= T0.getTime() + 24 * 3600e3; t += 2000) {
    const el = lookAngles(rec, new Date(t), obs).el;
    if (el > 10 && !inRun) { inRun = true; start = t; maxEl = el; }
    if (inRun) maxEl = Math.max(maxEl, el);
    if (el <= 10 && inRun) { inRun = false; runs.push({ rise: start, set: t, maxEl }); }
  }
  assert.equal(passes.length, runs.length, 'same number of passes');
  passes.forEach((p, i) => {
    near(p.rise.getTime(), runs[i].rise, 3000, `pass ${i} rise`);
    near(p.set.getTime(), runs[i].set, 3000, `pass ${i} set`);
    near(p.maxEl, runs[i].maxEl, 0.2, `pass ${i} max elevation`);
    assert.ok(p.rise < p.max && p.max < p.set, 'rise < culmination < set');
  });
});

test('footprint radius matches the horizon geometry', () => {
  near(footprintRadius(400, 0), (Math.acos(6371 / 6771) * 180) / Math.PI, 1e-9, 'horizon at 400 km');
  near(footprintRadius(35786, 0), 81.3, 0.1, 'GEO sees 81 degrees');
  assert.ok(footprintRadius(400, 10) < footprintRadius(400, 0), 'elevation mask shrinks it');
});

test('ground track is continuous', () => {
  const tr = groundTrack(json2satrec(byName('ISS')), T0, { back: 0, ahead: 95, step: 1 });
  assert.equal(tr.length, 96);
  for (let i = 1; i < tr.length; i++) {
    const dLat = Math.abs(tr[i].lat - tr[i - 1].lat);
    assert.ok(dLat < 4.5, `latitude step ${dLat} per minute`);
  }
});

test('regime classification', () => {
  assert.equal(regime(420), 'LEO'); assert.equal(regime(20200), 'MEO'); assert.equal(regime(35786), 'GEO'); assert.equal(regime(40000), 'HEO');
});

test('per-frame fast conversion matches the exact geodetic conversion', () => {
  let worstLat = 0, worstLon = 0, worstAlt = 0;
  for (const s of sats.filter((_, i) => i % 7 === 0)) {
    const rec = json2satrec(s), d = new Date(T0.getTime() + 3600e3), g = gstime(d), pv = propagate(rec, d);
    const f = fastEcf(pv.position, g), e = eciToGeodetic(pv.position, g);
    worstLat = Math.max(worstLat, Math.abs(f.lat - e.latitude * 180 / Math.PI));
    worstLon = Math.max(worstLon, Math.abs(((f.lon - e.longitude * 180 / Math.PI + 540) % 360) - 180));
    worstAlt = Math.max(worstAlt, Math.abs(f.alt - e.height));
    const ref = llaToXYZ(f.lat, f.lon, f.alt);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(ref[k] - f.xyz[k]) < 1e-9, 'scene coordinates consistent with llaToXYZ');
  }
  assert.ok(worstLat < 0.2, `latitude within 0.2 degrees (worst ${worstLat.toFixed(3)})`);
  assert.ok(worstLon < 1e-9, `longitude exact (worst ${worstLon})`);
  assert.ok(worstAlt < 22, `altitude within the 21 km equatorial bulge (worst ${worstAlt.toFixed(1)} km)`);
});
