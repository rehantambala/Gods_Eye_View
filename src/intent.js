// Natural-language command engine. It needs no assistant and no network: it reads intent, objects,
// places, quantities and time from ordinary sentences, carries the request out through `ctx`, and
// replies in plain English. Compound requests ("fly to Tokyo and switch to night vision") run in order.
//
// ctx: { gaz, objects(kind), find(q, kind), select(o, follow), flyTo(lat, lon, altKm), zoomBy(f),
//        observer(), setObserver(name, lat, lon), setLayer(l, on), layerVisible(l), setSatFilter(cls[]),
//        setOwnerFilter(codes|null), setOptics(m), setTimeScale(k), timeScale(), shiftTime(ms), resetTime(),
//        simTime(), passes(sat, place), openPanel(p), highlight(objs, title), status(), generated(kind) }
import { haversine, llaToXYZ, bearing, gcInterp } from './geo.js';
import { OWNERS, OWNER_NAME } from './data/catalog.js';
import { hm, hmz, longDate, zoneName } from './time.js';

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, fifty: 50, hundred: 100, 'half an': 0.5, 'half a': 0.5, half: 0.5, couple: 2, 'a couple of': 2, few: 3, 'a few': 3 };
const num = (s) => (s == null ? null : isFinite(+s) ? +s : NUM[String(s).trim()] ?? null);
const NUMRE = '(\\d+(?:\\.\\d+)?|a couple of|a few|half an?|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|fifty|hundred)';
const UNIT_S = { s: 1, sec: 1, secs: 1, second: 1, seconds: 1, m: 60, min: 60, mins: 60, minute: 60, minutes: 60, h: 3600, hr: 3600, hrs: 3600, hour: 3600, hours: 3600, d: 86400, day: 86400, days: 86400, week: 604800, weeks: 604800 };
const UNITRE = '(seconds?|secs?|minutes?|mins?|hours?|hrs?|h|days?|d|weeks?)';
const fmtN = (n) => Math.round(n).toLocaleString('en-GB');
const plural = (n, one, many) => `${fmtN(n)} ${n === 1 ? one : many}`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export const humanSpan = (s) => { s = Math.abs(s); return s < 90 ? plural(Math.round(s), 'second', 'seconds') : s < 5400 ? plural(Math.round(s / 60), 'minute', 'minutes') : s < 172800 ? `${+(s / 3600).toFixed(1)} hours` : `${+(s / 86400).toFixed(1)} days`; };

// ---------------------------------------------------------------- vocabulary
const SAT_CLASS_WORDS = [
  [/\b(space ?stations?|crewed|manned|stations?)\b/, 'station', 'space stations'],
  [/\bstar ?links?\b/, 'starlink', 'Starlink satellites'], [/\bone ?web\b/, 'oneweb', 'OneWeb satellites'],
  [/\b(gps|navstar)\b/, 'nav', 'GPS satellites', /gps|navstar/i], [/\bgalileo\b/, 'nav', 'Galileo satellites', /galileo|gsat/i],
  [/\bglonass\b/, 'nav', 'GLONASS satellites', /glonass|cosmos/i], [/\bbeidou\b/, 'nav', 'BeiDou satellites', /beidou/i],
  [/\b(navigation|gnss|sat ?nav|positioning)\b/, 'nav', 'navigation satellites'],
  [/\b(geostationary|geosynchronous|geo)\b/, 'geo', 'geostationary satellites'],
  [/\b(weather|meteorological|met)\b/, 'weather', 'weather satellites'],
  [/\b(science|scientific|telescopes?|astronomy)\b/, 'science', 'science satellites'],
  [/\b(earth observation|earth-observation|imaging|remote sensing|observation|eo)\b/, 'eo', 'Earth-observation satellites'],
  [/\b(military|defen[cs]e|spy|reconnaissance)\b/, 'military', 'military satellites'],
  [/\b(communications?|comms|telecoms?|iridium)\b/, 'comms', 'communications satellites'],
  [/\b(debris|junk|rocket bodies)\b/, 'debris', 'debris'],
];
const KIND_WORDS = [
  ['satellite', /\b(satellites?|sats?|spacecraft|orbiters?|things in orbit|objects in orbit)\b/],
  ['aircraft', /\b(aircraft|air ?planes?|aeroplanes?|planes?|flights?|jets?|airliners?|air traffic)\b/],
  ['ship', /\b(ships?|vessels?|boats?|tankers?|freighters?|container ships?|cargo ships?|bulk carriers?|lng carriers?|maritime traffic)\b/],
];
const KIND_NOUN = { satellite: ['satellite', 'satellites'], aircraft: ['aircraft', 'aircraft'], ship: ['vessel', 'vessels'] };
const SHIP_SUB = [[/\btankers?\b/, /tank/i, 'tankers'], [/\b(container ships?|containers?)\b/, /container/i, 'container ships'], [/\b(cargo ships?|freighters?)\b/, /cargo/i, 'cargo ships'], [/\blng\b/, /lng/i, 'LNG carriers'], [/\bbulk\b/, /bulk/i, 'bulk carriers']];
const ADJ_OWNER = { american: 'US', 'us-owned': 'US', chinese: 'PRC', russian: 'CIS', soviet: 'CIS', british: 'UK', japanese: 'JPN', indian: 'IND', french: 'FR', german: 'GER', european: 'ESA', italian: 'IT', korean: 'SKOR', 'south korean': 'SKOR', canadian: 'CA', spanish: 'SPN', turkish: 'TURK', australian: 'AUS', emirati: 'UAE', israeli: 'ISRA', brazilian: 'BRAZ' };
const SUPER = { highest: ['alt', -1], lowest: ['alt', 1], fastest: ['speed', -1], slowest: ['speed', 1], closest: ['dist', 1], nearest: ['dist', 1], furthest: ['dist', -1], farthest: ['dist', -1], newest: ['launch', -1], latest: ['launch', -1], 'most recent': ['launch', -1], youngest: ['launch', -1], oldest: ['launch', 1], longest: ['len', -1], shortest: ['len', 1] };
const SUPERRE = /\b(highest|lowest|fastest|slowest|closest|nearest|furthest|farthest|newest|latest|most recent|youngest|oldest|longest|shortest)\b/;

/** What kind of object, and which subset, does the clause talk about? */
export function readSubject(t, airlines = []) {
  const s = { kind: null, cls: [], clsLabel: null, nameRe: null, owner: null, shipRe: null, shipLabel: null, airline: null };
  for (const [re, cls, label, nameRe] of SAT_CLASS_WORDS) if (re.test(t)) { if (!s.cls.includes(cls)) s.cls.push(cls); s.clsLabel = s.clsLabel || label; s.nameRe = s.nameRe || nameRe || null; s.kind = 'satellite'; }
  // "station" in "train station" or "ground station" is not a space station
  if (s.cls.includes('station') && /\b(train|ground|bus|radio|police|fire) stations?\b/.test(t)) { s.cls = s.cls.filter((c) => c !== 'station'); if (!s.cls.length) { s.kind = null; s.clsLabel = null; } }
  for (const [k, re] of KIND_WORDS) if (re.test(t)) { if (!s.kind || (s.kind === 'satellite' && k !== 'satellite' && !s.cls.length)) s.kind = k; if (k === 'satellite') s.kind = 'satellite'; }
  for (const [adj, code] of Object.entries(ADJ_OWNER)) if (new RegExp(`\\b${adj}\\b`).test(t)) { s.owner = code; s.kind = s.kind || 'satellite'; }
  const own = t.match(/\b(?:owned by|operated by|launched by|belonging to|from)\s+(?:the\s+)?([a-z .]+?)(?:\s+(?:over|above|in|near|that|which|right|now)\b|$)/);
  if (own && s.kind === 'satellite') for (const [code, words] of Object.entries(OWNERS)) if (words.includes(own[1].trim())) s.owner = code;
  const poss = t.match(/\b([a-z]+)'?s satellites\b/);
  if (poss) for (const [code, words] of Object.entries(OWNERS)) if (words.includes(poss[1])) { s.owner = code; s.kind = 'satellite'; }
  for (const [re, shipRe, label] of SHIP_SUB) if (re.test(t)) { s.kind = 'ship'; s.shipRe = shipRe; s.shipLabel = label; }
  if (s.kind === 'aircraft' || /\bflights?\b/.test(t)) {
    let best = null;
    for (const a of airlines) {
      const n = a.lname; if (!n || n.length < 4) continue;
      const i = t.indexOf(n);
      if (i >= 0 && (i === 0 || t[i - 1] === ' ') && (t[i + n.length] === undefined || t[i + n.length] === ' ' || t[i + n.length] === "'") && (!best || n.length > best.lname.length)) best = a;
    }
    if (best && !new RegExp(`\\b(over|above|in|near|to|from)\\s+(the\\s+)?${best.lname}\\b`).test(t)) { s.airline = best; s.kind = 'aircraft'; }
  }
  return s;
}
const OWNER_ADJ = { US: 'American', PRC: 'Chinese', CIS: 'Russian', UK: 'British', JPN: 'Japanese', IND: 'Indian', FR: 'French', GER: 'German', ESA: 'European', IT: 'Italian', SKOR: 'South Korean', CA: 'Canadian', SPN: 'Spanish', TURK: 'Turkish', AUS: 'Australian', UAE: 'Emirati', ISRA: 'Israeli', BRAZ: 'Brazilian' };
function subjectLabel(s) {
  if (s.kind === 'ship') return s.shipLabel || 'vessels';
  if (s.kind === 'aircraft') return s.airline ? `${s.airline.name} aircraft` : 'aircraft';
  const base = s.clsLabel || 'satellites';
  return s.owner ? `${OWNER_ADJ[s.owner] || OWNER_NAME[s.owner] || s.owner} ${base}` : base;
}
function matchesSubject(o, s) {
  if (s.kind && o.kind !== s.kind) return false;
  if (o.kind === 'satellite') {
    if (s.cls.length && !s.cls.includes(o.cls)) return false;
    if (s.nameRe && !s.nameRe.test(o.label)) return false;
    if (s.owner && o.owner !== s.owner) return false;
  }
  if (o.kind === 'ship' && s.shipRe && !s.shipRe.test(o.type || '')) return false;
  if (o.kind === 'aircraft' && s.airline && !(o.airline && (o.airline === s.airline.name || (s.airline.icao && o.callsign && o.callsign.startsWith(s.airline.icao))))) return false;
  return true;
}

// ---------------------------------------------------------------- places and quantities
const PREP = /\b(over|above|in|near|around|across|within \S+ ?(?:km|kilomet(?:re|er)s?|miles?|mi|nm|nautical miles) of|close to|next to|by|at|off|outside|off the coast of)\s+/;
function readRadius(t) {
  const m = t.match(/\bwithin\s+(\d+(?:\.\d+)?)\s*(km|kilomet(?:re|er)s?|miles?|mi|nm|nautical miles)\b/);
  if (!m) return null;
  return +m[1] * (/^(mi|mile)/.test(m[2]) ? 1.609 : /^(nm|nautical)/.test(m[2]) ? 1.852 : 1);
}
const ME = /\b(me|us|my (?:location|position|house|home|head)|here|where i am|overhead)\b/;
/** The place a clause refers to, after a preposition if there is one. */
function readPlace(ctx, t, { anywhere = true } = {}) {
  const m = t.match(PREP);
  if (m) {
    const rest = t.slice(m.index + m[0].length);
    if (/^(me|us|my|here|where i am)\b/.test(rest)) return { ...ctx.observer(), kind: 'observer', label: 'your location' };
    const hit = ctx.gaz.findIn(rest);
    if (hit && hit.start === 0) return hit.place;
    const cut = rest.replace(/\s+(right now|now|today|currently|at the moment|and .*|with .*|that .*|which .*|for .*)$/, '');
    const r = ctx.gaz.resolve(cut);
    if (r) return r;
    if (hit) return hit.place;
  }
  if (/\b(above|over)\s+(me|us|my head)\b|\boverhead\b/.test(t)) return { ...ctx.observer(), kind: 'observer', label: 'your location' };
  if (anywhere) { const hit = ctx.gaz.findIn(t); if (hit) return hit.place; }
  return null;
}
const placeName = (p) => p.label || p.name;
const isFlightRoute = (t) => /\bfrom\s+\S.*\bto\s+\S/.test(t) || /\b(flights?|planes?|aircraft)\s+(?:going |flying |heading |bound )?(to|into|for|from|out of|leaving|departing)\s+/.test(t) || /\b(arriving|landing|departing|leaving)\b/.test(t);

/** Elevation in degrees of a scene-space point seen from a place on the ground. */
export function elevationFrom(lat, lon, xyz) {
  const o = llaToXYZ(lat, lon, 0), dx = xyz[0] - o[0], dy = xyz[1] - o[1], dz = xyz[2] - o[2], d = Math.hypot(dx, dy, dz);
  return Math.asin((dx * o[0] + dy * o[1] + dz * o[2]) / (d || 1)) * 57.29577951308232;
}
/** Objects of a subject inside a place. Satellites count as over a city when they are at least 10° above its horizon. */
function within(ctx, list, place, radius) {
  if (place.kind === 'country' && place.polys) {
    return list.filter((o) => (o.kind === 'ship' ? ctx.gaz.nearCountry(place, o.lat, o.lon) : ctx.gaz.contains(place, o.lat, o.lon)));
  }
  const wide = place.kind === 'region' ? 2200 : place.kind === 'sea' ? 700 : 0;
  return list.filter((o) => (o.kind === 'satellite' && !radius && !wide ? elevationFrom(place.lat, place.lon, o.xyz) >= 10 : haversine(place.lat, place.lon, o.lat, o.lon) <= (radius || wide || (o.kind === 'ship' ? 400 : 250))));
}
function measureFor(key, o, place) {
  if (key === 'alt') return o.kind === 'satellite' ? o.alt : o.kind === 'aircraft' ? o.altFt || 0 : 0;
  if (key === 'speed') return o.kind === 'satellite' ? o.vel : o.kind === 'aircraft' ? o.gsKt || 0 : o.sogKt || 0;
  if (key === 'dist') {
    if (!place) return 0;
    if (o.kind === 'satellite') { const p = llaToXYZ(place.lat, place.lon, 0); return Math.hypot(o.xyz[0] - p[0], o.xyz[1] - p[1], o.xyz[2] - p[2]) * 6371; }
    return haversine(place.lat, place.lon, o.lat, o.lon);
  }
  if (key === 'launch') return o.launch ? Date.parse(o.launch) : NaN;
  if (key === 'len') return o.dist || 0;
  return 0;
}
export function describeShort(o, place) {
  if (o.kind === 'satellite') return `${o.label}, ${fmtN(o.alt)} km up`;
  if (o.kind === 'aircraft') return `${o.label}, ${o.altFt != null ? 'FL' + String(Math.round(o.altFt / 100)).padStart(3, '0') : 'altitude unknown'}${place && place.kind !== 'country' ? `, ${fmtN(haversine(place.lat, place.lon, o.lat, o.lon))} km away` : ''}`;
  return `${o.label}, ${(o.sogKt || 0).toFixed(0)} kn`;
}
const genNote = (ctx, kind) => (ctx.generated(kind) ? (kind === 'satellite' ? ' Orbits are generated.' : kind === 'aircraft' ? ' Flights are generated from real routes, not live positions.' : ' Vessels are generated along real lanes, not live positions.') : '');

// ---------------------------------------------------------------- clean-up
const FILLERS = [
  /^(hey|hi|hello|ok|okay|right|so|well|alright|please|yo|gev|god'?s eye|computer|now)[,!. ]+/, /^(can|could|would|will) (you|u) (please |kindly )?/,
  /^(i want( you)? to|i'?d like( you)? to|i would like( you)? to|i need( you)? to|let me|let'?s|lets|go ahead and|try to|help me) /,
  /^please /, /^(just|quickly|now) /, /^(tell me|show me|give me|i want to know|do you know|can you tell me) (?=(how many|what|which|where|when|who|if|whether))/,
];
export function clean(raw) {
  let t = String(raw || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[!?]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[.]+$/, '');
  for (let k = 0; k < 4; k++) for (const re of FILLERS) t = t.replace(re, '').trim();
  t = t.replace(/\s+(please|for me|thanks|thank you|now please|real quick)$/, '').replace(/\bwhat's\b/g, 'what is').replace(/\bwhere's\b/g, 'where is').replace(/\bwhen's\b/g, 'when is').replace(/\bhow's\b/g, 'how is').replace(/\bi'm\b/g, 'i am').replace(/\bthere're\b/g, 'there are').trim();
  return t;
}
function splitClauses(t) {
  return t.split(/\s*(?:;|,?\s+and then\s+|,?\s+then\s+|,?\s+after that\s+|,\s+and\s+(?=(?:fly|go|track|follow|show|hide|switch|turn|set|zoom|pause|speed|open|find|only|count|list)\b)|\s+and\s+(?=(?:fly|go to|track|follow|hide|switch|turn|set|zoom|pause|speed up|open|then)\b)|,\s+(?=(?:fly|go to|track|follow|hide|switch|turn|set|zoom|pause|open)\b))\s*/).filter(Boolean);
}

// ---------------------------------------------------------------- handlers
const H = [];
const on = (fn) => H.push(fn);

on((ctx, t) => /^(help|commands|what can (you|i) (do|say|ask)|how does this work|examples?|\?)$/.test(t) && { reply: HELP_TEXT, help: true });

on((ctx, t) => {
  if (/\b(night ?vision|nvg|night mode|green mode)\b/.test(t)) return ctx.setOptics('NVG'), { reply: 'Night vision on.' };
  if (/\b(thermal|flir|infra-?red|heat vision|heat map)\b/.test(t)) return ctx.setOptics('FLIR'), { reply: 'Thermal optics on.' };
  if (/\b(crt|retro|old monitor|scan ?lines)\b/.test(t)) return ctx.setOptics('CRT'), { reply: 'CRT optics on.' };
  if (/\b(normal|natural|default|standard|regular|true colou?r) (mode|view|optics|colou?rs?|vision)\b|\b(optics|vision|colou?rs?) (off|normal|back to normal)\b|^(normal|turn off (night vision|thermal|crt))$/.test(t)) return ctx.setOptics('NORMAL'), { reply: 'Optics normal.' };
  return null;
});

on((ctx, t) => {
  if (/^(reset|reset (the )?view|home|go home|whole (earth|globe|world)|show (me )?the (whole )?(earth|globe|world)|full globe|zoom all the way out|overview)$/.test(t)) return ctx.flyTo(20, 78, 26000), { reply: 'Full-globe view.' };
  if (/^(zoom in|closer|get closer|move closer|enhance)( more| a bit)?$/.test(t)) return ctx.zoomBy(0.45), { reply: 'Closer.' };
  if (/^(zoom out( a bit| more)?|further|pull back|back out|wider)$/.test(t)) return ctx.zoomBy(2.2), { reply: 'Wider view.' };
  return null;
});

on((ctx, t) => {
  let m;
  if (/^(pause|freeze|stop( the)? (time|clock|simulation)|hold( time)?|stop)$/.test(t) || /\b(pause|freeze) (the )?(time|clock|simulation|everything)\b/.test(t)) return ctx.setTimeScale(0), { reply: 'Paused. Say “resume” to continue.' };
  if (/^(resume|unpause|play|continue|go live|live|real ?time|back to (now|live|real ?time|the present)|now|current time|reset (the )?(time|clock))$/.test(t) || /\b(back to|return to) (the present|now|real ?time|live)\b/.test(t)) {
    const was = ctx.simTime() - Date.now(); ctx.resetTime(); return { reply: Math.abs(was) > 5000 ? `Back to the present (${humanSpan(was / 1000)} ${was > 0 ? 'ahead' : 'behind'} before).` : 'Real time.' };
  }
  if ((m = t.match(new RegExp(`\\b(fast[- ]?forward|skip( ahead| forward)?|jump( ahead| forward)?|go( forward| ahead)|advance|move( time)? (forward|ahead)|forward|ahead|wind forward|rewind|go back|jump back|step back|back|wind back)\\s+(?:in time\\s+)?(?:by\\s+)?${NUMRE}\\s*${UNITRE}\\b`)))) {
    const back = /rewind|back/.test(m[1]); const n = num(m[m.length - 2]), u = UNIT_S[m[m.length - 1]];
    if (n != null && u) { const s = n * u * (back ? -1 : 1); ctx.shiftTime(s * 1000); return { reply: `Time moved ${back ? 'back' : 'forward'} ${humanSpan(s)}. Say “back to now” to return.` }; }
  }
  if ((m = t.match(new RegExp(`^(?:show (?:me )?|what (?:will|would) (?:it|the (?:globe|sky)) look like |jump to |go to )?(?:in|after) ${NUMRE}\\s*${UNITRE}(?: time| from now)?$`)))) {
    const s = num(m[1]) * UNIT_S[m[2]]; ctx.shiftTime(s * 1000); return { reply: `Showing ${humanSpan(s)} from now.` };
  }
  if (/\b(tomorrow)\b/.test(t) && /^(show |jump to |go to )?(me )?tomorrow$/.test(t)) return ctx.shiftTime(86400000), { reply: 'Showing this time tomorrow.' };
  if (/^(speed up|faster|go faster|time warp|warp|hurry up|accelerate)( time)?( a bit| more)?$/.test(t)) { const k = Math.min(3600, Math.max(10, ctx.timeScale() * 10)); ctx.setTimeScale(k); return { reply: `Time ×${k}.` }; }
  if (/^(slow down|slower|go slower|decelerate)( time)?( a bit)?$/.test(t)) { const k = Math.max(1, Math.round(ctx.timeScale() / 10)); ctx.setTimeScale(k); return { reply: k === 1 ? 'Real time.' : `Time ×${k}.` }; }
  if ((m = t.match(/\b(?:speed|time|rate|warp)\s*(?:to|of|at|=|x|×)?\s*(\d+(?:\.\d+)?)\s*(?:x|×|times)?\b|\b(\d+(?:\.\d+)?)\s*(?:x|×|times)(?: speed| faster| real ?time)?\b|\bx\s*(\d+)\b/)) && !/\bwithin\b/.test(t)) {
    const k = Math.min(3600, Number(m[1] || m[2] || m[3])); ctx.setTimeScale(k); return { reply: k === 0 ? 'Paused.' : k === 1 ? 'Real time.' : `Time ×${fmtN(k)}${Number(m[1] || m[2] || m[3]) > 3600 ? ' (the maximum)' : ''}.` };
  }
  if (/^(what time is it|what is the time|time|what date is it|current time|utc|clock)$/.test(t)) { const d = new Date(ctx.simTime()); return { reply: `${hmz(d)} on ${longDate(d)}${zoneName() === 'IST' ? ` (${d.toISOString().slice(11, 16)} UTC)` : ''}${Math.abs(ctx.simTime() - Date.now()) > 5000 ? ', simulated' : ''}.` }; }
  return null;
});

on((ctx, t) => {
  const m = t.match(/^(?:i am|i'm|we are|i live|we live|i am currently|im) (?:in|at|near|from) (.+)$|^(?:set|change|move|put) (?:my |the )?(?:location|observer|position|home|place)(?: to| as)? (.+)$|^my (?:location|position|home) is (.+)$|^(?:use|observe from) (.+?) as (?:my |the )?(?:location|observer)$/);
  if (!m) return null;
  const q = m[1] || m[2] || m[3] || m[4];
  const p = ctx.gaz.resolve(q);
  if (!p) return { reply: `I do not know where “${q}” is. Try a city, an airport code or coordinates such as 51.5, -0.1.` };
  ctx.setObserver(p.name, p.lat, p.lon);
  return { reply: `Observer set to ${placeName(p)}${p.fuzzy ? ` (taking “${p.heard}” as ${p.name})` : ''}. Questions about “above me” and passes now use it.` };
});

// passes
on((ctx, t) => {
  const passy = /\b(next )?pass(es)?\b|\bfly(ing)? over\b|\bgo(es)? over\b|\b(come|coming) over\b|\bvisible (from|over|in|above)\b|\bsee (it|the .+?|[a-z0-9-]+) (from|over|in)\b|\bcan i see\b|\bwhen (will|does|is|can)\b.*\b(over|above|overhead|visible|see|rise)\b/;
  if (!passy.test(t)) return null;
  let sat = null, satQ = '';
  const m = t.match(/(?:pass(?:es)?\s+(?:of\s+)?|when (?:will|does|is|can i see)\s+|can i see\s+|see\s+)(?:the\s+)?(.+?)(?:\s+(?:next\s+)?(?:pass(?:es)?|fly|flies|go|goes|come|comes|be|rise|rises|visible|over|above|overhead|from|in)\b|$)/);
  if (m && !/^(it|that|this|next|a|any)$/.test(m[1].trim())) { satQ = m[1].trim(); sat = ctx.find(satQ, 'satellite')[0]; }
  if (!sat) { const sel = ctx.selected(); if (sel && sel.kind === 'satellite') sat = sel; }
  if (!sat && /\biss\b|space station/.test(t)) sat = ctx.find('iss', 'satellite')[0];
  if (!sat) return satQ ? { reply: `No satellite matches “${satQ}”. Try the ISS, Hubble, Tiangong or a NORAD number.` } : { reply: 'Which satellite? Say, for example, “next pass of the ISS over London”.' };
  let place = null;
  const pm = t.match(/\b(?:over|above|from|in|for|at)\s+(?!the next|next|tonight|today|tomorrow)(.+?)(?:\s+(?:tonight|today|tomorrow|next|be visible|visible|in the next.*))?$/);
  if (pm && !/^(me|us|my|here|where i am|overhead)\b/.test(pm[1])) place = ctx.gaz.resolve(pm[1]) || (ctx.gaz.findIn(pm[1]) || {}).place;
  if (!place) place = { ...ctx.observer(), label: ctx.observer().name };
  const r = ctx.passes(sat, place);
  ctx.openPanel('passes');
  if (!r.length) {
    const inc = sat.satrec ? sat.satrec.inclo * 57.29577951308232 : null;
    const why = inc != null && inc < 90 && Math.abs(place.lat) > inc + 12 ? ` Its orbit is inclined ${inc.toFixed(1)}°, so it never rises 10° above the horizon at ${Math.abs(place.lat).toFixed(0)}° ${place.lat >= 0 ? 'north' : 'south'}.` : '';
    return { reply: `No pass of ${sat.label} above 10° over ${placeName(place)} in the next 24 hours.${why}${sat.simulated ? ' The orbit is generated.' : ''}` };
  }
  const p = r[0], when = p.rise.getTime() - ctx.simTime();
  const others = r.slice(1, 3).map((q) => hm(q.rise)).join(' and ');
  return { reply: `${sat.label} next rises over ${placeName(place)} at ${hmz(p.rise)}, in ${humanSpan(when / 1000)}, peaking ${Math.round(p.maxEl)}° above the horizon for ${Math.round((p.set - p.rise) / 60000)} minutes.${others ? ` Later passes: ${others} ${zoneName()}.` : ''}${p.maxEl < 25 ? ' It stays low, so a clear horizon helps.' : ''}${sat.simulated ? ' The orbit is generated.' : ''}`, select: sat };
});

// "what is above me", "what is over London"
on((ctx, t) => {
  if (!/^(what|which|anything|who|is there anything|are there any|show(?: me)? what|list what)\b.*\b(above|over|overhead)\b/.test(t) && !/^(what is |what'?s )?(directly )?overhead$/.test(t)) return null;
  const subj = readSubject(t);
  if (subj.kind && subj.kind !== 'satellite' && !/(above|overhead)/.test(t)) return null;
  const place = readPlace(ctx, t) || { ...ctx.observer(), kind: 'observer', label: 'your location' };
  const sats = ctx.objects('satellite').filter((o) => matchesSubject(o, { ...subj, kind: 'satellite' }) && elevationFrom(place.lat, place.lon, o.xyz) >= 10);
  sats.sort((a, b) => elevationFrom(place.lat, place.lon, b.xyz) - elevationFrom(place.lat, place.lon, a.xyz));
  const planes = subj.kind === 'satellite' ? [] : ctx.objects('aircraft').filter((o) => haversine(place.lat, place.lon, o.lat, o.lon) <= 60);
  ctx.highlight([...sats, ...planes], `Above ${placeName(place)}`);
  if (place.lat != null) ctx.flyTo(place.lat, place.lon, 3500);
  const top = sats.slice(0, 3).map((o) => `${o.label} (${Math.round(elevationFrom(place.lat, place.lon, o.xyz))}°)`);
  return { reply: `${plural(sats.length, subj.clsLabel ? 'such satellite is' : 'satellite is', subj.clsLabel ? 'such satellites are' : 'satellites are')} more than 10° above the horizon at ${placeName(place)}${planes.length ? `, and ${plural(planes.length, 'aircraft is', 'aircraft are')} within 60 km` : ''}.${top.length ? ` Highest in the sky: ${top.join(', ')}.` : ''}${genNote(ctx, 'satellite')}`, results: [...sats.slice(0, 8), ...planes.slice(0, 4)] };
});

// counts and lists, with optional superlatives
on((ctx, t) => {
  const isCount = /^(how many|count|number of|total)\b|\bhow many\b/.test(t);
  const sup = t.match(SUPERRE);
  const isList = /^(list|show|display|highlight|find|which|what|where are|give|name|mark|pick out)\b/.test(t);
  if (!isCount && !sup && !isList) return null;
  const subj = readSubject(t, ctx.airlines || []);
  if (!subj.kind) { if (isCount && /\b(objects?|things|everything|in total|total)\b/.test(t)) subj.kind = null; else if (!sup) return null; }
  if (subj.kind === 'aircraft' && isFlightRoute(t) && !sup) return null; // handled by the route handler
  if (!isCount && !sup && !/\b(over|above|in|near|around|across|within|close to|off)\b/.test(t)) return null; // "show starlink" is a filter
  const radius = readRadius(t);
  let place = readPlace(ctx, t, { anywhere: false });
  if (sup && /\b(closest|nearest|furthest|farthest)\b/.test(t) && !place) {
    const m = t.match(/\b(?:to|from)\s+(.+)$/);
    place = m ? (/^(me|us|here|my)/.test(m[1]) ? { ...ctx.observer(), label: 'your location' } : ctx.gaz.resolve(m[1]) || (ctx.gaz.findIn(m[1]) || {}).place) : { ...ctx.observer(), label: 'your location' };
    if (!place) return { reply: `I do not know where “${m[1]}” is.` };
  }
  const kinds = subj.kind ? [subj.kind] : ['satellite', 'aircraft', 'ship'];
  let list = kinds.flatMap((k) => ctx.objects(k)).filter((o) => matchesSubject(o, subj));
  const supNear = sup && /\b(closest|nearest|furthest|farthest)\b/.test(sup[1]);
  if (place && !(supNear && !/\b(over|above|in|within|across)\b/.test(t))) list = within(ctx, list, place, radius);
  const label = subj.kind ? subjectLabel(subj) : 'objects';
  const where = place && !supNear ? ` ${place.kind === 'observer' ? 'above you' : place.kind === 'country' ? `over ${placeName(place)}` : radius ? `within ${fmtN(radius)} km of ${placeName(place)}` : subj.kind === 'satellite' && !/^(region|sea)$/.test(place.kind) ? `above ${placeName(place)}'s horizon` : place.kind === 'region' || place.kind === 'sea' ? `over ${placeName(place)}` : `near ${placeName(place)}`}` : '';
  if (sup) {
    const [key, dir] = SUPER[sup[1]];
    const nm = t.match(new RegExp(`\\b(?:top\\s+)?${NUMRE}\\s+(?:${sup[1]})|\\b${sup[1]}\\s+${NUMRE}\\b`));
    const n = Math.max(1, Math.min(20, (nm && num(nm[1] || nm[2])) || (/\b(satellites|planes|flights|aircraft|ships|vessels|ones)\b/.test(t) && !/\bthe (highest|lowest|fastest|slowest|closest|nearest|newest|oldest|furthest)\b (satellite|plane|flight|ship|vessel)\b/.test(t) ? 5 : 1)));
    const scored = list.map((o) => [measureFor(key, o, place), o]).filter((x) => isFinite(x[0]));
    scored.sort((a, b) => (a[0] - b[0]) * dir);
    const top = scored.slice(0, n).map((x) => x[1]);
    if (!top.length) return { reply: `No ${label}${where} to rank.${genNote(ctx, subj.kind || 'aircraft')}` };
    ctx.highlight(top, `${cap(sup[1])} ${label}`);
    ctx.select(top[0], true);
    const val = (o) => key === 'alt' ? (o.kind === 'satellite' ? `${fmtN(o.alt)} km` : `${fmtN(o.altFt || 0)} ft`) : key === 'speed' ? (o.kind === 'satellite' ? `${o.vel.toFixed(2)} km/s` : o.kind === 'aircraft' ? `${fmtN(o.gsKt || 0)} kn` : `${(o.sogKt || 0).toFixed(1)} kn`) : key === 'dist' ? `${fmtN(measureFor('dist', o, place))} km away` : key === 'launch' ? `launched ${o.launch}` : `${fmtN(o.dist || 0)} km route`;
    const what = top.length === 1 ? `The ${sup[1]} of ${fmtN(list.length)} ${label}${where}${supNear ? ` to ${placeName(place)}` : ''} is ${top[0].label} (${val(top[0])}). Tracking it.` : `The ${top.length} ${sup[1]} ${label}${where}${supNear ? ` to ${placeName(place)}` : ''}: ${top.slice(0, 5).map((o) => `${o.label} (${val(o)})`).join('; ')}. Tracking the first.`;
    return { reply: what + genNote(ctx, top[0].kind), results: top };
  }
  ctx.highlight(list, cap(label) + where);
  if (place && place.lat != null && place.kind !== 'observer') ctx.flyTo(place.lat, place.lon, place.viewKm || 3500);
  const extra = list.length && subj.kind === 'aircraft' ? ` Highest: ${list.reduce((a, b) => ((b.altFt || 0) > (a.altFt || 0) ? b : a)).label}.` : '';
  const head = isCount ? `${cap(plural(list.length, label.replace(/s$/, '').replace(/^aircraft$/, 'aircraft'), label))}${where}.` : `${cap(plural(list.length, label.replace(/s$/, ''), label))}${where}, highlighted.`;
  return { reply: `${head.replace(/^(\d[\d,]*) /, (m) => (list.length === 1 ? m : m))}${list.length ? ` Examples: ${list.slice(0, 3).map((o) => describeShort(o, place)).join('; ')}.` : ''}${extra}${genNote(ctx, subj.kind || 'aircraft')}`, results: list.slice(0, 12), count: list.length, place: place && place.kind !== 'observer' && place.kind !== 'point' ? place : null };
});

// city lights: "turn off the lights in India", "lights on everywhere", "black out Japan"
on((ctx, t) => {
  let m, on, where = null;
  t = t.replace(/\s+(everywhere|worldwide|all over the world|across the world)$/, ' in everywhere').replace(/\bback\s+(on|off)\b/, '$1');
  if ((m = t.match(/^(?:please )?(?:turn|switch|put|shut)\s+(on|off)\s+(?:all\s+)?(?:the\s+)?(?:city\s+)?lights(?:\s+(?:in|of|across|over|for)\s+(.+))?$/))) { on = m[1] === 'on'; where = m[2]; }
  else if ((m = t.match(/^(?:please )?(?:turn|switch|put|shut)\s+(?:all\s+)?(?:the\s+)?(?:city\s+)?lights\s+(on|off)(?:\s+(?:in|of|across|over|for)\s+(.+))?$/))) { on = m[1] === 'on'; where = m[2]; }
  else if ((m = t.match(/^(?:city\s+)?lights\s+(on|off)(?:\s+(?:in|of|across|over|for)\s+(.+))?$/))) { on = m[1] === 'on'; where = m[2]; }
  else if ((m = t.match(/^(?:black\s*out|blackout|darken)\s+(?:in\s+)?(.+)$/))) { on = false; where = m[1]; }
  else if ((m = t.match(/^(?:light up|relight)\s+(.+)$/))) { on = true; where = m[1]; }
  else return null;
  if (!ctx.setLights) return { reply: 'City lights cannot be changed here.' };
  if (!where || /^(everywhere|the world|the whole world|all countries|the globe|the planet|earth)$/.test(where)) {
    ctx.setLights(null, on);
    return { reply: on ? 'City lights on everywhere.' : 'City lights off everywhere.' };
  }
  let p = ctx.gaz.resolve(where, { fuzzy: true }) || (ctx.gaz.findIn(where) || {}).place;
  if (p && p.kind !== 'country' && p.lat != null && ctx.countryAt) p = ctx.countryAt(p.lat, p.lon) || p;
  if (!p || p.kind !== 'country') return { reply: `Lights are switched by country; I could not find a country in “${where}”.` };
  ctx.setLights(p, on);
  ctx.flyTo(p.lat, p.lon, p.viewKm || 5000);
  const el = ctx.sunElevation ? ctx.sunElevation(p.lat, p.lon) : -90;
  const name = placeName(p);
  const note = el > 0 ? ` It is daytime in ${name} now, so the change shows after dusk; speed up time to watch.` : '';
  return { reply: `${on ? 'Lights back on' : 'Lights off'} in ${name}.${note}`, place: p };
});

/** Is a live aircraft on the great-circle corridor from A to B, between them and heading towards B? */
export function onCorridor(o, a, b, widthKm = 150, headingDeg = 30) {
  const R = 6371, d12 = haversine(a.lat, a.lon, b.lat, b.lon), d13 = haversine(a.lat, a.lon, o.lat, o.lon);
  if (d12 < 1) return false;
  const t12 = bearing(a.lat, a.lon, b.lat, b.lon) * Math.PI / 180, t13 = bearing(a.lat, a.lon, o.lat, o.lon) * Math.PI / 180;
  const xt = Math.asin(Math.sin(d13 / R) * Math.sin(t13 - t12)) * R;
  if (Math.abs(xt) > widthKm) return false;
  const at = Math.acos(Math.max(-1, Math.min(1, Math.cos(d13 / R) / Math.cos(xt / R)))) * R;
  if (Math.cos(t13 - t12) < 0 || at > d12) return false;          // behind the origin or past the destination
  if (o.track == null) return false;
  const want = bearing(o.lat, o.lon, b.lat, b.lon);
  const diff = Math.abs(((o.track - want + 540) % 360) - 180);
  return diff <= headingDeg;
}

// flights by route or airline
on((ctx, t) => {
  const subj = readSubject(t, ctx.airlines || []);
  if (subj.kind !== 'aircraft' && !/\bflights?\b/.test(t)) return null;
  const route = isFlightRoute(t);
  if (!route && !subj.airline) return null;
  let from = null, to = null, m;
  const pick = (s) => { s = s.replace(/\s+(right now|now|today|airport)$/, '').trim(); return ctx.gaz.resolve(s, { fuzzy: true }) || (ctx.gaz.findIn(s) || {}).place || null; };
  if ((m = t.match(/\bfrom\s+(.+?)\s+to\s+(.+)$/))) { from = pick(m[1]); to = pick(m[2]); }
  else if ((m = t.match(/\b(?:to|into|for|bound for|heading to|arriving (?:in|at)|landing (?:in|at))\s+(.+)$/))) to = pick(m[1]);
  else if ((m = t.match(/\b(?:from|out of|leaving|departing(?: from)?)\s+(.+)$/))) from = pick(m[1]);
  const near = (ap, place) => place && haversine(ap[1], ap[2], place.lat, place.lon) <= (place.kind === 'airport' ? 5 : place.kind === 'country' ? 99999 : 80) && (place.kind !== 'country' || (ap[5] && place.name && ap[5].toLowerCase() === place.name.toLowerCase()) || ctx.gaz.contains(place, ap[1], ap[2]));
  if ((m && (m[1] && !from && !to))) return { reply: `I do not know the place “${m[m.length - 1]}”.` };
  // between two places: in generated traffic, make sure the real scheduled routes between them have
  // flights on them; then take every aircraft on those routes
  if (from && to && ctx.ensureRouteFlights) ctx.ensureRouteFlights((ap) => near(ap, from), (ap) => near(ap, to), subj.airline);
  let list = ctx.objects('aircraft').filter((o) => matchesSubject(o, subj));
  if (from) list = list.filter((o) => o.from && near(o.from, from));
  if (to) list = list.filter((o) => o.to && near(o.to, to));
  // live aircraft carry no route, so take those flying along the corridor towards the destination
  let corridor = [];
  if (from && to) corridor = ctx.objects('aircraft').filter((o) => !o.from && !o.onGround && matchesSubject(o, subj) && onCorridor(o, from, to));
  list = list.concat(corridor);
  const label = `${subj.airline ? subj.airline.name + ' ' : ''}flights${from ? ` from ${placeName(from)}` : ''}${to ? ` to ${placeName(to)}` : ''}`;
  ctx.highlight(list, cap(label));
  if (list[0]) ctx.select(list[0], false);
  let routeNote = '';
  if (from && to && from.lat != null && to.lat != null) {
    // show the whole route: draw the great circle and frame both ends
    const d = haversine(from.lat, from.lon, to.lat, to.lon);
    if (ctx.showRoute) ctx.showRoute(from, to);
    const mid = gcInterp(from.lat, from.lon, to.lat, to.lon, 0.5);
    ctx.flyTo(mid.lat, mid.lon, Math.max(2500, Math.min(18000, d * 1.25)));
    routeNote = ` The great-circle route is ${fmtN(d)} km, about ${humanSpan((d / 850 + 0.5) * 3600)} in the air.`;
  } else { const at = to || from; if (at && !list[0]) ctx.flyTo(at.lat, at.lon, at.viewKm || 2500); }
  let sched = '';
  if (!list.length && ctx.routeAirlines && (from || to)) {
    const lines = ctx.routeAirlines(from, to);
    sched = lines.length ? ` The route network lists ${plural(lines.length, 'airline', 'airlines')} on it, including ${lines.slice(0, 4).join(', ')}.` : ' The route network has no direct service on it.';
  }
  const corrNote = corridor.length ? ` ${plural(corridor.length, 'live aircraft is', 'live aircraft are')} on the corridor heading that way; live data carry no destination, so this is by position and heading.` : '';
  return { reply: list.length ? `${cap(plural(list.length, label.replace(/^(.*)flights/, '$1flight'), label))} in the air. ${list.slice(0, 3).map((o) => describeShort(o)).join('; ')}.${routeNote}${corrNote}${genNote(ctx, 'aircraft')}` : `No ${label} in the air right now.${sched}${routeNote}${genNote(ctx, 'aircraft')}`, results: list.slice(0, 12), count: list.length };
});

// satellite filters: "only starlink", "show chinese satellites", "hide starlink", "show all satellites"
on((ctx, t) => {
  if (/^(show |display )?(all|every|each) (the )?(satellites?|classes|sats|orbits)$|^(clear|reset|remove) (the )?(filters?|selection)$|^show everything$|^(all|everything)$/.test(t)) { ctx.setSatFilter(['all']); ctx.setOwnerFilter(null); ctx.setLayer('satellites', true); ctx.highlight([], ''); return { reply: 'All satellites shown, filters cleared.' }; }
  const subj = readSubject(t);
  if (subj.kind !== 'satellite' || (!subj.cls.length && !subj.owner)) return null;
  const hide = /^(hide|remove|turn off|disable|no|without|get rid of)\b/.test(t);
  if (!/^(only|show|display|just|highlight|filter|hide|remove|turn off|turn on|enable|disable|focus on|isolate|give me|see|view|where are|what about)\b/.test(t) && !(/^(the )?[a-z ]*(satellites|constellation|stations?|starlink|oneweb)$/.test(t) && t.split(' ').length <= 4 && !/^(how|what|where|when|which|who|is|are)\b/.test(t))) return null;
  if (hide) {
    const keep = ctx.satClasses().filter((c) => !subj.cls.includes(c)); ctx.setSatFilter(keep);
    return { reply: `${cap(subjectLabel({ ...subj, owner: null }))} hidden.` };
  }
  if (subj.cls.length) ctx.setSatFilter(subj.cls); else ctx.setSatFilter(['all']);
  ctx.setOwnerFilter(subj.owner ? [subj.owner] : null);
  ctx.setLayer('satellites', true);
  const list = ctx.objects('satellite').filter((o) => matchesSubject(o, subj));
  if (subj.nameRe) ctx.highlight(list, cap(subjectLabel(subj)));
  else ctx.highlight([], '');
  const sample = list.slice(0, 3).map((o) => o.label).join(', ');
  return { reply: `Showing ${plural(list.length, subjectLabel(subj).replace(/s$/, ''), subjectLabel(subj))} only${sample ? `, such as ${sample}` : ''}. Say “show all satellites” to undo.${genNote(ctx, 'satellite')}`, count: list.length };
});

// layers
on((ctx, t) => {
  const m = t.match(/^(hide|show|toggle|turn off|turn on|switch off|switch on|disable|enable|remove|display|no more|get rid of)\s+(?:the\s+|all\s+(?:the\s+)?)?(satellites?|sats|aircraft|planes?|flights?|ships?|vessels?|boats?|borders?|country (?:borders|outlines)|graticule|grid|lat(?:itude)? ?lines|labels?|city labels|city names|names)(?:\s+(?:layer|on|off))?$/) || t.match(/^(?:turn|switch)\s+(?:the\s+)?(satellites?|aircraft|planes?|flights?|ships?|vessels?|borders?|grid|labels?)\s+(on|off)$/);
  if (!m) return null;
  const [verb, noun] = m[2] === 'on' || m[2] === 'off' ? [m[2] === 'on' ? 'show' : 'hide', m[1]] : [m[1], m[2]];
  const layer = /sat/.test(noun) ? 'satellites' : /(air|plane|flight)/.test(noun) ? 'aircraft' : /(ship|vessel|boat)/.test(noun) ? 'ships' : /(grat|grid|lat)/.test(noun) ? 'graticule' : /(label|name)/.test(noun) ? 'labels' : 'borders';
  const vis = /^(show|turn on|switch on|enable|display)$/.test(verb) ? true : /^toggle$/.test(verb) ? !ctx.layerVisible(layer) : false;
  ctx.setLayer(layer, vis);
  return { reply: `${cap(layer === 'ships' ? 'vessels' : layer)} ${vis ? 'shown' : 'hidden'}.` };
});

// panels and status
on((ctx, t) => {
  let m;
  if ((m = t.match(/^(?:open|show|display|view)?\s*(?:the\s+)?(stats|statistics|layers|search|find|passes|optics)(?: panel| tab| menu)?$/))) {
    const p = { statistics: 'stats', find: 'search' }[m[1]] || m[1]; ctx.openPanel(p); return { reply: `${cap(p === 'stats' ? 'statistics' : p)} panel open.` };
  }
  if (/^(status|how is it going|what is (the )?status|report|sitrep|summary|what am i looking at|what is on (the )?screen|how many (objects|things) are (there|tracked|on screen)|what are you tracking)$/.test(t)) {
    const s = ctx.status();
    return { reply: `${s.data_mode === 'live' ? 'Live feeds' : s.data_mode === 'snapshot' ? `Catalogue snapshot of ${s.snapshot}` : 'Generated data'}: ${fmtN(s.counts.satellites)} satellites, ${fmtN(s.counts.aircraft)} aircraft and ${fmtN(s.counts.ships)} vessels. ${s.selected ? `Selected: ${s.selected.label}. ` : ''}Time ×${s.time_scale}, optics ${s.optics}.` };
  }
  return null;
});

// track, follow, describe
const TRACK = /^(?:track|follow|find|locate|lock on(?: to)?|lock onto|select|focus on|zoom (?:in )?(?:on|to)|centre on|center on|pick|chase|show me|show|where is|where are|where can i find|what is|tell me about|info on|information on|details (?:of|for|on)|who is|identify|go to|fly to|take me to|look at|point at|highlight)\s+(?:the\s+|a\s+|an\s+)?(.+?)(?:\s+(?:right now|now|at the moment|currently|located|going|flying|for me))?$/;
on((ctx, t) => {
  const m = t.match(TRACK) || t.match(/^(?:where|how high|how fast) (?:is|are) (?:the\s+)?(.+?)(?:\s+(?:right now|now|at the moment|currently|going|flying|travelling|traveling|moving))?$/);
  if (!m) return null;
  const q = m[1].replace(/\b(satellite|spacecraft|plane|flight|aircraft|ship|vessel)$/, '').trim();
  if (!q || ctx.gaz.findIn(q)?.text === q && !/^(iss|hubble|tiangong)$/.test(q)) return null; // a place: the fly handler decides
  const kind = /\b(satellite|spacecraft)\b/.test(m[1]) ? 'satellite' : /\b(plane|flight|aircraft)\b/.test(m[1]) ? 'aircraft' : /\b(ship|vessel)\b/.test(m[1]) ? 'ship' : undefined;
  const hits = ctx.find(q, kind);
  if (!hits.length) return null;
  const o = hits[0];
  const follow = !/^(what is|tell me about|info|information|details|who is|identify)/.test(t);
  ctx.select(o, true);
  const ownerText = o.owner === 'ISS' ? ', operated by the ISS partner agencies' : o.owner ? `, operated from ${OWNER_NAME[o.owner] || o.owner}` : '';
  const how = /^how high/.test(t) ? (o.kind === 'satellite' ? `${fmtN(o.alt)} km up` : o.kind === 'aircraft' ? `at ${fmtN(o.altFt || 0)} ft` : 'at sea level') : /^how fast/.test(t) ? (o.kind === 'satellite' ? `moving at ${o.vel.toFixed(2)} km/s (${fmtN(o.vel * 3600)} km/h)` : o.kind === 'aircraft' ? `flying at ${fmtN(o.gsKt || 0)} kn over the ground` : `making ${(o.sogKt || 0).toFixed(1)} kn`) : '';
  const where = ctx.gaz.countryAt(o.lat, o.lon);
  const over = where ? `over ${where.label}` : o.kind === 'ship' ? 'at sea' : 'over open water';
  const facts = o.kind === 'satellite' ? `${fmtN(o.alt)} km up, ${over}${ownerText}${o.launch ? `, launched ${o.launch}` : ''}` : o.kind === 'aircraft' ? `${o.airline ? o.airline + ', ' : ''}${o.from ? `${o.from[0]} to ${o.to[0]}, ` : ''}${over}` : `${o.type || 'vessel'}, ${over}`;
  if (how) return { reply: `${o.label} is ${how}, ${over}. Tracking it.${o.simulated ? ' Position generated.' : ''}`, results: hits.slice(0, 6), select: o };
  return { reply: `${follow ? 'Tracking' : 'Selected'} ${o.label}: ${facts}.${hits.length > 1 && hits[1].label !== o.label ? ` ${hits.length - 1} other matches in Find.` : ''}${o.simulated ? ' Position generated.' : ''}`, results: hits.slice(0, 6), select: o };
});

// fly to a place
on((ctx, t) => {
  const m = t.match(/^(?:fly|go|take me|bring me|move|head|travel|navigate|jump|zoom|zoom in|pan|teleport|show me|show|look|look at|centre|center|point|turn|spin|rotate)(?:\s+(?:over|across|down|me|the camera|the view|the globe|in))?(?:\s+(?:to|at|on|towards|toward|over|above|into))?\s+(?:the\s+)?(.+)$/);
  const q = m ? m[1] : t;
  const p = ctx.gaz.resolve(q) || (m ? (ctx.gaz.findIn(q) || {}).place : null);
  if (!p) {
    if (m) { const o = ctx.find(q)[0]; if (o) { ctx.select(o, true); return { reply: `Tracking ${o.label}.`, select: o }; } }
    return null;
  }
  if (!m && p.fuzzy) return null;
  ctx.flyTo(p.lat, p.lon, p.viewKm || 2500);
  const note = p.fuzzy ? ` (taking “${p.heard}” as ${p.name})` : '';
  const what = p.kind === 'airport' ? `${p.name} (${p.airport.iata})` : placeName(p);
  return { reply: `Over ${what}${note}.`, place: p };
});

// bare object name: "iss", "starlink 1007"
on((ctx, t) => {
  if (t.split(' ').length > 5) return null;
  const o = ctx.find(t)[0];
  // a bare word must actually appear in the name (or be the catalogue number), not merely be a subsequence of it
  const ALIAS_OK = /^(iss|hubble|tiangong|css|the iss|space station|international space station)$/;
  if (!o || !(ALIAS_OK.test(t) || String(o.id) === t || o.label.toLowerCase().includes(t.replace(/^the /, '')))) return null;
  ctx.select(o, true);
  return { reply: `Tracking ${o.label}.`, select: o };
});

export const HELP_TEXT = 'Ask in plain English. For example: “what is above me”, “how many planes are over France”, “the five highest satellites over India”, “flights from London to New York”, “track the ISS”, “when does the ISS pass over Delhi”, “only Chinese satellites”, “fast forward 3 hours”, “night vision”.';

/** Suggestions for an input that was not understood: the closest place or object names. */
function didYouMean(ctx, t) {
  const words = t.split(' ').filter((w) => w.length >= 4 && !/^(what|about|where|which|there|their|show|tell|with|from|over|near|into|that|this|they|have|when|will|would|could|should|please|thanks|much|many|more|some|like|just|look|find|make|give|take)$/.test(w));
  for (let n = Math.min(3, words.length); n >= 1; n--) for (let i = 0; i + n <= words.length; i++) {
    const p = ctx.gaz.resolve(words.slice(i, i + n).join(' '));
    if (p && p.fuzzy) return `Did you mean ${p.name}?`;
  }
  return null;
}

/**
 * Interpret and carry out a command. Returns { reply, understood, results, parts } where `parts`
 * lists each clause and whether it was understood.
 */
export function interpret(ctx, raw) {
  const t0 = clean(raw);
  if (!t0) return { reply: '', understood: false, results: [] };
  // "where will the ISS be in 2 hours": move time first, then answer the rest
  let pre = '';
  let t = t0;
  const fut = t.match(new RegExp(`\\b(?:in|after)\\s+${NUMRE}\\s*${UNITRE}(?:\\s+(?:time|from now))?\\b`));
  if (fut && /\b(will|would|be|going to)\b/.test(t)) {
    const s = num(fut[1]) * UNIT_S[fut[2]];
    if (s) { ctx.shiftTime(s * 1000); pre = `Time moved forward ${humanSpan(s)}. `; t = t.replace(fut[0], '').replace(/\b(will|would|be|going to)\b/g, ' ').replace(/\s+/g, ' ').trim().replace(/^where (?:is )?(?:the )?/, 'where is the '); }
  }
  const clauses = splitClauses(t);
  const parts = [], replies = [], results = [];
  let select = null, place = null;
  for (const c of clauses) {
    let r = null;
    for (const h of H) { try { r = h(ctx, c); } catch (e) { r = { reply: e.message.replace(/\.?$/, '.') }; } if (r) break; }
    parts.push({ text: c, understood: !!r });
    if (r) { replies.push(r.reply); if (r.results) results.push(...r.results); if (r.select) select = r.select; if (r.place) place = r.place; }
  }
  const understood = parts.some((p) => p.understood);
  if (!understood) return { reply: '', understood: false, results: [], suggestion: didYouMean(ctx, t), parts };
  const missed = parts.filter((p) => !p.understood).map((p) => `“${p.text}”`);
  return { reply: pre + replies.join(' ') + (missed.length ? ` I did not understand ${missed.join(' or ')}.` : ''), understood, results, parts, select, place };
}
