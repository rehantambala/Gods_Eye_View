import * as THREE from 'three';

// GPU point layer. Each point has position, colour, a relative size and a screen-space heading.
// Marker size follows camera distance between minPx and maxPx, so the globe stays legible from orbit
// and objects grow as you zoom in.
// shape: 0 = soft dot (satellites), 1 = arrowhead (aircraft), 2 = hull (ships)
const vert = /* glsl */`
  attribute vec3 color; attribute float size; attribute float angle;
  uniform float k; uniform float minPx; uniform float maxPx; uniform float dpr; uniform vec3 sunDir; uniform float shadow; uniform float shape;
  varying vec3 vColor; varying float vAngle; varying float vOn; varying float vLit; varying float vPx;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(k / -mv.z, minPx, maxPx) * size * dpr;
    vPx = max(gl_PointSize, 1.0); vColor = color; vAngle = 0.0;
    if (shape > 0.5) {
      // angle is a compass heading: step along it on the ground and see which way that points on the screen
      vec3 up = normalize(position), east = normalize(cross(vec3(0.0, 1.0, 1e-5), up)), north = cross(up, east);
      vec4 q = projectionMatrix * modelViewMatrix * vec4(position + (north * cos(angle) + east * sin(angle)) * 0.005, 1.0);
      vec2 d = q.xy / q.w - gl_Position.xy / gl_Position.w;
      vAngle = atan(d.x * projectionMatrix[1][1] / projectionMatrix[0][0], d.y);
    }
    vOn = size > 0.0 ? 1.0 : 0.0;
    // satellites inside Earth's cylindrical shadow are not lit by the Sun, so they are drawn dimmer
    vec3 s = normalize(sunDir); float along = dot(position, s);
    float inShadow = step(along, 0.0) * (1.0 - smoothstep(0.985, 1.015, length(position - along * s)));
    vLit = mix(1.0, 0.32, inShadow * shadow);
  }`;
const frag = /* glsl */`
  uniform float shape; uniform float fade; varying vec3 vColor; varying float vAngle; varying float vOn; varying float vLit; varying float vPx;
  // signed distance to a capsule and to a convex triangle, for edges that are smooth at any size
  float capsule(vec2 p, vec2 a, vec2 b, float r) { vec2 q = p - a, d = b - a; return length(q - d * clamp(dot(q, d) / dot(d, d), 0.0, 1.0)) - r; }
  float wing(vec2 p, float root, float tip, float span, float chord) {   // swept pair of wings, mirrored in x
    float t = clamp(abs(p.x) / span, 0.0, 1.0), lead = mix(root, tip, t);
    return max(max(p.y - lead, lead - chord * (1.0 - 0.62 * t) - p.y) * 0.8, abs(p.x) - span);
  }
  void main() {
    if (vOn < 0.5) discard;
    float aa = 0.9 / vPx;
    vec2 p = gl_PointCoord - 0.5; p.y = -p.y;
    float c = cos(vAngle), s = sin(vAngle);
    p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
    float a;
    if (shape < 0.5) {
      // bright core with a soft halo; drawn additively, so dense constellations glow
      float d2 = dot(p, p);
      a = exp(-d2 * 70.0) * 0.9 + exp(-d2 * 14.0) * 0.22 * vLit;
      a *= smoothstep(0.25, 0.18, d2);
    } else if (shape < 1.5) {
      // far away a swept arrowhead, near enough to read a small airliner; both point +y
      float body = max((abs(p.x) - (0.46 - p.y) * 0.62) * 0.85, -0.42 - p.y);
      float notch = max((abs(p.x) - (-0.12 - p.y) * 1.1) * 0.67, p.y + 0.12);
      float arrow = max(body, -notch);
      float plane = min(capsule(p, vec2(0.0, 0.38), vec2(0.0, -0.36), 0.062), min(wing(p, 0.14, -0.12, 0.45, 0.2), wing(p, -0.27, -0.38, 0.18, 0.11)));
      float d = mix(arrow, plane, smoothstep(17.0, 21.0, vPx));
      a = smoothstep(aa, -aa, d);
    } else {
      // hull: pointed bow, square stern, with a light rim so vessels stand out against dark water
      float w = 0.22;
      float edge = w * min(1.0, (0.46 - p.y) * 2.6);
      float d = max((abs(p.x) - edge) * (p.y > 0.08 ? 0.87 : 1.0), max(-0.42 - p.y, p.y - 0.46));
      a = smoothstep(aa, -aa, d);
      float rim = smoothstep(-0.07 - aa, -0.07 + aa, d);
      if (a < 0.02) discard;
      gl_FragColor = vec4(mix(vColor, vec3(1.0), rim * 0.55), a * fade); return;
    }
    if (a < 0.02) discard;
    vec3 col = shape < 0.5 ? mix(vec3(dot(vColor, vec3(0.33))), vColor, 0.6 + 0.4 * vLit) * vLit : vColor;
    gl_FragColor = vec4(col, min(a, 1.0) * fade);
  }`;

export function createLayer(scene, capacity, shape, { k = 14, minPx = 2, maxPx = 12, order = 1, additive = false, sunDir = null } = {}) {
  const geom = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const color = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const size = new THREE.BufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
  const angle = new THREE.BufferAttribute(new Float32Array(capacity), 1).setUsage(THREE.DynamicDrawUsage);
  geom.setAttribute('position', position); geom.setAttribute('color', color);
  geom.setAttribute('size', size); geom.setAttribute('angle', angle);
  geom.setDrawRange(0, 0);
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 20);
  const uniforms = { k: { value: k }, minPx: { value: minPx }, maxPx: { value: maxPx }, dpr: { value: 1 }, shape: { value: shape }, fade: { value: 1 }, sunDir: sunDir || { value: new THREE.Vector3(1, 0, 0) }, shadow: { value: sunDir ? 1 : 0 } };
  const mat = new THREE.ShaderMaterial({ uniforms, vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
  const points = new THREE.Points(geom, mat);
  points.renderOrder = order; points.frustumCulled = false;
  scene.add(points);
  return {
    points, capacity, count: 0, uniforms, positions: position.array, sizes: size.array, colors: color.array,
    set(i, xyz, rgb, sz, ang = 0) {
      const p = position.array, c = color.array, j = i * 3;
      p[j] = xyz[0]; p[j + 1] = xyz[1]; p[j + 2] = xyz[2];
      c[j] = rgb[0]; c[j + 1] = rgb[1]; c[j + 2] = rgb[2];
      size.array[i] = sz; angle.array[i] = ang;
    },
    /** Position only, for layers whose colours change rarely. */
    setPos(i, xyz) { const p = position.array, j = i * 3; p[j] = xyz[0]; p[j + 1] = xyz[1]; p[j + 2] = xyz[2]; },
    setStyle(i, rgb, sz) { const c = color.array, j = i * 3; c[j] = rgb[0]; c[j + 1] = rgb[1]; c[j + 2] = rgb[2]; size.array[i] = sz; },
    /** what: 'all', or 'pos' when only positions changed (saves re-uploading colours and sizes). */
    commit(n, what = 'all') {
      this.count = n; geom.setDrawRange(0, n);
      position.needsUpdate = true;
      if (what === 'all') color.needsUpdate = size.needsUpdate = angle.needsUpdate = true;
    },
    setDpr(v) { uniforms.dpr.value = v; },
    get visible() { return points.visible; },
    set visible(v) { points.visible = v; },
  };
}

const hex = (h) => [((h >> 16) & 255) / 255, ((h >> 8) & 255) / 255, (h & 255) / 255];
// Palette for markers over real imagery: satellites cool and pale, aircraft warm, vessels cyan-green;
// coral marks what is selected or found.
export const COLORS = {
  station: hex(0xfff0c8), science: hex(0xf6e2b0), starlink: hex(0xbcd8ff), oneweb: hex(0xa8c2ff),
  comms: hex(0xc8b8ff), nav: hex(0x9ee6d8), geo: hex(0xf0b8e8), eo: hex(0x9ed8ff), weather: hex(0x9ed8ff),
  military: hex(0xffa98c), debris: hex(0x7d8894), other: hex(0xdde8f2), highlight: hex(0xff9a62),
  aircraft: hex(0xffd38a), aircraftLow: hex(0xffa860), ship: hex(0x7fe3c6), tanker: hex(0xffa294), selected: hex(0xffffff),
};
export const CSS_COLORS = Object.fromEntries(Object.entries(COLORS).map(([k, [r, g, b]]) => [k, `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`]));
