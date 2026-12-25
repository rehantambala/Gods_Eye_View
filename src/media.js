// Photographs and short descriptions for selected objects and places, from Wikipedia.
//
// Wikipedia's REST summary endpoint is free, needs no key and allows cross-origin requests.
// The image is honest about what it shows: a photograph of the satellite itself when one exists,
// otherwise of its constellation or class, and for aircraft and vessels, of the airline or ship type.

const DEFAULT_BASE = 'https://en.wikipedia.org';

// Satellite names in the catalogue are terse; map the well-known ones to their article titles.
const SAT_TITLES = [
  [/^ISS\b|ZARYA/, 'International Space Station', null],
  [/^CSS\b|TIANHE|TIANGONG/, 'Tiangong space station', null],
  [/^HST$|HUBBLE/, 'Hubble Space Telescope', null],
  [/^STARLINK/, 'Starlink', 'One of several thousand Starlink satellites; the image shows the constellation.'],
  [/^ONEWEB/, 'OneWeb', 'One of the OneWeb constellation; the image shows the constellation.'],
  [/^IRIDIUM \d+ DEB|COSMOS 2251 DEB/, '2009 satellite collision', 'A fragment from the 2009 collision.'],
  [/^IRIDIUM/, 'Iridium satellite constellation', 'One of the Iridium constellation.'],
  [/^(NAVSTAR|GPS\b)/, 'Global Positioning System', 'One of the GPS constellation.'],
  [/^(GALILEO|GSAT0\d)/, 'Galileo (satellite navigation)', 'One of the Galileo constellation.'],
  [/^BEIDOU/, 'BeiDou', 'One of the BeiDou constellation.'],
  [/GLONASS/, 'GLONASS', 'One of the GLONASS constellation.'],
  [/^(IRNSS|NVS)/, 'Indian Regional Navigation Satellite System', 'One of India’s NavIC constellation.'],
  [/^NOAA[- ]?(\d+)/, (m) => `NOAA-${m[1]}`, null],
  [/^GOES[- ]?(\d+)/, (m) => `GOES-${m[1]}`, null],
  [/^METEOSAT/, 'Meteosat', null],
  [/^LANDSAT[- ]?(\d+)/, (m) => `Landsat ${m[1]}`, null],
  [/^SENTINEL[- ]?(\d)/, (m) => `Sentinel-${m[1]}`, null],
  [/^TERRA$/, 'Terra (satellite)', null], [/^AQUA$/, 'Aqua (satellite)', null], [/^SUOMI NPP/, 'Suomi NPP', null],
  [/^TIANGONG/, 'Tiangong space station', null],
  [/^CARTOSAT[- ]?(\d[A-Z]?)/, (m) => `Cartosat-${m[1]}`, null],
  [/^(DEB|.* DEB)$|\bR\/B\b|\bDEB\b/, 'Space debris', 'A piece of debris or a spent rocket stage; the image is general.'],
];
const CLASS_TITLES = {
  station: 'Space station', starlink: 'Starlink', oneweb: 'OneWeb', comms: 'Communications satellite', nav: 'Satellite navigation',
  geo: 'Geostationary orbit', eo: 'Earth observation satellite', weather: 'Weather satellite', science: 'Space telescope',
  military: 'Military satellite', debris: 'Space debris', other: 'Satellite',
};
const SHIP_TITLES = { Tanker: 'Oil tanker', Cargo: 'Container ship', Passenger: 'Cruise ship', Fishing: 'Fishing vessel', 'High-speed craft': 'High-speed craft', Vessel: 'Merchant vessel' };

/**
 * Plan the lookup for a subject: which article to try, a search to fall back on, a general article
 * as a last resort, and a note saying what the image shows when it is not the object itself.
 * Pure, so it can be tested without the network.
 */
export function planFor(o) {
  if (!o) return null;
  if (o.kind === 'satellite') {
    const name = String(o.label || '').toUpperCase().trim();
    for (const [re, title, note] of SAT_TITLES) {
      const m = name.match(re);
      if (m) return { title: typeof title === 'function' ? title(m) : title, note, fallback: CLASS_TITLES[o.cls] || 'Satellite' };
    }
    const clean = name.replace(/\s*\((.*?)\)\s*/g, ' ').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
    return { search: `${clean} satellite`, match: clean, note: null, fallback: CLASS_TITLES[o.cls] || 'Satellite', fallbackNote: 'No article was found for this satellite; the image shows its class.' };
  }
  if (o.kind === 'aircraft') {
    const t = o.type || '';
    if (o.airline) return { title: o.airline, note: 'The airline, not this aircraft.', fallback: 'Airliner', fallbackNote: 'A typical airliner, not this aircraft.' };
    return { title: 'Airliner', note: t ? `A typical ${t}; not this aircraft.` : 'A typical airliner, not this aircraft.' };
  }
  if (o.kind === 'ship') {
    const t = o.type || 'Vessel';
    return { title: SHIP_TITLES[t] || 'Merchant vessel', note: `A typical ${t.toLowerCase() === 'vessel' ? 'merchant vessel' : t.toLowerCase()}; not this vessel.` };
  }
  if (o.kind === 'country') return { title: o.name, note: null };
  if (o.kind === 'airport') return { title: o.airport ? o.airport.name : o.name, search: `${o.airport ? o.airport.name : o.name} airport`, match: (o.airport ? o.airport.city : o.name), note: null };
  if (o.kind === 'city') return { title: o.name, alt: o.country ? `${o.name}, ${o.country}` : null, note: null };
  if (o.kind === 'sea' || o.kind === 'region') return { title: o.name, note: null };
  return null;
}

/** Reduce an article summary to what the card shows. Disambiguation pages and pages without text are refused. */
export function fromSummary(j) {
  if (!j || j.type === 'disambiguation' || !j.extract) return null;
  const img = j.thumbnail || j.originalimage || null;
  // prefer the original when it is modest in size, which looks sharper on high-density screens
  const big = j.originalimage && j.originalimage.width <= 1600 ? j.originalimage : img;
  return {
    title: j.title,
    extract: j.extract.length > 420 ? j.extract.slice(0, 420).replace(/\s+\S*$/, '') + '…' : j.extract,
    image: big ? big.source : null, width: big ? big.width : 0, height: big ? big.height : 0,
    page: (j.content_urls && j.content_urls.desktop && j.content_urls.desktop.page) || null,
  };
}

const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
/** A search hit is accepted only if it shares a meaningful word with what was searched, to avoid unrelated pictures. */
export function plausible(hitTitle, match) {
  if (!match) return true;
  const want = norm(match).split(' ').filter((w) => w.length > 2 && !/^\d+$/.test(w));
  if (!want.length) return false;
  const have = new Set(norm(hitTitle).split(' '));
  return want.some((w) => have.has(w));
}

export function createMedia({ base = DEFAULT_BASE, fetchImpl = (...a) => fetch(...a), enabled = true } = {}) {
  const cache = new Map();
  const get = async (url) => {
    const r = await fetchImpl(url, { headers: { accept: 'application/json' } });
    return r.ok ? r.json() : null;
  };
  const summary = async (title) => {
    if (!title) return null;
    const key = 't:' + title;
    if (!cache.has(key)) cache.set(key, get(`${base}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`).then(fromSummary).catch(() => null));
    return cache.get(key);
  };
  const search = async (q, match) => {
    const key = 's:' + q;
    if (!cache.has(key)) {
      cache.set(key, get(`${base}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=3&format=json&origin=*`)
        .then((j) => { const hit = ((j && j.query && j.query.search) || []).find((h) => plausible(h.title, match)); return hit ? summary(hit.title) : null; })
        .catch(() => null));
    }
    return cache.get(key);
  };
  /** Resolve a subject to { title, extract, image, page, note } or null. Never throws. */
  async function lookup(o) {
    if (!enabled) return null;
    const plan = planFor(o);
    if (!plan) return null;
    try {
      let r = plan.title ? await summary(plan.title) : null;
      if (!r && plan.alt) r = await summary(plan.alt);
      if (!r && plan.search) r = await search(plan.search, plan.match);
      if (r) return { ...r, note: plan.note };
      if (plan.fallback) { const f = await summary(plan.fallback); if (f) return { ...f, note: plan.fallbackNote || plan.note || 'A general image of this kind of object.' }; }
    } catch { /* offline or blocked: no card */ }
    return null;
  }
  return { lookup, planFor, get enabled() { return enabled; } };
}
