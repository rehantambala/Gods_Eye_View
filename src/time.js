// Display time zone. Times are computed in UTC throughout; only their display changes.
// Indian Standard Time is the default; the clock can be switched to UTC and the choice is remembered.
const ZONES = { IST: 'Asia/Kolkata', UTC: 'UTC' };
let zone = 'IST';
try { const z = globalThis.localStorage && localStorage.getItem('gev-zone'); if (z && ZONES[z]) zone = z; } catch { /* storage unavailable */ }

const cache = new Map();
const fmt = (opts) => {
  const key = zone + JSON.stringify(opts);
  if (!cache.has(key)) cache.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: ZONES[zone], hourCycle: 'h23', ...opts }));
  return cache.get(key);
};
const parts = (d, opts) => Object.fromEntries(fmt(opts).formatToParts(d).map((p) => [p.type, p.value]));

export const zoneName = () => zone;
export function setZone(z) { if (!ZONES[z]) return; zone = z; try { localStorage.setItem('gev-zone', z); } catch { /* optional */ } }
export const toggleZone = () => setZone(zone === 'IST' ? 'UTC' : 'IST');
/** "17:04" */
export const hm = (d) => { const p = parts(new Date(d), { hour: '2-digit', minute: '2-digit' }); return `${p.hour}:${p.minute}`; };
/** "17:04:09" */
export const hms = (d) => { const p = parts(new Date(d), { hour: '2-digit', minute: '2-digit', second: '2-digit' }); return `${p.hour}:${p.minute}:${p.second}`; };
/** "2026-10-25" */
export const ymd = (d) => { const p = parts(new Date(d), { year: 'numeric', month: '2-digit', day: '2-digit' }); return `${p.year}-${p.month}-${p.day}`; };
/** "25/10" */
export const dm = (d) => { const p = parts(new Date(d), { month: '2-digit', day: '2-digit' }); return `${p.day}/${p.month}`; };
/** "25 October 2026" */
export const longDate = (d) => fmt({ day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(d));
/** "17:04 IST" */
export const hmz = (d) => `${hm(d)} ${zone}`;
