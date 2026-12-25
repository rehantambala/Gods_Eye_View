// Demo data used when live feeds are unreachable (for example inside a sandboxed preview).
// Everything here is generated. Orbits follow the real shells and inclinations of each
// constellation, flights follow great circles between real airports, ships follow real
// shipping lanes, but no object corresponds to a real vehicle's current position.
import { haversine, gcInterp, bearing, destination, llaToXYZ } from '../geo.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

const MU = 398600.4418;
const meanMotion = (altKm) => {
  const a = 6378.137 + altKm;
  return (Math.sqrt(MU / a ** 3) * 86400) / (2 * Math.PI); // rev/day
};

export function demoSatellites(now = new Date()) {
  const r = rng(42);
  const epoch = now.toISOString().replace('Z', '');
  const out = [];
  let id = 90000;
  const add = (name, cls, alt, inc, raan, ma, ecc = 0.0001) =>
    out.push({
      OBJECT_NAME: name, NORAD_CAT_ID: id++, EPOCH: epoch, MEAN_MOTION: meanMotion(alt), ECCENTRICITY: ecc,
      INCLINATION: inc, RA_OF_ASC_NODE: ((raan % 360) + 360) % 360, ARG_OF_PERICENTER: 0, MEAN_ANOMALY: ((ma % 360) + 360) % 360,
      BSTAR: 0, MEAN_MOTION_DOT: 0, MEAN_MOTION_DDOT: 0, cls, simulated: true,
    });

  add('ISS (SIMULATED ORBIT)', 'station', 418, 51.64, 210, 40);
  add('TIANGONG (SIMULATED ORBIT)', 'station', 385, 41.47, 95, 200);
  add('HUBBLE (SIMULATED ORBIT)', 'science', 515, 28.47, 300, 120);
  for (let p = 0; p < 72; p++) for (let s = 0; s < 12; s++)
    add(`STARLINK-SIM ${String(p * 12 + s + 1).padStart(4, '0')}`, 'starlink', 550, 53, p * 5, s * 30 + p * 2.5);
  for (let p = 0; p < 18; p++) for (let s = 0; s < 20; s++)
    add(`ONEWEB-SIM ${String(p * 20 + s + 1).padStart(4, '0')}`, 'oneweb', 1200, 87.9, p * 10, s * 18 + p * 9);
  for (let p = 0; p < 6; p++) for (let s = 0; s < 11; s++)
    add(`IRIDIUM-SIM ${p * 11 + s + 1}`, 'comms', 780, 86.4, p * 31.6, s * 32.7 + p * 16);
  for (let p = 0; p < 6; p++) for (let s = 0; s < 5; s++)
    add(`GPS-SIM ${p * 5 + s + 1}`, 'nav', 20180, 55, p * 60, s * 72 + p * 15, 0.005);
  for (let p = 0; p < 3; p++) for (let s = 0; s < 8; s++)
    add(`GALILEO-SIM ${p * 8 + s + 1}`, 'nav', 23222, 56, p * 120, s * 45);
  for (let p = 0; p < 3; p++) for (let s = 0; s < 8; s++)
    add(`GLONASS-SIM ${p * 8 + s + 1}`, 'nav', 19100, 64.8, p * 120 + 60, s * 45 + 15);
  for (let i = 0; i < 48; i++) add(`GEO-SIM ${i + 1}`, 'geo', 35786, r() * 0.1, 0, i * 7.5 + r() * 3);
  for (let i = 0; i < 60; i++) add(`EO-SIM ${i + 1}`, 'eo', 500 + r() * 300, 97.4 + r() * 0.8, r() * 360, r() * 360);
  for (let i = 0; i < 140; i++) add(`DEBRIS-SIM ${i + 1}`, 'debris', 600 + r() * 900, 60 + r() * 45, r() * 360, r() * 360, r() * 0.02);
  return out;
}

const AIRPORTS = [
  ['JFK', 40.64, -73.78], ['LAX', 33.94, -118.41], ['ORD', 41.97, -87.91], ['ATL', 33.64, -84.43], ['SFO', 37.62, -122.38],
  ['MIA', 25.79, -80.29], ['YYZ', 43.68, -79.63], ['MEX', 19.44, -99.07], ['GRU', -23.43, -46.47], ['EZE', -34.82, -58.54],
  ['BOG', 4.7, -74.15], ['LHR', 51.47, -0.45], ['CDG', 49.01, 2.55], ['FRA', 50.03, 8.57], ['AMS', 52.31, 4.76],
  ['MAD', 40.47, -3.56], ['FCO', 41.8, 12.25], ['IST', 41.26, 28.74], ['SVO', 55.97, 37.41], ['DXB', 25.25, 55.36],
  ['DOH', 25.27, 51.61], ['CAI', 30.12, 31.41], ['JNB', -26.14, 28.24], ['NBO', -1.32, 36.93], ['LOS', 6.58, 3.32],
  ['HYD', 17.24, 78.43], ['BOM', 19.09, 72.87], ['DEL', 28.56, 77.1], ['BLR', 13.2, 77.71], ['MAA', 12.99, 80.17],
  ['SIN', 1.36, 103.99], ['BKK', 13.69, 100.75], ['HKG', 22.31, 113.91], ['PEK', 40.08, 116.58], ['PVG', 31.14, 121.81],
  ['ICN', 37.46, 126.44], ['HND', 35.55, 139.78], ['SYD', -33.94, 151.18], ['MEL', -37.67, 144.84], ['AKL', -37.0, 174.79],
  ['CGK', -6.13, 106.66], ['MNL', 14.51, 121.02], ['ANC', 61.17, -149.99], ['HNL', 21.32, -157.92], ['KEF', 63.99, -22.61],
  ['SEA', 47.45, -122.31], ['DFW', 32.9, -97.04], ['DEN', 39.86, -104.67], ['LIM', -12.02, -77.11], ['SCL', -33.39, -70.79],
];

export function demoAircraft(n = 1100) {
  const r = rng(7);
  const list = [];
  const route = (f) => {
    let a, b, d;
    do { a = AIRPORTS[(r() * AIRPORTS.length) | 0]; b = AIRPORTS[(r() * AIRPORTS.length) | 0]; d = haversine(a[1], a[2], b[1], b[2]); } while (a === b || d < 700);
    f.from = a; f.to = b; f.dist = d; f.flown = r() * d;
    f.gsKt = 430 + r() * 70; f.altFt = d < 1500 ? 28000 + r() * 8000 : 33000 + r() * 8000;
    f.callsign = 'SIM' + String((r() * 9000 + 1000) | 0);
  };
  for (let i = 0; i < n; i++) { const f = { id: 'ac' + i, kind: 'aircraft', simulated: true }; route(f); list.push(f); }
  return {
    list,
    tick(dt) {
      for (const f of list) {
        f.flown += (f.gsKt * 1.852 * dt) / 3600;
        if (f.flown >= f.dist) route(f), (f.flown = 0);
        // slerp between cached unit vectors of the route end points
        if (f._route !== f.from) {
          const A = llaToXYZ(f.from[1], f.from[2]), B = llaToXYZ(f.to[1], f.to[2]);
          const ang = Math.acos(Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2])));
          f._A = A; f._B = B; f._ang = Math.max(ang, 1e-9); f._route = f.from; f._k = 0;
        }
        const fr = f.flown / f.dist, w = f._ang;
        const a = Math.sin((1 - fr) * w) / Math.sin(w), b = Math.sin(fr * w) / Math.sin(w);
        const x = a * f._A[0] + b * f._B[0], y = a * f._A[1] + b * f._B[1], z = a * f._A[2] + b * f._B[2];
        const r = Math.hypot(x, y, z);
        f.lat = Math.asin(y / r) * 57.29577951308232; f.lon = Math.atan2(-z, x) * 57.29577951308232;
        if ((f._k++ & 3) === 0) f.track = bearing(f.lat, f.lon, f.to[1], f.to[2]);
        if (f._labelFor !== f.route) { f.label = `${f.callsign} ${f.from[0]}→${f.to[0]}`; f._labelFor = f.route; }
      }
    },
  };
}

// lon, lat waypoints along major shipping lanes
const LANES = [
  [[121.8, 31], [123, 28], [119.8, 24], [114.5, 21.4], [110, 15], [105.5, 4], [103.9, 1.25], [100.5, 3.2], [97.5, 5.8], [88, 6], [80.5, 5.6], [70, 9], [58, 13], [51, 12.3], [43.4, 12.6], [41, 15.5], [38, 20.5], [34.5, 26.5], [32.6, 29.7], [32.3, 31.5], [27, 33.5], [20, 35], [12, 37.2], [5, 37.6], [-5.6, 35.95], [-9.5, 37], [-10, 43], [-5.5, 48.5], [1.5, 51], [3.9, 52]],
  [[121.8, 31], [130, 31.5], [140, 34], [160, 40], [180, 44], [-170, 46], [-150, 44], [-135, 40], [-123, 35], [-118.3, 33.7]],
  [[-73.8, 40.4], [-68, 40.6], [-55, 42], [-40, 45.5], [-25, 48], [-12, 49], [-5.5, 48.5], [1.5, 51], [3.9, 52]],
  [[-73.8, 40.4], [-74, 33], [-73.5, 24], [-74.2, 20], [-77, 15], [-79.9, 9.4], [-79.5, 8.7], [-82, 7], [-88, 11], [-100, 15.5], [-108, 21], [-116, 30], [-118.3, 33.7]],
  [[103.9, 1.25], [97, -2], [80, -8], [60, -20], [40, -32], [20, -36], [10, -30], [3, -15], [-5, 0], [-15, 12], [-18, 25], [-12, 33], [-5.6, 35.95]],
  [[56.4, 26.6], [57.5, 24.5], [61, 21], [70, 13], [77, 6.5], [80.5, 5.6], [88, 6], [95, 6], [99, 4], [103.9, 1.25], [110, 10], [114.5, 21.4], [121, 25], [126, 30.5], [129.5, 34], [135, 34.5]],
  [[-46.3, -24.2], [-35, -28], [-15, -33], [5, -36], [20, -36.5], [40, -32], [60, -25], [80, -15], [95, -8], [105.6, -6.2], [107, -3], [104.5, 1.1]],
  [[-90.3, 29], [-88, 26], [-84, 24.4], [-80, 25.2], [-79.5, 28], [-76, 34], [-73.8, 40.4]],
  [[4, 52], [8, 54.5], [10.5, 57.8], [12.5, 56], [18, 56], [24, 59.5]],
  [[151.3, -33.9], [153.5, -27], [150, -20], [143, -10.5], [132, -9], [118, -9], [115, -8.6], [107, -3], [104.5, 1.1]],
];

export function demoShips(n = 1100) {
  const r = rng(99);
  const lanes = LANES.map((pts) => {
    const segs = []; let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const [lo1, la1] = pts[i], [lo2, la2] = pts[i + 1];
      const d = haversine(la1, lo1, la2, lo2); segs.push({ la1, lo1, la2, lo2, d, start: total }); total += d;
    }
    return { segs, total };
  });
  const types = ['Cargo', 'Cargo', 'Cargo', 'Tanker', 'Tanker', 'Container', 'Container', 'Container', 'Bulk carrier', 'LNG carrier'];
  const list = [];
  for (let i = 0; i < n; i++) {
    const lane = lanes[(r() * lanes.length) | 0];
    list.push({
      id: 'sh' + i, kind: 'ship', simulated: true, lane, s: r() * lane.total, dir: r() < 0.5 ? 1 : -1,
      sogKt: 11 + r() * 9, offset: (r() - 0.5) * 30, type: types[(r() * types.length) | 0],
      name: 'SIM VESSEL ' + String(i + 1).padStart(3, '0'),
    });
  }
  return {
    list,
    tick(dt) {
      for (const v of list) {
        v.s += v.dir * (v.sogKt * 1.852 * dt) / 3600;
        if (v.s > v.lane.total) { v.s = v.lane.total; v.dir = -1; }
        if (v.s < 0) { v.s = 0; v.dir = 1; }
        const seg = v.lane.segs.find((g) => v.s >= g.start && v.s <= g.start + g.d) || v.lane.segs[v.lane.segs.length - 1];
        const f = Math.min(1, Math.max(0, (v.s - seg.start) / seg.d));
        const p = gcInterp(seg.la1, seg.lo1, seg.la2, seg.lo2, f);
        const brg = v.dir > 0 ? bearing(p.lat, p.lon, seg.la2, seg.lo2) : bearing(p.lat, p.lon, seg.la1, seg.lo1);
        const q = destination(p.lat, p.lon, brg + 90, v.offset); // spread vessels across the lane
        v.lat = q.lat; v.lon = q.lon; v.cog = brg;
        if (!v.label) v.label = `${v.name} · ${v.type}`;
      }
    },
  };
}

/**
 * Generated air traffic on the real route network (OpenFlights): each aircraft flies a real airline's
 * scheduled route between real airports, climbing out and descending at the ends, and on arrival
 * continues on another route from the same airport. Positions are generated, not live.
 */
export function routeAircraft(av, n = 2400, seed = 11) {
  const r = rng(seed);
  const ap = av.airports, al = av.airlines;
  const fromIdx = new Map();
  const ok = [];
  for (const rt of av.routes) {
    const a = ap[rt[1]], b = ap[rt[2]];
    if (!a || !b) continue;
    const d = haversine(a.lat, a.lon, b.lat, b.lon);
    if (d < 250) continue;
    const e = [rt[0], rt[1], rt[2], d];
    ok.push(e);
    if (!fromIdx.has(rt[1])) fromIdx.set(rt[1], []);
    fromIdx.get(rt[1]).push(e);
  }
  const code = (a) => [a.iata, a.lat, a.lon, a.name, a.city, a.country];
  const assign = (f, e, start) => {
    const line = al[e[0]] || {}, a = ap[e[1]], b = ap[e[2]];
    f.route = e; f.from = code(a); f.to = code(b); f.dist = e[3]; f.flown = start ? r() * e[3] : 0;
    f.airline = line.name || null; f.airlineCountry = line.country || null;
    f.callsign = (line.icao || line.iata || 'GEN') + String(((r() * 8900) | 0) + 100);
    f.cruiseFt = e[3] < 900 ? 24000 + r() * 9000 : e[3] < 3000 ? 31000 + r() * 7000 : 34000 + r() * 7000;
    f.cruiseKt = e[3] < 900 ? 330 + r() * 80 : 440 + r() * 60;
    f._route = null;
  };
  const list = [];
  for (let i = 0; i < n; i++) { const f = { id: 'ac' + i, kind: 'aircraft', simulated: true }; assign(f, ok[(r() * ok.length) | 0], true); list.push(f); }
  return {
    list,
    /**
     * Make sure every scheduled route between two places has a flight on it, by moving aircraft from
     * elsewhere onto those routes (the total stays the same). fromOk and toOk test an airport record
     * [iata, lat, lon, name, city, country]; airline, if given, limits the routes to that airline.
     * Returns the number of aircraft moved.
     */
    ensureRoute(fromOk, toOk, airline, keep = null, max = 8) {
      const edges = ok.filter((e) => fromOk(code(ap[e[1]])) && toOk(code(ap[e[2]])) && (!airline || (al[e[0]] && al[e[0]].name === airline.name)));
      if (!edges.length) return 0;
      const covered = new Set(list.filter((f) => edges.includes(f.route)).map((f) => f.route));
      let moved = 0;
      for (const e of edges) {
        if (covered.has(e) || moved >= max) continue;
        // take an aircraft that is not on one of these routes and not the one being looked at
        let f = null;
        for (let tries = 0; tries < 50 && !f; tries++) { const c = list[(r() * list.length) | 0]; if (c !== keep && !edges.includes(c.route)) f = c; }
        if (!f) break;
        assign(f, e, false); f.flown = (0.12 + r() * 0.76) * e[3]; f._labelFor = null;
        covered.add(e); moved++;
      }
      if (moved) this.tick(0);
      return moved;
    },
    tick(dt) {
      for (const f of list) {
        // climb over the first 180 km and descend over the last 220 km, slower near the ground
        const prof = Math.max(0.04, Math.min(1, f.flown / 180, (f.dist - f.flown) / 220));
        f.gsKt = 150 + (f.cruiseKt - 150) * Math.min(1, prof * 1.4);
        f.altFt = Math.round(f.cruiseFt * prof);
        f.flown += (f.gsKt * 1.852 * dt) / 3600;
        if (f.flown >= f.dist) { const next = fromIdx.get(f.route[2]); assign(f, next && next.length ? next[(r() * next.length) | 0] : ok[(r() * ok.length) | 0], false); }
        if (f._route !== f.route) {
          const A = llaToXYZ(f.from[1], f.from[2]), B = llaToXYZ(f.to[1], f.to[2]);
          f._A = A; f._B = B; f._ang = Math.max(Math.acos(Math.max(-1, Math.min(1, A[0] * B[0] + A[1] * B[1] + A[2] * B[2]))), 1e-9); f._route = f.route; f._k = 0;
        }
        const fr = f.flown / f.dist, w = f._ang;
        const a = Math.sin((1 - fr) * w) / Math.sin(w), b = Math.sin(fr * w) / Math.sin(w);
        const x = a * f._A[0] + b * f._B[0], y = a * f._A[1] + b * f._B[1], z = a * f._A[2] + b * f._B[2];
        const rr = Math.sqrt(x * x + y * y + z * z);
        f.lat = Math.asin(y / rr) * 57.29577951308232; f.lon = Math.atan2(-z, x) * 57.29577951308232;
        if ((f._k++ & 3) === 0) f.track = bearing(f.lat, f.lon, f.to[1], f.to[2]);
        if (f._labelFor !== f.route) { f.label = `${f.callsign} ${f.from[0]}→${f.to[0]}`; f._labelFor = f.route; }
      }
    },
  };
}
