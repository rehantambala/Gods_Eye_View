// Embedded data packs: a snapshot of the public satellite catalogue and the OpenFlights network.
// Each pack is base64-encoded gzip JSON (built by tools/build-data.py) and is decoded on demand,
// so the first frame of the globe is not held up by 1.6 MB of data.

async function gunzipJSON(b64) {
  const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

/** Owner codes used by the satellite catalogue, with the words people use for them. */
export const OWNERS = {
  US: ['united states', 'us', 'usa', 'american', 'america'], PRC: ['china', 'chinese', 'prc'], CIS: ['russia', 'russian', 'soviet'],
  UK: ['united kingdom', 'uk', 'british', 'britain'], JPN: ['japan', 'japanese'], IND: ['india', 'indian', 'isro'],
  FR: ['france', 'french'], GER: ['germany', 'german'], ESA: ['european', 'esa', 'european space agency'], IT: ['italy', 'italian'],
  SKOR: ['south korea', 'korean', 'south korean'], CA: ['canada', 'canadian'], SPN: ['spain', 'spanish'], TURK: ['turkey', 'turkish'],
  AUS: ['australia', 'australian'], UAE: ['uae', 'emirati', 'united arab emirates'], ISRA: ['israel', 'israeli'], BRAZ: ['brazil', 'brazilian'],
};
export const OWNER_NAME = { US: 'United States', PRC: 'China', CIS: 'Russia', UK: 'United Kingdom', JPN: 'Japan', IND: 'India', FR: 'France', GER: 'Germany', ESA: 'European Space Agency', IT: 'Italy', SKOR: 'South Korea', CA: 'Canada', SPN: 'Spain', TURK: 'Turkey', AUS: 'Australia', UAE: 'United Arab Emirates', ISRA: 'Israel', BRAZ: 'Brazil' };

let satPromise = null, avPromise = null;
/** { snapshot: ISO string, source, sats: [{ name, line1, line2, cls, owner, launch, type, site }] } */
export function satellitePack() {
  satPromise = satPromise || import('./packs/satellites.pack.js').then((m) => gunzipJSON(m.default)).then((p) => ({
    snapshot: p.snapshot, source: p.source,
    sats: p.rows.map((r) => ({ name: r[0], line1: r[1], line2: r[2], cls: r[3], owner: r[4], launch: r[5], type: r[6], site: r[7] })),
  }));
  return satPromise;
}
/** { airports: [{ name, city, country, iata, lat, lon }], airlines: [{ name, iata, icao, callsign, country }], routes: [[airline, src, dst]] } */
export function aviationPack() {
  avPromise = avPromise || import('./packs/aviation.pack.js').then((m) => gunzipJSON(m.default)).then((p) => ({
    source: p.source,
    airports: p.airports.map((r) => ({ name: r[0], city: r[1], country: r[2], iata: r[3], lat: r[4], lon: r[5] })),
    airlines: p.airlines.map((r) => ({ name: r[0], iata: r[1], icao: r[2], callsign: r[3], country: r[4] })),
    routes: p.routes,
  }));
  return avPromise;
}
