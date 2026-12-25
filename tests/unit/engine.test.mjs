// The propagation step shared by the worker and the main thread, and the blending between frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { twoline2satrec, propagate, gstime, eciToGeodetic } from 'satellite.js';
import { stepCatalogue, blend, STRIDE } from '../../src/sat-step.js';
import { greatCircle } from '../../src/plates.js';

// ISS elements (epoch 2026 day 297)
const L1 = '1 25544U 98067A   26297.50000000  .00016717  00000-0  30306-3 0  9993';
const L2 = '2 25544  51.6400 120.0000 0005000  80.0000 280.0000 15.49800000456789';
const rec = twoline2satrec(L1, L2);
const T = new Date('2026-10-24T18:00:00Z');

test('one step agrees with the exact geodetic conversion', () => {
  const out = stepCatalogue([rec, null], T, new Float32Array(2 * STRIDE), propagate, gstime);
  const pv = propagate(rec, T), g = eciToGeodetic(pv.position, gstime(T));
  assert.equal(out[7], 1); assert.equal(out[STRIDE + 7], 0, 'a missing record is marked not ok');
  assert.ok(Math.abs(out[3] - g.latitude * 180 / Math.PI) < 0.3, 'latitude within 0.3° (spherical against ellipsoidal)');
  let dl = Math.abs(out[4] - g.longitude * 180 / Math.PI); dl = Math.min(dl, 360 - dl);
  assert.ok(dl < 1e-3, 'longitude matches');
  assert.ok(out[5] > 350 && out[5] < 460, `altitude ${out[5]} km`);
  assert.ok(out[6] > 7.5 && out[6] < 7.8, `speed ${out[6]} km/s`);
  assert.ok(Math.abs(Math.hypot(out[0], out[1], out[2]) - (6371 + out[5]) / 6371) < 1e-4, 'scene radius matches altitude');
});

test('blending stays on the orbit, not on the chord between frames', () => {
  const step = 360e3;   // six minutes, as at 3,600x with a 100 ms frame
  const A = stepCatalogue([rec], T, new Float32Array(STRIDE), propagate, gstime);
  const B = stepCatalogue([rec], new Date(T.getTime() + step), new Float32Array(STRIDE), propagate, gstime);
  const mid = new Float32Array(3);
  const f = blend(A, T.getTime(), B, T.getTime() + step, T.getTime() + step / 2, mid, 1);
  assert.equal(f, 0.5);
  const exact = stepCatalogue([rec], new Date(T.getTime() + step / 2), new Float32Array(STRIDE), propagate, gstime);
  const r = Math.hypot(...mid), rExact = Math.hypot(exact[0], exact[1], exact[2]);
  assert.ok(Math.abs(r - rExact) * 6371 < 5, `radius off by ${((r - rExact) * 6371).toFixed(1)} km`);
  const err = Math.hypot(mid[0] - exact[0], mid[1] - exact[1], mid[2] - exact[2]) * 6371;
  assert.ok(err < 60, `midpoint ${err.toFixed(1)} km from the exact position`);
});

test('blending clamps extrapolation and holds when paused', () => {
  const A = stepCatalogue([rec], T, new Float32Array(STRIDE), propagate, gstime);
  const dst = new Float32Array(3);
  assert.equal(blend(A, 0, A, 1000, 9000, dst, 1), 1.5);
  assert.equal(blend(A, 5, A, 5, 5, dst, 1), 1, 'equal times use the newer frame');
  assert.deepEqual([...dst], [A[0], A[1], A[2]]);
});

test('great circles: endpoints exact, London to New York bows north', () => {
  const gc = greatCircle([51.47, -0.45], [40.64, -73.78], 40);
  assert.deepEqual(gc[0].map((v) => +v.toFixed(4)), [51.47, -0.45]);
  assert.deepEqual(gc[40].map((v) => +v.toFixed(4)), [40.64, -73.78]);
  assert.ok(Math.max(...gc.map((p) => p[0])) > 52, 'the route peaks north of both ends');
});
