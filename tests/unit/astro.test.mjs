// Reference values: JPL Horizons, geocentric apparent places (QUANTITIES 2, 10, 14, 20), retrieved December 2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunAt, moonAt, moonPhase, nextPhase, riseSet, nextSolarEclipse, moonScene, sunScene } from '../../src/astro.js';
const near = (a, b, tol, m) => { const d = Math.abs(((a - b + 540) % 360) - 180); assert.ok(d <= tol, `${m}: ${a} vs ${b}, off by ${d.toFixed(4)}`); };
const min = (a, iso, tol, m) => assert.ok(Math.abs(a - Date.parse(iso)) < tol * 60000, `${m}: ${a.toISOString()} vs ${iso}`);
const AU = 149597870.7;
// time, moon RA, dec, lit %, sub-Earth lon, lat, distance (au), sun RA, dec, distance (au)
const REF = [
  ['2026-12-26T00:00:00Z', 124.415678, 21.461455, 94.34009, 3.492776, -2.282872, 0.00240173610417, 274.583903, -23.370601, 0.98349642],
  ['2026-12-27T18:00:00Z', 149.489812, 11.831027, 81.20428, 6.106136, 0.682318, 0.00245297206788, 276.523812, -23.302081, 0.9834304],
  ['2027-01-15T06:00:00Z', 14.403355, 10.914301, 43.73359, 352.252026, -5.637556, 0.00257723460305, 296.779029, -21.157493, 0.98363127],
  ['2027-05-25T00:00:00Z', 296.784736, -22.868819, 81.5678, 359.806005, 2.243373, 0.00270425206678, 61.577023, 20.86962, 1.01269944],
  ['2027-08-02T09:36:00Z', 132.097639, 18.012085, 0.00085, 0.420456, -0.226771, 0.00238892322285, 132.341356, 17.766937, 1.01491415],
];
test('Sun and Moon positions agree with JPL Horizons', () => {
  for (const [t, ra, dec, , , , au, sra, sdec, sau] of REF) {
    const d = new Date(t), m = moonAt(d), s = sunAt(d);
    near(m.ra, ra, 0.03, t + ' Moon RA'); near(m.dec, dec, 0.02, t + ' Moon dec'); assert.ok(Math.abs(m.km - au * AU) < 60, `${t} Moon distance off by ${(m.km - au * AU).toFixed(0)} km`);
    near(s.ra, sra, 0.01, t + ' Sun RA'); near(s.dec, sdec, 0.01, t + ' Sun dec'); assert.ok(Math.abs(s.km / AU - sau) < 1e-4);
  }
});
test('the Moon shows the right phase and the right face, libration included', () => {
  for (const [t, , , lit, lon, lat] of REF) {
    const p = moonPhase(new Date(t));
    assert.ok(Math.abs(p.lit * 100 - lit) < 0.1, `${t} lit ${p.lit * 100} vs ${lit}`);
    near(p.subEarth.lon, lon, 0.1, t + ' libration in longitude'); near(p.subEarth.lat, lat, 0.1, t + ' libration in latitude');
  }
});
test('the total eclipse of 2 August 2027 is found over Egypt, after the annular one in February', () => {
  const a = nextSolarEclipse(new Date('2026-12-25T00:00:00Z'));
  assert.equal(a.kind, 'annular'); min(a.time, '2027-02-06T16:00:00Z', 3, 'annular');
  const b = nextSolarEclipse(new Date('2027-03-01T00:00:00Z'));
  assert.equal(b.kind, 'total'); min(b.time, '2027-08-02T10:07:00Z', 3, 'total'); near(b.lat, 25.5, 0.6, 'latitude'); near(b.lon, 33.2, 0.8, 'longitude');
  const m = moonScene(b.time), s = sunScene(b.time), n = Math.hypot(...m);
  assert.ok((m[0] * s[0] + m[1] * s[1] + m[2] * s[2]) / n > 0.9999, 'Moon and Sun line up in the scene');
});
test('phases advance and rise and set times are sensible', () => {
  const t = new Date('2026-12-25T17:00:00Z'), full = nextPhase(t, 180), nw = nextPhase(t, 0);
  assert.ok(full > t && nw > t); assert.ok(moonPhase(full).lit > 0.99); assert.ok(moonPhase(nw).lit < 0.01);
  min(riseSet('sun', new Date('2026-12-25T18:30:00Z'), 28.61, 77.21).rise, '2026-12-26T01:42:00Z', 4, 'sunrise in Delhi');
  assert.equal(riseSet('sun', new Date('2026-12-21T00:00:00Z'), 78, 15).rise, null, 'polar night');
});
