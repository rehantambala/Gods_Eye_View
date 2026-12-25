// Satellite pass prediction and ground geometry, independent of the renderer so it can be unit-tested.
import { propagate, gstime, eciToGeodetic, eciToEcf, ecfToLookAngles } from 'satellite.js';
import { R_KM, llaToXYZ, subsolar } from './geo.js';

const D2R = Math.PI / 180, R2D = 180 / Math.PI;

/** Sub-satellite point and altitude at a date, or null if propagation fails. */
export function subPoint(satrec, date) {
  const pv = propagate(satrec, date);
  if (!pv || !pv.position || isNaN(pv.position.x)) return null;
  const g = eciToGeodetic(pv.position, gstime(date));
  return { lat: g.latitude * R2D, lon: g.longitude * R2D, alt: g.height, vel: Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z) };
}

/** Elevation and azimuth (degrees) and range (km) of a satellite from an observer. */
export function lookAngles(satrec, date, obs) {
  const pv = propagate(satrec, date);
  if (!pv || !pv.position || isNaN(pv.position.x)) return null;
  const ecf = eciToEcf(pv.position, gstime(date));
  const la = ecfToLookAngles({ latitude: obs.lat * D2R, longitude: obs.lon * D2R, height: (obs.altKm || 0) }, ecf);
  return { el: la.elevation * R2D, az: ((la.azimuth * R2D) + 360) % 360, range: la.rangeSat };
}

/**
 * Next passes above minEl degrees within hours, found by coarse stepping and bisection refinement.
 * Returns [{ rise, set, max, maxEl, azRise, azSet }] with Date objects.
 */
export function predictPasses(satrec, obs, start, { hours = 24, minEl = 10, step = 30, limit = 5 } = {}) {
  const out = [];
  const t0 = start.getTime(), t1 = t0 + hours * 3600e3;
  const el = (t) => { const a = lookAngles(satrec, new Date(t), obs); return a ? a.el - minEl : -90; };
  const refine = (a, b) => { // root of el between a (sign sa) and b
    let fa = el(a);
    for (let i = 0; i < 24; i++) { const m = (a + b) / 2, fm = el(m); if (Math.sign(fm) === Math.sign(fa)) { a = m; fa = fm; } else b = m; }
    return (a + b) / 2;
  };
  let prevT = t0, prev = el(t0), rise = prev > 0 ? t0 : null;
  for (let t = t0 + step * 1000; t <= t1 && out.length < limit; t += step * 1000) {
    const cur = el(t);
    if (prev <= 0 && cur > 0) rise = refine(prevT, t);
    if (prev > 0 && cur <= 0 && rise != null) {
      const set = refine(prevT, t);
      // golden-section search for the culmination
      let a = rise, b = set;
      for (let i = 0; i < 40; i++) { const m1 = a + (b - a) * 0.382, m2 = a + (b - a) * 0.618; if (el(m1) < el(m2)) a = m1; else b = m2; }
      const max = (a + b) / 2;
      out.push({ rise: new Date(rise), set: new Date(set), max: new Date(max), maxEl: el(max) + minEl,
        azRise: lookAngles(satrec, new Date(rise), obs).az, azSet: lookAngles(satrec, new Date(set), obs).az });
      rise = null;
    }
    prev = cur; prevT = t;
  }
  return out;
}

/** Ground track: sub-satellite points from -back to +ahead minutes. */
export function groundTrack(satrec, date, { back = 30, ahead = 95, step = 1 } = {}) {
  const pts = [];
  for (let m = -back; m <= ahead; m += step) {
    const p = subPoint(satrec, new Date(date.getTime() + m * 60000));
    if (p) pts.push({ lat: p.lat, lon: p.lon, m });
  }
  return pts;
}

/** Angular radius (degrees) of the area that sees the satellite above minEl. */
export function footprintRadius(altKm, minEl = 10) {
  const e = minEl * D2R;
  const lam = Math.acos((R_KM / (R_KM + altKm)) * Math.cos(e)) - e;
  return lam * R2D;
}

/** Orbit regime from altitude. */
export function regime(altKm) {
  if (altKm < 2000) return 'LEO';
  if (altKm < 35000) return 'MEO';
  if (altKm < 36500) return 'GEO';
  return 'HEO';
}

/**
 * TEME position (km) to Earth-fixed spherical latitude, longitude and radius-based altitude, plus
 * scene coordinates (1 = Earth radius, y up). Used every frame for every satellite.
 */
export function fastEcf(pos, gmst, out = { lat: 0, lon: 0, alt: 0, xyz: [0, 0, 0] }) {
  const c = Math.cos(gmst), s = Math.sin(gmst);
  const x = pos.x * c + pos.y * s, y = -pos.x * s + pos.y * c, z = pos.z, r = Math.hypot(x, y, z);
  out.lat = Math.asin(z / r) * R2D; out.lon = Math.atan2(y, x) * R2D; out.alt = r - R_KM;
  out.xyz[0] = x / R_KM; out.xyz[1] = z / R_KM; out.xyz[2] = -y / R_KM;
  return out;
}

/** Elevation of the Sun in degrees at a place. */
export function sunElevation(lat, lon, date) {
  const ss = subsolar(date), a = llaToXYZ(lat, lon), b = llaToXYZ(ss.lat, ss.lon);
  return 90 - Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * R2D;
}

/** Is a point (scene units, Earth radius = 1) in sunlight? The Earth's shadow is taken as a cylinder. */
export function isSunlit(p, date) {
  const ss = subsolar(date), s = llaToXYZ(ss.lat, ss.lon);
  const along = p[0] * s[0] + p[1] * s[1] + p[2] * s[2];
  return along > 0 || p[0] * p[0] + p[1] * p[1] + p[2] * p[2] - along * along > 1;
}

/**
 * The part of a pass that could be seen with the naked eye: a dark sky at the observer (Sun below
 * -6 degrees) while the satellite is still sunlit. Says nothing about brightness or cloud.
 * Returns { from, to } or null.
 */
export function visibleWindow(satrec, obs, pass, stepS = 10) {
  let from = null, to = null;
  const end = pass.set.getTime();
  for (let t = pass.rise.getTime(); t <= end; t += stepS * 1000) {
    const d = new Date(t);
    if (sunElevation(obs.lat, obs.lon, d) > -6) continue;
    const pv = propagate(satrec, d);
    if (!pv || !pv.position || isNaN(pv.position.x)) continue;
    if (isSunlit(fastEcf(pv.position, gstime(d)).xyz, d)) { from = from || d; to = d; }
  }
  return from ? { from, to } : null;
}

/** Track of a pass across the observer's sky: [{ az, el }] in degrees. */
export function skyTrack(satrec, obs, pass, n = 40) {
  const a = pass.rise.getTime(), b = pass.set.getTime(), out = [];
  for (let k = 0; k <= n; k++) { const l = lookAngles(satrec, new Date(a + ((b - a) * k) / n), obs); if (l) out.push({ az: l.az, el: l.el }); }
  return out;
}
