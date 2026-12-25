import * as THREE from 'three';
import { mesh } from 'topojson-client';
import countries110 from 'world-atlas/countries-110m.json';
import { llaToXYZ } from './geo.js';
import dayUrl from './textures/earth-day.jpg';
import lightsUrl from './textures/earth-lights.jpg';
import maskUrl from './textures/earth-mask.jpg';
import cloudsUrl from './textures/clouds.jpg';

// A realistic Earth.
//   day      NASA Blue Marble, lit by the Sun at its computed position
//   night    NASA Black Marble city lights; each light switches on through dusk at its own moment,
//            so towns come on one by one as the terminator passes, and off again at dawn
//   water    a mask for sun glint on open water; relief from a height map shades the terrain
//   clouds   a fixed cloud image on its own shell, drifting slowly (illustrative, not live weather)
//   countries  an ID map rasterised from Natural Earth outlines, so countries can be highlighted under
//            the pointer and their lights switched off or on by command
// Textures: NASA imagery (public domain) as packaged in three-globe (MIT).

const earthVert = /* glsl */`
  varying vec2 vUv; varying vec3 vN; varying vec3 vWorld;
  void main() {
    vUv = uv; vN = normalize(normal);
    vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const earthFrag = /* glsl */`
  uniform sampler2D dayMap; uniform sampler2D lightsMap; uniform sampler2D maskMap; uniform sampler2D cloudMap;
  uniform sampler2D idMap; uniform sampler2D stateMap;
  uniform vec3 sunDir; uniform vec3 moonPos; uniform float cloudShift; uniform float cloudsOn; uniform float lightsGain; uniform float hasIds;
  uniform vec2 texel; uniform vec2 lightsSize;
  varying vec2 vUv; varying vec3 vN; varying vec3 vWorld;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float idAt(vec2 uv) { vec4 c = texture2D(idMap, uv); return floor(c.r * 255.0 + 0.5) + floor(c.g * 255.0 + 0.5) * 256.0; }
  vec4 stateOf(float id) { return texture2D(stateMap, vec2((mod(id, 256.0) + 0.5) / 256.0, (floor(id / 256.0) + 0.5) / 4.0)); }
  // smooth (cubic B-spline) magnification, so city lights keep round shapes instead of square texels when near
  float cubic(sampler2D t, vec2 uv, vec2 size) {
    vec2 st = uv * size - 0.5, f = fract(st); st -= f;
    vec2 f2 = f * f, f3 = f2 * f, w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0, w3 = f3 / 6.0, w2 = 1.0 - w0 - w1 - w3;
    vec2 g0 = w0 + w1, g1 = w2 + w3, h0 = (st - 0.5 + w1 / g0) / size, h1 = (st + 1.5 + w3 / g1) / size;
    return g0.y * (g0.x * texture2D(t, h0).r + g1.x * texture2D(t, vec2(h1.x, h0.y)).r) + g1.y * (g0.x * texture2D(t, vec2(h0.x, h1.y)).r + g1.x * texture2D(t, h1).r);
  }
  // single lamps: one round point at a random place in each cell of a grid finer than the imagery
  float lamps(vec2 p) {
    vec2 c = floor(p), f = p - c; float h = hash(c);
    vec2 at = 0.2 + 0.6 * vec2(hash(c + 17.3), hash(c + 41.7));
    return smoothstep(0.12 + 0.2 * h, 0.02, length(f - at)) * smoothstep(0.25, 1.0, h) * 2.2;   // a quarter of the cells stay dark, so no grid shows
  }
  void main() {
    vec3 n = normalize(vN), s = normalize(sunDir), v = normalize(cameraPosition - vWorld);
    float mu = dot(n, s);
    vec3 m = texture2D(maskMap, vUv).rgb; float water = m.r;
    // relief: shade by the slope of the height map towards the Sun
    float hx = texture2D(maskMap, vUv + vec2(texel.x, 0.0)).g - texture2D(maskMap, vUv - vec2(texel.x, 0.0)).g;
    float hy = texture2D(maskMap, vUv + vec2(0.0, texel.y)).g - texture2D(maskMap, vUv - vec2(0.0, texel.y)).g;
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), n)), north = cross(n, east);
    vec3 nb = normalize(n - (east * hx + north * hy) * 1.6 * (1.0 - water));
    float lambert = clamp(dot(nb, s), 0.0, 1.0);
    // solar eclipse: the share of the Sun's width that the Moon covers, seen from this point on the ground
    vec3 toMoon = moonPos - vWorld; float md = length(toMoon), rm = 0.2727 / md, rs = 0.00465;
    float cover = dot(toMoon, s) > 0.0 ? clamp((rs + rm - length(cross(toMoon / md, s))) / (2.0 * rs), 0.0, min(1.0, rm * rm / (rs * rs))) : 0.0;
    float sunlight = 1.0 - cover * 0.985; lambert *= sunlight;
    vec3 day = texture2D(dayMap, vUv).rgb;
    day = mix(day, day * day * 1.6, 0.35);                    // a little more depth in the imagery
    float dayMix = smoothstep(-0.06, 0.18, mu) * sunlight;
    vec3 col = day * (0.03 * sunlight + 1.12 * lambert);
    // warm light along the terminator, as at sunrise and sunset
    float term = exp(-pow((mu - 0.03) * 8.0, 2.0));
    col *= mix(vec3(1.0), vec3(1.18, 0.74, 0.5), term * 0.55);
    // sun glint on open water
    vec3 h = normalize(s + v);
    float nh = max(dot(n, h), 0.0);
    col += vec3(1.0, 0.9, 0.75) * (pow(nh, 120.0) * 0.9 + pow(nh, 18.0) * 0.08) * water * dayMix;
    // clouds, slowly drifting; they also veil the city lights beneath them
    float cloud = cloudsOn * texture2D(cloudMap, vUv + vec2(cloudShift, 0.0)).r;
    col = mix(col, vec3(0.94, 0.95, 0.97) * (0.05 + 1.0 * lambert) * mix(vec3(1.0), vec3(1.15, 0.8, 0.62), term * 0.5), cloud * 0.82);
    // country state: lights off, highlight under the pointer
    vec4 st = vec4(0.0);
    float id = 0.0;
    if (hasIds > 0.5) { id = idAt(vUv); if (id > 0.5) st = stateOf(id); }
    // city lights: night ramps from sun elevation +5 deg to -7 deg; each texel has its own switching point
    float night = smoothstep(0.09, -0.12, mu);
    float lit = texture2D(lightsMap, vUv).r;
    // near the ground the imagery runs out of detail: magnify it smoothly and break it into separate lamps
    float px = length(fwidth(vUv * lightsSize) * vec2(cos((vUv.y - 0.5) * 3.14159), 1.0));   // imagery texels per screen pixel
    float near = smoothstep(0.55, 0.16, px);
    if (near > 0.0) {
      float soft = cubic(lightsMap, vUv, lightsSize);
      vec2 g = vUv * lightsSize;
      float dots = lamps(mat2(0.8, 0.6, -0.6, 0.8) * g * 1.7) * 0.7 + lamps(mat2(0.6, -0.8, 0.8, 0.6) * g * 3.9 + 9.1) * 0.6 * smoothstep(0.3, 0.1, px);
      lit = mix(lit, soft * (0.6 + 1.3 * dots), near);
    }
    // when this place switches on at dusk: smooth noise, so no square blocks show near the ground
    vec2 kp = vUv / texel, kc = floor(kp), kf = smoothstep(0.0, 1.0, kp - kc);
    float k = mix(mix(hash(kc), hash(kc + vec2(1.0, 0.0)), kf.x), mix(hash(kc + vec2(0.0, 1.0)), hash(kc + 1.0), kf.x), kf.y);
    float on = smoothstep(k * 0.55, k * 0.55 + 0.3, night) * (1.0 - st.r);
    vec3 lights = vec3(1.0, 0.74, 0.42) * pow(lit, 1.25) * lightsGain * on * (1.0 - cloud * 0.7);
    // moonlit ground on the night side, so continents still read
    vec3 moon = day * vec3(0.42, 0.52, 0.78) * 0.46 * night;
    col = col * (1.0 - night * 0.92) + moon + lights;
    // highlighted country: lift and outline
    if (st.g > 0.5) {
      col += vec3(0.07, 0.09, 0.12) + col * 0.25;
      float e = step(0.5, abs(idAt(vUv + vec2(texel.x * 2.0, 0.0)) - id)) + step(0.5, abs(idAt(vUv - vec2(texel.x * 2.0, 0.0)) - id))
              + step(0.5, abs(idAt(vUv + vec2(0.0, texel.y * 2.0)) - id)) + step(0.5, abs(idAt(vUv - vec2(0.0, texel.y * 2.0)) - id));
      col = mix(col, vec3(1.0, 0.78, 0.45), clamp(e, 0.0, 1.0) * 0.9);
    }
    // limb: atmosphere seen at a glancing angle, blue by day and amber through the terminator
    float rim = pow(clamp(1.0 - dot(n, v), 0.0, 1.0), 3.2);
    vec3 sky = mix(vec3(1.0, 0.5, 0.28), vec3(0.34, 0.58, 1.0), smoothstep(-0.12, 0.3, mu));
    col += sky * rim * smoothstep(-0.35, 0.15, mu) * 0.75;
    gl_FragColor = vec4(col, 1.0);
  }`;

const atmoFrag = /* glsl */`
  uniform vec3 sunDir; uniform float power; uniform float gain; varying vec3 vN; varying vec3 vWorld;
  void main() {
    vec3 v = normalize(cameraPosition - vWorld);
    float f = pow(clamp(1.0 - abs(dot(normalize(vN), v)), 0.0, 1.0), power);
    float sd = dot(normalize(vN), normalize(sunDir));
    float lit = smoothstep(-0.45, 0.3, sd);
    vec3 tint = mix(vec3(1.0, 0.5, 0.25), vec3(0.32, 0.56, 1.0), smoothstep(-0.2, 0.3, sd));
    gl_FragColor = vec4(tint * f * lit * gain, f * gain * lit);
  }`;

// Stars: varied brightness and colour temperature, a denser band for the galactic plane, gentle twinkle.
const starVert = /* glsl */`
  attribute float mag; attribute vec3 tint; uniform float time; uniform float dpr;
  varying vec3 vTint; varying float vMag;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float tw = 0.85 + 0.15 * sin(time * (0.6 + fract(mag * 91.7) * 1.8) + mag * 40.0);
    vMag = mag * tw; vTint = tint;
    gl_PointSize = (0.8 + mag * 2.4) * dpr;
  }`;
const starFrag = /* glsl */`
  varying vec3 vTint; varying float vMag;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = smoothstep(0.5, 0.0, d) * vMag;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vTint * a, a);
  }`;

function loadTexture(url, srgb) {
  const t = new THREE.TextureLoader().load(url);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping;
  return t;
}

export function createGlobe(scene, { renderer } = {}) {
  const group = new THREE.Group();
  const stateData = new Uint8Array(256 * 4 * 4);
  const stateTex = new THREE.DataTexture(stateData, 256, 4, THREE.RGBAFormat);
  stateTex.magFilter = stateTex.minFilter = THREE.NearestFilter; stateTex.needsUpdate = true;
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat); blank.needsUpdate = true;
  const uniforms = {
    dayMap: { value: loadTexture(dayUrl, false) }, lightsMap: { value: loadTexture(lightsUrl, false) },
    maskMap: { value: loadTexture(maskUrl, false) }, cloudMap: { value: loadTexture(cloudsUrl, false) },
    idMap: { value: blank }, stateMap: { value: stateTex }, hasIds: { value: 0 },
    sunDir: { value: new THREE.Vector3(1, 0, 0) }, moonPos: { value: new THREE.Vector3(60, 0, 0) }, time: { value: 0 }, cloudShift: { value: 0 }, cloudsOn: { value: 1 },
    lightsGain: { value: 2.6 }, texel: { value: new THREE.Vector2(1 / 2048, 1 / 1024) }, lightsSize: { value: new THREE.Vector2(4096, 2048) },
  };
  if (renderer) uniforms.dayMap.value.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const earth = new THREE.Mesh(new THREE.SphereGeometry(1, 192, 128), new THREE.ShaderMaterial({ uniforms, vertexShader: earthVert, fragmentShader: earthFrag }));
  group.add(earth);

  const shell = (r, power, gain) => new THREE.Mesh(new THREE.SphereGeometry(r, 96, 64), new THREE.ShaderMaterial({
    uniforms: { sunDir: uniforms.sunDir, power: { value: power }, gain: { value: gain } }, vertexShader: earthVert, fragmentShader: atmoFrag,
    transparent: true, blending: THREE.AdditiveBlending, side: THREE.BackSide, depthWrite: false,
  }));
  group.add(shell(1.025, 4.0, 1.1));
  const halo = shell(1.12, 6.0, 0.4); scene.add(halo);

  // country borders, faint over the imagery
  const borders = mesh(countries110, countries110.objects.countries, (a, b) => a !== b);
  const pos = [];
  for (const line of borders.coordinates) for (let i = 0; i < line.length - 1; i++) pos.push(...llaToXYZ(line[i][1], line[i][0], 4), ...llaToXYZ(line[i + 1][1], line[i + 1][0], 4));
  const bGeom = new THREE.BufferGeometry(); bGeom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const borderLines = new THREE.LineSegments(bGeom, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false }));
  group.add(borderLines);

  // graticule every 15 degrees (off by default)
  const gp = [];
  for (let lat = -75; lat <= 75; lat += 15) for (let lon = -180; lon < 180; lon += 3) gp.push(...llaToXYZ(lat, lon, 3), ...llaToXYZ(lat, lon + 3, 3));
  for (let lon = -180; lon < 180; lon += 15) for (let lat = -87; lat < 87; lat += 3) gp.push(...llaToXYZ(lat, lon, 3), ...llaToXYZ(lat + 3, lon, 3));
  const gGeom = new THREE.BufferGeometry(); gGeom.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
  const graticule = new THREE.LineSegments(gGeom, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.08 }));
  graticule.visible = false; group.add(graticule);
  // kept for the layer toggles; the imagery carries the coastline
  const coast = new THREE.Group();

  // star field: seeded, so every visit shows the same sky
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const N = 7000, sp = new Float32Array(N * 3), mag = new Float32Array(N), tint = new Float32Array(N * 3);
  const plane = new THREE.Vector3(0.3, 0.86, 0.41).normalize();
  for (let i = 0; i < N; i++) {
    const v = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
    if (i < N * 0.4) v.addScaledVector(plane, -v.dot(plane) * (0.82 + rnd() * 0.16)).normalize();
    v.multiplyScalar(80);
    sp.set([v.x, v.y, v.z], i * 3);
    mag[i] = Math.pow(rnd(), 5) * 0.85 + 0.1;
    const t = rnd();
    tint.set(t < 0.15 ? [0.72, 0.82, 1.0] : t > 0.88 ? [1.0, 0.82, 0.62] : [0.95, 0.93, 0.88], i * 3);
  }
  const sGeom = new THREE.BufferGeometry();
  sGeom.setAttribute('position', new THREE.BufferAttribute(sp, 3)); sGeom.setAttribute('mag', new THREE.BufferAttribute(mag, 1)); sGeom.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
  const stars = new THREE.Points(sGeom, new THREE.ShaderMaterial({ uniforms: { time: uniforms.time, dpr: { value: Math.min(2, globalThis.devicePixelRatio || 1) } }, vertexShader: starVert, fragmentShader: starFrag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  stars.frustumCulled = false; scene.add(stars);
  scene.add(group);

  let countryList = [];
  const setState = (i, ch, v) => { const id = i + 1, j = ((id >> 8) * 256 + (id & 255)) * 4 + ch; if (stateData[j] !== v) { stateData[j] = v; stateTex.needsUpdate = true; } };
  return {
    group, earth, uniforms, halo, stars, borders: borderLines, coast, graticule,
    /** Rasterise country outlines into an ID map (index + 1 in red and green). */
    setCountries(list) {
      countryList = list;
      if (typeof document === 'undefined') return;
      const W = 2048, H = 1024, c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d');
      g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
      const X = (lon) => ((lon + 180) / 360) * W, Y = (lat) => ((90 - lat) / 180) * H;
      list.forEach((country, i) => {
        const id = i + 1;
        g.fillStyle = `rgb(${id & 255},${id >> 8},0)`;
        for (const poly of country.polys) {
          for (const shift of [-360, 0, 360]) {
            g.beginPath();
            for (const ring of poly) {
              let prev = null, off = 0;
              ring.forEach(([lon, lat], k) => {
                if (prev !== null && Math.abs(lon - prev) > 180) off += lon < prev ? 360 : -360;
                prev = lon; const x = X(lon + off + shift), y = Y(lat);
                if (k) g.lineTo(x, y); else g.moveTo(x, y);
              });
              g.closePath();
            }
            g.fill('evenodd');
          }
        }
      });
      const tex = new THREE.CanvasTexture(c);
      tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.colorSpace = THREE.NoColorSpace;
      uniforms.idMap.value = tex; uniforms.hasIds.value = 1;
    },
    /** Replace the 4K imagery with 8K once the page is running. Decoded off the main thread; any failure keeps the 4K. */
    async sharpen(base = 'textures/') {
      if (!renderer || renderer.capabilities.maxTextureSize < 8192 || typeof createImageBitmap === 'undefined') return false;
      for (const [key, file] of [['lightsMap', 'earth-lights-8k.jpg'], ['dayMap', 'earth-day-8k.jpg']]) {
        const r = await fetch(base + file); if (!r.ok || !/image/.test(r.headers.get('content-type') || '')) return false;
        const t = new THREE.Texture(await createImageBitmap(await r.blob(), { imageOrientation: 'flipY', colorSpaceConversion: 'none' }));
        t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = uniforms.dayMap.value.anisotropy;
        if (key === 'lightsMap') t.format = THREE.RedFormat;
        t.needsUpdate = true; renderer.initTexture(t);
        const old = uniforms[key].value; uniforms[key].value = t; old.dispose();
        if (key === 'lightsMap') uniforms.lightsSize.value.set(t.image.width, t.image.height);
        t.image.close?.();   // on the graphics card now
      }
      return true;
    },
    indexOf: (country) => countryList.indexOf(country),
    /** Lights of one country (or every country when null) on or off. */
    setLights(country, on) {
      if (!country) { for (let i = 0; i < countryList.length; i++) setState(i, 0, on ? 0 : 255); return; }
      const i = countryList.indexOf(country); if (i >= 0) setState(i, 0, on ? 0 : 255);
    },
    lightsOn: (country) => { const i = countryList.indexOf(country); return i < 0 || stateData[(((i + 1) >> 8) * 256 + ((i + 1) & 255)) * 4] === 0; },
    /** Highlight one country (or none). */
    highlight(country) {
      for (let i = 0; i < countryList.length; i++) setState(i, 1, 0);
      const i = country ? countryList.indexOf(country) : -1; if (i >= 0) setState(i, 1, 255);
    },
    set clouds(on) { uniforms.cloudsOn.value = on ? 1 : 0; },
    get clouds() { return uniforms.cloudsOn.value > 0; },
  };
}
