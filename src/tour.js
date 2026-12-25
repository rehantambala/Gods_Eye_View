// First-run walkthrough: highlights one part of the interface at a time with a plain explanation.
const STEPS = [
  ['#scene', 'The Earth', 'Daylight follows the real Sun, and city lights come on as night reaches each country. Pale blue points are satellites, warm planes aircraft, green hulls vessels. Drag to turn the Earth, scroll or pinch to zoom; point at a country to name it, and click it or any object for its card.', 'centre'],
  ['#brand', 'Where the data comes from', 'The chip shows the data source. LIVE means public feeds; SNAPSHOT means the real satellite catalogue embedded in the page, moved forward with the standard orbit model, while aircraft and vessels are generated on real routes and lanes.'],
  ['#clock', 'Time', 'The clock shows Indian Standard Time; click it for UTC. The small map shows where it is night now: drag it to move through the day, and double-click it to return. The speeds run time faster.'],
  ['#console', 'Ask in plain English', 'Type or speak: “flights from Delhi to London”, “what is above me”, “the five highest satellites over India”, “turn off the lights in Japan”. Results glow on the globe while everything else steps back, and are listed here.'],
  ['#rail', 'Tools', 'Layers, clouds and city lights, search, pass predictions, statistics and display optics: night vision, thermal and CRT.'],
  ['#tourBtn', 'Any time', 'Open this guide again from here, or press ? for keyboard shortcuts.'],
];

export function startTour(onEnd) {
  const ring = document.createElement('div'); ring.className = 'tour-ring';
  const card = document.createElement('div'); card.className = 'tour-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'tourH');
  document.body.append(ring, card);
  const steps = STEPS.filter(([sel]) => { const e = document.querySelector(sel); return e && e.getClientRects().length; });
  let k = 0;
  const end = () => { ring.remove(); card.remove(); removeEventListener('keydown', key, true); removeEventListener('resize', place); try { localStorage.setItem('gev-tour-done', '1'); } catch { /* optional */ } if (onEnd) onEnd(); };
  const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); end(); } else if (e.key === 'ArrowRight') go(1); else if (e.key === 'ArrowLeft') go(-1); };
  function place() {
    const [sel, , , mode] = steps[k];
    const r = document.querySelector(sel).getBoundingClientRect();
    const box = mode === 'centre' ? { left: innerWidth / 2 - Math.min(innerWidth, innerHeight) * 0.3, top: innerHeight / 2 - Math.min(innerWidth, innerHeight) * 0.3, width: Math.min(innerWidth, innerHeight) * 0.6, height: Math.min(innerWidth, innerHeight) * 0.6 } : { left: r.left - 6, top: r.top - 6, width: r.width + 12, height: r.height + 12 };
    Object.assign(ring.style, { left: box.left + 'px', top: box.top + 'px', width: box.width + 'px', height: box.height + 'px', borderRadius: mode === 'centre' ? '50%' : '4px' });
    const cw = card.offsetWidth, ch = card.offsetHeight;
    let top = box.top + box.height + 12;
    if (top + ch > innerHeight - 12) top = box.top - ch - 12;
    if (top < 12) top = Math.max(12, Math.min(innerHeight - ch - 12, box.top + box.height / 2 - ch / 2));
    let left = box.left + box.width / 2 - cw / 2;
    if (mode !== 'centre' && box.left < innerWidth / 3) left = Math.min(box.left + box.width + 12, innerWidth - cw - 16);
    card.style.top = top + 'px'; card.style.left = Math.max(16, Math.min(innerWidth - cw - 16, left)) + 'px';
  }
  function go(d) {
    k += d; if (k < 0) k = 0; if (k >= steps.length) return end();
    const [, h, p] = steps[k];
    card.innerHTML = `<h3 id="tourH">${h}</h3><p>${p}</p><div class="row"><span>${k + 1} of ${steps.length}</span><div style="display:flex;gap:6px"><button type="button" data-a="${k ? 'back' : 'skip'}">${k ? 'BACK' : 'SKIP'}</button><button type="button" class="go" data-a="next">${k === steps.length - 1 ? 'DONE' : 'NEXT'}</button></div></div>`;
    card.querySelector('[data-a=next]').addEventListener('click', () => go(1));
    card.querySelector('[data-a=back],[data-a=skip]').addEventListener('click', () => (k ? go(-1) : end()));
    place(); card.querySelector('.go').focus({ preventScroll: true });
  }
  addEventListener('keydown', key, true); addEventListener('resize', place);
  go(0);
}
export const tourSeen = () => { try { return localStorage.getItem('gev-tour-done') === '1'; } catch { return true; } };
