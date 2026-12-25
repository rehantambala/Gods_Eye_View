// Command layer shared by typed input, speech and the LLM.
// `app` is the control surface exposed by main.js.
import { PLACES } from './geo.js';

export const SAT_CLASSES = ['station', 'science', 'starlink', 'oneweb', 'comms', 'nav', 'geo', 'eo', 'weather', 'military', 'debris', 'other'];

export function toolDefs() {
  return [
    { name: 'fly_to', description: 'Move the camera to a place by name (any country, major city, airport name or IATA code, sea or strait) or by coordinates. Always send lat and lon as well as place: names repeat across the world. Returns the resolved location.',
      inputSchema: { type: 'object', properties: { place: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, altitude_km: { type: 'number', description: 'camera altitude above the surface, default 4000' } } } },
    { name: 'track_object', description: 'Find a satellite, aircraft or ship by name, callsign or id, select it and follow it with the camera. Returns the object or an error.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    { name: 'search_objects', description: 'Search tracked objects by name/callsign substring. kind is satellite, aircraft or ship. Returns up to 8 matches with positions.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' }, kind: { type: 'string', enum: ['satellite', 'aircraft', 'ship'] } }, required: ['query'] } },
    { name: 'count_in_region', description: 'Count objects of a kind within radius_km of a point. Returns the count and a few examples.',
      inputSchema: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' }, radius_km: { type: 'number' }, kind: { type: 'string', enum: ['satellite', 'aircraft', 'ship'] } }, required: ['lat', 'lon', 'radius_km', 'kind'] } },
    { name: 'set_layer', description: 'Show or hide a layer: satellites, aircraft, ships, borders.',
      inputSchema: { type: 'object', properties: { layer: { type: 'string', enum: ['satellites', 'aircraft', 'ships', 'borders', 'graticule', 'labels'] }, visible: { type: 'boolean' } }, required: ['layer', 'visible'] } },
    { name: 'set_satellite_filter', description: `Limit visible satellites to classes. Classes: ${SAT_CLASSES.join(', ')}. Pass ["all"] to show every class.`,
      inputSchema: { type: 'object', properties: { classes: { type: 'array', items: { type: 'string' } } }, required: ['classes'] } },
    { name: 'set_optics', description: 'Change the display optics: NORMAL, NVG (night vision), FLIR (thermal) or CRT.',
      inputSchema: { type: 'object', properties: { mode: { type: 'string', enum: ['NORMAL', 'NVG', 'FLIR', 'CRT'] } }, required: ['mode'] } },
    { name: 'set_time_scale', description: 'Set simulation speed as a multiple of real time (1 = real time, 0 = paused, maximum 3600).',
      inputSchema: { type: 'object', properties: { multiplier: { type: 'number' } }, required: ['multiplier'] } },
    { name: 'predict_passes', description: 'Next passes (rise time in the display time zone, maximum elevation, duration) of a satellite over a place within 24 hours. Omit satellite to use the selected one; omit place to use the current observer.',
      inputSchema: { type: 'object', properties: { satellite: { type: 'string' }, place: { type: 'string' } } } },
    { name: 'open_panel', description: 'Open a side panel: layers, search, passes, stats or optics.',
      inputSchema: { type: 'object', properties: { panel: { type: 'string', enum: ['layers', 'search', 'passes', 'stats', 'optics'] } }, required: ['panel'] } },
    { name: 'get_status', description: 'Current time (UTC and the display zone), data mode, object counts, active layers and the selected object.' },
  ];
}

export function executeTool(app, name, input = {}) {
  switch (name) {
    case 'fly_to': {
      let lat = Number(input.lat), lon = Number(input.lon);
      const near = (q) => !isFinite(lat) || !isFinite(lon) || Math.abs(q[0] - lat) + Math.abs(((q[1] - lon + 540) % 360) - 180) < 15;   // the caller's coordinates settle which Victoria is meant
      if (input.place) {
        const p = app.resolvePlace ? app.resolvePlace(String(input.place)) : null;
        const q = p ? [p.lat, p.lon] : PLACES[String(input.place).toLowerCase().trim()];
        if (q && near(q)) [lat, lon] = q;
      }
      if (!isFinite(lat) || !isFinite(lon)) throw new Error('Unknown place; pass lat and lon instead.');
      app.flyTo(lat, lon, Number(input.altitude_km) || 4000);
      return { lat, lon };
    }
    case 'track_object': {
      const o = app.track(String(input.query || ''));
      if (!o) throw new Error('No object matches ' + input.query);
      return o;
    }
    case 'search_objects': return app.search(String(input.query || ''), input.kind);
    case 'count_in_region': return app.countIn(Number(input.lat), Number(input.lon), Number(input.radius_km), String(input.kind || 'aircraft'));
    case 'set_layer': app.setLayer(String(input.layer), !!input.visible); return { ok: true };
    case 'set_satellite_filter': app.setSatFilter((input.classes || []).map(String)); return { ok: true };
    case 'set_optics': app.setOptics(String(input.mode).toUpperCase()); return { ok: true };
    case 'set_time_scale': app.setTimeScale(Number(input.multiplier)); return { ok: true };
    case 'predict_passes': return app.passes(input.satellite ? String(input.satellite) : '', input.place ? String(input.place) : '');
    case 'open_panel': app.openPanel(String(input.panel)); return { ok: true };
    case 'get_status': return app.status();
    default: throw new Error('Unknown tool ' + name);
  }
}

/** Deterministic parser for common commands. Returns a reply string, or null when it cannot handle the input. */
export function localCommand(app, raw) {
  const t = raw.toLowerCase().trim().replace(/[.?!]+$/, '');
  let m;
  if ((m = t.match(/\b(night ?vision|nvg)\b/))) return app.setOptics('NVG'), 'Night vision on.';
  if ((m = t.match(/\b(thermal|flir|infra-?red)\b/))) return app.setOptics('FLIR'), 'Thermal optics on.';
  if (/\bcrt\b/.test(t)) return app.setOptics('CRT'), 'CRT optics on.';
  if (/\b(normal (mode|view|optics)|optics normal)\b/.test(t)) return app.setOptics('NORMAL'), 'Optics normal.';
  if (/^(reset|home|whole (earth|globe)|zoom out)/.test(t)) return app.flyTo(20, 78, 26000), 'Full-globe view.';
  if ((m = t.match(/^(hide|show|toggle)\s+(the\s+)?(satellites?|aircraft|planes?|flights?|ships?|vessels?|borders?|graticule|grid|labels?|city labels)$/))) {
    const layer = /sat/.test(m[3]) ? 'satellites' : /(air|plane|flight)/.test(m[3]) ? 'aircraft' : /(ship|vessel)/.test(m[3]) ? 'ships' : /(grat|grid)/.test(m[3]) ? 'graticule' : /label/.test(m[3]) ? 'labels' : 'borders';
    const vis = m[1] === 'show' ? true : m[1] === 'hide' ? false : !app.layerVisible(layer);
    app.setLayer(layer, vis); return `${layer[0].toUpperCase() + layer.slice(1)} ${vis ? 'shown' : 'hidden'}.`;
  }
  if ((m = t.match(/^(only|show only|just)\s+(starlink|oneweb|gps|navigation|nav|geo|geostationary|stations?|debris|earth observation)/))) {
    const map = { starlink: 'starlink', oneweb: 'oneweb', gps: 'nav', navigation: 'nav', nav: 'nav', geo: 'geo', geostationary: 'geo', station: 'station', stations: 'station', debris: 'debris', 'earth observation': 'eo' };
    const cls = map[m[2]]; app.setSatFilter(cls === 'station' ? ['station', 'science'] : [cls]); return `Showing ${m[2]} only.`;
  }
  if (/^(all satellites|show all|clear filter)/.test(t)) return app.setSatFilter(['all']), 'All satellite classes shown.';
  if (/^(pause|freeze)/.test(t)) return app.setTimeScale(0), 'Paused.';
  if (/^(real ?time|live|resume)/.test(t)) return app.setTimeScale(1), 'Real time.';
  if ((m = t.match(/(?:speed|time|x)\s*(\d+)|(\d+)\s*x\b/))) { const k = Number(m[1] || m[2]); app.setTimeScale(k); return `Time ×${k}.`; }
  if ((m = t.match(/^(?:fly|go|take me|zoom|move|show me|look)(?: over)?(?: to| at)?\s+(?:the\s+)?(.+)$/))) {
    const p = PLACES[m[1].trim()];
    if (p) return app.flyTo(p[0], p[1], 4000), `Over ${m[1]}.`;
  }
  if ((m = t.match(/^(?:when (?:is|are|will)\s+)?(?:the\s+)?(?:next\s+)?pass(?:es)?\s+(?:of\s+)?(?:the\s+)?(.+?)\s+over\s+(.+?)(?:\s+(?:be\s+)?visible)?$/))) {
    try {
      const r = app.passes(m[1], m[2]);
      if (!r.passes.length) return `No pass of ${r.satellite} above 10\u00b0 over ${r.observer} in the next 24 hours.`;
      const p = r.passes[0];
      app.openPanel('passes');
      return `Next pass of ${r.satellite} over ${r.observer}: rises ${p.rise} ${p.zone || 'UTC'}, peaks at ${p.max_elevation}\u00b0, lasts ${p.duration_min} min.${r.simulated ? ' The orbit is generated.' : ''}`;
    } catch (e) { return e.message + '.'; }
  }
  if (/^(stats|statistics|show stats)$/.test(t)) return app.openPanel('stats'), 'Statistics panel open.';
  if (/^(layers|show layers)$/.test(t)) return app.openPanel('layers'), 'Layers panel open.';
  if ((m = t.match(/^(?:track|follow|find|where is|lock on(?: to)?)\s+(?:the\s+)?(.+)$/))) {
    const o = app.track(m[1]);
    return o ? `Tracking ${o.label}.` : `No object matches “${m[1]}”.`;
  }
  if (PLACES[t]) return app.flyTo(PLACES[t][0], PLACES[t][1], 4000), `Over ${t}.`;
  return null;
}
