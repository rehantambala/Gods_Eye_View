// One propagation step for a whole catalogue, shared by the worker and the main-thread fallback
// so that both produce identical numbers.
export const STRIDE = 8;
const R_KM = 6371, R2D = 180 / Math.PI;

export function stepCatalogue(recs, date, out, propagate, gstime) {
  const g = gstime(date), c = Math.cos(g), s = Math.sin(g);
  for (let i = 0, j = 0; i < recs.length; i++, j += STRIDE) {
    const rec = recs[i];
    let pv = null;
    if (rec) { try { pv = propagate(rec, date); } catch { pv = null; } }
    const p = pv && pv.position;
    if (!p || isNaN(p.x)) { out[j + 7] = 0; continue; }
    // ECI to Earth-fixed by rotating through Greenwich sidereal time, then to scene axes
    const x = p.x * c + p.y * s, y = -p.x * s + p.y * c, z = p.z, r = Math.hypot(x, y, z);
    const alt = r - R_KM;
    out[j] = x / R_KM; out[j + 1] = z / R_KM; out[j + 2] = -y / R_KM;
    out[j + 3] = Math.asin(z / r) * R2D; out[j + 4] = Math.atan2(y, x) * R2D; out[j + 5] = alt;
    out[j + 6] = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
    out[j + 7] = alt > 80 && alt < 60000 ? 1 : 0;
  }
  return out;
}

/**
 * Blend two frames for display time t. Positions are interpolated along the chord and pushed back out to
 * the interpolated radius, so a long step at high time speed does not cut inside the orbit.
 * Writes x, y, z per satellite into dst (stride 3). f beyond 1 extrapolates, capped at 1.5.
 */
export function blend(A, tA, B, tB, t, dst, n) {
  const f = tB > tA ? Math.min(1.5, Math.max(0, (t - tA) / (tB - tA))) : 1;
  for (let i = 0, j = 0, k = 0; i < n; i++, j += STRIDE, k += 3) {
    if (!B[j + 7]) continue;
    if (!A[j + 7]) { dst[k] = B[j]; dst[k + 1] = B[j + 1]; dst[k + 2] = B[j + 2]; continue; }
    const ax = A[j], ay = A[j + 1], az = A[j + 2], bx = B[j], by = B[j + 1], bz = B[j + 2];
    const x = ax + (bx - ax) * f, y = ay + (by - ay) * f, z = az + (bz - az) * f;
    // Math.hypot is several times slower than a square root in V8, and this runs for every satellite
    const ra = Math.sqrt(ax * ax + ay * ay + az * az), rb = Math.sqrt(bx * bx + by * by + bz * bz);
    const q = (ra + (rb - ra) * f) / (Math.sqrt(x * x + y * y + z * z) || 1);
    dst[k] = x * q; dst[k + 1] = y * q; dst[k + 2] = z * q;
  }
  return f;
}
