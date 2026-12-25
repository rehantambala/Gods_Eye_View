import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { json2satrec, twoline2satrec, propagate, gstime, eciToGeodetic, eciToEcf } from 'satellite.js';
import { createGlobe } from './globe.js';
import { createLayer, COLORS, CSS_COLORS } from './layers.js';
import { createPost, MODES } from './post.js';
import { llaToXYZ, xyzToLL, subsolar, haversine, gcInterp, R_KM, R2D, PLACES } from './geo.js';
import { demoSatellites, demoAircraft, demoShips, routeAircraft } from './data/demo.js';
import { satellitePack, aviationPack, OWNER_NAME } from './data/catalog.js';
import { createGazetteer } from './gazetteer.js';
import { interpret, HELP_TEXT } from './intent.js';
import { startTour, tourSeen } from './tour.js';
import { openGlobe, createLimb } from './brand.js';
import { createMedia } from './media.js';
import { STRIDE, blend } from './sat-step.js';
import { drawPlate } from './plates.js';
import { hm, hms, hmz, ymd, dm, longDate, zoneName, toggleZone } from './time.js';
import countries50 from 'world-atlas/countries-50m.json';
import { liveSatellites, liveAircraft, liveShipsWithFill } from './data/live.js';
import { toolDefs, executeTool, SAT_CLASSES } from './commands.js';
import { predictPasses, groundTrack, footprintRadius, regime, fastEcf, visibleWindow, skyTrack, lookAngles } from './passes.js';
import { encodeView, decodeView, SHARED_LAYERS } from './share.js';
import { createSaved, loadObserver, saveObserver } from './saved.js';
import { createSky, drawMoonDisc } from './sky.js';
import { moonPhase, nextPhase, riseSet, altAz, moonAt, sunAt, nextSolarEclipse, MOON_R } from './astro.js';
import { skyAnswer, weatherPlace, weather, lookup, markdown, needsModel, prefersModel } from './answers.js';
import { readFile as readAttachment, ACCEPT } from './attach.js';

const CFG = Object.assign({ mode: 'auto', api: '/api', voice: true, llm: 'server', media: true, wiki: 'https://en.wikipedia.org', groups: ['stations', 'visual', 'gps-ops', 'galileo', 'geo', 'weather', 'starlink'] }, window.GEV_CONFIG || {});
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// =====================================================================
// Scene
// =====================================================================
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!CFG.testing });
const DPR = Math.min(3, window.devicePixelRatio || 1);
renderer.setPixelRatio(DPR);
renderer.setClearColor(0x0a0e13);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.003, 300);
camera.position.set(...llaToXYZ(16, 80, 26000));
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true; controls.dampingFactor = 0.06; controls.enablePan = false; controls.rotateSpeed = 0.55;
// when nobody has touched the globe for a while, it turns slowly on its own
controls.autoRotateSpeed = 0.18; let idleSince = performance.now();
['pointerdown', 'wheel', 'keydown'].forEach((ev) => addEventListener(ev, () => { idleSince = performance.now(); controls.autoRotate = false; }, { passive: true }));
controls.minDistance = 1.02; controls.maxDistance = 14; controls.zoomSpeed = 0.9;
const globe = createGlobe(scene, { renderer });
const sky = createSky(scene, globe);
const post = createPost(renderer, { bloom: CFG.bloom !== false, samples: CFG.samples ?? (window.devicePixelRatio >= 1.5 ? 0 : 4) });

const satLayer = createLayer(scene, 18000, 0, { k: 12, minPx: 3.4, maxPx: 9, order: 3, additive: true, sunDir: globe.uniforms.sunDir });
const hiLayer = createLayer(scene, 800, 0, { k: 40, minPx: 13, maxPx: 30, order: 6, additive: true });
const acLayer = createLayer(scene, 16000, 1, { k: 13, minPx: 4, maxPx: 15, order: 2 });
const shipLayer = createLayer(scene, 30000, 2, { k: 22, minPx: 6, maxPx: 14, order: 1 });
acLayer.kind = 'aircraft'; shipLayer.kind = 'ship';
const lightsDpr = { value: DPR };
/** Resolution of the 3D scene as a share of the screen's. Text and panels always stay sharp. */
function setQuality(q) {
  if (Math.abs(q - post.scale) > 0.001) post.scale = q;
  [satLayer, acLayer, shipLayer, hiLayer].forEach((l) => l.setDpr(DPR * q));
  lightsDpr.value = DPR * q; globe.stars.material.uniforms.dpr.value = DPR * q;
}
setQuality(1);

// Motion trails: a short fading streak behind every satellite, along the direction it has just travelled.
// Directions come from the two most recent propagation frames, so trails need the worker.
const TRAIL_S = 45;    // seconds of flight shown behind each satellite
const trailPos = new Float32Array(18000 * 6), trailCol = new Float32Array(18000 * 8), satVel = new Float32Array(18000 * 3);
const trailGeom = new THREE.BufferGeometry();
trailGeom.setAttribute('position', new THREE.BufferAttribute(trailPos, 3).setUsage(THREE.DynamicDrawUsage));
trailGeom.setAttribute('color', new THREE.BufferAttribute(trailCol, 4).setUsage(THREE.DynamicDrawUsage));
trailGeom.setDrawRange(0, 0);
const trails = new THREE.LineSegments(trailGeom, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
trails.frustumCulled = false; trails.renderOrder = 2; scene.add(trails);
function updateTrails(n, restyle) {
  const P = satLayer.positions, S = satLayer.sizes, C = satLayer.colors, ms = TRAIL_S * 1000;
  for (let k = 0, j = 0, q = 0; k < n; k++, j += 6, q += 3) {
    const x = P[q], y = P[q + 1], z = P[q + 2];
    trailPos[j] = x; trailPos[j + 1] = y; trailPos[j + 2] = z;
    trailPos[j + 3] = x - satVel[q] * ms; trailPos[j + 4] = y - satVel[q + 1] * ms; trailPos[j + 5] = z - satVel[q + 2] * ms;
  }
  if (restyle) {
    for (let k = 0, j = 0, q = 0; k < n; k++, j += 8, q += 3) {
      const a = S[k] > 0 ? 0.26 : 0;
      trailCol[j] = C[q]; trailCol[j + 1] = C[q + 1]; trailCol[j + 2] = C[q + 2]; trailCol[j + 3] = a;
      trailCol[j + 4] = C[q]; trailCol[j + 5] = C[q + 1]; trailCol[j + 6] = C[q + 2]; trailCol[j + 7] = 0;
    }
    trailGeom.attributes.color.needsUpdate = true;
  }
  trailGeom.attributes.position.needsUpdate = true;
  trailGeom.setDrawRange(0, n * 2);
}

// the accent as shown on screen; the scene is drawn without colour conversion, so the value is given as is
const ACCENT = new THREE.Color().setHex(0xff9a62, THREE.LinearSRGBColorSpace);
const lineMat = (color, opacity, dashed) => dashed
  ? new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 0.012, gapSize: 0.01, depthWrite: false })
  : new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
// orbit drawn as a comet trail: bright just behind the satellite, fading ahead along the orbit
const orbitLine = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
const trackLine = new THREE.Line(new THREE.BufferGeometry(), lineMat(ACCENT, 0.8, true));
const footLine = new THREE.LineLoop(new THREE.BufferGeometry(), lineMat(0xbfd6e6, 0.8));
const routeLine = new THREE.Line(new THREE.BufferGeometry(), lineMat(0xffd38a, 0.7, true));
// the route asked about ("flights from Delhi to London"): a great circle lifted into an arc, brightest at the ends
// drawn as a thin glowing tube (WebGL lines are one pixel wide), with a light travelling along it
const routeMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { time: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `uniform float time; varying vec2 vUv;
    void main() {
      float across = 1.0 - abs(vUv.y - 0.5) * 2.0;
      float pulse = exp(-pow((fract(vUv.x - time * 0.12) - 0.5) * 9.0, 2.0));
      float a = across * (0.55 + 0.9 * pulse);
      gl_FragColor = vec4(vec3(1.0, 0.72, 0.36) * a, a);
    }`,
});
const routeArc = new THREE.Mesh(new THREE.BufferGeometry(), routeMat);
routeArc.frustumCulled = false; routeArc.visible = false; routeArc.renderOrder = 7; scene.add(routeArc);
const routeEnds = new THREE.Group(); routeEnds.visible = false; scene.add(routeEnds);
function showRouteArc(a, b) {
  const n = 160, pts = [];
  const d = haversine(a.lat, a.lon, b.lat, b.lon), lift = Math.min(1100, d * 0.08);
  for (let i = 0; i <= n; i++) {
    const f = i / n, p = gcInterp(a.lat, a.lon, b.lat, b.lon, f);
    pts.push(new THREE.Vector3(...llaToXYZ(p.lat, p.lon, 14 + Math.sin(Math.PI * f) * lift)));
  }
  routeArc.geometry.dispose();
  routeArc.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 256, 0.0028, 6, false);
  routeArc.visible = true;
  routeEnds.clear();
  for (const p of [a, b]) {
    const m = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.0095, 40), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
    const at = new THREE.Vector3(...llaToXYZ(p.lat, p.lon, 6)); m.position.copy(at); m.lookAt(at.clone().multiplyScalar(2)); routeEnds.add(m);
  }
  routeEnds.visible = true;
}
const observerMark = new THREE.Mesh(new THREE.RingGeometry(0.6, 1, 32), new THREE.MeshBasicMaterial({ color: 0xe6ebea, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
for (const o of [orbitLine, trackLine, footLine, routeLine, observerMark]) { o.frustumCulled = false; o.visible = false; scene.add(o); }
const ring = new THREE.Mesh(new THREE.RingGeometry(0.88, 1, 48), new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.95, depthTest: false, side: THREE.DoubleSide }));
ring.renderOrder = 10; ring.visible = false; scene.add(ring);

// =====================================================================
// State
// =====================================================================
const store = (() => { try { return window.localStorage; } catch { return null; } })();
const saved = createSaved(store);
const state = {
  simTime: Date.now(), offset: 0, timeScale: 1, optics: 0, dataMode: 'demo',
  sats: [], aircraft: null, ships: null,
  satFilter: new Set(SAT_CLASSES), selected: null, follow: false, flight: null,
  observer: loadObserver(store) || { name: 'Hyderabad', lat: 17.39, lon: 78.49 },
  focus: 'earth',
  feeds: { satellites: 'loading', aircraft: 'loading', ships: 'loading' },
  panel: null, spoke: false, hover: null, frames: 0, fps: 0,
  ownerFilter: null, highlight: { list: [], title: '' }, snapshot: null, assistant: 'checking',
};
let gaz = createGazetteer({ countries: countries50 }), airlines = [];

function loadSatsTLE(rows) {
  const out = [];
  for (const r of rows) {
    try {
      const satrec = twoline2satrec(r.line1, r.line2);
      if (satrec.error) continue;
      out.push({ kind: 'satellite', id: String(satrec.satnum).trim(), satrec, src: { l1: r.line1, l2: r.line2 }, label: r.name, cls: r.cls || 'other', owner: r.owner, launch: r.launch, site: r.site, simulated: false, xyz: [0, 0, 0], lat: 0, lon: 0, alt: 0, vel: 0, ok: false });
    } catch { /* malformed element set */ }
  }
  state.sats = out;
}
function loadSats(omms) {
  const out = [];
  for (const o of omms) {
    try {
      const satrec = json2satrec(o);
      out.push({ kind: 'satellite', id: String(o.NORAD_CAT_ID), satrec, src: { omm: o }, label: o.OBJECT_NAME, cls: o.cls || 'other', simulated: !!o.simulated, xyz: [0, 0, 0], lat: 0, lon: 0, alt: 0, vel: 0, ok: false });
    } catch { /* malformed element set */ }
  }
  state.sats = out;
}

/** Owners and launch dates come from the embedded catalogue: the live elements do not carry them. */
function addOwners(sp) {
  if (!sp) return;
  const meta = new Map(sp.sats.map((r) => [String(+r.line1.slice(2, 7)), r]));
  for (const s of state.sats) { const m = meta.get(s.id); if (m) { s.owner = m.owner; s.launch = m.launch; if (s.cls === 'other') s.cls = m.cls; } }
}
/** The live catalogue arrived after the page opened: change over to it in place. */
function adoptLive(omm, sp) {
  const id = state.selected && state.selected.kind === 'satellite' ? state.selected.id : null, follow = state.follow;
  loadSats(omm); addOwners(sp); state.snapshot = null; state.hover = null; if (state.highlight.list.length) app.highlight([], '');
  const d = new Date(state.simTime), g = gstime(d); for (const s of state.sats) propagateSat(s, d, g);
  state.satStyleKey = ''; state.trailStyled = false; satCursor = 0; engineJump(); startEngine();
  if (id) { const s = state.sats.find((x) => x.id === id); if (s) select(s, follow); else clearSelection(); }
  state.feeds.satellites = `CelesTrak, ${omm.length} objects`; $('tagline').textContent = 'Satellites, aircraft and vessels, live';
  refreshPanel(); log('sys', `Live orbits connected: ${omm.length.toLocaleString('en-GB')} satellites.`);
}

async function boot() {
  const step = (t) => { const b = document.querySelector('#boot p'); if (b) b.textContent = t; };
  let live = false, liveSats = false, late = null;
  const packs = Promise.all([satellitePack().catch(() => null), aviationPack().catch(() => null)]);
  if (CFG.mode !== 'demo' && CFG.mode !== 'snapshot') {
    step('Contacting live feeds');
    // each feed stands alone: when the satellite catalogue is refused, live aircraft are still used
    const air = fetch(`${CFG.api}/aircraft`, { signal: AbortSignal.timeout(6000) }).then((r) => (r.ok ? r.json() : [])).then((a) => a.length > 0, () => false);
    const asked = liveSatellites(CFG.api, CFG.groups).then((omm) => { if (!omm.length) throw new Error('empty catalogue'); return omm; });
    try {
      // the first download can take a minute: open on the embedded catalogue and change over when it arrives
      const omm = await Promise.race([asked, new Promise((_, no) => setTimeout(() => { late = asked; no(new Error('still downloading')); }, 2500))]);
      late = null; loadSats(omm); live = liveSats = true;
      state.feeds.satellites = `CelesTrak, ${omm.length} objects`;
    } catch (e) { console.warn('Live satellites unavailable, using the embedded catalogue:', e.message); live = await air; }
  }
  step('Loading the catalogue');
  const [sp, av] = await packs;
  const breathe = () => new Promise((r) => setTimeout(r));   // lets the loading screen move between heavy steps
  await breathe();
  if (live && !liveSats && !sp) live = false;
  if (av) {
    gaz = createGazetteer({ countries: countries50, airports: av.airports });
    airlines = av.airlines.map((a) => ({ ...a, lname: a.name.toLowerCase() }));
  }
  await breathe(); globe.setCountries(gaz.countries); await breathe();   // drawn once, from the final list
  if (live) {
    state.dataMode = 'live';
    if (!liveSats) { loadSatsTLE(sp.sats); state.snapshot = sp.snapshot; state.feeds.satellites = `Catalogue snapshot of ${fmtDay(sp.snapshot)}: ${state.sats.length.toLocaleString('en-GB')} satellites (${late ? 'live orbits are downloading' : 'CelesTrak did not answer'})`; }
    else addOwners(sp);
    state.aircraft = liveAircraft(CFG.api); state.aircraft.start();
    state.ships = liveShipsWithFill(CFG.api, demoShips()); state.ships.start();
    const sh = state.ships;
    Object.defineProperty(state.feeds, 'ships', { enumerable: true, configurable: true, get: () => (sh.worldwide ? `Live AIS: ${sh.liveCount.toLocaleString('en-GB')} vessels` : sh.liveCount ? `Live AIS in the Baltic (Fintraffic Digitraffic, CC BY 4.0): ${sh.liveCount.toLocaleString('en-GB')} vessels. Elsewhere generated along real lanes${state.aisProblem ? `: ${state.aisProblem}` : ''}.` : 'Generated along real lanes until a live AIS feed answers') });
    // say once what the vessel layer shows, as soon as the first report arrives
    const once = setInterval(() => { if (!sh.state.updated && sh.state.status !== 'error') return; clearInterval(once); log('sys', sh.worldwide ? `Live vessels: ${sh.liveCount.toLocaleString('en-GB')}.` : sh.liveCount ? `Live vessels in the Baltic: ${sh.liveCount.toLocaleString('en-GB')}. Vessels elsewhere are generated${state.aisProblem ? `: ${state.aisProblem}` : ''}.` : 'No live vessel feed answered, so vessels are generated.'); }, 1000);
  } else if (sp && CFG.mode !== 'demo') {
    state.dataMode = 'snapshot'; state.av = av;
    loadSatsTLE(sp.sats);
    state.snapshot = sp.snapshot;
    state.aircraft = av ? routeAircraft(av, CFG.flights || 2400) : demoAircraft(); state.ships = demoShips();
    const age = (Date.now() - Date.parse(sp.snapshot)) / 86400000;
    state.feeds = { satellites: `Catalogue snapshot of ${fmtDay(sp.snapshot)}: ${state.sats.length.toLocaleString('en-GB')} active satellites, propagated with SGP4${age > 14 ? `; ${Math.round(age)} days old, so positions drift` : ''}`, aircraft: av ? `Generated on ${av.routes.length.toLocaleString('en-GB')} real routes (OpenFlights)` : 'Generated great-circle traffic', ships: 'Generated along real shipping lanes' };
  } else {
    state.dataMode = 'demo';
    loadSats(demoSatellites(new Date(state.simTime)));
    state.aircraft = demoAircraft(); state.ships = demoShips();
    state.feeds = { satellites: 'Generated orbits', aircraft: 'Generated great-circle traffic', ships: 'Generated lane traffic' };
  }
  const MODE_TEXT = { live: ['LIVE', 'Live public feeds'], snapshot: ['SNAPSHOT', 'Real satellite catalogue from the embedded snapshot; aircraft and vessels are generated on real routes and lanes'], demo: ['DEMO', 'Positions are generated'] };
  $('mode').innerHTML = `<i></i>${MODE_TEXT[state.dataMode][0]}`;
  $('mode').className = 'chip ' + (state.dataMode === 'live' ? 'live' : 'demo');
  $('mode').title = MODE_TEXT[state.dataMode][1];
  $('tagline').textContent = { live: liveSats ? 'Satellites, aircraft and vessels, live' : 'Live aircraft and vessels', snapshot: 'Real satellites, simulated traffic', demo: 'Simulated satellites and traffic' }[state.dataMode];
  const d = new Date(state.simTime);
  const g0 = gstime(d);
  for (const s of state.sats) propagateSat(s, d, g0);
  startEngine();
  state.aircraft.tick(0); state.ships.tick(0);
  log('sys', state.dataMode === 'live' ? (liveSats ? 'Live feeds connected.' : `Live aircraft and vessels connected. Satellites use the ${fmtDay(state.snapshot)} catalogue.`) : state.dataMode === 'snapshot' ? `Real orbits from the ${fmtDay(state.snapshot)} catalogue. Aircraft and vessels are generated, so their positions are not live.` : 'Live feeds are not reachable here, so positions are generated.');
  checkAssistant();
  if (late && state.dataMode === 'live') late.then((omm) => adoptLive(omm, sp), (e) => console.warn('Live satellites unavailable:', e.message));
  setTimeout(() => { openGlobe($('boot')); if (CFG.mode !== 'snapshot' && !CFG.testing && Math.min(innerWidth, innerHeight) > 600 && !navigator.connection?.saveData) setTimeout(() => globe.sharpen().then((ok) => { state.sharp = ok; pace.sum = pace.n = 0; pace.at = performance.now() + 1500; setQuality(pace.max); }, (e) => console.warn('8K imagery unavailable:', e.message)), 4500); if (!openSharedView()) intro(); if (!tourSeen() && !CFG.testing && !navigator.webdriver) setTimeout(() => startTour(), 3600); }, 150);
}
const fmtDay = (iso) => { const d = new Date(iso); return isNaN(d) ? 'an earlier date' : longDate(d); };

/** Restore the view described by the page address, if it holds one. */
function openSharedView() {
  const v = decodeView(location.hash);
  if (!v) return false;
  if (v.layers) for (const l of SHARED_LAYERS) if (app.layerVisible(l) !== v.layers[l]) app.setLayer(l, v.layers[l]);
  if (v.optics != null) app.setOptics(MODES[v.optics]);
  if (v.time) app.shiftTime(v.time - state.simTime);
  camera.position.set(...llaToXYZ(v.lat, v.lon, v.altKm));
  if (v.selected) {
    const o = allObjects(v.selected.kind).find((x) => String(x.id) === v.selected.id);
    if (o) select(o, false); else log('sys', 'The object in this link is not in the current data.');
  }
  return true;
}
async function shareView() {
  const ll = xyzToLL(camera.position.x, camera.position.y, camera.position.z);
  const hash = encodeView({ lat: ll.lat, lon: ll.lon, altKm: camAltKm(), selected: state.selected, time: Math.abs(state.offset) > 2000 ? state.simTime : null, optics: state.optics, layers: Object.fromEntries(SHARED_LAYERS.map((l) => [l, app.layerVisible(l)])) });
  try { history.replaceState(null, '', hash); } catch { /* embedded pages may refuse */ }
  try { await navigator.clipboard.writeText(location.href.split('#')[0] + hash); toast('Link to this view copied'); }
  catch { toast(location.hash === hash ? 'Copy the link from the address bar' : 'This page cannot make a link here'); }
}
let toastT = 0;
function toast(text) { const t = $('toast'); t.textContent = text; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }

/** Opening move: the camera drifts in from deep space to the default view. */
function intro() {
  if (CFG.testing || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const to = camera.position.clone();
  camera.position.copy(to.clone().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.9).multiplyScalar(11));
  state.flight = { from: camera.position.clone(), to, t0: performance.now(), dur: 3200 };
}

/** Airports as faint city lights on the night side. */
function addNightLights(airports) {
  const pos = new Float32Array(airports.length * 3);
  airports.forEach((a, i) => llaToXYZ(a.lat, a.lon, 1.5, pos, i * 3));
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { sunDir: globe.uniforms.sunDir, dpr: lightsDpr },
    vertexShader: `uniform vec3 sunDir; uniform float dpr; varying float vNight;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        vNight = smoothstep(0.05, -0.25, dot(normalize(position), normalize(sunDir)));
        gl_PointSize = clamp(9.0 / -mv.z, 1.5, 5.0) * dpr; }`,
    fragmentShader: `varying float vNight; void main() { float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vNight * 0.85; if (a < 0.01) discard; gl_FragColor = vec4(1.0, 0.72, 0.38, a); }`,
  });
  const pts = new THREE.Points(geo, mat); pts.renderOrder = 1; pts.frustumCulled = false; scene.add(pts);
}

// Fast path: rotate the TEME position into Earth-fixed axes with one sidereal angle per frame and
// derive spherical latitude and longitude, matching the spherical globe. Exact geodetic values are
// computed only for the selected satellite.
function propagateSat(s, date, gmst = gstime(date), exact = false) {
  const pv = propagate(s.satrec, date);
  if (!pv || !pv.position || isNaN(pv.position.x)) { s.ok = false; return; }
  fastEcf(pv.position, gmst, s);
  if (exact) { const g = eciToGeodetic(pv.position, gmst); s.lat = g.latitude * R2D; s.lon = g.longitude * R2D; s.alt = g.height; }
  s.vel = Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z);
  s.ok = s.alt > 80 && s.alt < 60000;
}

// ---------- propagation engine ----------
// The catalogue is propagated in a Web Worker. The main thread blends the two most recent frames for each
// display time, so motion stays smooth at any speed while the main thread only interpolates.
// Without workers the per-frame budget below is used instead.
const eng = { worker: null, ready: false, busy: false, epoch: 0, A: null, tA: 0, B: null, tB: 0, sentAt: 0, latency: 120, workMs: 0, spare: null };
function makeWorker() {
  try {
    if (window.GEV_WORKER_SRC) return new Worker(URL.createObjectURL(new Blob([window.GEV_WORKER_SRC], { type: 'text/javascript' })));
    return new Worker(new URL('./sat-worker.js', import.meta.url), { type: 'module' });
  } catch { return null; }
}
function startEngine() {
  if (CFG.worker === false || typeof Worker === 'undefined') return;
  if (eng.worker) eng.worker.terminate();
  const w = makeWorker(); if (!w) return;
  Object.assign(eng, { worker: w, ready: false, busy: false, A: null, B: null, epoch: eng.epoch + 1 });
  const epoch = eng.epoch;
  w.onerror = (e) => { console.warn('Propagation worker failed; using the main thread:', e.message || e); w.terminate(); if (eng.worker === w) Object.assign(eng, { worker: null, ready: false, A: null, B: null }); };
  w.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'ready') { if (m.n === state.sats.length) eng.ready = true; return; }
    if (m.type !== 'frame') return;
    eng.busy = false;
    if (m.id !== eng.epoch || epoch !== eng.epoch) return;   // a jump in time made this frame stale
    eng.latency = eng.latency * 0.8 + (performance.now() - eng.sentAt) * 0.2; eng.workMs = m.ms;
    const B = m.buf;
    if (eng.A && eng.A.length === B.length) eng.spare = eng.A;
    eng.A = eng.B; eng.tA = eng.tB; eng.B = B; eng.tB = m.t; eng.fresh = true;
    if (!eng.A) { eng.A = B; eng.tA = m.t; }
    if (eng.tB > eng.tA && eng.A !== B) {
      const A = eng.A, dt = eng.tB - eng.tA;
      for (let i = 0, j = 0, q = 0; i < state.sats.length; i++, j += STRIDE, q += 3) {
        if (!A[j + 7] || !B[j + 7]) { satVel[q] = satVel[q + 1] = satVel[q + 2] = 0; continue; }
        satVel[q] = (B[j] - A[j]) / dt; satVel[q + 1] = (B[j + 1] - A[j + 1]) / dt; satVel[q + 2] = (B[j + 2] - A[j + 2]) / dt;
      }
    }
    // the newest frame also updates what queries see
    let changed = false;
    for (let i = 0, j = 0; i < state.sats.length; i++, j += STRIDE) {
      const s = state.sats[i], ok = B[j + 7] === 1;
      if (s === state.selected) continue;   // kept exact on the main thread
      if (ok !== s.ok) { s.ok = ok; satLayer.setStyle(i, COLORS[s.cls] || COLORS.other, ok && satShown(s) ? SAT_SIZE[s.cls] || 1 : 0); changed = true; }
      if (!ok) continue;
      s.lat = B[j + 3]; s.lon = B[j + 4]; s.alt = B[j + 5]; s.vel = B[j + 6];
      s.xyz[0] = B[j]; s.xyz[1] = B[j + 1]; s.xyz[2] = B[j + 2];
    }
    if (changed) state.satStyleDirty = true;
  };
  w.postMessage({ type: 'init', sats: state.sats.map((s) => s.src || null) });
}
/** Forget frames after a jump in time; the next frame is requested for the new time. */
function engineJump() { eng.epoch++; eng.A = eng.B = null; eng.busy = false; eng.fresh = true; }
function engineRequest() {
  if (!eng.ready || eng.busy) return;
  if (state.timeScale === 0 && eng.B && eng.tB === state.simTime) return;   // paused and current
  // at real time a satellite moves under a pixel in a quarter second, so frames can be spaced out
  const gap = state.timeScale <= 1 ? 250 : state.timeScale <= 60 ? 100 : 0;
  if (performance.now() - eng.sentAt < gap) return;
  // ask for a time a little ahead, so the frame is current when it arrives
  const lead = state.timeScale * (Math.max(40, Math.min(400, eng.latency)) + gap);
  eng.busy = true; eng.sentAt = performance.now();
  const buf = eng.spare; eng.spare = null;
  eng.worker.postMessage({ type: 'step', id: eng.epoch, t: state.simTime + lead, buf }, buf ? [buf.buffer] : []);
}

// =====================================================================
// Camera
// =====================================================================
function flyTo(lat, lon, altKm = 4000) {
  state.follow = false;
  const to = new THREE.Vector3(...llaToXYZ(lat, lon, altKm));
  state.flight = { from: camera.position.clone(), to, t0: performance.now(), dur: Math.min(3000, 1300 + camera.position.angleTo(to) * 700) + (state.focus === 'moon' ? 1200 : 0), aim: controls.target.clone() };
  setFocus('earth');
  syncDossierButtons();
}
/** What the camera turns around. The Moon is really 60 Earth radii away, so it needs its own limits. */
function setFocus(name) {
  state.focus = name;
  const far = name === 'moon'; controls.minDistance = far ? MOON_R * 1.15 : 1.02; controls.maxDistance = far ? 8 : 14;
  document.body.classList.toggle('far', far);
}
function viewMoon() {
  if (state.selected) clearSelection(); hidePlace();
  if (state.timeScale > 60) app.setTimeScale(1);
  // arrive on the side that faces the Earth, a little off the line so the ground has some shape
  const near = sky.position.clone().normalize(), off = new THREE.Vector3(0, 1, 0).cross(near).normalize().multiplyScalar(narrow.matches ? 0 : 0.12);
  const back = narrow.matches ? 2.6 : 1.45;
  state.flight = { from: camera.position.clone(), to: sky.position.clone().addScaledVector(near.add(off).normalize(), -back), aim: controls.target.clone(), aimTo: sky.position.clone(), t0: performance.now(), dur: 4200 };
  setFocus('moon');
}
/** Sunrise from orbit: behind the Earth, with the Sun just clear of its edge. */
function viewSun() {
  if (state.selected) clearSelection(); hidePlace();
  const tall = narrow.matches, dist = tall ? 9 : 5, off = Math.asin(1 / dist) + (tall ? 0.035 : 0.016);
  const back = sky.sun.clone().negate(), side = new THREE.Vector3(0, 1, 0).cross(back).normalize(), axis = tall ? side : back.clone().cross(side);
  state.flight = { from: camera.position.clone(), to: back.applyAxisAngle(axis, tall ? -off : off).multiplyScalar(dist), aim: controls.target.clone(), t0: performance.now(), dur: 3600 };
  setFocus('earth');
}
const VIEWS = { moon: viewMoon, sun: viewSun, earth: () => flyTo(18, 78, 26000) };
function showEclipse(e) { app.setTimeScale(0); app.shiftTime(e.time.getTime() - state.simTime); sky.place(e.time); if (state.panel === 'sky') refreshPanel(true); flyTo(e.lat, e.lon, 13000); }
const narrow = matchMedia('(max-width: 860px)');
const camAltKm = () => (camera.position.length() - 1) * R_KM;

// =====================================================================
// Queries
// =====================================================================
function allObjects(kind) {
  const out = [];
  if (!kind || kind === 'satellite') for (const s of state.sats) if (s.ok) out.push(s);
  if ((!kind || kind === 'aircraft') && state.aircraft) for (const a of state.aircraft.list) if (a.lat != null) out.push(a);
  if ((!kind || kind === 'ship') && state.ships) for (const v of state.ships.list) if (v.lat != null) out.push(v);
  return out;
}
const ALIASES = { iss: 'iss (zarya)', 'international space station': 'iss (zarya)', 'space station': 'iss (zarya)', 'the space station': 'iss (zarya)', hubble: 'hst', 'hubble telescope': 'hst', 'hubble space telescope': 'hst', tiangong: 'css (tianhe)', 'chinese space station': 'css (tianhe)', css: 'css (tianhe)' };
const DEMO_ALIASES = { 'iss (zarya)': 'iss', hst: 'hubble', 'css (tianhe)': 'tiangong' };
function normQuery(q) { q = String(q).toLowerCase().trim().replace(/^the\s+/, ''); q = ALIASES[q] || q; return state.dataMode === 'demo' ? DEMO_ALIASES[q] || q : q; }
/** Ranked fuzzy match: exact id, prefix, word prefix, substring, then subsequence. */
function score(label, id, q) {
  const l = (label || '').toLowerCase();
  if (String(id).toLowerCase() === q) return 100;
  if (l === q) return 95;
  if (l.startsWith(q)) return 80 - l.length / 100;
  if (l.split(/[\s\-·()/]+/).some((w) => w.startsWith(q))) return 70 - l.length / 100;
  if (l.includes(q)) return 60 - l.length / 100;
  let i = 0; for (const ch of l) if (ch === q[i]) i++;
  return i === q.length && q.length > 2 ? 30 - l.length / 100 : 0;
}
function find(q, kind, limit = 8) {
  q = normQuery(q);
  if (!q) return [];
  return allObjects(kind).map((o) => [score(o.label, o.id, q), o]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, limit).map((x) => x[1]);
}
function describe(o) {
  return {
    id: o.id, kind: o.kind, label: o.label, lat: +o.lat.toFixed(3), lon: +o.lon.toFixed(3),
    altitude_km: o.kind === 'satellite' ? +o.alt.toFixed(0) : o.kind === 'aircraft' && o.altFt != null ? +(o.altFt * 0.0003048).toFixed(1) : 0,
    simulated: !!o.simulated,
  };
}
function select(o, follow = true) {
  const changed = state.selected !== o;
  state.selected = o; state.flight = null; state.overlayAt = 0;
  if (state.focus === 'moon') flyTo(o.lat, o.lon, 16000);
  state.follow = follow;
  renderDossier(true);
  if (changed) { showMedia('d', o); hidePlace(); if (state.panel === 'passes') refreshPanel(true); }
  // on a phone the panel and the card share the same space, so choosing from a list shows the card
  if (narrow.matches && (state.panel === 'search' || state.panel === 'saved')) openPanel(state.panel);
  return o;
}
function clearSelection() { state.selected = null; state.follow = false; mediaToken.d++; renderDossier(true); if (state.panel === 'passes') refreshPanel(true); }

// ---------- photographs and summaries ----------
const media = createMedia({ base: CFG.wiki, enabled: CFG.media !== false });
const mediaToken = { d: 0, p: 0 };
/** Fill the figure in the dossier ('d') or the place card ('p'). Hidden entirely when nothing is found. */
async function showMedia(pre, subject) {
  const fig = $(pre + 'Media'), img = $(pre + 'Img'), tok = ++mediaToken[pre];
  if (!fig) return null;
  fig.hidden = !subject; fig.className = 'media'; img.classList.remove('on'); img.removeAttribute('src');
  $(pre + 'Extract').textContent = ''; $(pre + 'Note').textContent = ''; $(pre + 'Wiki').hidden = true;
  if (!subject) return null;
  // the plate is drawn at once from local data; a photograph, when one loads, is laid over it
  const caption = drawPlate($(pre + 'Plate'), plateSubject(subject), plateWorld);
  fig.classList.toggle('noplate', !caption);
  $(pre + 'Note').textContent = caption || '';
  const r = await media.lookup(subject);
  if (tok !== mediaToken[pre]) return null;   // a newer selection has replaced this one
  if (!r) { if (!caption) fig.hidden = true; return null; }
  $(pre + 'Extract').textContent = r.extract;
  const a = $(pre + 'Wiki'); a.hidden = !r.page; if (r.page) { a.href = r.page; a.title = r.title + ' on Wikipedia'; }
  if (r.image) {
    img.alt = r.note ? `${r.title}. ${r.note}` : r.title;
    img.onload = () => { if (tok === mediaToken[pre]) { img.classList.add('on'); fig.classList.add('ready'); $(pre + 'Note').textContent = r.note || 'Photograph from Wikipedia.'; } };
    img.onerror = () => { if (tok === mediaToken[pre]) fig.classList.add('noimg'); };
    img.src = r.image;
  }
  return r;
}
/** The values a plate needs, taken from a live object or a gazetteer place. */
function plateSubject(o) {
  if (o.kind !== 'satellite') return o;
  const ER = 6378.135, sr = o.satrec;
  return { ...o, inclination: sr.inclo * R2D, perigee: sr.altp != null ? sr.altp * ER : o.alt, apogee: sr.alta != null ? sr.alta * ER : o.alt };
}
const plateWorld = {
  get countries() { return gaz.countries || []; },
  countryAt: (lat, lon) => gaz.countryAt(lat, lon),
  groundTrack: (o) => groundTrack(o.satrec, new Date(state.simTime), { back: 0, ahead: Math.min(1440, (2 * Math.PI / o.satrec.no) * 1.5), step: 1 }),
};
const PLACE_KIND = { country: 'Country', city: 'City', airport: 'Airport', sea: 'Sea', region: 'Region' };
/** Show the place card for a country, city or airport the operator has gone to. */
function showPlace(p) {
  if (!p || !PLACE_KIND[p.kind] || state.selected) return;
  state.place = p;
  if (p.kind === 'country') { state.pinnedCountry = p; globe.highlight(p); }
  $('pKind').textContent = PLACE_KIND[p.kind];
  $('pName').textContent = p.kind === 'airport' ? `${p.airport.name} (${p.airport.iata})` : p.name;
  $('pCoord').textContent = `${latS(p.lat)} ${lonS(p.lon)}`;
  const rows = [];
  if (p.kind === 'airport') rows.push(['City', p.airport.city], ['Country', p.airport.country]);
  if (p.kind === 'city' && p.country) rows.push(['Country', p.country]);
  const r = p.kind === 'country' ? null : 300;
  const inside = (o) => (p.kind === 'country' && p.polys ? gaz.contains(p, o.lat, o.lon) : haversine(p.lat, p.lon, o.lat, o.lon) <= r);
  const ac = allObjects('aircraft').filter(inside).length;
  const sats = allObjects('satellite').filter((o) => haversine(p.lat, p.lon, o.lat, o.lon) <= footprintRadius(o.alt) * 111.2).length;
  rows.push([p.kind === 'country' ? 'Aircraft over it' : 'Aircraft within 300 km', ac.toLocaleString('en-GB')], ['Satellites above the horizon', sats.toLocaleString('en-GB')]);
  $('pRows').innerHTML = fieldBoxes(rows);
  $('placeCard').hidden = false;
  showMedia('p', p);
}
function hidePlace() { $('placeCard').hidden = true; state.place = null; mediaToken.p++; if (state.pinnedCountry) { state.pinnedCountry = null; globe.highlight(state.hoverCountry || null); } }
$('pClose').addEventListener('click', hidePlace);
function track(q) { const o = find(q)[0]; if (!o) return null; select(o, true); return describe(o); }
function placeFor(name) { const p = gaz.resolve(name); return p ? { name: p.kind === 'airport' ? p.airport.iata + ' ' + p.airport.city : p.name, lat: p.lat, lon: p.lon } : null; }
const titleCase = (s) => String(s).replace(/\b\w/g, (c) => c.toUpperCase());

const app = {
  flyTo, track, search: (q, kind) => find(q, kind).map(describe),
  countIn(lat, lon, radius, kind) {
    const list = allObjects(kind === 'satellite' ? 'satellite' : kind === 'ship' ? 'ship' : 'aircraft').filter((o) => haversine(lat, lon, o.lat, o.lon) <= radius);
    return { count: list.length, examples: list.slice(0, 5).map(describe), simulated: state.dataMode === 'demo' };
  },
  setLayer(layer, on) {
    const map = { satellites: satLayer, aircraft: acLayer, ships: shipLayer };
    if (map[layer]) map[layer].visible = on;
    if (layer === 'borders') globe.borders.visible = on;
    if (layer === 'graticule') globe.graticule.visible = on;
    if (layer === 'clouds') globe.clouds = on;
    if (layer === 'lights') { globe.setLights(null, on); state.allLightsOff = !on; }
    if (layer === 'labels') $('labels').hidden = !on;
    refreshPanel();
  },
  layerVisible: (layer) => ({ satellites: satLayer.visible, aircraft: acLayer.visible, ships: shipLayer.visible, borders: globe.borders.visible, graticule: globe.graticule.visible, labels: !$('labels').hidden, clouds: globe.clouds, lights: !state.allLightsOff }[layer]),
  setSatFilter(list) { state.satFilter = new Set(list.includes('all') ? SAT_CLASSES : list.filter((c) => SAT_CLASSES.includes(c))); refreshPanel(); },
  setOwnerFilter(codes) { state.ownerFilter = codes && codes.length ? new Set(codes) : null; refreshPanel(); },
  highlight(list, title) { state.highlight = { list: list.slice(0, hiLayer.capacity), title, n: list.length }; renderResults(); },
  shiftTime(ms) { state.simTime += ms; state.offset = state.simTime - Date.now(); state.overlayAt = 0; if (ms > 0 && state.dataMode !== 'live') { const s = Math.min(ms / 1000, 10800); state.aircraft.tick(s); state.ships.tick(s); } fullPropagate(); },
  resetTime() { state.offset = 0; state.simTime = Date.now(); app.setTimeScale(1); state.overlayAt = 0; fullPropagate(); },
  resolvePlace: (q) => gaz.resolve(q),
  setOptics(mode) { const i = MODES.indexOf(mode); if (i >= 0) { state.optics = i; post.uniforms.mode.value = i; refreshPanel(); } },
  setTimeScale(k) { state.timeScale = Math.max(0, Math.min(3600, isFinite(k) ? k : 1)); syncRate(); },
  setObserver(name, lat, lon) { state.observer = { name, lat, lon }; state.overlayAt = 0; refreshPanel(); },
  passes(query, place) {
    const s = query ? find(query, 'satellite')[0] : state.selected && state.selected.kind === 'satellite' ? state.selected : null;
    if (!s) throw new Error('No satellite matches ' + (query || 'the selection'));
    const obs = place ? placeFor(place) : state.observer;
    if (!obs) throw new Error('Unknown place ' + place);
    return { satellite: s.label, observer: obs.name, passes: predictPasses(s.satrec, obs, new Date(state.simTime), { hours: 24, limit: 4 }).map((p) => ({ rise: hm(p.rise), zone: zoneName(), max_elevation: +p.maxEl.toFixed(0), duration_min: +((p.set - p.rise) / 60000).toFixed(1) })), simulated: s.simulated };
  },
  openPanel: (name) => openPanel(name),
  status() {
    return {
      utc: new Date(state.simTime).toISOString(), local_time: `${hmz(state.simTime)} on ${longDate(state.simTime)}`, data_mode: state.dataMode, time_scale: state.timeScale, optics: MODES[state.optics],
      counts: { satellites: state.sats.filter((s) => s.ok).length, aircraft: state.aircraft?.list.length || 0, ships: state.ships?.list.length || 0 },
      layers: { satellites: satLayer.visible, aircraft: acLayer.visible, ships: shipLayer.visible },
      satellite_classes: [...state.satFilter], selected: state.selected ? describe(state.selected) : null,
      observer: state.observer, camera: xyzToLL(camera.position.x, camera.position.y, camera.position.z),
    };
  },
  _sky: sky, _controls: controls, view: (v) => VIEWS[v](),
  _state: state, _quality: () => post.scale, _camera: camera, _gaz: () => gaz, _media: media, _engine: eng, _globe: globe, _sat_drawn: (i) => [...satLayer.positions.slice(i * 3, i * 3 + 3)],
  _sat_exact: (i) => { const c = { satrec: state.sats[i].satrec, xyz: [0, 0, 0] }; propagateSat(c, new Date(state.simTime)); return c.xyz; },
  /** Screen position of an object in CSS pixels (used by the end-to-end tests). */
  _screen(o) {
    const p = o.kind === 'satellite' ? o.xyz : llaToXYZ(o.lat, o.lon, 5);
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(camera), r = canvas.getBoundingClientRect();
    return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height, visible: v.z < 1 && Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && !occluded(camera.position, p) };
  },
  _objects: (kind) => allObjects(kind),
};
window.GEV = app;

/** Propagate the whole catalogue at once (after a jump in time). */
function fullPropagate() {
  engineJump();
  const d = new Date(state.simTime), g = gstime(d);
  for (const s of state.sats) propagateSat(s, d, g);
  if (state.aircraft && state.dataMode !== 'live') { /* generated traffic continues from where it is */ }
}
const live = (o) => o.ok !== false && o.lat != null;
const ctx = {
  get gaz() { return gaz; }, get airlines() { return airlines; },
  objects: (kind) => allObjects(kind).filter(live),
  find: (q, kind) => find(q, kind),
  select: (o, follow) => select(o, follow), selected: () => state.selected,
  flyTo, zoomBy: (f) => { const ll = xyzToLL(camera.position.x, camera.position.y, camera.position.z); flyTo(ll.lat, ll.lon, Math.max(60, Math.min(60000, camAltKm() * f))); },
  observer: () => state.observer, setObserver: (n, la, lo) => { app.setObserver(n, la, lo); showObserver(); },
  setLayer: app.setLayer, layerVisible: app.layerVisible, setSatFilter: app.setSatFilter, satClasses: () => [...state.satFilter], setOwnerFilter: app.setOwnerFilter,
  setOptics: app.setOptics, setTimeScale: app.setTimeScale, timeScale: () => state.timeScale, shiftTime: app.shiftTime, resetTime: app.resetTime, simTime: () => state.simTime,
  passes: (sat, place) => predictPasses(sat.satrec, place, new Date(state.simTime), { hours: 24, limit: 4 }),
  openPanel: (p) => { if (state.panel !== p) openPanel(p); else refreshPanel(true); }, highlight: app.highlight,
  status: () => ({ ...app.status(), snapshot: state.snapshot ? fmtDay(state.snapshot) : null }),
  generated: (kind) => (kind === 'satellite' ? state.dataMode === 'demo' : state.dataMode !== 'live'),
  ensureRouteFlights: (fromOk, toOk, airline) => (state.aircraft && state.aircraft.ensureRoute ? state.aircraft.ensureRoute(fromOk, toOk, airline, state.selected) : 0),
  showRoute: (a, b) => showRouteArc(a, b),
  setLights: (country, on) => { globe.setLights(country, on); if (!country) state.allLightsOff = !on; refreshPanel(); },
  countryAt: (lat, lon) => gaz.countryAt(lat, lon),
  /** Sun elevation in degrees at a place, for the current simulated time. */
  sunElevation: (lat, lon) => { const d = new Date(state.simTime); return altAz(sunAt(d), d, lat, lon).alt; },
  routeAirlines(from, to) {
    const av = state.av; if (!av) return [];
    const near = (a, p) => p && haversine(a.lat, a.lon, p.lat, p.lon) <= (p.kind === 'airport' ? 5 : p.kind === 'country' ? 99999 : 80) && (p.kind !== 'country' || gaz.contains(p, a.lat, a.lon));
    const names = new Set();
    for (const [al, sI, dI] of av.routes) { const a = av.airports[sI], b = av.airports[dI]; if (a && b && (!from || near(a, from)) && (!to || near(b, to)) && av.airlines[al]) names.add(av.airlines[al].name); }
    return [...names];
  },
};
app.ask = (text) => interpret(ctx, text);

// =====================================================================
// Render loop
// =====================================================================
const tmpV = new THREE.Vector3(), tmpW = new THREE.Vector3();
const limb = createLimb($('limb'));
let satCursor = 0, lastReal = performance.now(), hudAt = 0, fpsAt = performance.now(), fpsFrames = 0;
function size() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  post.resize();
  // drawn at the screen's own resolution; only beyond 9 megapixels (4K and up) does it start slightly below
  if (CFG.quality !== 'fixed' && !CFG.testing) { pace.max = Math.min(1, Math.sqrt(9e6 / (w * h * DPR * DPR))); setQuality(pace.started ? Math.min(pace.max, post.scale) : pace.max); pace.started = true; }
}
/** Keeps motion smooth: the scene gets a little coarser while frames are late, and sharper again when there is room. */
const pace = { max: 1, sum: 0, n: 0, good: 0, wait: 6, at: 0 };
function keepPace(now, ms) {
  if (CFG.testing || CFG.quality === 'fixed' || document.hidden || ms > 400) { pace.sum = pace.n = 0; return; }
  if (!pace.at) pace.at = now + 2500;   // loading and shader compilation do not count
  if (now < pace.at) return;
  pace.sum += ms; pace.n++;
  if (pace.sum < 1000) return;
  const avg = pace.sum / pace.n, q = post.scale, low = Math.min(pace.max, Math.max(0.62, 1.4 / DPR)); pace.sum = pace.n = 0;
  // slow script is not cured by fewer pixels
  if (avg > 19.5 && state.cpuMs < 12) { if (q > low) { setQuality(Math.max(low, q * 0.85)); pace.at = now + 500; if (pace.good < 0) pace.wait = Math.min(120, pace.wait * 2); } pace.good = 0; }
  else if (avg < 17.6 && q < pace.max && ++pace.good >= pace.wait) { setQuality(Math.min(pace.max, q / 0.85)); pace.good = -3; pace.at = now + 500; }
}
window.addEventListener('resize', size); size();
const last = { cam: new THREE.Matrix4(), w: 0, h: 0 };

const SCRATCH = [0, 0, 0];
/**
 * Move one kind of traffic and write its layer. An aircraft crosses a pixel in seconds and a ship in minutes, so at
 * normal speed the work is done every few frames, on different frames for each kind, and never for nothing.
 */
function drawTraffic(layer, src, dt, every, phase, put) {
  layer.owed = (layer.owed || 0) + dt;
  const mine = (o) => (o && o.kind === layer.kind ? o : null), sel = mine(state.selected), mark = mine(state.hover);
  if (!(state.timeScale > 60 || state.frames % every === phase || layer.src !== src.list || layer.mark !== mark || layer.sel !== sel)) return;
  src.tick(layer.owed); layer.owed = 0;
  const list = src.list; layer.src = list; layer.mark = mark; layer.sel = sel;
  const items = layer.items || (layer.items = []); let i = 0;
  for (const o of list) { if (o.lat == null || i >= layer.capacity) continue; put(o, i); items[i++] = o; }
  items.length = i; layer.commit(i);
}
const RAD = Math.PI / 180;
const putAircraft = (a, i) => acLayer.set(i, llaToXYZ(a.lat, a.lon, (a.altFt || 0) * 0.0003048 + 6, SCRATCH), a === state.selected || a === state.hover ? COLORS.selected : (a.altFt || 0) < 10000 ? COLORS.aircraftLow : COLORS.aircraft, 1, (a.track || 0) * RAD);
const putShip = (v, i) => {
  if (v._tanker == null || v._type !== v.type) { v._type = v.type; v._tanker = /tank|lng/i.test(v.type || ''); }
  shipLayer.set(i, llaToXYZ(v.lat, v.lon, 3, SCRATCH), v === state.selected || v === state.hover ? COLORS.selected : v._tanker ? COLORS.tanker : COLORS.ship, 1, (v.cog || 0) * RAD);
};
const SAT_SIZE = { station: 2.2, science: 2.0, geo: 1.25, nav: 1.25, debris: 0.7 };
const satShown = (s) => s.ok && state.satFilter.has(s.cls) && (!state.ownerFilter || state.ownerFilter.has(s.owner));

const Y = new THREE.Vector3(0, 1, 0), ORIGIN = new THREE.Vector3();
function tick(now) {
  const tStart = performance.now();
  // wall-clock step, capped at 2 s so a suspended tab does not jump hours ahead
  const dtReal = Math.min(2, Math.max(0, (now - lastReal) / 1000)); lastReal = now;
  fpsFrames++; if (now - fpsAt > 1000) { state.fps = Math.round((fpsFrames * 1000) / (now - fpsAt)); fpsFrames = 0; fpsAt = now; }
  // at 1x the clock is pinned to the wall clock plus a fixed offset, so slow frames cannot make it drift
  const prevSim = state.simTime;
  if (state.timeScale === 1) state.simTime = Date.now() + state.offset;
  else { state.simTime += dtReal * state.timeScale * 1000; state.offset = state.simTime - Date.now(); }
  const dtSim = Math.max(0, (state.simTime - prevSim) / 1000);
  const date = new Date(state.simTime);
  { const was = sky.position.clone(), g0 = sky.gst; sky.place(date);
    // near the Moon the camera travels with it, and with the turning of the Earth-fixed frame
    if (state.focus === 'moon' && !state.flight) { controls.target.copy(sky.position); camera.position.sub(was).applyAxisAngle(Y, ((g0 - sky.gst) * Math.PI) / 180).add(sky.position); }
  }
  const away = camera.position.length() > 20;   // seen from the Moon, 16,000 dots would hide a very small Earth
  globe.uniforms.time.value = now / 1000; routeMat.uniforms.time.value = now / 1000;
  // while results are shown, everything else steps back so they stand out
  { const want = away ? 0 : state.highlight.list.length ? 0.28 : 1; for (const L of [satLayer, acLayer, shipLayer]) L.uniforms.fade.value += (want - L.uniforms.fade.value) * 0.12; }
  globe.uniforms.cloudShift.value = (state.simTime / 86400000 * 0.35) % 1;   // illustrative drift, about a third of the way round per day
  { const d = camera.position.length(); globe.halo.visible = d > 1.25; globe.halo.material.uniforms.gain.value = 0.32 * Math.min(1, (d - 1.25) / 1.5); }

  const n = state.sats.length;
  if (n) {
    // at real time satellites move a few pixels per second, so the catalogue is refreshed over several frames
    // the share of the catalogue refreshed per frame adapts to the device: it shrinks when script time
    // per frame rises above 11 ms and recovers when there is headroom
    state.budgetScale = Math.min(1, Math.max(0.3, (state.budgetScale || 1) * (state.cpuMs > 11 ? 0.94 : state.cpuMs < 7 ? 1.03 : 1)));
    const budget = Math.min(n, Math.round((state.timeScale <= 1 ? 450 : state.timeScale <= 60 ? 1000 : 3000) * (state.timeScale <= 1 ? 1 : state.budgetScale)));
    const gmst = gstime(date);
    // each satellite keeps a fixed slot; only the slots propagated this frame are rewritten, and styles
    // (colour, size, visibility under the filters) are rewritten only when something changes them
    const styleKey = `${[...state.satFilter].join()}|${state.ownerFilter ? [...state.ownerFilter].join() : ''}|${n}`;
    const restyle = styleKey !== state.satStyleKey;
    if (eng.ready) {
      engineRequest();
      // at up to 60x a frame step is a few kilometres, so positions are written only when a frame arrives;
      // faster, they are blended every frame
      if (eng.B && (state.timeScale > 60 || eng.fresh || (camera.position.length() < 3 && state.timeScale > 0))) { blend(eng.A, eng.tA, eng.B, eng.tB, state.simTime, satLayer.positions, n); state.trailsDue = true; }
      else if (!eng.B && eng.fresh !== false) { for (let k = 0; k < n; k++) satLayer.setPos(k, state.sats[k].xyz); }
      eng.fresh = false;
    } else for (let k = 0; k < budget; k++) {
      const s = state.sats[satCursor], wasOk = s.ok;
      propagateSat(s, date, gmst);
      satLayer.setPos(satCursor, s.xyz);
      if (wasOk !== s.ok && !restyle) state.satStyleDirty = true, satLayer.setStyle(satCursor, COLORS[s.cls] || COLORS.other, satShown(s) ? SAT_SIZE[s.cls] || 1 : 0);
      satCursor = (satCursor + 1) % n;
    }
    const sel = state.selected;
    if (sel && sel.kind === 'satellite') { propagateSat(sel, date, gmst, true); satLayer.setPos(state.sats.indexOf(sel), sel.xyz); }
    if (restyle) {
      state.satStyleKey = styleKey;
      for (let k = 0; k < n; k++) { const s = state.sats[k]; satLayer.set(k, s.xyz, s === state.selected || s === state.hover ? COLORS.selected : COLORS[s.cls] || COLORS.other, satShown(s) ? SAT_SIZE[s.cls] || 1 : 0); }
    }
    // the selected and hovered satellites are recoloured on their own, not the whole catalogue
    if (restyle || state.markA !== state.selected || state.markB !== state.hover) {
      const paint = (s) => { if (!s || s.kind !== 'satellite') return; const k = state.sats.indexOf(s); if (k >= 0) satLayer.setStyle(k, s === state.selected || s === state.hover ? COLORS.selected : COLORS[s.cls] || COLORS.other, satShown(s) ? SAT_SIZE[s.cls] || 1 : 0); };
      const old = [state.markA, state.markB]; state.markA = state.selected; state.markB = state.hover; [...old, state.markA, state.markB].forEach(paint); state.satColours = true;
    }
    trails.visible = !away && satLayer.visible && !!eng.B && state.trails !== false;
    if (trails.visible && (state.trailsDue || restyle || state.satStyleDirty)) {
      updateTrails(n, restyle || state.satStyleDirty || !state.trailStyled); state.trailStyled = true; state.trailsDue = false;
      // from far away thousands of streaks merge into haze, so they fade with distance
      trails.material.opacity = Math.max(0.22, Math.min(0.6, 0.2 + (camera.position.length() - 1.2) * 0.14)) * (state.highlight.list.length ? 0.35 : 1);
    }
    satLayer.commit(n, restyle || state.satStyleDirty || state.satColours ? 'all' : 'pos'); state.satStyleDirty = state.satColours = false;
  }
  const height = camera.position.length() - 1;
  if (state.aircraft) drawTraffic(acLayer, state.aircraft, dtSim, height < 0.15 ? 2 : height < 1 ? 5 : 12, 1, putAircraft);
  if (state.ships) drawTraffic(shipLayer, state.ships, dtSim, height < 0.15 ? 12 : 60, 4, putShip);
  // highlighted results pulse above everything else
  const hl = state.highlight.list;
  if (hl.length) {
    const pulse = 1 + 0.18 * Math.sin(now / 260);
    let i = 0;
    for (const o of hl) {
      if (o.lat == null || o.ok === false) continue;
      const p = o.kind === 'satellite' ? o.xyz : llaToXYZ(o.lat, o.lon, o.kind === 'aircraft' ? (o.altFt || 0) * 0.0003048 + 8 : 4, SCRATCH);
      hiLayer.set(i++, p, COLORS.highlight, pulse);
    }
    hiLayer.commit(i);
  } else if (hiLayer.count) hiLayer.commit(0);

  // camera
  if (state.flight) {
    // spherical interpolation along the great circle, with a gentle rise in the middle of long moves
    const f = state.flight, t = Math.min(1, (now - f.t0) / f.dur), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    if (!f.q) { f.a = f.from.clone().normalize(); f.q = new THREE.Quaternion().setFromUnitVectors(f.a, f.to.clone().normalize()); }
    const r = THREE.MathUtils.lerp(f.from.length(), f.to.length(), e) + Math.sin(Math.PI * e) * Math.min(0.9, f.from.angleTo(f.to) * 0.55);
    camera.position.copy(f.a.clone().applyQuaternion(new THREE.Quaternion().slerp(f.q, e)).multiplyScalar(r));
    if (f.aim) controls.target.lerpVectors(f.aim, f.aimTo || ORIGIN, f.aimTo ? e : Math.min(1, e * 1.6));
    if (t >= 1) { state.flight = null; if (f.aim) controls.target.copy(f.aimTo || ORIGIN); }
  } else if (state.follow && state.selected) {
    const o = state.selected;
    const target = new THREE.Vector3(...llaToXYZ(o.lat, o.lon, 0)).normalize();
    const dist = Math.max(camera.position.length(), 1 + ((o.kind === 'satellite' ? o.alt : 0) + 1800) / R_KM);
    camera.position.copy(camera.position.clone().normalize().lerp(target, 0.07).normalize().multiplyScalar(dist));
  }
  if (state.focus === 'earth' && !state.flight && controls.target.lengthSq() > 0) controls.target.set(0, 0, 0);
  const d = camera.position.length();
  controls.rotateSpeed = state.focus === 'moon' ? 0.5 : Math.min(1, Math.max(0.035, (d - 1) * 0.33));
  controls.autoRotate = !CFG.testing && !state.selected && !state.flight && !state.place && now - idleSince > 25000;
  if (state.flight) { const lim = [controls.minDistance, controls.maxDistance]; controls.minDistance = 0; controls.maxDistance = Infinity; controls.update(); [controls.minDistance, controls.maxDistance] = lim; } else controls.update();
  sky.face(camera);
  {   // the bearing ring follows the globe's size on screen; the Sun's marker is its direction as seen from here
    const h = canvas.clientHeight, room = Math.min(canvas.clientWidth, h) * 0.5, s = tmpV.copy(globe.uniforms.sunDir.value).transformDirection(camera.matrixWorldInverse);
    limb.update(state.focus === 'earth' && d > 1.2 ? Math.tan(Math.asin(1 / d)) / Math.tan(camera.fov * Math.PI / 360) * h / 2 : 0, room, Math.atan2(s.x, s.y) * R2D);
  }

  // selection overlays
  const sel = state.selected;
  if (sel) {
    const p = sel.kind === 'satellite' ? sel.xyz : llaToXYZ(sel.lat, sel.lon, sel.kind === 'aircraft' ? (sel.altFt || 0) * 0.0003048 + 6 : 3);
    ring.visible = true; ring.position.set(p[0], p[1], p[2]);
    ring.lookAt(camera.position); ring.scale.setScalar(camera.position.distanceTo(ring.position) * 0.02 * (1 + 0.1 * Math.sin(now / 240)));
    if (!state.overlayAt || Math.abs(state.simTime - state.overlayAt) > 15000) drawOverlays(sel, date);
  } else { ring.visible = false; orbitLine.visible = trackLine.visible = footLine.visible = routeLine.visible = false; }

  keepPace(now, dtReal * 1000);
  const work = performance.now() - tStart;
  state.cpuMs = state.cpuMs ? state.cpuMs * 0.9 + work * 0.1 : work;
  if (!CFG.noRender) post.render(scene, camera, now / 1000);
  if (now - hudAt > 200) { hudAt = now; updateHud(date); }
  updateLabels();
  state.frames++;
  requestAnimationFrame(tick);
}

function setLine(line, pts, closed) {
  line.geometry.dispose();
  line.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  if (line.material.isLineDashedMaterial) line.computeLineDistances();
  line.visible = pts.length >= 6;
}
function drawOverlays(o, date) {
  state.overlayAt = state.simTime;
  orbitLine.visible = trackLine.visible = footLine.visible = routeLine.visible = false;
  if (o.kind === 'satellite') {
    const periodMin = (2 * Math.PI) / o.satrec.no, g = gstime(date), pts = [];
    for (let k = 0; k <= 200; k++) {
      const pv = propagate(o.satrec, new Date(date.getTime() + (k / 200) * periodMin * 60000));
      if (!pv || !pv.position) continue;
      const e = eciToEcf(pv.position, g);
      pts.push(e.x / R_KM, e.z / R_KM, -e.y / R_KM);
    }
    setLine(orbitLine, pts);
    const nPts = pts.length / 3, cols = new Float32Array(nPts * 4), rgb = COLORS[o.cls] || COLORS.other;
    for (let k = 0; k < nPts; k++) {
      const f = k / Math.max(1, nPts - 1);
      const a = 0.1 + 0.85 * Math.pow(f, 3) + 0.45 * Math.pow(1 - f, 8);
      cols.set([rgb[0] * 0.6 + 0.4, rgb[1] * 0.6 + 0.4, rgb[2] * 0.6 + 0.4, Math.min(1, a)], k * 4);
    }
    orbitLine.geometry.setAttribute('color', new THREE.BufferAttribute(cols, 4));
    if (o.alt < 3000) {
      const tr = groundTrack(o.satrec, date, { back: 20, ahead: Math.min(110, periodMin * 1.1), step: 0.75 });
      const tp = [];
      tr.forEach((q) => tp.push(...llaToXYZ(q.lat, q.lon, 2)));
      setLine(trackLine, tp);
    }
    const rad = footprintRadius(o.alt, 10) * Math.PI / 180;
    const c = new THREE.Vector3(...llaToXYZ(o.lat, o.lon, 0)).normalize();
    const u = new THREE.Vector3(0, 1, 0).cross(c).normalize(); if (!isFinite(u.x) || u.lengthSq() < 1e-6) u.set(1, 0, 0);
    const v = c.clone().cross(u).normalize();
    const fp = [];
    for (let k = 0; k < 96; k++) {
      const a = (k / 96) * Math.PI * 2;
      const dir = c.clone().multiplyScalar(Math.cos(rad)).add(u.clone().multiplyScalar(Math.sin(rad) * Math.cos(a))).add(v.clone().multiplyScalar(Math.sin(rad) * Math.sin(a)));
      fp.push(...dir.multiplyScalar(1.0015).toArray());
    }
    setLine(footLine, fp);
  } else if (o.kind === 'aircraft' && o.from) {
    const pts = [];
    for (let k = 0; k <= 64; k++) {
      const f = k / 64;
      const a = llaToXYZ(o.from[1], o.from[2], 0), b = llaToXYZ(o.to[1], o.to[2], 0);
      const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), ang = A.angleTo(B);
      const p = A.clone().multiplyScalar(Math.sin((1 - f) * ang)).add(B.clone().multiplyScalar(Math.sin(f * ang))).divideScalar(Math.sin(ang) || 1);
      pts.push(...p.normalize().multiplyScalar(1 + (o.altFt || 0) * 0.0003048 / R_KM + 0.001).toArray());
    }
    setLine(routeLine, pts);
  }
}

// =====================================================================
// Picking and hover
// =====================================================================
function visibleObjects() {
  return [
    ...(satLayer.visible ? state.sats.filter((s) => s.ok && state.satFilter.has(s.cls) && (!state.ownerFilter || state.ownerFilter.has(s.owner))) : []),
    ...(acLayer.visible && state.aircraft ? state.aircraft.list : []),
    ...(shipLayer.visible && state.ships ? state.ships.list : []),
  ];
}
function occluded(c, p) {
  const dx = p[0] - c.x, dy = p[1] - c.y, dz = p[2] - c.z;
  const a = dx * dx + dy * dy + dz * dz, b = 2 * (c.x * dx + c.y * dy + c.z * dz), cc = c.lengthSq() - 0.998;
  const disc = b * b - 4 * a * cc;
  if (disc < 0) return false;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t > 0 && t < 1;
}
const viewProj = new THREE.Matrix4();
/** The object nearest to a screen point. Reads the drawn positions directly: this runs while the pointer moves. */
function pickAt(mx, my, radius = 12) {
  const w = canvas.clientWidth, h = canvas.clientHeight, m = viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements, at = [0, 0, 0];
  let best = null, bestD = radius;
  for (const [layer, items] of [[satLayer, state.sats], [acLayer, acLayer.items || []], [shipLayer, shipLayer.items || []]]) {
    if (!layer.visible) continue;
    const P = layer.positions, S = layer.sizes, n = Math.min(layer.count, items.length);
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      if (!(S[i] > 0)) continue;
      const x = P[j], y = P[j + 1], z = P[j + 2], q = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (q <= 0) continue;
      const dx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / q * 0.5 + 0.5) * w - mx; if (dx > bestD || dx < -bestD) continue;
      const dy = (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / q * 0.5) * h - my, d = Math.hypot(dx, dy);
      if (d >= bestD) continue;
      at[0] = x; at[1] = y; at[2] = z;
      if (!occluded(camera.position, at)) { bestD = d; best = items[i]; }
    }
  }
  return best;
}
/** Is the pointer on the Moon? */
function moonAtScreen(mx, my) {
  if (state.focus === 'moon') return false;
  const p = sky.position; tmpV.copy(p).project(camera);
  if (tmpV.z > 1 || occluded(camera.position, [p.x, p.y, p.z])) return false;
  const w = canvas.clientWidth, h = canvas.clientHeight, size = (MOON_R / camera.position.distanceTo(p)) * h / (2 * Math.tan(camera.fov * Math.PI / 360));
  return Math.hypot((tmpV.x * 0.5 + 0.5) * w - mx, (-tmpV.y * 0.5 + 0.5) * h - my) < Math.max(16, size + 6);
}
/** The country under a screen point, if the point is on the globe. */
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), unitSphere = new THREE.Sphere(new THREE.Vector3(), 1), hitP = new THREE.Vector3();
function countryAtScreen(mx, my) {
  const r = canvas.getBoundingClientRect();
  ndc.set((mx / r.width) * 2 - 1, -(my / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  if (!ray.ray.intersectSphere(unitSphere, hitP)) return null;
  const ll = xyzToLL(hitP.x, hitP.y, hitP.z);
  return gaz.countryAt(ll.lat, ll.lon);
}
let downAt = null, hoverT = 0;
canvas.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; canvas.classList.add('dragging'); });
window.addEventListener('pointerup', () => canvas.classList.remove('dragging'));
canvas.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const r = canvas.getBoundingClientRect();
  if (state.focus === 'moon') return;
  if (moonAtScreen(e.clientX - r.left, e.clientY - r.top)) return viewMoon();
  const o = pickAt(e.clientX - r.left, e.clientY - r.top, e.pointerType === 'touch' ? 24 : 14);
  if (o) { select(o, false); return; }
  // a click on a country opens its card
  const c = countryAtScreen(e.clientX - r.left, e.clientY - r.top);
  if (state.selected) clearSelection();
  if (c) { showPlace(c); globe.highlight(c); state.pinnedCountry = c; } else { hidePlace(); }
});
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch' || e.buttons) return;
  const now = performance.now(); if (now - hoverT < 70) return; hoverT = now;
  const r = canvas.getBoundingClientRect();
  const tip = $('tip');
  if (state.focus === 'moon') { tip.hidden = true; return; }
  if (moonAtScreen(e.clientX - r.left, e.clientY - r.top)) {
    const p = moonPhase(new Date(state.simTime)); state.hover = null; canvas.classList.add('hovering');
    tip.innerHTML = `Moon<small>${p.name}, ${Math.round(p.lit * 100)}% lit. Click to visit</small>`; tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; tip.hidden = false; return;
  }
  const o = pickAt(e.clientX - r.left, e.clientY - r.top, 10);
  state.hover = o;
  canvas.classList.toggle('hovering', !!o);
  if (!o) {
    // no object here: name the country under the pointer and outline it
    const c = countryAtScreen(e.clientX - r.left, e.clientY - r.top);
    if (c !== state.hoverCountry) { state.hoverCountry = c; globe.highlight(c || state.pinnedCountry || null); }
    if (!c) { tip.hidden = true; return; }
    tip.innerHTML = `${esc(c.label || c.name)}<small>${globe.lightsOn(c) ? '' : 'lights off'}</small>`;
    tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; tip.hidden = false;
    return;
  }
  if (state.hoverCountry) { state.hoverCountry = null; globe.highlight(state.pinnedCountry || null); }
  const sub = o.kind === 'satellite' ? `${Math.round(o.alt).toLocaleString('en-GB')} km` : o.kind === 'aircraft' ? `FL${String(Math.round((o.altFt || 0) / 100)).padStart(3, '0')}` : `${(o.sogKt || 0).toFixed(1)} kn`;
  tip.innerHTML = `${esc(o.label)}<small>${sub}</small>`;
  tip.style.left = e.clientX + 'px'; tip.style.top = e.clientY + 'px'; tip.hidden = false;
});
canvas.addEventListener('pointerleave', () => { $('tip').hidden = true; state.hover = null; if (state.hoverCountry) { state.hoverCountry = null; globe.highlight(state.pinnedCountry || null); } });

// =====================================================================
// City labels
// =====================================================================
const CITIES = ['london', 'new york', 'tokyo', 'hyderabad', 'mumbai', 'delhi', 'singapore', 'dubai', 'beijing', 'sydney', 'moscow', 'cairo', 'los angeles', 'sao paulo', 'lagos', 'nairobi', 'cape town', 'istanbul', 'paris', 'mexico city', 'buenos aires', 'jakarta', 'seoul', 'toronto', 'bangkok', 'berlin', 'madrid', 'chicago', 'shanghai', 'chennai', 'kolkata', 'bengaluru'];
const MAJOR = new Set(['london', 'new york', 'tokyo', 'hyderabad', 'singapore', 'dubai', 'sydney', 'cairo', 'los angeles', 'sao paulo', 'moscow', 'beijing', 'cape town', 'mexico city']);
const labelEls = CITIES.map((c) => { const s = document.createElement('span'); s.textContent = c.replace(/\b\w/g, (m) => m.toUpperCase()); $('labels').append(s); return { c, el: s, p: llaToXYZ(PLACES[c][0], PLACES[c][1], 0) }; });
function updateLabels() {
  if ($('labels').hidden) return;
  const alt = camAltKm(), w = innerWidth, h = innerHeight;
  if (last.cam.equals(camera.matrixWorld) && last.w === w && last.h === h && last.n === labelEls.length) return;   // nothing moved
  last.cam.copy(camera.matrixWorld); last.w = w; last.h = h; last.n = labelEls.length;
  const camDir = camera.position.clone().normalize(), tooFar = camera.position.length() > 16;
  for (const L of labelEls) {
    const show = alt < 9000 || MAJOR.has(L.c);
    tmpV.set(L.p[0], L.p[1], L.p[2]);
    const facing = tmpV.clone().normalize().dot(camDir);
    if (tooFar || !show || facing < 0.25) { L.el.style.display = 'none'; continue; }
    tmpV.project(camera);
    const x = (tmpV.x * 0.5 + 0.5) * w, y = (-tmpV.y * 0.5 + 0.5) * h;
    if (x < -50 || x > w + 50 || y < -20 || y > h + 20) { L.el.style.display = 'none'; continue; }
    L.el.style.display = 'block';
    L.el.style.transform = `translate(${x - 4}px, ${y - 8}px)`;
    L.el.style.opacity = String(Math.min(1, (facing - 0.25) * 4));
  }
}

// =====================================================================
// HUD
// =====================================================================
const fmt = (x, d = 2) => (x == null || !isFinite(x) ? '—' : x.toFixed(d));
const latS = (v) => fmt(Math.abs(v), 3) + '°' + (v >= 0 ? 'N' : 'S');
const lonS = (v) => fmt(Math.abs(v), 3) + '°' + (v >= 0 ? 'E' : 'W');
$('zoneBtn').addEventListener('click', () => { toggleZone(); updateHud(new Date(state.simTime)); if (state.panel === 'passes') refreshPanel(true); });
// ---------- daylight map ----------
// A small world map in the clock: land from the country outlines, night shaded from the computed
// sub-solar point, major cities lit after dusk. Dragging it moves time: the full width is 24 hours.
const scrub = { cv: $('scrub'), land: null, drawnAt: -1e15, drag: null, lastShift: 0 };
function scrubLand(W, H) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#0a1a2c'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#3d5a70';
  for (const country of gaz.countries || []) {
    g.beginPath();
    for (const poly of country.polys) for (const ring of poly) {
      let prev = null;
      ring.forEach(([lon, lat], k) => { const x = (lon + 180) / 360 * W, y = (90 - lat) / 180 * H; if (!k || (prev !== null && Math.abs(lon - prev) > 180)) g.moveTo(x, y); else g.lineTo(x, y); prev = lon; });
      g.closePath();
    }
    g.fill('evenodd');
  }
  return c;
}
function drawScrub(force) {
  const cv = scrub.cv; if (!cv || !cv.clientWidth) return;
  if (!force && ((Math.abs(state.simTime - scrub.drawnAt) < 60000 && scrub.land) || performance.now() - (scrub.paintedAt || 0) < 150)) return;
  scrub.paintedAt = performance.now();
  const W = cv.clientWidth, H = cv.clientHeight, dpr = DPR;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; scrub.land = null; }
  if (!scrub.land) scrub.land = scrubLand(cv.width, cv.height);
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(scrub.land, 0, 0);
  // night: shade each cell by the Sun's elevation there, with a soft twilight band
  const ss = subsolar(new Date(state.simTime)), D = Math.PI / 180, sx = Math.cos(ss.lat * D), sz = Math.sin(ss.lat * D);
  const cols = 96, rows = 40, cw = cv.width / cols, ch = cv.height / rows;
  for (let j = 0; j < rows; j++) {
    const lat = 90 - (j + 0.5) * 180 / rows, cl = Math.cos(lat * D), sl = Math.sin(lat * D);
    for (let i = 0; i < cols; i++) {
      const lon = -180 + (i + 0.5) * 360 / cols;
      const el = Math.asin(sl * sz + cl * sx * Math.cos((lon - ss.lon) * D)) / D;
      const a = Math.max(0, Math.min(1, (6 - el) / 14)) * 0.72;
      if (a > 0.01) { g.fillStyle = `rgba(2,4,10,${a.toFixed(3)})`; g.fillRect(i * cw, j * ch, cw + 0.6, ch + 0.6); }
    }
  }
  // city lights where it is dark
  for (const L of labelEls) {
    const [lat, lon] = PLACES[L.c];
    const el = Math.asin(Math.sin(lat * D) * sz + Math.cos(lat * D) * sx * Math.cos((lon - ss.lon) * D)) / D;
    if (el > -3) continue;
    const x = (lon + 180) / 360 * cv.width, y = (90 - lat) / 180 * cv.height;
    g.fillStyle = 'rgba(255,190,110,.95)'; g.beginPath(); g.arc(x, y, 1.6 * dpr, 0, 6.283); g.fill();
  }
  // the Sun, and where you are watching from
  const sxp = (ss.lon + 180) / 360 * cv.width, syp = (90 - ss.lat) / 180 * cv.height;
  const grd = g.createRadialGradient(sxp, syp, 0, sxp, syp, 9 * dpr); grd.addColorStop(0, 'rgba(255,230,170,.95)'); grd.addColorStop(1, 'rgba(255,200,120,0)');
  g.fillStyle = grd; g.beginPath(); g.arc(sxp, syp, 9 * dpr, 0, 6.283); g.fill();
  const cam = xyzToLL(camera.position.x, camera.position.y, camera.position.z);
  const cx = (cam.lon + 180) / 360 * cv.width, cy = (90 - cam.lat) / 180 * cv.height;
  g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.2 * dpr; g.beginPath(); g.arc(cx, cy, 4 * dpr, 0, 6.283); g.stroke();
  scrub.drawnAt = state.simTime;
}
if (scrub.cv) {
  scrub.cv.addEventListener('pointerdown', (e) => { scrub.drag = { x: e.clientX, t: state.simTime, w: scrub.cv.clientWidth }; scrub.cv.setPointerCapture(e.pointerId); });
  scrub.cv.addEventListener('pointermove', (e) => {
    if (!scrub.drag) return;
    const target = scrub.drag.t + ((e.clientX - scrub.drag.x) / scrub.drag.w) * 86400000;
    // move time in steps no closer than 90 ms apart, since each jump re-propagates the catalogue
    const nowMs = performance.now(); if (nowMs - scrub.lastShift < 90) return; scrub.lastShift = nowMs;
    app.shiftTime(target - state.simTime); drawScrub(true);
  });
  const end = () => { scrub.drag = null; };
  scrub.cv.addEventListener('pointerup', end); scrub.cv.addEventListener('pointercancel', end);
  scrub.cv.addEventListener('dblclick', () => { app.resetTime(); drawScrub(true); });
}

function updateHud(date) {
  drawScrub(false);
  $('utc').textContent = hms(date) + ' ' + zoneName();
  const drift = state.offset / 1000;
  $('local').textContent = ymd(date) + (Math.abs(drift) > 2 ? `  ·  ${drift > 0 ? '+' : '−'}${humanDur(Math.abs(drift))}` : '  ·  real time');
  const ll = xyzToLL(camera.position.x, camera.position.y, camera.position.z);
  $('camLat').textContent = latS(ll.lat); $('camLon').textContent = lonS(ll.lon);
  const alt = camAltKm();
  $('camAlt').textContent = Math.round(alt).toLocaleString('en-GB') + ' km';
  // scale bar: ground distance across 80 px at the centre of the view
  const kmPerPx = (2 * alt * Math.tan((camera.fov * Math.PI / 180) / 2)) / canvas.clientHeight;
  const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];
  const target = kmPerPx * 90, pick = nice.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
  $('scalebar').hidden = state.focus === 'moon';
  $('scaleI').style.width = Math.max(20, Math.min(160, pick / kmPerPx)) + 'px'; $('scaleT').textContent = pick.toLocaleString('en-GB') + ' km';
  const health = (key, el) => {
    const p = key === 'satellites' ? null : state[key];
    el.className = state.dataMode === 'demo' ? 'warn' : !p ? 'ok' : !p.state ? 'warn' : p.state.status === 'live' ? 'ok' : p.state.status === 'error' ? 'bad' : 'warn';
  };
  health('satellites', $('hSat')); health('aircraft', $('hAc')); health('ships', $('hShip'));
  if (state.selected) renderDossier(false);
  if (state.panel === 'stats' && performance.now() - (state.statsAt || 0) > 1000) { state.statsAt = performance.now(); refreshPanel(); }
  if (state.panel === 'passes') updateCountdown();
  if (state.panel === 'sky' && Math.abs(state.simTime - (state.skyAt || 0)) > 60000 && performance.now() - (state.skyDrawn || 0) > 1000) refreshPanel();
}
function humanDur(s) { return s < 90 ? Math.round(s) + ' s' : s < 5400 ? Math.round(s / 60) + ' min' : s < 172800 ? (s / 3600).toFixed(1) + ' h' : (s / 86400).toFixed(1) + ' d'; }

const KIND_NAME = { satellite: 'Satellite', aircraft: 'Aircraft', ship: 'Vessel' };
/** Strip fields: caption above value; long values take the full width of the strip. */
/** Card facts: the three that matter most for the kind of object become tiles, the rest a list. */
const TILES = ['Altitude', 'Speed', 'Ground speed', 'Period', 'Course', 'Remaining', 'Aircraft over it', 'Aircraft within 300 km', 'Satellites above the horizon', 'Inclination', 'Track'];
const shortName = (k) => ({ 'Aircraft within 300 km': 'Aircraft near', 'Satellites above the horizon': 'Satellites above', 'Ground speed': 'Speed' }[k] || k);
const fieldBoxes = (rows) => {
  const tiles = rows.filter(([k]) => TILES.includes(k)).sort((a, b) => TILES.indexOf(a[0]) - TILES.indexOf(b[0])).slice(0, 3);
  const rest = rows.filter((r) => !tiles.includes(r));
  return [...tiles.map(([k, v]) => `<div><dt>${shortName(k)}</dt><dd>${esc(String(v).replace(/ radius$/, ''))}</dd></div>`), ...rest.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`)].join('');
};
function colourOf(o) { return o.kind === 'satellite' ? CSS_COLORS[o.cls] || CSS_COLORS.other : o.kind === 'aircraft' ? CSS_COLORS.aircraft : /tank|lng/i.test(o.type) ? CSS_COLORS.tanker : CSS_COLORS.ship; }
function renderDossier(full) {
  const o = state.selected, box = $('dossier');
  box.hidden = !o;
  if (!o) { orbitLine.visible = trackLine.visible = footLine.visible = routeLine.visible = false; return; }
  const rows = [];
  if (o.kind === 'satellite') {
    rows.push(['NORAD', o.id], ['Regime', `${regime(o.alt)} · ${o.cls}`], ['Altitude', fmt(o.alt, 0) + ' km'], ['Speed', fmt(o.vel, 2) + ' km/s'],
      ['Period', fmt(2 * Math.PI / o.satrec.no, 1) + ' min'], ['Inclination', fmt(o.satrec.inclo * R2D, 2) + '°'], ['Footprint', Math.round(footprintRadius(o.alt) * 111.2).toLocaleString('en-GB') + ' km radius']);
    if (o.owner) rows.push(['Owner', o.owner === 'ISS' ? 'ISS partners' : OWNER_NAME[o.owner] || o.owner]);
    if (o.launch) rows.push(['Launched', o.launch]);
  } else if (o.kind === 'aircraft') {
    rows.push(['Callsign', o.callsign || '—'], ['Altitude', o.altFt != null ? Math.round(o.altFt).toLocaleString('en-GB') + ' ft' : '—'], ['Ground speed', fmt(o.gsKt, 0) + ' kn'], ['Track', fmt(o.track, 0) + '°']);
    if (o.airline) rows.push(['Airline', o.airline]);
    if (o.from) rows.push(['Route', `${o.from[0]} → ${o.to[0]}`]);
    if (o.from && o.from[4]) rows.push(['From', `${o.from[4]}, ${o.from[5]}`], ['To', `${o.to[4]}, ${o.to[5]}`]);
    if (o.from) rows.push(['Remaining', Math.round(o.dist - o.flown).toLocaleString('en-GB') + ' km']);
    if (o.country) rows.push(['Registry', o.country]);
  } else {
    rows.push(['Type', o.type || 'Vessel'], [o.simulated ? 'ID' : 'MMSI', String(o.id)], ['Speed', fmt(o.sogKt, 1) + ' kn'], ['Course', fmt(o.cog, 0) + '°']);
    if (o.destination) rows.push(['Destination', o.destination]);
  }
  rows.push(['Position', `${latS(o.lat)} ${lonS(o.lon)}`], ['Source', o.kind === 'ship' && o.source === 'digitraffic' ? 'Live AIS, Fintraffic Digitraffic (CC BY 4.0)' : o.kind === 'ship' && o.source === 'aisstream' ? 'Live AIS, aisstream.io' : o.simulated ? (o.kind === 'aircraft' && o.airline !== undefined ? 'Generated on a real route' : 'Generated') : o.kind === 'satellite' && state.snapshot ? 'Catalogue snapshot' : 'Live feed']);
  // refreshed several times a second: rewrite only changed values, so text can be selected and copied
  const next = document.createElement('dl'); next.innerHTML = fieldBoxes(rows);
  const was = $('dRows').querySelectorAll('dd'), now = next.querySelectorAll('dd'), keys = (dl) => [...dl.querySelectorAll('dt')].map((e) => e.textContent).join('|');
  if (full || keys(next) !== keys($('dRows'))) $('dRows').replaceChildren(...next.children);
  else now.forEach((e, i) => { if (was[i].textContent !== e.textContent) was[i].textContent = e.textContent; });
  box.dataset.kind = o.kind;
  if (full) {
    $('dName').textContent = o.label;
    $('dKind').textContent = KIND_NAME[o.kind];
    $('dDot').style.background = colourOf(o);
    $('dPasses').hidden = o.kind !== 'satellite';
    $('dossier').querySelector('.act').style.gridTemplateColumns = o.kind === 'satellite' ? '1fr 1fr 1fr' : '1fr 1fr';
    drawSpark(o);
  }
  syncDossierButtons();
}
function syncDossierButtons() { const on = !!state.selected && saved.has(state.selected); $('dSave').setAttribute('aria-pressed', String(on)); $('dSave').textContent = on ? 'Saved' : 'Save'; $('dFollow').setAttribute('aria-pressed', String(state.follow)); $('dFollow').textContent = state.follow ? 'Following' : 'Follow'; }
function drawSpark(o) {
  const cv = $('dSpark');
  if (o.kind !== 'satellite') { cv.hidden = true; return; }
  cv.hidden = false;
  const W = cv.clientWidth || 300, H = 54, dpr = DPR;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  const period = (2 * Math.PI) / o.satrec.no, pts = [];
  for (let k = 0; k <= 120; k++) {
    const t = new Date(state.simTime + (k / 120) * period * 60000);
    const pv = propagate(o.satrec, t); if (!pv || !pv.position) continue;
    pts.push(eciToGeodetic(pv.position, gstime(t)).height);
  }
  const lo = Math.min(...pts), hi = Math.max(...pts), span = Math.max(1, hi - lo);
  ctx.strokeStyle = 'rgba(191,214,230,.85)'; ctx.lineWidth = 1.2; ctx.beginPath();
  pts.forEach((h, i) => { const x = 10 + (i / (pts.length - 1)) * (W - 20), y = H - 12 - ((h - lo) / span) * (H - 26); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.fillStyle = '#a6afc9'; ctx.font = '10.5px ' + getComputedStyle(document.body).fontFamily;
  ctx.fillText(`ALTITUDE OVER ONE ORBIT  ${Math.round(lo).toLocaleString('en-GB')}–${Math.round(hi).toLocaleString('en-GB')} km`, 10, 11);
}
$('dFollow').addEventListener('click', () => { state.follow = !state.follow; state.flight = null; syncDossierButtons(); });
$('dClear').addEventListener('click', clearSelection);
$('dPasses').addEventListener('click', () => { if (state.panel !== 'passes') openPanel('passes'); });
$('dSave').addEventListener('click', () => {
  const o = state.selected; if (!o) return;
  toast(saved.toggle(o) ? `${o.label} saved` : `${o.label} removed from saved`);
  syncDossierButtons(); if (state.panel === 'saved') refreshPanel(true);
});

function syncRate() { document.querySelectorAll('[data-rate]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.rate === state.timeScale))); }
document.querySelectorAll('[data-rate]').forEach((b) => b.addEventListener('click', () => app.setTimeScale(+b.dataset.rate)));
$('now').addEventListener('click', () => { app.resetTime(); if (state.panel === 'passes') refreshPanel(true); });
syncRate();

// =====================================================================
// Panels
// =====================================================================
const flyout = $('flyout');
function openPanel(name) {
  state.panel = state.panel === name ? null : name;
  document.querySelectorAll('#rail [data-panel]').forEach((b) => b.setAttribute('aria-expanded', String(b.dataset.panel === state.panel)));
  flyout.hidden = !state.panel;
  document.body.classList.toggle('panel-open', !!state.panel);
  observerMark.visible = state.panel === 'passes';
  refreshPanel(true);
  if (state.panel === 'search') setTimeout(() => $('q') && $('q').focus(), 0);
}
document.querySelectorAll('#rail [data-panel]').forEach((b) => b.addEventListener('click', () => openPanel(b.dataset.panel)));
const head = (title) => `<h2>${title}<button data-close aria-label="Close panel">&times;</button></h2>`;
const CLASS_LABELS = [['station,science', 'Crewed and science'], ['starlink', 'Starlink'], ['oneweb', 'OneWeb'], ['comms', 'Communications'], ['nav', 'Navigation (GNSS)'], ['geo', 'Geostationary'], ['eo,weather', 'Earth observation and weather'], ['military', 'Military'], ['debris,other', 'Debris and other']];

/** Rebuild the open panel, keeping the keyboard focus and scroll position where they were. */
function refreshPanel(rebuild) {
  if (!state.panel) return;
  const el = flyout.contains(document.activeElement) ? document.activeElement : null;
  const attr = el && [...el.attributes].find((a) => a.name.startsWith('data-') || a.name === 'id'), top = flyout.scrollTop;
  buildPanel(rebuild);
  flyout.scrollTop = top;
  if (attr && !el.isConnected) { const again = flyout.querySelector(`[${attr.name}="${CSS.escape(attr.value)}"]`); if (again) again.focus({ preventScroll: true }); }
}
flyout.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) { const b = document.querySelector(`#rail [data-panel="${state.panel}"]`); openPanel(state.panel); if (b) b.focus({ preventScroll: true }); } });
function buildPanel(rebuild) {
  const p = state.panel;
  if (p === 'layers') {
    const count = (cls) => state.sats.filter((s) => s.ok && cls.split(',').includes(s.cls)).length;
    const row = (attr, val, label, n, colour, on) => `<button class="rowtoggle" ${attr}="${val}" aria-pressed="${on}" style="color:${colour}"><span class="sw"></span><span class="lbl">${label}</span><span class="n num">${n}</span></button>`;
    flyout.innerHTML = head('Layers') +
      `<section><div class="k" style="margin-bottom:6px">Traffic</div>${row('data-layer', 'satellites', 'Satellites', state.sats.filter(satShown).length.toLocaleString('en-GB'), CSS_COLORS.starlink, satLayer.visible)}${row('data-layer', 'aircraft', 'Aircraft', acLayer.count.toLocaleString('en-GB'), CSS_COLORS.aircraft, acLayer.visible)}${row('data-layer', 'ships', 'Vessels', shipLayer.count.toLocaleString('en-GB'), CSS_COLORS.ship, shipLayer.visible)}</section>` +
      `<section><div class="k" style="margin-bottom:6px">Orbit classes</div>${CLASS_LABELS.map(([c, l]) => row('data-cls', c, l, count(c).toLocaleString('en-GB'), CSS_COLORS[c.split(',')[0]], c.split(',').every((x) => state.satFilter.has(x)))).join('')}</section>` +
      `<section><div class="k" style="margin-bottom:6px">Map</div>${row('data-layer', 'borders', 'Borders', '', '#e6ebea', globe.borders.visible)}${row('data-layer', 'graticule', 'Graticule', '', '#e6ebea', globe.graticule.visible)}${row('data-layer', 'labels', 'City labels', '', '#e6ebea', !$('labels').hidden)}${row('data-layer', 'lights', 'City lights at night', '', '#ffc56b', !state.allLightsOff)}${row('data-layer', 'clouds', 'Clouds (a fixed image, not live)', '', '#e6ebea', globe.clouds)}</section>` +
      `<section><div class="k">Sources</div><p class="note">Satellites: ${esc(state.feeds.satellites)}<br>Aircraft: ${esc(state.feeds.aircraft)}<br>Vessels: ${esc(state.feeds.ships)}</p></section>`;
    flyout.querySelectorAll('[data-layer]').forEach((b) => b.addEventListener('click', () => app.setLayer(b.dataset.layer, !app.layerVisible(b.dataset.layer))));
    flyout.querySelectorAll('[data-cls]').forEach((b) => b.addEventListener('click', () => {
      const cls = b.dataset.cls.split(','), on = cls.every((c) => state.satFilter.has(c));
      cls.forEach((c) => (on ? state.satFilter.delete(c) : state.satFilter.add(c))); refreshPanel();
    }));
  } else if (p === 'search') {
    if (rebuild || !$('q')) {
      flyout.innerHTML = head('Find') + `<input class="field" id="q" placeholder="Name, callsign or NORAD number" aria-label="Search objects"><div class="seg" id="qKind" style="margin-top:8px;grid-template-columns:repeat(4,1fr)"><button data-k="" aria-pressed="true">ALL</button><button data-k="satellite" aria-pressed="false">SAT</button><button data-k="aircraft" aria-pressed="false">AIR</button><button data-k="ship" aria-pressed="false">SEA</button></div><ul class="results" id="qRes"></ul><p class="note" id="qNote">Try ISS, Starlink 1007, SIM12, or a NORAD number.</p>`;
      let kind = '', active = 0;
      const run = () => {
        const res = find($('q').value, kind || undefined, 9);
        active = Math.min(active, Math.max(0, res.length - 1));
        $('qRes').innerHTML = res.map((o, i) => `<li><button data-i="${i}" class="${i === active ? 'active' : ''}"><span class="dot" style="background:${colourOf(o)}"></span><span class="nm">${esc(o.label)}</span><span class="meta num">${o.kind === 'satellite' ? Math.round(o.alt).toLocaleString('en-GB') + ' km' : o.kind === 'aircraft' ? 'FL' + String(Math.round((o.altFt || 0) / 100)).padStart(3, '0') : (o.sogKt || 0).toFixed(0) + ' kn'}</span></button></li>`).join('');
        $('qNote').hidden = !!$('q').value;
        $('qRes').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { select(res[+b.dataset.i], true); }));
        return res;
      };
      $('q').addEventListener('input', () => { active = 0; run(); });
      $('q').addEventListener('keydown', (e) => {
        const res = run();
        if (e.key === 'ArrowDown') { active = Math.min(res.length - 1, active + 1); run(); e.preventDefault(); }
        if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); run(); e.preventDefault(); }
        if (e.key === 'Enter' && res[active]) { select(res[active], true); e.preventDefault(); }
      });
      $('qKind').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { kind = b.dataset.k; $('qKind').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); run(); }));
    }
  } else if (p === 'passes') {
    const s = state.selected && state.selected.kind === 'satellite' ? state.selected : find('iss', 'satellite')[0];
    const obs = state.observer;
    let body = '', list = [];
    if (!s) body = '<p class="note">Select a satellite first.</p>';
    else {
      list = predictPasses(s.satrec, obs, new Date(state.simTime), { hours: 48, limit: 6 });
      const compass = (az) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(az / 45) % 8];
      const seen = list.map((q) => visibleWindow(s.satrec, obs, q)), age = state.snapshot ? Math.round((Date.now() - Date.parse(state.snapshot)) / 86400000) : 0;
      const up = !list.length && (lookAngles(s.satrec, new Date(state.simTime), obs) || {}).el > 10;
      body = (list.length ? `<div class="nextpass">${skyPlot(skyTrack(s.satrec, obs, list[0]))}<div><span class="k" id="passLabel"></span><b class="num" id="passIn"></b><span class="k">${compass(list[0].azRise)} to ${compass(list[0].azSet)}, up to ${Math.round(list[0].maxEl)}°</span></div></div>
        <div class="passes">${list.map((q, i) => `<button class="pass" data-pass="${i}" title="Move time to this pass"><span class="when num">${dm(q.rise)} ${hm(q.rise)}</span><span class="bar"><i style="width:${Math.min(100, q.maxEl / 0.9)}%"></i></span><span class="el num">${Math.round(q.maxEl)}° · ${compass(q.azRise)}→${compass(q.azSet)} · ${Math.round((q.set - q.rise) / 60000)} min</span>${seen[i] ? `<span class="eye">In sunlight against a dark sky ${hm(seen[i].from)}–${hm(seen[i].to)}</span>` : ''}</button>`).join('')}</div>` : `<p class="note">${up ? 'It stays above 10° for the next 48 hours.' : 'No complete pass above 10° in the next 48 hours.'}</p>`) +
        `<p class="note">Next 48 hours, above 10° of elevation, in ${zoneName() === 'IST' ? 'Indian Standard Time (UTC+05:30)' : 'UTC'}. Choose a pass to move time to it.${s.simulated ? ' The orbit is generated, not the real one.' : age > 7 ? ` <strong>These orbits are ${age} days old, so real passes can differ widely from these times.</strong>` : ''}</p>`;
    }
    state.nextPass = list[0] || null;
    flyout.innerHTML = head('Passes') + `<section><div class="k">Satellite</div><div style="margin:4px 0 10px">${s ? esc(s.label) : '—'}</div><div class="k">Observer</div><input class="field" id="obs" list="obsList" value="${esc(obs.name)}" aria-label="Observer location" style="margin-top:4px"><button type="button" class="linkbtn" id="locate">Use my location</button><datalist id="obsList">${CITIES.map((c) => `<option value="${titleCase(c)}">`).join('')}</datalist>${body}</section>`;
    $('obs').addEventListener('change', () => { const pl = placeFor($('obs').value); if (pl) { app.setObserver(pl.name, pl.lat, pl.lon); saveObserver(store, state.observer); showObserver(); } else { toast(`No place called “${$('obs').value}”`); $('obs').value = obs.name; } });
    $('locate').addEventListener('click', () => {
      if (!navigator.geolocation) return toast('This browser cannot share a location');
      toast('Finding your location');
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => { app.setObserver('My location', coords.latitude, coords.longitude); saveObserver(store, state.observer); showObserver(); toast('Passes now use your location'); },
        (e) => toast(e.code === 1 ? 'Location is blocked for this page. Type a city instead.' : 'Your location could not be found. Type a city instead.'), { timeout: 10000 });
    });
    flyout.querySelectorAll('[data-pass]').forEach((b) => b.addEventListener('click', () => {
      const q = list[+b.dataset.pass];
      app.shiftTime(q.max.getTime() - state.simTime); app.setTimeScale(1); select(s, true); refreshPanel(true);
      toast(`Moved to ${hmz(q.max)}, the highest point. Press Now to return.`);
    }));
    showObserver(); updateCountdown();
  } else if (p === 'sky') {
    const d = new Date(state.simTime), o = state.observer, ph = moonPhase(d); state.skyAt = state.simTime; state.skyDrawn = performance.now();
    const eKey = Math.floor(state.simTime / 864e5); if (!state.eclipse || state.eclipse.key !== eKey) state.eclipse = { key: eKey, e: nextSolarEclipse(d) };
    const ecl = state.eclipse.e, side = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], at = (b) => altAz(b, d, o.lat, o.lon), line = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    const where = (a) => (a.alt > -0.8 ? `${Math.max(0, Math.round(a.alt))}° up, ${side[Math.round(a.az / 45) % 8]}` : 'below the horizon');
    const rs = (b) => { const t = riseSet(b, d, o.lat, o.lon); return line('Rises', t.rise ? hmz(t.rise) : 'not today') + line('Sets', t.set ? hmz(t.set) : 'not today'); };
    flyout.innerHTML = head('Sun and Moon') + `<div class="moonhero"><canvas id="moonDisc" role="img" aria-label="The Moon now: ${ph.name}, ${Math.round(ph.lit * 100)}% lit"></canvas><div><b>${ph.name}</b><span class="num">${Math.round(ph.lit * 100)}% lit</span><span class="k">${Math.round(ph.km).toLocaleString('en-GB')} km away</span></div></div>
      <div class="gorow"><button data-go="moon">Fly to the Moon</button><button data-go="sun">Sunrise from orbit</button></div>
      <section><div class="k">Moon from ${esc(o.name)}</div><dl class="facts">${line('Now', where(at(moonAt(d))))}${rs('moon')}${line('Next full Moon', longDate(nextPhase(d, 180)))}${line('Next new Moon', longDate(nextPhase(d, 0)))}</dl></section>
      <section><div class="k">Sun from ${esc(o.name)}</div><dl class="facts">${line('Now', where(at(sunAt(d))))}${rs('sun')}${line('Distance', (sunAt(d).km / 1e6).toFixed(2) + ' million km')}</dl></section>
      ${ecl ? `<section><div class="k">Next solar eclipse</div><button class="pass eclipse" data-eclipse><span><strong>${ecl.kind[0].toUpperCase() + ecl.kind.slice(1)}</strong>, ${longDate(ecl.time)}, ${hmz(ecl.time)}</span><span class="eye">Watch the Moon’s shadow cross the Earth</span></button></section>` : ''}
      <p class="note">Computed positions, checked against NASA JPL Horizons. The Moon is drawn at its true size, distance and tilt. Imagery: NASA SVS.</p>`;
    const paint = () => $('moonDisc') && drawMoonDisc($('moonDisc'), sky.moon.material.uniforms.map.value.image, ph, DPR);
    if (!paint()) setTimeout(paint, 1200);
    flyout.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { VIEWS[b.dataset.go](); if (narrow.matches) openPanel('sky'); }));
    const eb = flyout.querySelector('[data-eclipse]'); if (eb) eb.addEventListener('click', () => { showEclipse(ecl); toast('Paused at the greatest eclipse. Press 600× to watch it move, or Now to return.'); if (narrow.matches) openPanel('sky'); });
  } else if (p === 'assistant') {
    const on = state.assistant !== 'off' && state.assistant !== 'checking';
    flyout.innerHTML = head('Assistant') + (on ? `<p class="note" style="margin-top:0"><strong>${esc(state.assistant === 'claude' ? 'Claude' : state.provider)}</strong> is connected. Ask about anything: it can also fly the globe, track objects, check the weather and look things up. AI replies can be wrong.</p>`
      : `<p class="note" style="margin-top:0">No AI model is connected${state.problem ? ` (${esc(state.problem)})` : ''}. Commands, the sky, weather and Wikipedia look-ups work without one. To have any question answered, connect a model:</p>
      <ol class="steps"><li>Get a free key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">Google AI Studio</a>. Groq, OpenRouter, Claude and local Ollama also work.</li><li>In the project folder, copy <code>.env.example</code> to <code>.env</code> and put the key after <code>GEMINI_API_KEY=</code></li><li>Save. The dev server picks it up by itself; otherwise restart the server.</li></ol><p class="note">The key stays on your server and never reaches the browser. Your questions are sent to the provider you choose.</p><div class="gorow"><button id="aiRetry">Check again</button></div>`);
    const b = $('aiRetry'); if (b) b.addEventListener('click', async () => { b.disabled = true; await checkAssistant(); toast(state.assistant === 'off' ? 'Still not connected' : 'Assistant connected'); refreshPanel(true); });
  } else if (p === 'saved') {
    const rows = saved.list.map((x) => ({ x, o: allObjects(x.kind).find((o) => String(o.id) === x.id) }));
    flyout.innerHTML = head('Saved') + (rows.length
      ? `<ul class="results" style="margin-top:0">${rows.map(({ x, o }, i) => `<li class="savedrow"><button data-open="${i}" ${o ? '' : 'disabled'}><span class="dot" style="background:${o ? colourOf(o) : 'var(--faint)'}"></span><span class="nm">${esc(x.label)}</span><span class="meta num">${o ? KIND_NAME[o.kind] : 'not in data'}</span></button><button class="rm" data-rm="${i}" aria-label="Remove ${esc(x.label)}">&times;</button></li>`).join('')}</ul>`
      : '<p class="note" style="margin-top:0">Nothing saved yet. Select a satellite, aircraft or vessel and press Save on its card. It will be kept in this browser.</p>');
    flyout.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => select(rows[+b.dataset.open].o, true)));
    flyout.querySelectorAll('[data-rm]').forEach((b) => b.addEventListener('click', () => { saved.toggle(rows[+b.dataset.rm].x); syncDossierButtons(); refreshPanel(true); }));
  } else if (p === 'stats') {
    const sats = state.sats.filter((s) => s.ok);
    const by = (f) => sats.filter(f).length;
    const ac = state.aircraft ? state.aircraft.list : [], sh = state.ships ? state.ships.list : [];
    const air = ac.filter((a) => !a.onGround);
    const meanAlt = air.length ? air.reduce((t, a) => t + (a.altFt || 0), 0) / air.length : 0;
    if (rebuild || !$('statBody')) flyout.innerHTML = head('Statistics') + '<div id="statBody"></div>';
    $('statBody').innerHTML = `<div class="statgrid">
      <div><span class="k">LEO</span><b class="num">${by((s) => s.alt < 2000).toLocaleString('en-GB')}</b></div><div><span class="k">MEO</span><b class="num">${by((s) => s.alt >= 2000 && s.alt < 35000).toLocaleString('en-GB')}</b></div>
      <div><span class="k">GEO</span><b class="num">${by((s) => s.alt >= 35000 && s.alt < 36500).toLocaleString('en-GB')}</b></div><div><span class="k">Airborne</span><b class="num">${air.length.toLocaleString('en-GB')}</b></div>
      <div><span class="k">Mean flight level</span><b class="num">FL${String(Math.round(meanAlt / 100)).padStart(3, '0')}</b></div><div><span class="k">Vessels</span><b class="num">${sh.length.toLocaleString('en-GB')}</b></div></div>
      <div class="k">Satellites by altitude (log scale, km)</div><canvas class="hist" id="hist"></canvas><p class="note">${state.fps} fps \u00b7 ${(state.cpuMs || 0).toFixed(1)} ms of script per frame \u00b7 ${(state.sats.filter(satShown).length + acLayer.count + shipLayer.count).toLocaleString('en-GB')} objects drawn.</p>`;
    drawHist($('hist'), sats.map((s) => s.alt));
  } else if (p === 'optics') {
    const desc = { NORMAL: 'Natural colour with day and night shading.', NVG: 'Image-intensifier green with grain.', FLIR: 'False-colour thermal ramp from luminance.', CRT: 'Scan lines, barrel distortion and colour fringing.' };
    flyout.innerHTML = head('Optics') + `<div class="seg">${MODES.map((m) => `<button data-optics="${m}" aria-pressed="${MODES[state.optics] === m}">${m}</button>`).join('')}</div><p class="note">${desc[MODES[state.optics]]}</p>`;
    flyout.querySelectorAll('[data-optics]').forEach((b) => b.addEventListener('click', () => app.setOptics(b.dataset.optics)));
  }
}
/** The observer's sky as a disc: zenith in the middle, horizon at the rim, north up. */
function skyPlot(track) {
  const xy = track.map(({ az, el }) => { const q = ((90 - el) / 90) * 40, a = az * Math.PI / 180; return [50 + q * Math.sin(a), 50 - q * Math.cos(a)].map((v) => v.toFixed(1)); });
  return `<svg class="sky" viewBox="0 0 100 100" role="img" aria-label="Path across the sky, north up"><circle cx="50" cy="50" r="40"/><circle cx="50" cy="50" r="20"/><path d="M50 10v80M10 50h80"/><polyline points="${xy.map((q) => q.join()).join(' ')}"/><circle class="end" cx="${xy[0][0]}" cy="${xy[0][1]}" r="2.6"/><text x="50" y="7">N</text><text x="95" y="53">E</text><text x="50" y="99">S</text><text x="5" y="53">W</text></svg>`;
}
function updateCountdown() {
  const p = state.nextPass; if (!p || !$('passIn')) return;
  if (state.simTime > p.set.getTime()) return refreshPanel(true);
  const up = state.simTime >= p.rise.getTime(), s = Math.max(0, Math.round(((up ? p.set : p.rise) - state.simTime) / 1000)), two = (n) => String(n).padStart(2, '0');
  $('passLabel').textContent = up ? 'Overhead now, sets in' : 'Next pass rises in';
  $('passIn').textContent = `${s >= 3600 ? Math.floor(s / 3600) + ':' : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
function showObserver() {
  const o = state.observer;
  observerMark.position.set(...llaToXYZ(o.lat, o.lon, 3));
  observerMark.lookAt(observerMark.position.clone().multiplyScalar(2));
  observerMark.scale.setScalar(0.012);
  observerMark.visible = state.panel === 'passes';
}
function drawHist(cv, alts) {
  const W = cv.clientWidth || 270, H = 120; cv.width = W * DPR; cv.height = H * DPR;
  const ctx = cv.getContext('2d'); ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  const lo = Math.log10(150), hi = Math.log10(60000), B = 36, bins = new Array(B).fill(0);
  for (const a of alts) { const k = Math.floor(((Math.log10(Math.max(150, a)) - lo) / (hi - lo)) * B); if (k >= 0 && k < B) bins[k]++; }
  const mx = Math.max(1, ...bins), bw = (W - 8) / B;
  ctx.fillStyle = '#bfd6e6';
  bins.forEach((v, k) => { const h = (Math.sqrt(v) / Math.sqrt(mx)) * (H - 26); ctx.fillRect(4 + k * bw + 1, H - 16 - h, bw - 2, h); });
  ctx.fillStyle = '#a6afc9'; ctx.font = '10.5px ' + getComputedStyle(document.body).fontFamily; ctx.textAlign = 'center';
  for (const t of [200, 1000, 5000, 20000, 36000]) ctx.fillText(t >= 1000 ? t / 1000 + 'k' : String(t), 4 + ((Math.log10(t) - lo) / (hi - lo)) * (W - 8), H - 3);
}

// =====================================================================
// Command console
// =====================================================================
let logQuiet = 0;
function log(who, text) {
  // messages step aside after a while, so they do not sit over the globe; focusing the command line brings them back
  clearTimeout(logQuiet); $('log').classList.remove('quiet'); if (!CFG.testing) logQuiet = setTimeout(() => $('log').classList.add('quiet'), who === 'sys' ? 7000 : 14000);
  const li = document.createElement('li'); li.className = who;
  const tag = document.createElement('b'); tag.textContent = who === 'you' ? 'YOU' : who === 'ai' ? 'GEV' : 'SYS';
  li.append(tag, text); $('log').append(li);
  while ($('log').children.length > 3) $('log').firstChild.remove();
}
let llmTurns = [];
/** Is an assistant available? Inside Claude the page can sample directly; elsewhere the server relays to the configured provider. */
async function checkAssistant() {
  state.askedAt = performance.now();
  if (CFG.llm === 'claude') { try { state.assistant = window.claude && (await window.claude.use('sample')) ? 'claude' : 'off'; } catch { state.assistant = 'off'; } }
  else if (CFG.llm === 'server') {
    try { const r = await fetch(`${CFG.api}/health`); const j = r.ok ? await r.json() : null; state.assistant = j && j.assistant ? 'server' : 'off'; state.provider = (j && j.provider) || ''; state.aisProblem = (j && j.ais_problem) || ''; state.problem = (j && j.assistant_problem) || (j ? '' : 'the API server is not running'); } catch { state.assistant = 'off'; }
  } else state.assistant = 'off';
  const el = $('aiState');
  if (!el) return;
  const name = state.assistant === 'claude' ? 'Claude' : state.provider || 'Assistant';
  el.textContent = state.assistant === 'off' ? 'Built-in answers. Connect AI' : `${name} connected`;
  el.title = state.assistant === 'off'
    ? 'Commands are understood on this device. To add an assistant for open-ended questions, set LLM_PROVIDER on the server (Ollama, Groq, Gemini and OpenRouter have free options).'
    : `Commands the built-in interpreter does not understand are passed to ${name}.`;
  el.className = 'aistate ' + state.assistant;
}
const TOOL_WORDS = { run_command: 'Working on the globe', lookup: 'Looking it up', get_weather: 'Checking the weather', fly_to: 'Flying there', track_object: 'Finding it', predict_passes: 'Computing passes' };
const placeOrSelf = (name) => (!name || /^(me|here|my location)$/i.test(name) ? state.observer : placeFor(name));
const skyEnv = { get time() { return state.simTime; }, get observer() { return state.observer; }, place: placeOrSelf, view: (v) => VIEWS[v](), jump: showEclipse };
async function askLLM(text, ui, files = []) {
  const context = `You operate "God's Eye View", a 3D globe of satellites, aircraft and ships. Answer any question the operator asks, on any subject, from your own knowledge; you are not limited to the globe. When they want something done or shown on the globe, or ask about live objects, use the tools and then say what you did or found. Lead with the answer. Use one or two sentences for simple questions and commands, and more, with short paragraphs or a list, when the question needs it. Reply in the language and script the operator uses, including Hindi, Telugu or any other language typed in Latin letters; when they write English, use plain British English. Expect typos, slang, half sentences and several requests at once: work out the most likely meaning and act on it, and ask only when a wrong guess would matter. Earlier turns are part of the conversation, so "it", "there" and "more" refer to them. The operator can attach pictures and text files: look at them closely, and when a picture shows a recognisable place, you may fly there. Never identify a private person from a photo. You can also write, translate, calculate, explain and write code. Today is ${longDate(Date.now())}. Use lookup for facts that may have changed or that you are unsure of, and say so when you do not know. When a place matters to the answer, you may also fly there. For the globe, prefer run_command with a simple English command: it understands the Sun and Moon ("show me the moon", "sunrise in Delhi", "show the next eclipse"), places, counts, superlatives, passes, filters, time travel and flights. If data_mode is "snapshot", satellites are real catalogue orbits but aircraft and vessels are generated; if "demo", everything is generated.\nCurrent status: ${JSON.stringify(app.status())}`;
  const tools = [...toolDefs(), { name: 'run_command', description: 'Run one plain-English command through the built-in interpreter, for example "how many aircraft are over France", "the five highest satellites over India", "next pass of the ISS over Delhi", "only Chinese satellites", "fast forward 2 hours". Returns its reply and whether it understood.', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
    { name: 'lookup', description: 'Search Wikipedia. Returns the opening of up to three articles. Use for current or uncertain facts.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    { name: 'get_weather', description: 'Current weather at a place, from Open-Meteo.', inputSchema: { type: 'object', properties: { place: { type: 'string' } }, required: ['place'] } }];
  const exec = async (name, input) => {
    ui.status(TOOL_WORDS[name] || 'Working');
    if (name === 'lookup') { const r = await lookup(String(input.query || ''), CFG.wiki); if (r[0]) ui.source(r[0]); return r.length ? r.map(({ title, text: t }) => ({ title, text: t })) : 'Nothing found.'; }
    if (name === 'get_weather') { const o = placeOrSelf(String(input.place || '')); if (!o) throw new Error('Unknown place'); return weather(o); }
    if (name === 'run_command') { const s = skyAnswer(String(input.command || ''), skyEnv); if (s) return { understood: true, reply: s }; }
    return act(name, input);
  };
  const act = (name, input) => (name === 'run_command' ? (() => { const r = interpret(ctx, String(input.command || '')); if (r.results && r.results.length) lastResults = r.results; return { understood: r.understood, reply: r.reply || r.suggestion || 'not understood' }; })() : executeTool(app, name, input));
  if (CFG.llm === 'claude') {
    const sample = window.claude ? await window.claude.use('sample') : null;
    if (!sample) return null;
    const r = await sample(`${context}\n\nOperator: ${text}`, { tools: tools.map((t) => ({ ...t, execute: (input) => exec(t.name, input) })), modelTier: 'quick' });
    return r.text.trim();
  }
  if (CFG.llm === 'server') {
    const pics = files.filter((f) => f.data), notes = files.filter((f) => f.text).map((f) => `\n\nAttached file "${f.name}":\n\`\`\`\n${f.text}\n\`\`\``).join('');
    const ask = pics.length ? [...pics.map((f) => ({ type: 'image', source: { type: 'base64', media_type: f.type, data: f.data } })), { type: 'text', text: text + notes }] : text + notes;
    // the newest pictures stay in the conversation, so they can be asked about again; older ones are dropped
    const past = llmTurns.slice(-12).map((m) => (pics.length && Array.isArray(m.content) ? { ...m, content: m.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n') || '(picture)' } : m));
    const messages = [...past, { role: 'user', content: ask }], began = messages.length;
    for (let round = 0; round < 8; round++) {
      let r;
      try { r = await fetch(`${CFG.api}/command`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ stream: true, system: context, messages, tools }), signal: ui.signal }); }
      catch (e) { if (ui.signal.aborted) throw e; state.assistant = 'off'; checkAssistantLabel(); return null; }
      if (r.status === 501 || r.status === 404) { state.assistant = 'off'; checkAssistantLabel(); return null; }
      if (!r.ok) throw Object.assign(new Error('command service HTTP ' + r.status), { code: r.status === 429 ? 'rate_limited' : 'provider' });
      const msg = await readReply(r, ui);
      messages.push({ role: 'assistant', content: msg.content });
      const uses = msg.content.filter((c) => c.type === 'tool_use');
      if (!uses.length) {
        let reply = msg.content.filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
        if (msg.stop_reason === 'refusal') reply = 'The assistant declined to answer that.';
        else if (msg.stop_reason === 'max_tokens') reply += '\n\n*The answer was cut short because it was too long.*';
        if (!reply) throw Object.assign(new Error('the assistant sent an empty reply'), { code: 'provider' });
        llmTurns = [...messages.slice(0, began), { role: 'assistant', content: reply }].slice(-12);
        return reply;
      }
      ui.restart();
      messages.push({ role: 'user', content: await Promise.all(uses.map(async (u) => {
        let content, is_error = false;
        try { content = JSON.stringify(await exec(u.name, u.input || {})); } catch (e) { content = e.message; is_error = true; }
        return { type: 'tool_result', tool_use_id: u.id, content, is_error };
      })) });
      ui.status('Thinking');
    }
    return 'Stopped after several steps.';
  }
  return null;
}
/** Read a streamed reply, showing text as it arrives. A server that answers in one piece also works. */
async function readReply(r, ui) {
  if (!/ndjson/.test(r.headers.get('content-type') || '')) return r.json();
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '', msg = null;
  for (;;) {
    const { value, done } = await reader.read(); buf += value || '';
    let i; while ((i = buf.indexOf('\n')) >= 0) {
      const o = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (o.text) ui.add(o.text);
      if (o.error) throw Object.assign(new Error(o.error), { code: o.status === 429 ? 'rate_limited' : o.status === 401 ? 'key' : 'provider' });
      if (o.message) msg = o.message;
    }
    if (done) break;
  }
  if (!msg) throw new Error('the reply was cut off');
  return msg;
}
/** The answer panel: opens at once, says what is happening, then fills in as the text arrives. */
let answering = null;
function openAnswer(question, files = []) {
  if (answering) answering.abort();
  const wrap = $('aScroll'), again = !$('answer').hidden && $('aBody').textContent.trim();
  if (again) {   // a follow-up: the earlier answer stays above it
    const d = document.createElement('article'); d.innerHTML = `<h3>${esc($('aQ').textContent)}</h3>${$('aBody').innerHTML}`; $('aPast').append(d);
    while ($('aPast').children.length > 12) $('aPast').firstChild.remove();
  } else $('aPast').innerHTML = '';
  const stop = new AbortController(); answering = stop;
  const box = $('answer'), body = $('aBody'), mine = () => answering === stop; let text = '', due = 0;
  $('aQ').textContent = question; $('aFiles').innerHTML = files.map((f) => (f.data ? `<img alt="${esc(f.name)}" src="data:${f.type};base64,${f.data}">` : `<span>${esc(f.name)}</span>`)).join(''); body.innerHTML = ''; $('aSrc').hidden = true; $('aImg').hidden = true; box.hidden = false; document.body.classList.add('answering');
  const status = (t) => { if (mine()) { $('aState').textContent = t; $('aState').hidden = !t; fit(); } };
  const draw = () => { due = 0; if (mine()) { body.innerHTML = markdown(text); fit(); } };
  const now = wrap.querySelector('.acontent');
  // the panel is as tall as the newest answer; earlier ones are above it, reached by scrolling up
  const fit = () => {
    const at = wrap.scrollTop; now.style.minHeight = ''; const h = Math.min(innerHeight * 0.42, 380, Math.max(28, now.offsetHeight));
    wrap.style.maxHeight = now.style.minHeight = h + 'px'; wrap.scrollTop = at;
  };
  $('aImg').onload = fit; fit(); wrap.scrollTop = again ? now.offsetTop : 0;
  body.setAttribute('aria-busy', 'true'); status('Thinking');
  return {
    signal: stop.signal, status, get text() { return text; },
    add(t) { status(''); text += t; if (!due) due = requestAnimationFrame(draw); },
    restart() { text = ''; if (mine()) body.innerHTML = ''; },
    source(s) { if (!mine()) return; const a = $('aSrc'); a.hidden = !/^https:/.test(s.page || ''); a.href = s.page || '#'; a.textContent = `Wikipedia: ${s.title}`; if (s.image) { $('aImg').src = s.image; $('aImg').hidden = false; } fit(); },
    done(t) { if (t != null) text = t; status(''); draw(); if (mine()) { body.removeAttribute('aria-busy'); } },
  };
}
function closeAnswer() { if (answering) answering.abort(); answering = null; $('answer').hidden = true; $('aPast').innerHTML = ''; document.body.classList.remove('answering'); }
$('aClose').addEventListener('click', closeAnswer);
$('aCopy').addEventListener('click', async () => { try { await navigator.clipboard.writeText($('aBody').innerText); toast('Answer copied'); } catch { toast('Copying is blocked here'); } });
$('aiState').addEventListener('click', () => openPanel('assistant'));
function checkAssistantLabel() { const el = $('aiState'); if (el) { el.textContent = 'Built-in answers. Connect AI'; el.className = 'aistate off'; } }
let lastResults = [];
function renderResults() {
  const box = $('results'); if (!box) return;
  const h = state.highlight;
  if (!h.list.length) { box.hidden = true; box.innerHTML = ''; return; }
  const top = h.list.slice(0, 8);
  box.innerHTML = `<div class="rhead"><span>${esc(h.title)}</span><span class="num">${(h.n || h.list.length).toLocaleString('en-GB')}${h.n > h.list.length ? ` (${h.list.length} marked)` : ''}</span><button data-clear aria-label="Clear highlighted results">CLEAR</button></div><div class="rlist">${top.map((o, i) => `<button data-i="${i}"><span class="dot" style="background:${colourOf(o)}"></span>${esc(o.label)}</button>`).join('')}</div>`;
  box.hidden = false;
  box.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => select(top[+b.dataset.i], true)));
  box.querySelector('[data-clear]').addEventListener('click', () => { app.highlight([], ''); routeArc.visible = routeEnds.visible = false; });
}
/** Ask the model. Gives its answer, null when the question was replaced or closed, or undefined when it could not answer. */
async function answerWithModel(text, files = []) {
  $('busy').hidden = false; const ui = openAnswer(text, files);
  try {
    const reply = await askLLM(text, ui, files);
    if (reply) { ui.done(reply); speak(reply); return reply; }
    closeAnswer(); return undefined;
  } catch (e) {
    if (ui.signal.aborted) return null;   // closed, or replaced by a newer question
    if (ui.text) { ui.done(ui.text + '\n\n*The answer stopped early because the connection was lost.*'); return ui.text; }
    closeAnswer(); log('sys', FAILED[e && e.code] || 'The assistant could not be reached; built-in understanding is still working.');
    return undefined;
  } finally { $('busy').hidden = true; }
}
const FAILED = {
  rate_limited: 'The AI has reached its free limit for now. It resets by itself; try again in a minute.',
  key: 'The AI key was refused. Check it in the .env file, then restart the server.',
  not_granted: 'Claude access was declined, so only built-in understanding is used.',
};
async function runCommand(text, files = []) {
  text = String(text || '').trim(); if (!text && !files.length) return;
  if (!text) text = files.some((f) => f.data) ? 'What is in this picture?' : 'Summarise this file.';
  log('you', text); if (answering) answering.abort();
  routeArc.visible = routeEnds.visible = false;
  const say = (t) => { closeAnswer(); log('ai', t); speak(t); return t; };
  if (state.assistant === 'off' && CFG.llm === 'server' && performance.now() - (state.askedAt || 0) > 60000) checkAssistant();   // a key may have been added since
  const ai = state.assistant !== 'off', smart = ai && (files.length > 0 || prefersModel(text));
  if (files.length && !ai) return say('Pictures and files need an AI model, and none is connected. Choose “Connect AI” below the box.');
  if (smart) { const a = await answerWithModel(text, files); if (a !== undefined) return a; if (files.length) return null; }
  const s = skyAnswer(text, skyEnv); if (s) return say(s);
  const wx = CFG.media !== false && weatherPlace(text), spot = wx && placeOrSelf(wx.name);
  if (spot) {
    const ui = openAnswer(text); ui.status('Checking the weather');
    try { const t = await weather(spot); ui.done(t); speak(t); flyTo(spot.lat, spot.lon, 3500); return t; } catch { ui.done('The weather service could not be reached. Try again in a moment.'); return null; }
  }
  const r = interpret(ctx, text);
  if (r.understood) { if (r.place && !r.select) showPlace(r.place); return say(r.reply); }
  if (ai && !smart) { const a = await answerWithModel(text); if (a !== undefined) return a; }
  // no model: an encyclopedia article is the next best thing, shown as exactly that
  if (CFG.media !== false && !needsModel(text)) {
    const ui = openAnswer(text); ui.status('Looking it up');
    try {
      const [a] = await lookup(text, CFG.wiki);
      if (ui.signal.aborted) return null;
      if (a) { ui.source(a); ui.done(`**${a.title}**\n\n${a.text}`); speak(a.text.split('. ')[0]); return a.text; }
    } catch { /* offline */ }
    if (ui.signal.aborted) return null;
    closeAnswer();
  } else if (CFG.media !== false) { log('sys', 'That needs an AI model, and none is connected. Choose “Connect AI” below the box.'); return null; }
  const msg = (r.suggestion ? r.suggestion + ' ' : `I could not work out “${text}”. `) + HELP_TEXT;
  log('sys', msg);
  return msg;
}
app.run = runCommand;
// command history: Up and Down step through earlier commands, as in a terminal
const cmdHistory = []; let cmdAt = 0;
$('cmdForm').addEventListener('submit', (e) => {
  e.preventDefault(); if (sug.at >= 0) return pickSuggestion(sug.at);
  closeSuggestions(); const v = $('cmd').value.trim(); $('cmd').value = ''; fitBox();
  const files = attached.splice(0); drawAttached();
  if (v && cmdHistory[cmdHistory.length - 1] !== v) cmdHistory.push(v);
  cmdAt = cmdHistory.length; runCommand(v, files);
});
function fitBox() { const c = $('cmd'); c.style.height = 'auto'; c.style.height = Math.min(160, c.scrollHeight) + 'px'; $('cmdForm').classList.toggle('tall', c.scrollHeight > 60); }
$('cmd').addEventListener('input', fitBox);
// pictures and text files: chosen, pasted or dropped anywhere on the page
const attached = [];
function drawAttached() {
  $('files').hidden = !attached.length;
  $('files').innerHTML = attached.map((f, i) => `<span>${f.data ? `<img alt="" src="data:${f.type};base64,${f.data}">` : ''}${esc(f.name)}<button type="button" data-drop="${i}" aria-label="Remove ${esc(f.name)}">&times;</button></span>`).join('');
}
async function attach(list) {
  for (const file of list) {
    if (attached.length >= 4) { toast('Four files at a time'); break; }
    try { attached.push(await readAttachment(file)); } catch (e) { toast(e.message); }
  }
  drawAttached(); $('cmd').focus();
}
$('pick').accept = ACCEPT;
$('clip').addEventListener('click', () => $('pick').click());
$('pick').addEventListener('change', () => { attach([...$('pick').files]); $('pick').value = ''; });
$('files').addEventListener('click', (e) => { const b = e.target.closest('[data-drop]'); if (b) { attached.splice(+b.dataset.drop, 1); drawAttached(); } });
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) { e.preventDefault(); attach(f); } });
addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
addEventListener('drop', (e) => { document.body.classList.remove('dropping'); if (e.dataTransfer.files.length) { e.preventDefault(); attach([...e.dataTransfer.files]); } });
// suggestions while typing: matching objects, places and example questions
const EXAMPLES = ['show me the moon', 'show me the sun', 'show the next eclipse', 'what phase is the moon', 'sunrise in Delhi', 'weather in London', 'what is above me', 'track the ISS', 'track Hubble', 'flights from Delhi to London', 'how many planes are over France', 'the five highest satellites over India', 'when does the ISS pass over Delhi', 'only Chinese satellites', 'only starlink', 'show all satellites', 'turn off the lights in India', 'lights on everywhere', 'hide aircraft', 'show aircraft', 'fast forward 3 hours', 'help'];
const sug = { items: [], at: -1 };
function closeSuggestions() { clearTimeout(sugT); sug.items = []; sug.at = -1; $('suggest').hidden = true; $('cmd').setAttribute('aria-expanded', 'false'); $('cmd').removeAttribute('aria-activedescendant'); }
function markSuggestion() {
  $('suggest').querySelectorAll('li').forEach((li, i) => li.setAttribute('aria-selected', String(i === sug.at)));
  if (sug.at >= 0) $('cmd').setAttribute('aria-activedescendant', 'sug' + sug.at); else $('cmd').removeAttribute('aria-activedescendant');
}
function suggest() {
  const q = $('cmd').value.trim().toLowerCase();
  if (q.length < 2) return closeSuggestions();
  const places = [...new Set([...(gaz.countries || []).map((c) => c.label || c.name), ...CITIES.map(titleCase)])].filter((n) => n.toLowerCase().startsWith(q)).slice(0, 2);
  sug.items = [
    ...EXAMPLES.filter((x) => x.toLowerCase().includes(q)).slice(0, 3).map((x) => ({ text: x, meta: 'Ask', run: () => runCommand(x) })),
    ...places.map((n) => ({ text: n, meta: 'Go to', run: () => runCommand('go to ' + n) })),
    ...find(q, undefined, 4).map((o) => ({ text: o.label, meta: KIND_NAME[o.kind], colour: colourOf(o), run: () => select(o, true) })),
  ].slice(0, 7);
  sug.at = -1;
  if (!sug.items.length) return closeSuggestions();
  $('suggest').innerHTML = sug.items.map((x, i) => `<li role="option" id="sug${i}" data-s="${i}" aria-selected="false"><span class="dot" style="background:${x.colour || 'var(--faint)'}"></span><span class="nm">${esc(x.text)}</span><span class="meta">${x.meta}</span></li>`).join('');
  $('suggest').hidden = false; $('cmd').setAttribute('aria-expanded', 'true');
}
function pickSuggestion(i) { const x = sug.items[i]; closeSuggestions(); $('cmd').value = ''; if (x) x.run(); }
let sugT = 0;
$('cmd').addEventListener('input', () => { clearTimeout(sugT); sugT = setTimeout(suggest, 90); });
$('cmd').addEventListener('blur', closeSuggestions);
$('suggest').addEventListener('pointerdown', (e) => { e.preventDefault(); const li = e.target.closest('[data-s]'); if (li) pickSuggestion(+li.dataset.s); });
$('cmd').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sug.items.length) { e.stopPropagation(); closeSuggestions(); return; }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('cmdForm').requestSubmit(); return; }
  if (sug.items.length && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault(); const n = sug.items.length + 1;   // one extra stop: the typed text itself
    sug.at = ((sug.at + 1 + (e.key === 'ArrowDown' ? 1 : -1) + n) % n) - 1; markSuggestion(); return;
  }
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  if (!cmdHistory.length || $('cmd').value.includes('\n')) return;
  e.preventDefault();
  cmdAt = Math.max(0, Math.min(cmdHistory.length, cmdAt + (e.key === 'ArrowUp' ? -1 : 1)));
  $('cmd').value = cmdHistory[cmdAt] || '';
});
document.querySelectorAll('[data-try]').forEach((b) => b.addEventListener('click', () => runCommand(b.dataset.try)));

// =====================================================================
// Voice and keyboard
// =====================================================================
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function speak(text) {
  if (!CFG.voice || !window.speechSynthesis || !state.spoke) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = 'en-GB'; u.rate = 1.05; u.pitch = 0.92;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
let toggleMic = null;
if (CFG.voice && SR) {
  const rec = new SR(); rec.lang = 'en-GB'; rec.interimResults = true; rec.continuous = false;
  let listening = false;
  rec.onresult = (e) => { const r = e.results[e.results.length - 1]; $('cmd').value = r[0].transcript; if (r.isFinal) { const t = r[0].transcript; $('cmd').value = ''; runCommand(t); } };
  rec.onend = () => { listening = false; $('mic').setAttribute('aria-pressed', 'false'); };
  rec.onerror = (e) => log('sys', 'Microphone: ' + e.error);
  toggleMic = () => { state.spoke = true; if (listening) return rec.stop(); try { rec.start(); listening = true; $('mic').setAttribute('aria-pressed', 'true'); } catch { /* already running */ } };
  $('mic').addEventListener('click', toggleMic);
} else $('mic').hidden = true;

$('tourBtn').addEventListener('click', () => startTour());
let helpFrom = null;
function showHelp(on) {
  if (on === !$('help').hidden) return;
  if (on) helpFrom = document.activeElement;
  $('help').hidden = !on;
  if (on) $('helpClose').focus(); else if (helpFrom && helpFrom.isConnected) helpFrom.focus({ preventScroll: true });
}
$('helpBtn').addEventListener('click', () => showHelp(true));
$('helpClose').addEventListener('click', () => showHelp(false));
$('help').addEventListener('click', (e) => { if (e.target === $('help')) showHelp(false); });
$('help').addEventListener('keydown', (e) => { if (e.key === 'Tab') { e.preventDefault(); $('helpClose').focus(); } });   // the only control in the dialog
$('shareBtn').addEventListener('click', shareView);
function cinema(on) { document.body.classList.toggle('cinema', on); if (on) toast('Interface hidden. Press U, Esc or tap to bring it back.'); }
$('cineBtn').addEventListener('click', () => cinema(true));
canvas.addEventListener('click', () => cinema(false));
const zoom = (f) => ctx.zoomBy(f), home = () => flyTo(18, 78, 26000);
$('zoomIn').addEventListener('click', () => zoom(0.6)); $('zoomOut').addEventListener('click', () => zoom(1.7)); $('homeBtn').addEventListener('click', home);
window.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName);
  if (e.key === 'Escape') {
    if (!$('help').hidden) showHelp(false);
    else if (typing) document.activeElement.blur();
    else if (document.body.classList.contains('cinema')) cinema(false);
    else if (!$('answer').hidden) closeAnswer();
    else if (state.panel) openPanel(state.panel);
    else if (state.selected) clearSelection();
    else if (state.place) hidePlace();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  // Space and Enter belong to a control reached with the keyboard; elsewhere they are shortcuts
  if ((k === ' ' || k === 'enter') && document.activeElement.matches('button:focus-visible, a:focus-visible')) return;
  if (!$('help').hidden && k !== '?') return;
  if (k === '/') { e.preventDefault(); if (state.panel !== 'search') openPanel('search'); else $('q').focus(); }
  else if (k === 'enter') { e.preventDefault(); $('cmd').focus(); }
  else if (k === ' ') { e.preventDefault(); app.setTimeScale(state.timeScale ? 0 : 1); }
  else if (k === 'f' && state.selected) { state.follow = !state.follow; state.flight = null; syncDossierButtons(); }
  else if (k === 'l') openPanel('layers'); else if (k === 'p') openPanel('passes'); else if (k === 's') openPanel('stats'); else if (k === 'o') openPanel('optics');
  else if (k === 'b') openPanel('saved'); else if (k === 'c') shareView();
  else if (k === '+' || k === '=') zoom(0.6); else if (k === '-') zoom(1.7);
  else if (k === 'h') home(); else if (k === 'm') openPanel('sky'); else if (k === 'u') cinema(!document.body.classList.contains('cinema'));
  else if (k === 'v' && toggleMic) toggleMic();
  else if (k === '?') showHelp($('help').hidden);
  else if (['1', '2', '3', '4'].includes(k)) app.setOptics(MODES[+k - 1]);
});

boot().then(() => requestAnimationFrame(tick));
