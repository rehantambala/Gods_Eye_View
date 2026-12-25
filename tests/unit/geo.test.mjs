import { test } from 'node:test';
import assert from 'node:assert/strict';
import { haversine, bearing, destination, gcInterp, llaToXYZ, xyzToLL, subsolar } from '../../src/geo.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (tolerance ${tol})`);

// Reference distances from geographiclib (Karney 2013) on the WGS84 ellipsoid. The app uses a sphere,
// which differs from the ellipsoid by at most about 0.5 %.
test('haversine agrees with WGS84 geodesics within the spherical-earth error', () => {
  near(haversine(51.5074, -0.1278, 48.8566, 2.3522), 343.9, 343.9 * 0.006, 'London to Paris');
  near(haversine(40.7128, -74.006, 51.5074, -0.1278), 5585.2, 5585.2 * 0.006, 'New York to London');
  near(haversine(17.385, 78.4867, 1.3521, 103.8198), 3290.9, 3290.9 * 0.006, 'Hyderabad to Singapore');
  near(haversine(0, 0, 0, 180), Math.PI * 6371, 0.01, 'half circumference');
  assert.equal(haversine(10, 20, 10, 20), 0);
});

test('haversine is symmetric and satisfies the triangle inequality', () => {
  for (let i = 0; i < 200; i++) {
    const p = [Math.random() * 180 - 90, Math.random() * 360 - 180], q = [Math.random() * 180 - 90, Math.random() * 360 - 180], r = [Math.random() * 180 - 90, Math.random() * 360 - 180];
    near(haversine(...p, ...q), haversine(...q, ...p), 1e-6, 'symmetry');
    assert.ok(haversine(...p, ...r) <= haversine(...p, ...q) + haversine(...q, ...r) + 1e-6, 'triangle inequality');
  }
});

test('bearing gives cardinal directions', () => {
  near(bearing(0, 0, 10, 0), 0, 1e-9, 'north');
  near(bearing(0, 0, 0, 10), 90, 1e-9, 'east');
  near(bearing(10, 0, 0, 0), 180, 1e-9, 'south');
  near(bearing(0, 10, 0, 0), 270, 1e-9, 'west');
});

test('destination inverts bearing and distance', () => {
  for (let i = 0; i < 300; i++) {
    const lat = Math.random() * 140 - 70, lon = Math.random() * 360 - 180, brg = Math.random() * 360, d = Math.random() * 3000 + 1;
    const p = destination(lat, lon, brg, d);
    near(haversine(lat, lon, p.lat, p.lon), d, d * 1e-6 + 1e-6, 'distance travelled');
    assert.ok(p.lon >= -180 && p.lon <= 180, 'longitude wrapped');
  }
});

test('great-circle interpolation stays on the arc', () => {
  const a = [51.47, -0.45], b = [1.36, 103.99];
  const d = haversine(...a, ...b);
  for (const f of [0, 0.1, 0.33, 0.5, 0.9, 1]) {
    const p = gcInterp(...a, ...b, f);
    near(haversine(...a, p.lat, p.lon) + haversine(p.lat, p.lon, ...b), d, 0.01, 'point on arc');
    near(haversine(...a, p.lat, p.lon), f * d, 0.01, 'fraction of distance');
  }
});

test('scene coordinates round-trip', () => {
  for (let i = 0; i < 300; i++) {
    const lat = Math.random() * 178 - 89, lon = Math.random() * 358 - 179, alt = Math.random() * 36000;
    const [x, y, z] = llaToXYZ(lat, lon, alt);
    const r = xyzToLL(x, y, z);
    near(r.lat, lat, 1e-6, 'lat'); near(r.lon, lon, 1e-6, 'lon'); near(r.altKm, alt, 1e-3, 'alt');
  }
  const [x, y, z] = llaToXYZ(0, 0, 0); near(x, 1, 1e-12, 'x'); near(y, 0, 1e-12, 'y'); near(z, 0, 1e-12, 'z');
  near(llaToXYZ(90, 0, 0)[1], 1, 1e-12, 'north pole is +y');
});

// Reference positions from PyEphem (VSOP87 solar theory).
test('sub-solar point agrees with an ephemeris to within half a degree', () => {
  const REF = [['2026-03-20T12:00:00Z', -0.05, 1.86], ['2026-06-21T12:00:00Z', 23.44, 0.45], ['2026-12-21T12:00:00Z', -23.44, -0.48], ['2026-10-24T00:00:00Z', -11.68, 176.07], ['2026-10-24T06:00:00Z', -11.77, 86.06]];
  for (const [t, lat, lon] of REF) {
    const p = subsolar(new Date(t));
    near(p.lat, lat, 0.5, t + ' latitude');
    near(((p.lon - lon + 540) % 360) - 180, 0, 0.5, t + ' longitude');
  }
});
