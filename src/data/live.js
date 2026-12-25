// Live feeds, served through the project's own server (server.mjs), which proxies:
//   /api/tle       CelesTrak GP data (OMM JSON)
//   /api/aircraft  OpenSky Network state vectors, falling back to adsb.lol
//   /api/ships     latest AIS positions relayed from aisstream.io
// Between polls each aircraft and vessel is dead-reckoned from its last speed and heading.
import { destination } from '../geo.js';

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  return r.json();
}

export async function liveSatellites(api, groups) {
  const data = await getJSON(`${api}/tle?groups=${encodeURIComponent(groups.join(','))}`);
  return data.filter((o) => o && o.MEAN_MOTION);
}

function polled(api, path, intervalMs, kind, normalise) {
  const byId = new Map();
  const state = { list: [], status: 'connecting', updated: null, error: null };
  async function poll() {
    if (state.updated && globalThis.document?.hidden) return;   // nobody is looking
    try {
      const rows = await getJSON(`${api}${path}`);
      const seen = new Set(); let done = 0;
      for (const raw of rows) {
        if (++done % 1500 === 0) await new Promise((r) => setTimeout(r));   // let a frame through: there can be 30,000 rows
        const n = normalise(raw);
        if (!n || !isFinite(n.lat) || !isFinite(n.lon)) continue;
        seen.add(n.id);
        const prev = byId.get(n.id);
        if (prev) Object.assign(prev, n); else byId.set(n.id, { kind, ...n });
      }
      for (const id of byId.keys()) if (!seen.has(id)) byId.delete(id);
      state.list = [...byId.values()];
      state.status = 'live'; state.updated = new Date(); state.error = null;
    } catch (e) {
      state.status = 'error'; state.error = e.message;
    }
  }
  return {
    get list() { return state.list; },
    state,
    start() { poll(); setInterval(poll, intervalMs); },
    tick(dt) {
      for (const o of state.list) {
        const kt = o.gsKt ?? o.sogKt; const hdg = o.track ?? o.cog;
        if (!kt || hdg == null || o.onGround) continue;
        const p = destination(o.lat, o.lon, hdg, (kt * 1.852 * dt) / 3600);
        o.lat = p.lat; o.lon = p.lon;
      }
    },
  };
}

export const liveAircraft = (api) => polled(api, '/aircraft', 15000, 'aircraft', (a) => ({
  id: a.id, callsign: a.callsign || a.id, lat: a.lat, lon: a.lon, altFt: a.altFt, gsKt: a.gsKt, track: a.track,
  onGround: a.onGround, country: a.country, label: `${a.callsign || a.id}${a.country ? ' · ' + a.country : ''}`,
}));

export const liveShips = (api) => polled(api, '/ships', 30000, 'ship', (s) => ({
  id: s.mmsi, name: s.name || 'MMSI ' + s.mmsi, lat: s.lat, lon: s.lon, sogKt: s.sog, cog: s.heading ?? s.cog, type: s.type || 'Vessel',
  source: s.source || 'aisstream', destination: s.destination, simulated: false,
  label: `${s.name || 'MMSI ' + s.mmsi}${s.sog != null ? ' · ' + s.sog.toFixed(1) + ' kn' : ''}`,
}));

// Digitraffic covers Finnish and nearby Baltic waters only.
export const BALTIC_BOX = [9, 53, 31, 66.5];
const inBox = (v, b) => v.lon >= b[0] && v.lon <= b[2] && v.lat >= b[1] && v.lat <= b[3];

/**
 * Live vessels, completed with generated lane traffic where no live feed reaches.
 * With a worldwide feed (aisstream.io) only live vessels are shown. With the regional Baltic feed alone,
 * generated vessels (marked simulated) fill the other seas, and none are generated inside the Baltic.
 */
export function liveShipsWithFill(api, generated) {
  const live = liveShips(api);
  let list = generated.list.slice(), stamp = null, worldwide = false;
  const rebuild = () => {
    stamp = live.state.updated;
    // a worldwide feed fills up over its first minutes; until then generated traffic covers the gaps
    let n = 0; for (const v of live.list) if (v.source === 'aisstream') n++;
    worldwide = n >= 500;
    const regional = live.list.length > 0;
    list = worldwide ? live.list : live.list.concat(regional ? generated.list.filter((v) => !inBox(v, BALTIC_BOX)) : generated.list);
  };
  return {
    get list() { if (live.state.updated !== stamp) rebuild(); return list; },
    state: live.state,
    get worldwide() { return worldwide; },
    get liveCount() { return live.list.length; },
    start() { live.start(); },
    tick(dt) { live.tick(dt); if (!worldwide) generated.tick(dt); },
  };
}
