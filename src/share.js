// A view as a link: camera, selection, moved time, optics and hidden layers, kept in the URL fragment
// so nothing is sent to a server. Everything read back is validated, since anyone can write a link.
const KINDS = ['satellite', 'aircraft', 'ship'];
export const SHARED_LAYERS = ['satellites', 'aircraft', 'ships', 'borders', 'graticule', 'labels', 'lights', 'clouds'];

export function encodeView(v) {
  const p = new URLSearchParams();
  p.set('at', [v.lat.toFixed(3), v.lon.toFixed(3), Math.round(v.altKm)].join(','));
  if (v.selected) p.set('sel', `${v.selected.kind}:${v.selected.id}`);
  if (v.time != null) p.set('t', new Date(v.time).toISOString());
  if (v.optics) p.set('optics', String(v.optics));
  p.set('layers', SHARED_LAYERS.filter((l) => v.layers[l]).join(','));
  return '#' + p.toString();
}

/** Returns only the parts that are present and valid, or null if the fragment is not a view. */
export function decodeView(hash) {
  const p = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  if (!p.has('at')) return null;
  const at = p.get('at').split(',').map(Number), out = {};
  if (at.length !== 3 || !at.every(Number.isFinite) || Math.abs(at[0]) > 90 || Math.abs(at[1]) > 180) return null;
  Object.assign(out, { lat: at[0], lon: at[1], altKm: Math.max(60, Math.min(60000, at[2])) });
  const sel = p.get('sel') || '', cut = sel.indexOf(':');
  if (KINDS.includes(sel.slice(0, cut)) && sel.length > cut + 1) out.selected = { kind: sel.slice(0, cut), id: sel.slice(cut + 1, cut + 65) };
  // SGP4 is meaningless years from the element epoch, so only plausible dates are accepted
  const t = Date.parse(p.get('t') || '');
  if (t > Date.UTC(2020, 0, 1) && t < Date.UTC(2040, 0, 1)) out.time = t;
  const o = Number(p.get('optics')); if (Number.isInteger(o) && o >= 0 && o <= 3) out.optics = o;
  if (p.has('layers')) { const on = p.get('layers').split(','); out.layers = Object.fromEntries(SHARED_LAYERS.map((l) => [l, on.includes(l)])); }
  return out;
}
