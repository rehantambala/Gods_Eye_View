// Identity in motion.
//   openGlobe  the loading screen opens as a widening circle onto the live globe
//   createLimb a bearing ring around the globe; its marker shows the true direction of the Sun
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.append(e); return e; };

export function openGlobe(boot) {
  boot.classList.add('done');
  if (still()) return;
  const W = innerWidth, H = innerHeight, svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'iris', 'aria-hidden': 'true' });
  const cover = el('path', { 'fill-rule': 'evenodd', class: 'cover' }, svg), rim = el('circle', { cx: W / 2, cy: H / 2, class: 'rim' }, svg);
  boot.prepend(svg); boot.classList.add('opening');
  const t0 = performance.now(), D = 1300, far = Math.hypot(W, H) / 2 + 4;
  (function step(now) {
    const t = Math.min(1, Math.max(0, (now - t0) / D)), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2, r = 1 + far * e, x = W / 2 - r, y = H / 2;
    cover.setAttribute('d', `M0 0H${W}V${H}H0ZM${x} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`); rim.setAttribute('r', r); rim.style.opacity = 1 - t;
    if (t < 1) requestAnimationFrame(step); else svg.remove();
  })(t0);
}

export function createLimb(host) {
  const svg = el('svg', { viewBox: '-500 -500 1000 1000', 'aria-hidden': 'true' }, host);
  const R = 440, at = (deg, r) => { const a = deg * Math.PI / 180; return [Math.sin(a) * r, -Math.cos(a) * r]; };
  let minor = '', major = '';
  for (let d = 0; d < 360; d += 2) {
    const big = d % 10 === 0, [x1, y1] = at(d, R), [x2, y2] = at(d, R + (d % 30 === 0 ? 18 : big ? 11 : 6));
    const s = `M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}`; if (big) major += s; else minor += s;
  }
  el('path', { d: minor, class: 'minor' }, svg); el('path', { d: major, class: 'major' }, svg);
  for (let d = 0; d < 360; d += 30) {
    const [x, y] = at(d, R + 32), t = el('text', { x: x.toFixed(1), y: y.toFixed(1), class: d % 90 ? '' : 'card' }, svg);
    t.textContent = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[d] || String(d).padStart(3, '0');
  }
  const arc = el('path', { class: 'day' }, svg), sun = el('g', { class: 'sun' }, svg);
  el('circle', { r: 7 }, sun); el('circle', { r: 13, class: 'halo' }, sun);
  let shown = null, size = 0, bearing = 1e9;
  return {
    /** radius of the globe on screen in CSS pixels (0 hides the ring); direction of the Sun on screen, degrees clockwise from up */
    update(radius, room, sunDeg) {
      const on = radius > 60 && radius * 1.13 < room;
      if (on !== shown) { shown = on; host.classList.toggle('on', on); }
      if (!on) return;
      const px = Math.round(radius * 1.13 / R * 1000);
      if (px !== size) { size = px; svg.style.width = svg.style.height = px + 'px'; }
      if (Math.abs(sunDeg - bearing) > 0.2) {
        bearing = sunDeg; const [x, y] = at(sunDeg, R); sun.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
        const [ax, ay] = at(sunDeg - 38, R), [bx, by] = at(sunDeg + 38, R); arc.setAttribute('d', `M${ax.toFixed(1)} ${ay.toFixed(1)}A${R} ${R} 0 0 1 ${bx.toFixed(1)} ${by.toFixed(1)}`);
      }
    },
  };
}
