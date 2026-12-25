// A world built from the real embedded data, for testing the command engine without a browser.
import { readFileSync } from 'node:fs';
import { twoline2satrec, propagate, gstime } from 'satellite.js';
import { satellitePack, aviationPack } from '../../src/data/catalog.js';
import { routeAircraft, demoShips } from '../../src/data/demo.js';
import { createGazetteer } from '../../src/gazetteer.js';
import { fastEcf, predictPasses } from '../../src/passes.js';
import { haversine } from '../../src/geo.js';

const countries = JSON.parse(readFileSync(new URL('../../node_modules/world-atlas/countries-50m.json', import.meta.url)));
export const T0 = Date.parse('2026-10-24T18:00:00Z');

export async function makeWorld() {
  const [sp, av] = await Promise.all([satellitePack(), aviationPack()]);
  const gaz = createGazetteer({ countries, airports: av.airports });
  const date = new Date(T0), g = gstime(date);
  const sats = [];
  for (const s of sp.sats) {
    const satrec = twoline2satrec(s.line1, s.line2);
    const o = { kind: 'satellite', id: String(satrec.satnum).trim(), label: s.name, cls: s.cls, owner: s.owner, launch: s.launch, satrec, xyz: [0, 0, 0] };
    const pv = propagate(satrec, date);
    if (!pv || !pv.position || isNaN(pv.position.x)) continue;
    fastEcf(pv.position, g, o); o.vel = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
    if (o.alt > 80 && o.alt < 60000) sats.push(o);
  }
  const air = routeAircraft(av, 2400); air.tick(0);
  const sea = demoShips(); sea.tick(0);
  return { sats, aircraft: air.list, air, ships: sea.list, gaz, av, sp };
}

const score = (label, id, q) => { const l = label.toLowerCase(); if (String(id) === q) return 100; if (l === q) return 95; if (l.startsWith(q)) return 80 - l.length / 100; if (l.split(/[\s\-·()/]+/).some((w) => w.startsWith(q))) return 70 - l.length / 100; if (l.includes(q)) return 60 - l.length / 100; return 0; };
const ALIAS = { iss: 'iss (zarya)', 'international space station': 'iss (zarya)', 'space station': 'iss (zarya)', hubble: 'hst', 'hubble space telescope': 'hst', tiangong: 'css (tianhe)', 'chinese space station': 'css (tianhe)' };

/** A command context over the world that records every action. */
export function makeCtx(w) {
  const log = [];
  const st = { timeScale: 1, offset: 0, cls: null, owner: null, selected: null, observer: { name: 'London', lat: 51.51, lon: -0.13 }, layers: { satellites: true, aircraft: true, ships: true, borders: true, graticule: false, labels: true } };
  const objects = (k) => (k === 'satellite' ? w.sats : k === 'aircraft' ? w.aircraft : k === 'ship' ? w.ships : [...w.sats, ...w.aircraft, ...w.ships]);
  const ctx = {
    gaz: w.gaz, airlines: w.av.airlines.map((a) => ({ ...a, lname: a.name.toLowerCase() })), log, st,
    objects, find: (q, k) => { q = String(q).toLowerCase().trim().replace(/^the /, ''); q = ALIAS[q] || q; return objects(k).map((o) => [score(o.label, o.id, q), o]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 8).map((x) => x[1]); },
    select: (o, f) => { st.selected = o; log.push(['select', o.label, f]); }, selected: () => st.selected,
    flyTo: (lat, lon, alt) => log.push(['fly', +lat.toFixed(2), +lon.toFixed(2), alt]), zoomBy: (f) => log.push(['zoom', f]),
    observer: () => st.observer, setObserver: (name, lat, lon) => { st.observer = { name, lat, lon }; log.push(['observer', name]); },
    setLayer: (l, v) => { st.layers[l] = v; log.push(['layer', l, v]); }, layerVisible: (l) => st.layers[l],
    setSatFilter: (c) => { st.cls = c; log.push(['cls', c.join(',')]); }, satClasses: () => st.cls || ['station', 'science', 'starlink', 'oneweb', 'comms', 'nav', 'geo', 'eo', 'weather', 'military', 'debris', 'other'],
    setOwnerFilter: (o) => { st.owner = o; log.push(['owner', o ? o.join(',') : null]); },
    setOptics: (m) => log.push(['optics', m]), setTimeScale: (k) => { st.timeScale = k; log.push(['rate', k]); }, timeScale: () => st.timeScale,
    shiftTime: (ms) => { st.offset += ms; log.push(['shift', ms]); }, resetTime: () => { st.offset = 0; st.timeScale = 1; log.push(['now']); }, simTime: () => T0 + st.offset,
    passes: (sat, place) => predictPasses(sat.satrec, place, new Date(T0 + st.offset), { hours: 24, limit: 4 }),
    openPanel: (p) => log.push(['panel', p]), highlight: (objs, title) => log.push(['highlight', objs.length, title]),
    status: () => ({ data_mode: 'snapshot', snapshot: '24 October 2026', counts: { satellites: w.sats.length, aircraft: w.aircraft.length, ships: w.ships.length }, time_scale: st.timeScale, optics: 'NORMAL', selected: st.selected }),
    generated: (k) => k !== 'satellite',
    ensureRouteFlights: (a, b, airline) => w.air.ensureRoute(a, b, airline, st.selected),
    showRoute: (a, b) => log.push(['route', a.name, b.name]),
    setLights: (c, on) => log.push(['lights', c ? c.name : 'all', on]),
    countryAt: (lat, lon) => w.gaz.countryAt(lat, lon),
    sunElevation: () => -20,
  };
  return ctx;
}
export { haversine };
