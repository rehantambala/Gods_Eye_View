// Place names the console understands without an assistant: built-in cities, seas and launch sites,
// every country in Natural Earth (with its outline, for "over France"), and 3,142 airports from
// OpenFlights by IATA code, name and city.
import { feature } from 'topojson-client';
import { PLACES } from './geo.js';

const COUNTRY_ALIASES = {
  'united states of america': ['united states', 'usa', 'us', 'america', 'the us', 'the usa', 'the states'],
  'united kingdom': ['uk', 'britain', 'great britain', 'england', 'scotland', 'wales', 'the uk'],
  'united arab emirates': ['uae', 'emirates'], russia: ['russian federation'], 'south korea': ['korea', 'republic of korea'],
  'north korea': ['dprk'], 'czechia': ['czech republic'], 'dem. rep. congo': ['democratic republic of the congo', 'drc', 'dr congo'],
  'central african rep.': ['central african republic'], 'bosnia and herz.': ['bosnia', 'bosnia and herzegovina'],
  'dominican rep.': ['dominican republic'], 'eq. guinea': ['equatorial guinea'], 's. sudan': ['south sudan'], 'w. sahara': ['western sahara'],
  'solomon is.': ['solomon islands'], 'falkland is.': ['falkland islands', 'falklands'], "côte d'ivoire": ['ivory coast', 'cote divoire'],
  taiwan: ['republic of china'], netherlands: ['holland'], myanmar: ['burma'], 'eswatini': ['swaziland'],
};
const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, '').replace(/[^a-z0-9.\- ]+/g, ' ').replace(/\s+/g, ' ').trim();

function polysOf(geom) { return geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : []; }
function ringArea(r) { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return Math.abs(a / 2); }
function inRing(lon, lat, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Levenshtein distance with an early exit once it exceeds `max`. */
export function editDistance(a, b, max = 3) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * createGazetteer({ countries: world-atlas topology, airports: [{ name, city, country, iata, lat, lon }] })
 * resolve(text) -> { name, kind, lat, lon, viewKm (camera altitude), country?, airport?, fuzzy? } | null
 */
export function createGazetteer({ countries, airports = [] } = {}) {
  const index = new Map();
  const add = (key, place, weak = false) => { key = norm(key); if (!key || (weak && index.has(key))) return; if (!index.has(key) || !weak) index.set(key, place); };
  // countries first, so that built-in city names and aliases may override
  const countryList = [];
  if (countries) {
    for (const f of feature(countries, countries.objects.countries).features) {
      const name = f.properties.name; if (!name) continue;
      const polys = polysOf(f.geometry);
      let minLon = 180, maxLon = -180, minLat = 90, maxLat = -90, big = null, bigA = -1;
      for (const p of polys) {
        const a = ringArea(p[0]); if (a > bigA) { bigA = a; big = p[0]; }
        for (const [lo, la] of p[0]) { if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo; if (la < minLat) minLat = la; if (la > maxLat) maxLat = la; }
      }
      let bminLon = 180, bmaxLon = -180, bminLat = 90, bmaxLat = -90;
      for (const [lo, la] of big) { bminLon = Math.min(bminLon, lo); bmaxLon = Math.max(bmaxLon, lo); bminLat = Math.min(bminLat, la); bmaxLat = Math.max(bmaxLat, la); }
      const span = Math.max(bmaxLon - bminLon, bmaxLat - bminLat);
      const c = { name: name.replace(/\.$/, ''), kind: 'country', lat: (bminLat + bmaxLat) / 2, lon: (bminLon + bmaxLon) / 2, viewKm: Math.min(16000, Math.max(1200, span * 160)), polys, bbox: [minLon, minLat, maxLon, maxLat], mainBox: [bminLon, bminLat, bmaxLon, bmaxLat] };
      countryList.push(c);
      add(name, c);
      for (const a of COUNTRY_ALIASES[norm(name)] || []) add(a, c);
    }
  }
  const nature = /^(lake|mount) |( falls| canyon| desert| rainforest)$/;
  const pretty = { 'united states of america': 'the United States', 'united kingdom': 'the United Kingdom', 'united arab emirates': 'the United Arab Emirates' };
  for (const c of countryList) c.label = pretty[norm(c.name)] || c.name;
  // built-in places (cities, seas, straits, launch sites)
  const seaWords = /(sea|ocean|canal|strait|channel|pacific|atlantic|mediterranean|pole)/;
  for (const [k, [lat, lon]] of Object.entries(PLACES)) {
    if (index.has(norm(k)) && index.get(norm(k)).kind === 'country') continue;
    const kind = seaWords.test(k) ? 'sea' : nature.test(k) || ['europe', 'africa'].includes(k) ? 'region' : 'city';
    add(k, { name: k.replace(/\b\w/g, (m) => m.toUpperCase()), kind, lat, lon, viewKm: kind === 'city' || nature.test(k) ? 2500 : 6000 });
  }
  // airports: IATA code, full name, name without the word "airport", and the city (weakly)
  const byIata = new Map();
  for (const a of airports) {
    const p = { name: a.name, kind: 'airport', lat: a.lat, lon: a.lon, viewKm: 900, airport: a };
    byIata.set(a.iata, p);
    add(a.name, p); add(a.name.replace(/\b(international )?airport\b/i, ''), p, true);
    add(a.iata + ' airport', p);
    if (a.city && norm(a.name).startsWith(norm(a.city) + ' ')) add(norm(a.name).slice(norm(a.city).length + 1).replace(/\b(international )?airport\b/, ''), p, true);
    if (a.city) add(a.city, { name: a.city, kind: 'city', lat: a.lat, lon: a.lon, viewKm: 2500, country: a.country }, true);
  }
  const keys = [...index.keys()];

  function coords(t) {
    const m = t.match(/^(-?\d+(?:\.\d+)?)\s*°?\s*([ns])?\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*°?\s*([ew])?$/i);
    if (!m) return null;
    let lat = +m[1], lon = +m[3];
    if (m[2] && m[2].toLowerCase() === 's') lat = -Math.abs(lat);
    if (m[4] && m[4].toLowerCase() === 'w') lon = -Math.abs(lon);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { name: `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`, kind: 'point', lat, lon, viewKm: 2500 };
  }

  function resolve(text, { fuzzy = true } = {}) {
    let t = norm(text).replace(/^(the|a)\s+/, '').replace(/\s+(right now|now|today|currently)$/, '');
    if (!t) return null;
    const c = coords(String(text).trim()); if (c) return c;
    if (/^[a-z]{3}$/.test(t) && byIata.has(t.toUpperCase()) && !index.has(t)) return byIata.get(t.toUpperCase());
    if (index.has(t)) return index.get(t);
    if (/^[a-z]{3}$/.test(t) && byIata.has(t.toUpperCase())) return byIata.get(t.toUpperCase());
    if (!fuzzy || t.length < 4) return null;
    const max = t.length >= 8 ? 2 : 1;
    let best = null, bestD = max + 1;
    for (const k of keys) {
      if (Math.abs(k.length - t.length) > max || k[0] !== t[0]) continue;
      const d = editDistance(t, k, max);
      if (d < bestD) { bestD = d; best = k; }
    }
    return best ? { ...index.get(best), fuzzy: true, heard: t } : null;
  }

  /** Longest place name contained in a phrase, scanning word n-grams. Returns { place, start, end } in words. */
  function findIn(text) {
    const words = norm(text).split(' ');
    for (let n = Math.min(6, words.length); n >= 1; n--) {
      for (let i = 0; i + n <= words.length; i++) {
        const k = words.slice(i, i + n).join(' ');
        if (n === 1 && (k.length < 3 || STOP.has(k))) continue;
        // "lake victoria" is not the town of Victoria: a landform beside the name means somewhere else
        if (BEFORE.has(words[i - 1]) || AFTER.has(words[i + n])) continue;
        if (index.has(k)) return { place: index.get(k), start: i, end: i + n, text: k };
      }
    }
    return null;
  }

  function countryAt(lat, lon) {
    for (const c of countryList) {
      const [a, b, cc, d] = c.bbox;
      if (lon < a || lon > cc || lat < b || lat > d) continue;
      for (const p of c.polys) if (inRing(lon, lat, p[0]) && !p.slice(1).some((h) => inRing(lon, lat, h))) return c;
    }
    return null;
  }
  /** True when a point lies inside the place: inside the outline for a country, within radiusKm otherwise. */
  function contains(place, lat, lon, radiusKm, dist) {
    if (place.kind === 'country' && place.polys) {
      const [a, b, cc, d] = place.bbox;
      if (lon < a || lon > cc || lat < b || lat > d) return false;
      return place.polys.some((p) => inRing(lon, lat, p[0]) && !p.slice(1).some((h) => inRing(lon, lat, h)));
    }
    return dist(place.lat, place.lon, lat, lon) <= radiusKm;
  }
  /** For vessels: within a margin of the country's outline box, since ships are offshore by definition. */
  function nearCountry(place, lat, lon, marginDeg = 2.5) {
    const [a, b, cc, d] = place.bbox;
    return lon >= a - marginDeg && lon <= cc + marginDeg && lat >= b - marginDeg && lat <= d + marginDeg;
  }
  return { resolve, findIn, countryAt, contains, nearCountry, countries: countryList, size: index.size, airportByIata: (c) => byIata.get(String(c).toUpperCase()) };
}

// words that are never place names on their own, even if an airport city happens to match
const BEFORE = new Set(['lake', 'mount', 'mt', 'river', 'cape', 'loch']), AFTER = new Set(['falls', 'river', 'lake', 'mountains', 'mountain', 'desert', 'valley', 'glacier', 'volcano', 'canyon', 'waterfall']);
const STOP = new Set(['the', 'and', 'for', 'all', 'any', 'how', 'many', 'are', 'there', 'what', 'show', 'me', 'my', 'now', 'over', 'near', 'above', 'in', 'on', 'to', 'from', 'of', 'at', 'is', 'it', 'by', 'with', 'flights', 'flight', 'planes', 'plane', 'ships', 'ship', 'satellites', 'satellite', 'aircraft', 'most', 'next', 'pass', 'passes', 'when', 'where', 'which', 'who', 'track', 'follow', 'find', 'fly', 'go', 'take', 'zoom', 'only', 'just', 'hide', 'time', 'speed', 'fast', 'slow', 'high', 'low', 'new', 'old', 'big', 'long', 'list', 'count', 'tell', 'about', 'can', 'see', 'visible', 'right', 'live', 'real', 'like', 'mode', 'view', 'normal', 'night', 'vision', 'thermal', 'grid', 'labels', 'borders', 'layer', 'layers', 'stats', 'help', 'status', 'this', 'that', 'those', 'these', 'they', 'them', 'a', 'an', 'up', 'down', 'out', 'back', 'forward', 'ahead', 'hour', 'hours', 'day', 'days', 'minute', 'minutes', 'iss', 'gps', 'geo', 'star', 'one', 'two', 'three', 'ten', 'five', 'local', 'mars', 'sun', 'moon', 'earth', 'globe', 'world', 'home']);
