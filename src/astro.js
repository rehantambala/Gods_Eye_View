// Where the Sun and Moon really are. Pure functions of time, checked in the tests against JPL Horizons.
//   Sun   Meeus, Astronomical Algorithms, ch. 25       about 0.01 degrees
//   Moon  Meeus ch. 47 (main terms of ELP2000-82)      about 0.02 degrees, 30 km
//   Moon's rotation: IAU 2009 pole and prime meridian, so libration is included
// Scene frame: Earth-fixed, 1 = Earth's mean radius, y north, x at longitude 0, -z at 90 E.
const D = Math.PI / 180, R_KM = 6371, AU_KM = 149597870.7;
export const MOON_R = 1737.4 / R_KM, SUN_R = 695700 / R_KM;
const mod = (x, n = 360) => ((x % n) + n) % n, sin = (d) => Math.sin(d * D), cos = (d) => Math.cos(d * D);
const JD = (date) => +date / 86400000 + 2440587.5;
const TT = (date) => JD(date) + 69.2 / 86400;             // dynamical time; Delta T for the 2020s
const cent = (jd) => (jd - 2451545) / 36525;
const obliquity = (T) => 23.4392911 - 0.0130042 * T + 0.00256 * cos(125.04 - 1934.136 * T);
const nutLon = (T) => -0.00478 * sin(125.04 - 1934.136 * T) - 0.00037 * sin(2 * (280.4665 + 36000.7698 * T));

/** Apparent sidereal time at Greenwich, degrees. */
export function sidereal(date) {
  const jd = JD(date), T = cent(jd);
  return mod(280.46061837 + 360.98564736629 * (jd - 2451545) + 0.000387933 * T * T + nutLon(T) * cos(obliquity(T)));
}
function equatorial(lon, lat, T) {
  const e = obliquity(T), x = cos(lat) * cos(lon), y = cos(lat) * sin(lon), z = sin(lat);
  return [x, y * cos(e) - z * sin(e), y * sin(e) + z * cos(e)];
}
const body = (v, km) => ({ v, km, ra: mod(Math.atan2(v[1], v[0]) / D), dec: Math.asin(v[2]) / D });

export function sunAt(date) {
  const T = cent(TT(date)), M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T, e = 0.016708634 - 0.000042037 * T;
  const C = (1.914602 - 0.004817 * T) * sin(M) + (0.019993 - 0.000101 * T) * sin(2 * M) + 0.000289 * sin(3 * M);
  const lon = 280.46646 + 36000.76983 * T + 0.0003032 * T * T + C;
  const au = (1.000001018 * (1 - e * e)) / (1 + e * cos(M + C));
  return { ...body(equatorial(lon - 0.00569 + nutLon(T), 0, T), au * AU_KM), lon: mod(lon) };
}

// D, M, M', F, longitude (1e-6 deg), distance (1e-3 km)
const LR = [[0,0,1,0,6288774,-20905355],[2,0,-1,0,1274027,-3699111],[2,0,0,0,658314,-2955968],[0,0,2,0,213618,-569925],[0,1,0,0,-185116,48888],[0,0,0,2,-114332,-3149],[2,0,-2,0,58793,246158],[2,-1,-1,0,57066,-152138],[2,0,1,0,53322,-170733],[2,-1,0,0,45758,-204586],[0,1,-1,0,-40923,-129620],[1,0,0,0,-34720,108743],[0,1,1,0,-30383,104755],[2,0,0,-2,15327,10321],[0,0,1,2,-12528,0],[0,0,1,-2,10980,79661],[4,0,-1,0,10675,-34782],[0,0,3,0,10034,-23210],[4,0,-2,0,8548,-21636],[2,1,-1,0,-7888,24208],[2,1,0,0,-6766,30824],[1,0,-1,0,-5163,-8379],[1,1,0,0,4987,-16675],[2,-1,1,0,4036,-12831],[2,0,2,0,3994,-10445],[4,0,0,0,3861,-11650],[2,0,-3,0,3665,14403],[0,1,-2,0,-2689,-7003],[2,0,-1,2,-2602,0],[2,-1,-2,0,2390,10056],[1,0,1,0,-2348,6322],[2,-2,0,0,2236,-9884]];
// D, M, M', F, latitude (1e-6 deg)
const B = [[0,0,0,1,5128122],[0,0,1,1,280602],[0,0,1,-1,277693],[2,0,0,-1,173237],[2,0,-1,1,55413],[2,0,-1,-1,46271],[2,0,0,1,32573],[0,0,2,1,17198],[2,0,1,-1,9266],[0,0,2,-1,8822],[2,-1,0,-1,8216],[2,0,-2,-1,4324],[2,0,1,1,4200],[2,1,0,-1,-3359],[2,-1,-1,1,2463],[2,-1,0,1,2211],[2,-1,-1,-1,2065],[0,1,-1,-1,-1870],[4,0,-1,-1,1828],[0,1,0,1,-1794],[0,0,0,3,-1749],[0,1,-1,1,-1565]];

export function moonAt(date) {
  const T = cent(TT(date));
  const L = 218.3164477 + 481267.88123421 * T - 0.0015786 * T * T, d = 297.8501921 + 445267.1114034 * T - 0.0018819 * T * T;
  const M = 357.5291092 + 35999.0502909 * T, Mp = 134.9633964 + 477198.8675055 * T + 0.0087414 * T * T, F = 93.272095 + 483202.0175233 * T - 0.0036539 * T * T;
  const E = 1 - 0.002516 * T, A1 = 119.75 + 131.849 * T, A2 = 53.09 + 479264.29 * T, A3 = 313.45 + 481266.484 * T;
  let l = 3958 * sin(A1) + 1962 * sin(L - F) + 318 * sin(A2), r = 0;
  let b = -2235 * sin(L) + 382 * sin(A3) + 175 * sin(A1 - F) + 175 * sin(A1 + F) + 127 * sin(L - Mp) - 115 * sin(L + Mp);
  for (const [a, m, p, f, sl, sr] of LR) { const g = a * d + m * M + p * Mp + f * F, k = E ** Math.abs(m); l += sl * k * sin(g); r += sr * k * cos(g); }
  for (const [a, m, p, f, sb] of B) b += sb * E ** Math.abs(m) * sin(a * d + m * M + p * Mp + f * F);
  const lon = L + l / 1e6 + nutLon(T);
  return { ...body(equatorial(lon, b / 1e6, T), 385000.56 + r / 1000), lon: mod(lon) };
}

/** Equatorial direction to the Earth-fixed scene frame. */
export function toScene(v, gst, k = 1) {
  const c = cos(gst), s = sin(gst);
  return [(v[0] * c + v[1] * s) * k, v[2] * k, (v[0] * s - v[1] * c) * k];
}
export const sunScene = (date) => toScene(sunAt(date).v, sidereal(date));
export function moonScene(date) { const m = moonAt(date); return toScene(m.v, sidereal(date), m.km / R_KM); }

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** The Moon's body axes [longitude 0, longitude 90 E, north] as equatorial unit vectors of date. */
export function moonAxes(date) {
  const n = TT(date) - 2451545, T = n / 36525;
  const E1 = 125.045 - 0.0529921 * n, E2 = 250.089 - 0.1059842 * n, E3 = 260.008 + 13.0120009 * n, E4 = 176.625 + 13.3407154 * n, E5 = 357.529 + 0.9856003 * n;
  const ra = 269.9949 + 0.0031 * T - 3.8787 * sin(E1) - 0.1204 * sin(E2) + 0.07 * sin(E3) - 0.0172 * sin(E4);
  const de = 66.5392 + 0.013 * T + 1.5419 * cos(E1) + 0.0239 * cos(E2) - 0.0278 * cos(E3) + 0.0068 * cos(E4);
  const W = 38.3213 + 13.17635815 * n - 1.4e-12 * n * n + 3.561 * sin(E1) + 0.1208 * sin(E2) - 0.0642 * sin(E3) + 0.0158 * sin(E4) + 0.0252 * sin(E5);
  const pole = [cos(de) * cos(ra), cos(de) * sin(ra), sin(de)], node = [-sin(ra), cos(ra), 0], q = cross(pole, node);
  const mix = (a, b) => node.map((x, i) => x * a + q[i] * b);
  // precession from J2000 to the equator of date
  const z = 0.640616 * T, th = 0.556753 * T;
  const rot = ([x, y, w]) => { const a = x * cos(z) - y * sin(z), b = x * sin(z) + y * cos(z), c = a * cos(th) - w * sin(th), e = a * sin(th) + w * cos(th); return [c * cos(z) - b * sin(z), c * sin(z) + b * cos(z), e]; };
  return [mix(cos(W), sin(W)), mix(-sin(W), cos(W)), pole].map(rot);
}
/** Direction from the Moon's centre as selenographic longitude and latitude. */
function seleno(axes, v) { const [x, y, z] = axes.map((a) => dot(a, v)); return { lon: Math.atan2(y, x) / D, lat: Math.asin(z / Math.hypot(x, y, z)) / D }; }

const NAMES = ['New Moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full Moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];
/** Phase angle in longitude: 0 new, 90 first quarter, 180 full. */
export const elongation = (date) => mod(moonAt(date).lon - sunAt(date).lon);
export function moonPhase(date) {
  const m = moonAt(date), s = sunAt(date), axes = moonAxes(date);
  const toSun = m.v.map((x, i) => s.v[i] * s.km - x * m.km), toEarth = m.v.map((x) => -x), n = Math.hypot(...toSun);
  const el = mod(m.lon - s.lon);
  return { angle: el, lit: (1 + dot(toSun, toEarth) / n) / 2, name: NAMES[Math.round(el / 45) % 8], km: m.km, subEarth: seleno(axes, toEarth), subSun: seleno(axes, toSun) };
}
/** Next moment the phase angle reaches a target (0 new, 180 full). */
export function nextPhase(date, target) {
  const gap = (t) => mod(elongation(new Date(t)) - target + 180) - 180;
  let t = +date + (mod(target - elongation(date)) / 360) * 29.530589 * 86400000;
  for (let i = 0; i < 6; i++) t -= (gap(t) / 360) * 29.530589 * 86400000;
  return new Date(t <= +date ? nextPhase(new Date(+date + 86400000), target) : t);
}

/** Altitude and azimuth in degrees from a place, with parallax and without refraction. */
export function altAz(b, date, lat, lon) {
  const p = toScene(b.v, sidereal(date), b.km / R_KM), up = [cos(lat) * cos(lon), sin(lat), -cos(lat) * sin(lon)];
  const v = p.map((x, i) => x - up[i]), n = Math.hypot(...v), east = [-sin(lon), 0, -cos(lon)], north = [-sin(lat) * cos(lon), cos(lat), sin(lat) * sin(lon)];
  return { alt: Math.asin(dot(v, up) / n) / D, az: mod(Math.atan2(dot(v, east), dot(v, north)) / D) };
}
/** Next rise and set (upper limb, standard refraction) within a day or so; null where there is none. */
export function riseSet(which, date, lat, lon, hours = 26) {
  const at = which === 'moon' ? moonAt : sunAt, h = (t) => { const d = new Date(t); return altAz(at(d), d, lat, lon).alt + 0.833; };
  const out = { rise: null, set: null, up: h(+date) > 0 }, step = 600000;
  for (let t = +date, a = h(t); t < +date + hours * 3600000 && !(out.rise && out.set); t += step) {
    const b = h(t + step), k = a <= 0 && b > 0 ? 'rise' : a > 0 && b <= 0 ? 'set' : null;
    if (k && !out[k]) { let lo = t, hi = t + step; for (let i = 0; i < 16; i++) { const m = (lo + hi) / 2; if ((h(m) > 0) === (a > 0)) lo = m; else hi = m; } out[k] = new Date(hi); }
    a = b;
  }
  return out;
}

/** Next solar eclipse seen anywhere on Earth: { time, kind, lat, lon } at its greatest. */
export function nextSolarEclipse(date) {
  let from = +date - 3 * 3600000;
  for (let k = 0; k < 14; k++) {
    const nm = +nextPhase(new Date(from), 0);
    // distance of the shadow axis from the Earth's centre, in Earth radii
    const axis = (t) => { const d = new Date(t), g = sidereal(d), m = moonScene(d), s = toScene(sunAt(d).v, g, sunAt(d).km / R_KM), u = m.map((x, i) => x - s[i]), n = Math.hypot(...u), w = u.map((x) => x / n), along = dot(m, w), p = m.map((x, i) => x - w[i] * along); return { r: Math.hypot(...p), p, w, m }; };
    let a = nm - 3 * 3600000, b = nm + 3 * 3600000;
    for (let i = 0; i < 40; i++) { const x = a + (b - a) * 0.382, y = a + (b - a) * 0.618; if (axis(x).r < axis(y).r) b = y; else a = x; }
    const t = (a + b) / 2, q = axis(t);
    if (q.r < 1.55 && t > +date - 1800000) {
      const c = q.r < 1 ? q.p.map((x, i) => x - q.w[i] * Math.sqrt(1 - q.r * q.r)) : q.p.map((x) => x / q.r);
      const gap = Math.hypot(...q.m.map((x, i) => x - c[i])), big = MOON_R / gap > SUN_R / (sunAt(new Date(t)).km / R_KM);
      return { time: new Date(t), kind: q.r >= 0.9972 ? 'partial' : big ? 'total' : 'annular', lat: Math.asin(c[1]) / D, lon: Math.atan2(-c[2], c[0]) / D };
    }
    from = nm + 86400000;
  }
  return null;
}
