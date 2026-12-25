// Propagates the whole satellite catalogue with SGP4 off the main thread.
// Messages in:  { type: 'init', sats: [{ l1, l2 } | { omm }] }   { type: 'step', id, t }
// Messages out: { type: 'ready', n }   { type: 'frame', id, t, ms, buf }  where buf holds STRIDE floats per satellite:
//   x, y, z (scene units: Earth radius 1, y towards the north pole), lat, lon, alt (km), speed (km/s), ok (1 or 0)
import { twoline2satrec, json2satrec, propagate, gstime } from 'satellite.js';
import { stepCatalogue, STRIDE } from './sat-step.js';

let recs = [];
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    recs = m.sats.map((s) => { try { const r = s.l1 ? twoline2satrec(s.l1, s.l2) : json2satrec(s.omm); return r && !r.error ? r : null; } catch { return null; } });
    self.postMessage({ type: 'ready', n: recs.length });
  } else if (m.type === 'step') {
    const t0 = performance.now();
    const buf = m.buf && m.buf.length === recs.length * STRIDE ? m.buf : new Float32Array(recs.length * STRIDE);
    stepCatalogue(recs, new Date(m.t), buf, propagate, gstime);
    self.postMessage({ type: 'frame', id: m.id, t: m.t, ms: performance.now() - t0, buf }, [buf.buffer]);
  }
};
