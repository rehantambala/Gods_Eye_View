// Geodesy helpers. Scene units: 1 = Earth's mean radius (6371 km). Y is up (north pole).
import { sunScene } from './astro.js';
export const R_KM = 6371;
export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;

/** Latitude/longitude in degrees and altitude in km → scene-space [x, y, z]. */
export function llaToXYZ(lat, lon, altKm = 0, out = [0, 0, 0], o = 0) {
  const r = 1 + altKm / R_KM;
  const la = lat * D2R, lo = lon * D2R;
  out[o] = r * Math.cos(la) * Math.cos(lo);
  out[o + 1] = r * Math.sin(la);
  out[o + 2] = -r * Math.cos(la) * Math.sin(lo);
  return out;
}

export function xyzToLL(x, y, z) {
  const r = Math.hypot(x, y, z);
  return { lat: Math.asin(y / r) * R2D, lon: Math.atan2(-z, x) * R2D, altKm: (r - 1) * R_KM };
}

/** Great-circle distance in km. */
export function haversine(lat1, lon1, lat2, lon2) {
  const dLa = (lat2 - lat1) * D2R, dLo = (lon2 - lon1) * D2R;
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLo / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Point a fraction f along the great circle from (lat1,lon1) to (lat2,lon2). */
export function gcInterp(lat1, lon1, lat2, lon2, f) {
  const p1 = llaToXYZ(lat1, lon1), p2 = llaToXYZ(lat2, lon2);
  const d = Math.acos(Math.max(-1, Math.min(1, p1[0] * p2[0] + p1[1] * p2[1] + p1[2] * p2[2])));
  if (d < 1e-9) return { lat: lat1, lon: lon1 };
  const a = Math.sin((1 - f) * d) / Math.sin(d), b = Math.sin(f * d) / Math.sin(d);
  return xyzToLL(a * p1[0] + b * p2[0], a * p1[1] + b * p2[1], a * p1[2] + b * p2[2]);
}

/** Initial bearing in degrees from point 1 to point 2. */
export function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin((lon2 - lon1) * D2R) * Math.cos(lat2 * D2R);
  const x = Math.cos(lat1 * D2R) * Math.sin(lat2 * D2R) - Math.sin(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.cos((lon2 - lon1) * D2R);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}

/** Move from a point along a bearing by distKm (spherical dead reckoning). */
export function destination(lat, lon, brgDeg, distKm) {
  const d = distKm / R_KM, b = brgDeg * D2R, la = lat * D2R, lo = lon * D2R;
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
  const lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return { lat: la2 * R2D, lon: ((lo2 * R2D + 540) % 360) - 180 };
}

/** The point where the Sun is overhead. */
export function subsolar(date) {
  const [x, y, z] = sunScene(date);
  return { lat: Math.asin(y) * R2D, lon: Math.atan2(-z, x) * R2D };
}

/** Places the command console understands without an LLM. */
export const PLACES = {
  'lake victoria': [-1.0, 33.0], 'lake tanganyika': [-6.2, 29.6], 'lake malawi': [-12.0, 34.5], 'lake chad': [13.1, 14.5], 'lake baikal': [53.5, 108.2], 'lake superior': [47.7, -87.5],
  'lake michigan': [44.0, -87.0], 'lake titicaca': [-15.8, -69.4], 'lake geneva': [46.45, 6.55], 'victoria falls': [-17.92, 25.86], 'niagara falls': [43.08, -79.07],
  'mount everest': [27.99, 86.93], 'mount kilimanjaro': [-3.07, 37.35], 'mount fuji': [35.36, 138.73], 'grand canyon': [36.1, -112.1], 'sahara desert': [23.4, 13.0], 'amazon rainforest': [-4.0, -63.0],
  'new york': [40.71, -74.0], london: [51.51, -0.13], paris: [48.86, 2.35], tokyo: [35.68, 139.69],
  hyderabad: [17.39, 78.49], mumbai: [19.08, 72.88], delhi: [28.61, 77.21], 'new delhi': [28.61, 77.21],
  bengaluru: [12.97, 77.59], bangalore: [12.97, 77.59], chennai: [13.08, 80.27], kolkata: [22.57, 88.36],
  singapore: [1.35, 103.82], dubai: [25.2, 55.27], beijing: [39.9, 116.4], shanghai: [31.23, 121.47],
  'hong kong': [22.32, 114.17], sydney: [-33.87, 151.21], moscow: [55.76, 37.62], cairo: [30.04, 31.24],
  'los angeles': [34.05, -118.24], 'san francisco': [37.77, -122.42], chicago: [41.88, -87.63],
  'sao paulo': [-23.55, -46.63], 'rio de janeiro': [-22.91, -43.17], 'buenos aires': [-34.6, -58.38],
  'mexico city': [19.43, -99.13], toronto: [43.65, -79.38], lagos: [6.52, 3.38], nairobi: [-1.29, 36.82],
  'cape town': [-33.92, 18.42], istanbul: [41.01, 28.98], berlin: [52.52, 13.4], rome: [41.9, 12.5],
  madrid: [40.42, -3.7], seoul: [37.57, 126.98], bangkok: [13.76, 100.5], jakarta: [-6.21, 106.85],
  'suez canal': [30.5, 32.35], 'panama canal': [9.08, -79.68], 'strait of malacca': [3.0, 100.5],
  'strait of hormuz': [26.57, 56.25], 'english channel': [50.2, -1.0], 'red sea': [20.0, 38.5],
  'south china sea': [12.0, 114.0], 'mediterranean': [35.0, 18.0], 'north pole': [89.9, 0], 'south pole': [-89.9, 0],
  india: [21.0, 78.0], europe: [50.0, 10.0], 'united states': [39.5, -98.35], usa: [39.5, -98.35], africa: [2.0, 20.0],
  australia: [-25.3, 133.8], china: [35.0, 104.0], japan: [36.2, 138.25], brazil: [-14.2, -51.9], russia: [61.5, 105.3],
  'cape canaveral': [28.39, -80.6], 'kennedy space center': [28.57, -80.65], baikonur: [45.92, 63.34], sriharikota: [13.72, 80.23],
  greenwich: [51.48, 0.0], atlantic: [30.0, -40.0], pacific: [10.0, -150.0], 'indian ocean': [-10.0, 75.0],
};
