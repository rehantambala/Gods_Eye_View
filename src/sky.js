// The Sun and Moon in the scene, at their computed places.
//   Moon  true size, distance, orientation and lighting; NASA LRO imagery and relief; earthshine on the
//         dark side; reddens in the Earth's shadow during a lunar eclipse
//   Sun   true angular size with limb darkening. Its glare grows as it clears the Earth or the Moon.
import * as THREE from 'three';
import { MOON_R, sunScene, moonScene, moonAxes, toScene, sidereal } from './astro.js';
import moonUrl from './textures/moon.jpg';
import heightUrl from './textures/moon-height.jpg';

const SUN_ANG = 0.00465;                 // angular radius of the Sun, radians
const FAR = 90;                          // the Sun is drawn at this distance from the camera, beyond the Moon
const vert = 'varying vec3 vP; varying vec2 vUv; varying vec3 vW; void main() { vP = normalize(position); vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }';
const moonFrag = /* glsl */`
  uniform sampler2D map; uniform sampler2D height; uniform vec3 sunL; uniform vec3 earthL; uniform vec3 eyeL; uniform vec3 sunW;
  varying vec3 vP; varying vec2 vUv; varying vec3 vW;
  void main() {
    vec3 n = normalize(vP), e = normalize(vec3(-n.z, 0.0, n.x) * -1.0 + vec3(1e-6, 0.0, 0.0)), no = cross(n, e);
    vec2 t = vec2(1.0 / 1024.0, 1.0 / 512.0);
    float hx = texture2D(height, vUv + vec2(t.x, 0.0)).r - texture2D(height, vUv - vec2(t.x, 0.0)).r;
    float hy = texture2D(height, vUv + vec2(0.0, t.y)).r - texture2D(height, vUv - vec2(0.0, t.y)).r;
    vec3 b = normalize(n - (e * hx / max(0.2, length(n.xz)) + no * hy) * 2.4);
    vec3 v = normalize(eyeL - n);
    // Lommel-Seeliger: dusty ground is as bright at the edge of a full Moon as in the middle
    float m0 = max(dot(b, sunL), 0.0) * smoothstep(-0.02, 0.06, dot(n, sunL)), m = max(dot(n, v), 0.05);
    vec3 ground = texture2D(map, vUv).rgb; ground = pow(ground, vec3(1.35)) * 1.15;
    vec3 col = ground * 1.45 * m0 / (m0 + m + 0.02);
    // the Earth's shadow: distance of this point from the axis, in Earth radii
    float along = dot(vW, sunW), off = length(vW - sunW * along);
    if (along < 0.0) {
      float umbra = 1.01 + along * 0.00461, penumbra = 1.01 - along * 0.0047;
      float light = smoothstep(umbra, penumbra, off), deep = 1.0 - smoothstep(umbra * 0.94, umbra * 1.03, off);
      col = mix(col * max(light, 0.04), ground * m0 * vec3(0.34, 0.09, 0.035), deep);
    }
    // earthshine: strongest at new Moon, when the Earth seen from the Moon is full
    col += ground * vec3(0.55, 0.72, 1.0) * 0.035 * max(dot(b, earthL), 0.0) * (0.5 - 0.5 * dot(earthL, sunL));
    gl_FragColor = vec4(col, 1.0);
  }`;
const sunVert = 'varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }';
const discFrag = 'uniform vec3 tint; varying vec2 vUv; void main() { float r = length(vUv); if (r > 1.0) discard; float mu = sqrt(1.0 - r * r); gl_FragColor = vec4(tint * (0.4 + 0.6 * mu) * 9.0, smoothstep(1.0, 0.94, r)); }';
const glareFrag = /* glsl */`
  uniform float power; uniform vec3 tint; varying vec2 vUv;
  void main() {
    float r = length(vUv), edge = smoothstep(1.0, 0.35, r), a = atan(vUv.y, vUv.x);
    float g = 0.0022 / (r * r + 0.0012) + 0.055 * exp(-r * 5.0);
    float rays = pow(abs(cos(a * 3.0 + 0.4)), 60.0) * 0.10 * exp(-r * 6.0) + pow(abs(cos(a * 7.0)), 40.0) * 0.03 * exp(-r * 8.0);
    gl_FragColor = vec4(tint * (g + rays) * edge * power, 1.0);
  }`;

export function createSky(scene, globe) {
  const load = (url) => { const t = new THREE.TextureLoader().load(url); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping; return t; };
  const v3 = () => ({ value: new THREE.Vector3(1, 0, 0) });
  const mu = { map: { value: load(moonUrl) }, height: { value: load(heightUrl) }, sunL: v3(), earthL: v3(), eyeL: v3(), sunW: v3() };
  const moon = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), new THREE.ShaderMaterial({ uniforms: mu, vertexShader: vert, fragmentShader: moonFrag }));
  moon.scale.setScalar(MOON_R); moon.frustumCulled = false; scene.add(moon);
  const tint = { value: new THREE.Color(1, 0.96, 0.9) }, power = { value: 1 };
  const quad = (half, frag, uniforms, extra) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(2 * half, 2 * half), new THREE.ShaderMaterial({ uniforms, vertexShader: sunVert, fragmentShader: frag, transparent: true, depthWrite: false, ...extra })); m.frustumCulled = false; scene.add(m); return m; };
  const disc = quad(Math.tan(SUN_ANG) * FAR, discFrag, { tint }, {}); disc.renderOrder = -1;
  const glare = quad(Math.tan(0.3) * FAR, glareFrag, { tint, power }, { blending: THREE.AdditiveBlending, depthTest: false }); glare.renderOrder = 20;

  const sun = new THREE.Vector3(1, 0, 0), pos = new THREE.Vector3(60, 0, 0), q = new THREE.Quaternion(), basis = new THREE.Matrix4(), tmp = new THREE.Vector3();
  let gst = 0, clear = 1;
  /** How much of the Sun is clear of a ball, 0 to 1, as seen from the camera; and how close it is to the edge. */
  const beyond = (cam, centre, radius) => {
    tmp.copy(centre).sub(cam); const d = tmp.length(); if (d <= radius) return 0;
    return THREE.MathUtils.clamp((tmp.angleTo(sun) - Math.asin(radius / d) + SUN_ANG) / (2 * SUN_ANG), 0, 1);
  };
  return {
    moon, sun, position: pos, get gst() { return gst; }, get sunClear() { return clear; },
    place(date) {
      gst = sidereal(date); sun.set(...sunScene(date)); pos.set(...moonScene(date));
      const [x, y, z] = moonAxes(date).map((a) => new THREE.Vector3(...toScene(a, gst)));
      basis.makeBasis(x, z, y.negate()); q.setFromRotationMatrix(basis);
      moon.position.copy(pos); moon.quaternion.copy(q);
      globe.uniforms.sunDir.value.copy(sun); globe.uniforms.moonPos.value.copy(pos);
      globe.stars.rotation.y = (-gst * Math.PI) / 180;    // the sky turns once a sidereal day
    },
    /** Everything that depends on where the camera is; call once the camera has moved. */
    face(camera) {
      const cam = camera.position, inv = q.clone().invert();
      mu.sunW.value.copy(sun); mu.sunL.value.copy(sun).applyQuaternion(inv); mu.earthL.value.copy(pos).negate().normalize().applyQuaternion(inv);
      mu.eyeL.value.copy(cam).sub(pos).applyQuaternion(inv).divideScalar(MOON_R);
      for (const m of [disc, glare]) { m.position.copy(cam).addScaledVector(sun, FAR); m.quaternion.copy(camera.quaternion); }
      globe.stars.position.copy(cam);
      const e = beyond(cam, globe.group.position, 1); clear = e * beyond(cam, pos, MOON_R);
      // through the last sliver of atmosphere the light turns amber
      const d = cam.length(), low = d > 1 ? 1 - THREE.MathUtils.smoothstep(tmp.copy(cam).negate().angleTo(sun) - Math.asin(1 / d), 0, 0.03) : 0;
      tint.value.setRGB(1, 0.96 - 0.32 * low, 0.9 - 0.62 * low);
      power.value += (clear * (1 + 0.6 * low) - power.value) * 0.25; glare.visible = power.value > 0.004;
    },
  };
}

/** The Moon as it looks from the Earth now, north up: real map, real shadow line. */
export function drawMoonDisc(cv, image, phase, dpr = 1) {
  if (!image || !image.width) return false;
  const S = Math.round(cv.clientWidth * dpr) || 200, D = Math.PI / 180; cv.width = cv.height = S;
  const src = document.createElement('canvas'); src.width = 512; src.height = 256;
  const sg = src.getContext('2d'); sg.drawImage(image, 0, 0, 512, 256); const tex = sg.getImageData(0, 0, 512, 256).data;
  const g = cv.getContext('2d'), out = g.createImageData(S, S), R = S / 2 - 1;
  const dir = ({ lon, lat }) => [Math.cos(lat * D) * Math.cos(lon * D), Math.cos(lat * D) * Math.sin(lon * D), Math.sin(lat * D)];
  const f = dir(phase.subEarth), s = dir(phase.subSun), lo = phase.subEarth.lon * D, la = phase.subEarth.lat * D;
  const r = [-Math.sin(lo), Math.cos(lo), 0], u = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const a = (x + 0.5 - S / 2) / R, b = -(y + 0.5 - S / 2) / R, h = a * a + b * b; if (h > 1) continue;
    const c = Math.sqrt(1 - h), p = [0, 1, 2].map((i) => f[i] * c + r[i] * a + u[i] * b), m0 = Math.max(0, p[0] * s[0] + p[1] * s[1] + p[2] * s[2]);
    const tx = Math.min(511, ((Math.atan2(p[1], p[0]) / (2 * Math.PI) + 0.5) * 512) | 0), ty = Math.min(255, ((0.5 - Math.asin(Math.max(-1, Math.min(1, p[2]))) / Math.PI) * 256) | 0);
    const k = (ty * 512 + tx) * 4, o = (y * S + x) * 4, l = 0.05 + (2.1 * m0) / (m0 + c + 0.05);
    out.data[o] = tex[k] * l; out.data[o + 1] = tex[k + 1] * l; out.data[o + 2] = tex[k + 2] * l * 1.02; out.data[o + 3] = 255 * Math.min(1, (1 - Math.sqrt(h)) * R + 0.3);
  }
  g.putImageData(out, 0, 0); return true;
}
