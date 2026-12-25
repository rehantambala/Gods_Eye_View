// Answers that need no AI model: the sky (computed), the weather (Open-Meteo) and facts (Wikipedia).
// The assistant uses the last two as tools as well.
import { moonPhase, nextPhase, riseSet, altAz, moonAt, sunAt, nextSolarEclipse, sunScene } from './astro.js';
import { hmz, longDate } from './time.js';

const compass = (az) => ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'][Math.round(az / 45) % 8];
const n0 = (x) => Math.round(x).toLocaleString('en-GB');
const when = (d) => `${hmz(d)} on ${longDate(d)}`;
const strip = (q) => String(q).toLowerCase().replace(/[’‘]/g, "'").replace(/[?!.]+$/, '').replace(/^(hey|ok|okay|please|can you|could you|now)\s+/g, '').replace(/\b(what|where|when|how)'s\b/g, '$1 is').replace(/\s+(right now|now|today|tonight|please|currently)$/g, '').trim();

/**
 * Questions about the Sun and Moon. env: { time, observer, place(name), view(name), jump(date) }.
 * Returns a sentence, or null when the text is about something else.
 */
export function skyAnswer(text, env) {
  const q = strip(text), date = new Date(env.time);
  let m;
  if (/^(?:show|show me|go to|fly to|take me to|visit|zoom to|look at|see|view|zoom in on)\s+(?:me\s+)?(?:to\s+)?(?:the\s+)?moon$/.test(q)) { env.view('moon'); const p = moonPhase(date); return `Off to the Moon, ${n0(p.km)} km away. ${p.name}, ${Math.round(p.lit * 100)}% lit.`; }
  if (/^(?:show|show me|go to|take me to|look at|see|view)\s+(?:me\s+)?(?:the\s+)?(?:sun|sunrise|sunrise from (?:space|orbit))$/.test(q)) { env.view('sun'); return `The Sun rising over the edge of the Earth, ${n0(sunAt(date).km / 1e6)} million km away.`; }
  if (/^(?:go |fly |take me |come )?back to (?:the )?earth$|^(?:show|show me|go to|return to)\s+(?:the\s+)?earth$/.test(q)) { env.view('earth'); return 'Back over the Earth.'; }
  if ((m = q.match(/^(?:(?:when|what time) (?:is|does|will)\s+)?(?:the\s+)?(?:next\s+)?(sunrise|sunset|moonrise|moonset|sun rise|sun set|moon rise|moon set)(?:\s+(?:in|at|for|over)\s+(.+))?$/))) {
    const o = m[2] ? env.place(m[2]) : env.observer; if (!o) return null;
    const [, b, w] = m[1].match(/(sun|moon) ?(rise|set)/), t = riseSet(b, date, o.lat, o.lon)[w];
    return t ? `The next ${b}${w} in ${o.name} is at ${when(t)}.` : `There is no ${b}${w} in ${o.name} in the next day.`;
  }
  if (/^(?:what (?:is|phase is) (?:the )?)?(?:current )?(?:moon phase|moon|phase of the moon)$|^what phase is the moon(?: in)?$|^what is the moon's phase$/.test(q) && q !== 'what is the moon' && q !== 'what is moon') {
    const p = moonPhase(date); return `${p.name}, ${Math.round(p.lit * 100)}% lit. The next full Moon is at ${when(nextPhase(date, 180))}, and the next new Moon at ${when(nextPhase(date, 0))}.`;
  }
  if ((m = q.match(/^(?:when is )?(?:the )?next (full|new) moon$/))) return `The next ${m[1]} Moon is at ${when(nextPhase(date, m[1] === 'full' ? 180 : 0))}.`;
  if ((m = q.match(/^(?:how far(?: away)? is|distance (?:to|of)) (?:the )?(moon|sun)(?: away)?(?: from (?:the )?(?:earth|here|us))?$/))) return m[1] === 'moon' ? `The Moon is ${n0(moonAt(date).km)} km away, centre to centre.` : `The Sun is ${(sunAt(date).km / 1e6).toFixed(1)} million km away. Its light takes ${(sunAt(date).km / 299792.458 / 60).toFixed(1)} minutes to arrive.`;
  if ((m = q.match(/^where is (?:the )?(moon|sun)$/))) {
    const b = m[1] === 'moon' ? moonAt(date) : sunAt(date), o = env.observer, a = altAz(b, date, o.lat, o.lon), name = m[1] === 'moon' ? 'Moon' : 'Sun';
    return a.alt > 0 ? `From ${o.name} the ${name} is ${Math.round(a.alt)}° above the horizon, towards the ${compass(a.az)}.` : `From ${o.name} the ${name} is below the horizon. It next rises at ${hmz(riseSet(m[1], date, o.lat, o.lon).rise || date)}.`;
  }
  if (/^(?:when is |show |show me |jump to |go to )?(?:the )?next (?:solar )?eclipse$/.test(q)) {
    const e = nextSolarEclipse(date); if (!e) return null;
    const go = /^(show|jump|go)/.test(q); if (go) env.jump(e);
    return `${go ? 'Moved to the' : 'The'} next solar eclipse: ${e.kind}, greatest at ${when(e.time)}.${go ? ' The dark spot on the Earth is the Moon’s shadow. Press Now to return.' : ' Say “show the next eclipse” to watch it.'}`;
  }
  if ((m = q.match(/^is it (night|dark|day|daytime|light)(?: time)? in (.+)$/))) {
    const o = env.place(m[2]); if (!o) return null;
    const alt = altAz(sunAt(date), date, o.lat, o.lon).alt, s = alt > -0.8 ? 'daytime' : alt > -6 ? 'twilight' : 'night';
    return `It is ${s} in ${o.name}. The Sun is ${Math.abs(Math.round(alt))}° ${alt > 0 ? 'above' : 'below'} the horizon.`;
  }
  return null;
}

const WMO = { 0: 'clear sky', 1: 'mainly clear', 2: 'partly cloudy', 3: 'overcast', 45: 'fog', 48: 'freezing fog', 51: 'light drizzle', 53: 'drizzle', 55: 'heavy drizzle', 61: 'light rain', 63: 'rain', 65: 'heavy rain', 66: 'freezing rain', 67: 'freezing rain', 71: 'light snow', 73: 'snow', 75: 'heavy snow', 77: 'snow grains', 80: 'light showers', 81: 'showers', 82: 'violent showers', 85: 'snow showers', 86: 'heavy snow showers', 95: 'thunderstorm', 96: 'thunderstorm with hail', 99: 'thunderstorm with hail' };
export function weatherPlace(text) {
  const q = strip(text), m = q.match(/^(?:(?:what|how) is )?(?:the )?(?:current )?(?:weather|temperature)(?: like)?(?:\s+(?:in|at|over|for)\s+(.+))?$|^how (?:hot|cold|warm) is it(?: in (.+))?$|^is it raining(?: in (.+))?$/);
  return m ? { name: m[1] || m[2] || m[3] || '' } : null;
}
export async function weather(o, fetchImpl = (...a) => fetch(...a)) {
  const r = await fetchImpl(`https://api.open-meteo.com/v1/forecast?latitude=${o.lat.toFixed(2)}&longitude=${o.lon.toFixed(2)}&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('weather HTTP ' + r.status);
  const c = (await r.json()).current;
  return `${o.name}: ${WMO[c.weather_code] || 'conditions unknown'}, ${Math.round(c.temperature_2m)} °C (feels like ${Math.round(c.apparent_temperature)} °C), humidity ${c.relative_humidity_2m}%, wind ${Math.round(c.wind_speed_10m)} km/h.`;
}

/** Requests to create something rather than to find a fact; an encyclopedia cannot help with these. */
export const needsModel = (text) => /^(write|compose|translate|summari[sz]e|code|draft|rewrite|make me|imagine|pretend|calculate|solve)\b/.test(strip(text)) || /^[\d\s+\-*/().^%=]+$/.test(strip(text));
/** Best matching encyclopedia articles: [{ title, text, page, image }]. */
export async function lookup(query, base = 'https://en.wikipedia.org', fetchImpl = (...a) => fetch(...a)) {
  const topic = strip(query).replace(/^(?:what|who|where|when|why|how)\s+(?:is|are|was|were|do|does|did|to)\s+(?:the\s+|an?\s+)?/, '').replace(/^(?:tell me about|explain|define)\s+(?:the\s+|an?\s+)?/, '') || query;
  const p = new URLSearchParams({ action: 'query', generator: 'search', gsrsearch: topic.slice(0, 250), gsrlimit: '3', prop: 'extracts|info|pageimages|pageprops', ppprop: 'disambiguation', exintro: '1', explaintext: '1', exsentences: '5', exlimit: '3', inprop: 'url', pithumbsize: '480', format: 'json', origin: '*' });
  const r = await fetchImpl(`${base}/w/api.php?${p}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('encyclopedia HTTP ' + r.status);
  const pages = Object.values(((await r.json()).query || {}).pages || {});
  return pages.filter((x) => x.extract && !(x.pageprops && 'disambiguation' in x.pageprops)).sort((a, b) => a.index - b.index).map((x) => ({ title: x.title, text: x.extract.trim().slice(0, 1400), page: x.fullurl, image: x.thumbnail ? x.thumbnail.source : null }));
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** A small, safe subset of Markdown. Everything is escaped first, so a reply can never add its own HTML. */
export function markdown(src) {
  const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|\W)\*([^*\s][^*]*)\*/g, '$1<em>$2</em>').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  let html = '', list = '', code = null, para = [];
  const flush = () => { if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`; para = []; }, end = () => { if (list) html += `</${list}>`; list = ''; };
  for (const line of String(src).split('\n')) {
    if (/^\s*```/.test(line)) { flush(); end(); if (code) { html += `<pre>${esc(code.join('\n'))}</pre>`; code = null; } else code = []; continue; }
    if (code) { code.push(line); continue; }
    const li = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)$/), h = line.match(/^#{1,4}\s+(.*)$/);
    if (li) { flush(); const k = li[1] ? 'ul' : 'ol'; if (list !== k) { end(); html += `<${k}>`; list = k; } html += `<li>${inline(li[2])}</li>`; } else if (h) { flush(); end(); html += `<h4>${inline(h[1])}</h4>`; } else if (!line.trim()) { flush(); end(); } else { end(); para.push(line); }
  }
  if (code) html += `<pre>${esc(code.join('\n'))}</pre>`;
  flush(); end();
  return html;
}

/**
 * With a model connected, should it take this question before the built-in commands do? The built-in commands are
 * instant and exact about the globe, but they can mistake a general question for a command.
 */
export function prefersModel(text) {
  const t = String(text).toLowerCase().trim();
  return t.length > 160 || /\n/.test(t)
    || /\b(ever|in history|of all time|history of)\b/.test(t)
    || /\b(did|has|have|had|was|were)\b.*\b(launch(ed)?|buil[dt]|made|invent(ed)?|discover(ed)?|crash(ed)?|happen(ed)?)\b/.test(t)
    || /^(please )?(write|explain|why|compare|translate|summari[sz]e|help me|plan|teach|suggest|recommend|solve|calculate|give me (a|an|some)|tell me (a|how|why)|how (do|does|can|to|would|did))\b/.test(t)
    || /\b(biggest|largest|smallest|tallest|longest|richest|oldest|deepest|best|worst|most (populated|populous|expensive|visited))\b.*\b(city|cities|country|countries|river|lake|mountain|building|airport|planet|ocean|desert|island|company|airline|animal|place|places|bridge)\b/.test(t)
    || /\b(and|then|also)\s+(then\s+)?(tell|explain|give|write|describe|compare|what|why|how|who|when)\b/.test(t);
}
