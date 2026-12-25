// Small per-browser store: saved objects and the observer's location. Storage can be missing or
// blocked (private windows, embedded pages); everything then still works until the page is closed.
const MAX = 100;
const read = (store, key) => { try { return JSON.parse(store.getItem(key)); } catch { return null; } };
const write = (store, key, v) => { try { store.setItem(key, JSON.stringify(v)); return true; } catch { return false; } };

export function createSaved(store) {
  const raw = read(store, 'gev-saved');
  let list = (Array.isArray(raw) ? raw : []).filter((x) => x && typeof x.id === 'string' && typeof x.kind === 'string').slice(0, MAX);
  const same = (a, b) => a.id === String(b.id) && a.kind === b.kind;
  return {
    get list() { return list; },
    has: (o) => list.some((x) => same(x, o)),
    /** Save or remove; returns whether the object is now saved. */
    toggle(o) {
      const on = !list.some((x) => same(x, o));
      list = on ? [{ kind: o.kind, id: String(o.id), label: String(o.label) }, ...list].slice(0, MAX) : list.filter((x) => !same(x, o));
      write(store, 'gev-saved', list);
      return on;
    },
  };
}
export function loadObserver(store) {
  const o = read(store, 'gev-observer');
  return o && typeof o.name === 'string' && Math.abs(o.lat) <= 90 && Math.abs(o.lon) <= 180 ? { name: o.name, lat: +o.lat, lon: +o.lon } : null;
}
export const saveObserver = (store, o) => write(store, 'gev-observer', o);
