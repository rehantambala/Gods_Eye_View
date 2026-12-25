// Plates: small drawings made from the data the page already holds, shown when no photograph can be
// loaded (always the case inside a Claude artifact, whose frame blocks other websites).
//   satellite  its orbit drawn to scale against the Earth, and its ground track on a world map
//   aircraft   its route as a great circle between the two airports
//   vessel     its position and heading on a local chart
//   country    its outline among its neighbours, with a scale bar
//   city, airport, sea  a local chart around the point
// Every plate is drawn from real values; nothing is decorative guesswork.

const D2R = Math.PI / 180;

/** Colours come from the page's CSS tokens, so plates follow the interface. */
function palette(el) {
  const cs = getComputedStyle(el);
  const v = (name, fb) => (cs.getPropertyValue(name) || '').trim() || fb;
  return {
    ground: v('--plate-ground', '#0d1720'), water: v('--plate-water', '#0f1e2a'), land: v('--plate-land', '#22303a'),
    landHi: v('--plate-land-hi', '#3a4c58'), coast: v('--plate-coast', 'rgba(220,230,235,.35)'), ink: v('--plate-ink', '#e8ecea'),
    dim: v('--plate-dim', 'rgba(232,236,234,.55)'), grid: v('--plate-grid', 'rgba(232,236,234,.08)'), mark: v('--plate-mark', '#ffb45a'),
    sat: v('--strip-sat', '#a9cbe3'), air: v('--strip-air', '#e6cf95'), sea: v('--strip-sea', '#a7d6b6'),
    mono: v('--mono', 'monospace'),
  };
}

// ---------- projection ----------
/** A local equirectangular projection fitted to a box, with longitude scaled by cos(latitude) at the centre. */
function fit(box, W, H, pad = 14) {
  let [lo0, la0, lo1, la1] = box;
  const latC = (la0 + la1) / 2, k = Math.max(0.2, Math.cos(latC * D2R));
  const w = (lo1 - lo0) * k, h = la1 - la0;
  const s = Math.min((W - 2 * pad) / Math.max(w, 1e-6), (H - 2 * pad) / Math.max(h, 1e-6));
  const cx = (lo0 + lo1) / 2, cy = latC;
  return { s, k, x: (lon) => W / 2 + (lon - cx) * k * s, y: (lat) => H / 2 - (lat - cy) * s, degPerPx: 1 / s };
}
function ringPath(g, ring, P, shift = 0) {
  let prev = null;
  ring.forEach(([lon, lat], i) => {
    lon += shift;
    // a jump across the antimeridian starts a new segment instead of a line across the map
    if (i === 0 || (prev !== null && Math.abs(lon - prev) > 180)) g.moveTo(P.x(lon), P.y(lat)); else g.lineTo(P.x(lon), P.y(lat));
    prev = lon;
  });
}
function drawLand(g, countries, P, c, { highlight = null, box = null } = {}) {
  const inView = (cb) => !box || !(cb[2] < box[0] - 30 || cb[0] > box[2] + 30 || cb[3] < box[1] - 20 || cb[1] > box[3] + 20);
  for (const country of countries) {
    if (!inView(country.bbox)) continue;
    g.beginPath();
    for (const poly of country.polys) for (const ring of poly) { ringPath(g, ring, P); g.closePath(); }
    g.fillStyle = country === highlight ? c.landHi : c.land; g.fill('evenodd');
    g.strokeStyle = country === highlight ? c.ink : c.coast; g.lineWidth = country === highlight ? 1.2 : 0.5; g.stroke();
  }
}
function graticule(g, P, W, H, c, step) {
  g.strokeStyle = c.grid; g.lineWidth = 1; g.beginPath();
  for (let lon = -180; lon <= 180; lon += step) { const x = P.x(lon); if (x > 0 && x < W) { g.moveTo(x, 0); g.lineTo(x, H); } }
  for (let lat = -90; lat <= 90; lat += step) { const y = P.y(lat); if (y > 0 && y < H) { g.moveTo(0, y); g.lineTo(W, y); } }
  g.stroke();
}
function label(g, c, text, x, y, align = 'left', colour = c.dim) {
  g.font = `500 9.5px ${c.mono}`; g.fillStyle = colour; g.textAlign = align; g.textBaseline = 'middle'; g.fillText(text, x, y);
}
/** A scale bar with a round length chosen to fit about a quarter of the width. */
function scaleBar(g, P, W, H, c, lat) {
  const kmPerPx = P.degPerPx * 111.2;   // north-south distance per pixel
  const target = W * 0.24 * kmPerPx;
  const pow = Math.pow(10, Math.floor(Math.log10(target)));
  const km = [1, 2, 5, 10].map((m) => m * pow).filter((v) => v <= target).pop() || pow;
  const px = km / kmPerPx, x0 = 12, y0 = H - 12;
  g.strokeStyle = c.ink; g.lineWidth = 1.2; g.beginPath(); g.moveTo(x0, y0 - 4); g.lineTo(x0, y0); g.lineTo(x0 + px, y0); g.lineTo(x0 + px, y0 - 4); g.stroke();
  label(g, c, `${km.toLocaleString('en-GB')} km`, x0 + px + 6, y0 - 2, 'left', c.ink);
}
function marker(g, x, y, colour, r = 4) {
  g.beginPath(); g.arc(x, y, r + 4, 0, 2 * Math.PI); g.strokeStyle = colour; g.globalAlpha = 0.35; g.lineWidth = 1; g.stroke(); g.globalAlpha = 1;
  g.beginPath(); g.arc(x, y, r, 0, 2 * Math.PI); g.fillStyle = colour; g.fill();
}
/** Points along the great circle from a to b ([lat, lon] in degrees). */
export function greatCircle(a, b, n = 64) {
  const [p1, l1, p2, l2] = [a[0] * D2R, a[1] * D2R, b[0] * D2R, b[1] * D2R];
  const d = 2 * Math.asin(Math.sqrt(Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin((l2 - l1) / 2) ** 2));
  if (d < 1e-9) return [a, b];
  const out = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    out.push([Math.atan2(z, Math.hypot(x, y)) / D2R, Math.atan2(y, x) / D2R]);
  }
  return out;
}

// ---------- plates ----------
function orbitPlate(g, W, H, c, o, track) {
  // left: the orbit seen edge-on against the Earth, both to the same scale
  const R = 6371;
  const half = Math.min(W * 0.42, H);
  const cx = half * 0.5 + 6, cy = H / 2;
  const rApo = R + (o.apogee ?? o.alt), rPer = R + (o.perigee ?? o.alt);
  const s = (half * 0.46) / Math.max(rApo, R * 1.12);
  const inc = (o.inclination ?? 0) * D2R;
  g.save();
  // orbit ellipse: semi-major axis from apogee and perigee, tilted by the inclination as seen from the side
  const A = ((rApo + rPer) / 2) * s, e = (rApo - rPer) / (rApo + rPer), Bm = A * Math.sqrt(1 - e * e);
  g.translate(cx, cy);
  g.beginPath(); g.arc(0, 0, R * s, 0, 2 * Math.PI); g.fillStyle = c.land; g.fill(); g.strokeStyle = c.coast; g.lineWidth = 1; g.stroke();
  g.beginPath(); g.moveTo(-R * s * 1.25, 0); g.lineTo(R * s * 1.25, 0); g.strokeStyle = c.grid; g.stroke();   // equator
  g.rotate(-inc);
  g.beginPath(); g.ellipse(-A * e, 0, A, Math.max(Bm * 0.16, 1.5), 0, 0, 2 * Math.PI); g.strokeStyle = c.sat; g.lineWidth = 1.3; g.stroke();
  g.restore();
  label(g, c, `${Math.round(o.inclination ?? 0)}° TO EQUATOR`, cx, H - 10, 'center');
  label(g, c, 'TO SCALE', cx, 10, 'center');
  // right: ground track on a world map
  const x0 = half + 14, w = W - x0 - 6, h = Math.min(H - 12, w / 2);
  const y0 = (H - h) / 2;
  g.save(); g.translate(x0, y0); g.beginPath(); g.rect(0, 0, w, h); g.clip();
  g.fillStyle = c.water; g.fillRect(0, 0, w, h);
  const P = { s: w / 360, k: 1, x: (lon) => ((lon + 180) / 360) * w, y: (lat) => ((90 - lat) / 180) * h, degPerPx: 360 / w };
  graticule(g, P, w, h, c, 30);
  drawLand(g, c.countries, P, c);
  if (track && track.length > 1) {
    g.strokeStyle = c.sat; g.lineWidth = 1.2; g.beginPath();
    track.forEach((q, i) => { const x = P.x(q.lon), y = P.y(q.lat); if (i === 0 || Math.abs(q.lon - track[i - 1].lon) > 180) g.moveTo(x, y); else g.lineTo(x, y); });
    g.stroke();
  }
  marker(g, P.x(o.lon), P.y(o.lat), c.mark, 3);
  g.restore();
  g.strokeStyle = c.coast; g.lineWidth = 1; g.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
}

function localPlate(g, W, H, c, { box, highlight, points = [], line = null, heading = null, scaleLat }) {
  const P = fit(box, W, H, 16);
  g.fillStyle = c.water; g.fillRect(0, 0, W, H);
  const span = Math.max(box[2] - box[0], box[3] - box[1]);
  graticule(g, P, W, H, c, span > 60 ? 30 : span > 20 ? 10 : span > 6 ? 5 : 1);
  drawLand(g, c.countries, P, c, { highlight, box });
  if (line) {
    g.strokeStyle = c.air; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.beginPath();
    line.forEach(([lat, lon], i) => (i ? g.lineTo(P.x(lon), P.y(lat)) : g.moveTo(P.x(lon), P.y(lat)))); g.stroke(); g.setLineDash([]);
  }
  for (const p of points) {
    const x = P.x(p.lon), y = P.y(p.lat);
    if (p.arrow != null) {
      g.save(); g.translate(x, y); g.rotate(p.arrow * D2R);
      g.beginPath(); g.moveTo(0, -9); g.lineTo(5.5, 7); g.lineTo(0, 3.5); g.lineTo(-5.5, 7); g.closePath(); g.fillStyle = p.colour; g.fill();
      g.restore();
    } else marker(g, x, y, p.colour, p.r || 3.5);
    if (p.text) label(g, c, p.text, x + 9, y, 'left', c.ink);
  }
  scaleBar(g, P, W, H, c, scaleLat ?? (box[1] + box[3]) / 2);
}

/**
 * Draw the plate for a subject onto a canvas (sized to its CSS box).
 * world: { countries, groundTrack(o) -> [{lat, lon}], countryAt(lat, lon) }
 * Returns a one-line caption describing what the plate shows, or null when there is nothing to draw.
 */
export function drawPlate(canvas, o, world) {
  if (!o || !canvas) return null;
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  const W = canvas.clientWidth || 300, H = canvas.clientHeight || 160;
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const c = { ...palette(canvas), countries: world.countries || [] };
  g.fillStyle = c.ground; g.fillRect(0, 0, W, H);
  const around = (lat, lon, dLat, dLon = dLat / Math.max(0.25, Math.cos(lat * D2R))) => [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
  if (o.kind === 'satellite') {
    orbitPlate(g, W, H, c, o, world.groundTrack ? world.groundTrack(o) : null);
    return 'Drawn from the orbital elements: the orbit to scale against the Earth, and its ground track.';
  }
  if (o.kind === 'aircraft') {
    if (o.from && o.to) {
      const a = [o.from[1], o.from[2]], b = [o.to[1], o.to[2]];
      const gc = greatCircle(a, b);
      const lats = gc.map((p) => p[0]), lons = gc.map((p) => p[1]);
      const wrap = Math.max(...lons) - Math.min(...lons) > 180;
      const box = wrap ? around(o.lat, o.lon, 25) : [Math.min(...lons) - 4, Math.min(...lats) - 3, Math.max(...lons) + 4, Math.max(...lats) + 3];
      localPlate(g, W, H, c, { box, line: gc, points: [{ lat: a[0], lon: a[1], colour: c.ink, r: 2.5, text: o.from[0] }, { lat: b[0], lon: b[1], colour: c.ink, r: 2.5, text: o.to[0] }, { lat: o.lat, lon: o.lon, colour: c.mark, arrow: o.track || 0 }] });
      return `The great-circle route ${o.from[0]} to ${o.to[0]} and the aircraft's position on it.`;
    }
    localPlate(g, W, H, c, { box: around(o.lat, o.lon, 6), points: [{ lat: o.lat, lon: o.lon, colour: c.mark, arrow: o.track || 0 }] });
    return 'The aircraft’s position and track.';
  }
  if (o.kind === 'ship') {
    localPlate(g, W, H, c, { box: around(o.lat, o.lon, 5), points: [{ lat: o.lat, lon: o.lon, colour: c.sea, arrow: o.cog || 0 }] });
    return 'The vessel’s position and course.';
  }
  if (o.kind === 'country' && o.mainBox) {
    const [a, b, cc, d] = o.mainBox, padLon = (cc - a) * 0.25 + 1, padLat = (d - b) * 0.25 + 1;
    localPlate(g, W, H, c, { box: [a - padLon, b - padLat, cc + padLon, d + padLat], highlight: o });
    return `${o.label || o.name} among its neighbours.`;
  }
  if (o.lat != null) {
    const r = o.kind === 'airport' ? 2.5 : o.kind === 'sea' || o.kind === 'region' ? 12 : 5;
    localPlate(g, W, H, c, { box: around(o.lat, o.lon, r), highlight: world.countryAt ? world.countryAt(o.lat, o.lon) : null, points: [{ lat: o.lat, lon: o.lon, colour: c.mark, text: o.kind === 'airport' && o.airport ? o.airport.iata : null }] });
    return `${o.kind === 'airport' ? 'The airport' : 'The place'} and its surroundings.`;
  }
  return null;
}
