import * as THREE from 'three';

// Full-screen pass: bloom, then the optics (0 NORMAL, 1 NIGHT VISION, 2 THERMAL, 3 CRT).
// Bloom: bright parts of the frame are extracted at half resolution, blurred at quarter resolution in two
// separable passes, and added back. It costs four small extra draws per frame.
export const MODES = ['NORMAL', 'NVG', 'FLIR', 'CRT'];

const VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const brightFrag = /* glsl */`
  uniform sampler2D tex; uniform float threshold; varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tex, vUv).rgb;
    if (!(c.r + c.g + c.b < 1e4)) c = vec3(0.0);   // one invalid pixel would spread into a black square
    float l = max(c.r, max(c.g, c.b));
    gl_FragColor = vec4(c * smoothstep(threshold, threshold + 0.5, l), 1.0);
  }`;
const blurFrag = /* glsl */`
  uniform sampler2D tex; uniform vec2 dir; varying vec2 vUv;
  void main() {
    // 9-tap Gaussian folded into 5 bilinear samples
    vec3 c = texture2D(tex, vUv).rgb * 0.2270270270;
    c += texture2D(tex, vUv + dir * 1.3846153846).rgb * 0.3162162162;
    c += texture2D(tex, vUv - dir * 1.3846153846).rgb * 0.3162162162;
    c += texture2D(tex, vUv + dir * 3.2307692308).rgb * 0.0702702703;
    c += texture2D(tex, vUv - dir * 3.2307692308).rgb * 0.0702702703;
    gl_FragColor = vec4(c, 1.0);
  }`;

const frag = /* glsl */`
  uniform sampler2D tex; uniform sampler2D bloom; uniform float bloomGain; uniform float mode; uniform float time; uniform vec2 res; uniform float smoothEdges; uniform float sharpen;
  varying vec2 vUv;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  vec3 thermal(float t) {
    return clamp(vec3(
      smoothstep(0.25, 0.65, t) + smoothstep(0.85, 1.0, t),
      smoothstep(0.5, 0.95, t),
      smoothstep(0.0, 0.25, t) - smoothstep(0.35, 0.6, t) + smoothstep(0.9, 1.0, t)), 0.0, 1.0);
  }
  float luma(vec3 c) { return dot(min(c, 1.0), vec3(0.299, 0.587, 0.114)); }
  // FXAA: softens jagged edges in this one pass, far cheaper on dense screens than drawing every pixel four times
  vec3 scene(vec2 uv) {
    vec3 m = texture2D(tex, uv).rgb;
    if (smoothEdges < 0.5) return m;
    vec2 px = 1.0 / res;
    float a = luma(texture2D(tex, uv + vec2(-px.x, px.y)).rgb), b = luma(texture2D(tex, uv + px).rgb);
    float c = luma(texture2D(tex, uv - px).rgb), d = luma(texture2D(tex, uv + vec2(px.x, -px.y)).rgb), l = luma(m);
    float lo = min(l, min(min(a, b), min(c, d))), hi = max(l, max(max(a, b), max(c, d)));
    if (hi - lo < max(0.07, hi * 0.24)) return m;   // only real edges, so fine detail stays crisp
    vec2 dir = vec2(-((a + b) - (c + d)), (a + c) - (b + d));
    dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + max((a + b + c + d) * 0.03125, 0.0078)), -6.0, 6.0) * px;
    vec3 n = 0.5 * (texture2D(tex, uv - dir / 6.0).rgb + texture2D(tex, uv + dir / 6.0).rgb);
    vec3 w = n * 0.5 + 0.25 * (texture2D(tex, uv - dir * 0.5).rgb + texture2D(tex, uv + dir * 0.5).rgb);
    float lw = luma(w); return lw < lo || lw > hi ? n : w;
  }
  void main() {
    vec2 uv = vUv;
    if (mode > 2.5) { // CRT barrel
      vec2 c = uv - 0.5; uv = 0.5 + c * (1.0 + 0.08 * dot(c, c));
    }
    vec3 col = scene(uv);
    if (sharpen > 0.0) {   // contrast-limited sharpening, stronger when the scene is drawn below screen resolution
      vec2 px = 1.0 / res;
      vec3 a = texture2D(tex, uv + vec2(px.x, 0.0)).rgb, b = texture2D(tex, uv - vec2(px.x, 0.0)).rgb, c = texture2D(tex, uv + vec2(0.0, px.y)).rgb, d = texture2D(tex, uv - vec2(0.0, px.y)).rgb;
      vec3 lo = min(col, min(min(a, b), min(c, d))), hi = max(col, max(max(a, b), max(c, d)));
      col = clamp(col + (col - (a + b + c + d) * 0.25) * sharpen, lo, hi);
    }
    col += texture2D(bloom, uv).rgb * bloomGain;
    float lum = dot(col, vec3(0.299, 0.587, 0.114));
    float n = hash(uv * res + time);
    vec2 v = vUv - 0.5; float vig = 1.0 - dot(v, v) * 1.1;
    if (mode < 0.5) {
      col *= mix(0.82, 1.0, vig); col += (n - 0.5) * 0.018;
    } else if (mode < 1.5) {
      float g = pow(lum * 2.4, 0.8) + (n - 0.5) * 0.12;
      col = vec3(0.12, 1.0, 0.35) * g; col *= vig * vig;
      col += vec3(0.0, 0.05, 0.01);
    } else if (mode < 2.5) {
      col = thermal(clamp(pow(lum, 0.8) * 1.15 + (n - 0.5) * 0.04, 0.0, 1.0)) * mix(0.75, 1.0, vig);
    } else {
      float scan = 0.82 + 0.18 * sin(vUv.y * res.y * 1.4);
      vec3 sh = vec3(texture2D(tex, uv + vec2(0.0012, 0.0)).r, col.g, texture2D(tex, uv - vec2(0.0012, 0.0)).b);
      col = sh * scan * vig * 1.15 + (n - 0.5) * 0.03;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) col = vec3(0.0);
    }
    gl_FragColor = vec4(col, 1.0);
  }`;

export function createPost(renderer, { bloom = true, samples = 4 } = {}) {
  let scale = 1;   // the scene can be drawn smaller than the canvas; the last pass enlarges it
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, { samples, type: THREE.HalfFloatType });
  const rt = (div) => new THREE.WebGLRenderTarget(Math.max(1, size.x / div | 0), Math.max(1, size.y / div | 0), { type: THREE.HalfFloatType, depthBuffer: false });
  const half = rt(2), qa = rt(4), qb = rt(4);
  const quadScene = (material) => { const s = new THREE.Scene(); s.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)); return s; };
  const mat = (fragmentShader, uniforms) => new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader, depthTest: false, depthWrite: false });
  const uniforms = { tex: { value: target.texture }, bloom: { value: qb.texture }, bloomGain: { value: bloom ? 0.55 : 0 }, mode: { value: 0 }, time: { value: 0 }, res: { value: size.clone() }, smoothEdges: { value: samples ? 0 : 1 }, sharpen: { value: 0.35 } };
  const brightU = { tex: { value: target.texture }, threshold: { value: 0.82 } };
  const blurU = { tex: { value: half.texture }, dir: { value: new THREE.Vector2() } };
  const sBright = quadScene(mat(brightFrag, brightU)), sBlur = quadScene(mat(blurFrag, blurU)), sFinal = quadScene(mat(frag, uniforms));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const pass = (scene, to) => { renderer.setRenderTarget(to); renderer.render(scene, cam); };
  return {
    uniforms,
    get bloom() { return uniforms.bloomGain.value > 0; },
    set bloom(on) { uniforms.bloomGain.value = on ? 0.55 : 0; },
    get scale() { return scale; },
    set scale(v) { scale = v; uniforms.sharpen.value = 0.35 + (1 - Math.min(1, v)) * 1.6; this.resize(); },
    resize() {
      renderer.getDrawingBufferSize(size); size.multiplyScalar(scale).round(); target.setSize(size.x, size.y); uniforms.res.value.copy(size);
      half.setSize(Math.max(1, size.x / 2 | 0), Math.max(1, size.y / 2 | 0));
      qa.setSize(Math.max(1, size.x / 4 | 0), Math.max(1, size.y / 4 | 0)); qb.setSize(qa.width, qa.height);
    },
    render(mainScene, mainCam, t) {
      uniforms.time.value = t;
      renderer.setRenderTarget(target); renderer.render(mainScene, mainCam);
      if (uniforms.bloomGain.value > 0) {
        pass(sBright, half);
        blurU.tex.value = half.texture; blurU.dir.value.set(1 / qa.width, 0); pass(sBlur, qa);
        blurU.tex.value = qa.texture; blurU.dir.value.set(0, 1 / qb.height); pass(sBlur, qb);
        blurU.tex.value = qb.texture; blurU.dir.value.set(2 / qa.width, 0); pass(sBlur, qa);
        blurU.tex.value = qa.texture; blurU.dir.value.set(0, 2 / qb.height); pass(sBlur, qb);
      }
      pass(sFinal, null);
    },
  };
}
