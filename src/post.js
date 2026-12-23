import * as THREE from 'three';
import { VOL_H } from './gi.js';
import { COLORS, FOG_DENSITY, MOON_DIR, MIST } from './config.js';
import { MIDDLE, PRESETS, gradeMatrix } from './grade.js';

/*
  Everything after the scene is drawn, in four steps:

  1. The scene, in HDR with 4x MSAA, keeping its depth.
  2. Mist, at a quarter of the resolution. Each view ray is marched through the air as far as
     the surface it hits, and at every step it picks up the light the baker found there (the
     probe grids in gi.js): the glow of nearby bulbs, the blue of the sky, and the moon where
     the trees let it through. So the halo round a lit tree and the shafts of moonlight between
     trunks are the path-traced light itself, seen in the air. The scene's own fog does the
     dimming with distance; this pass only adds light.
  3. Bloom: a chain of half-size copies, blurred on the way down and again on the way up,
     which gives round, smooth glows of every width.
  4. One final pass puts these together, tone maps (AgX), grades and dithers.
*/

const VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const VOL_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
precision highp sampler3D;
in vec2 vUv;
out vec4 o0;
uniform sampler2D tDepth, tGITop, tGIV0;
uniform sampler3D tNoise;
uniform mat4 uInvProj, uCamW;
uniform vec3 uCam, uGIOrigin, uGIVolDim, uMoonDirW, uMoonE, uShift;
uniform vec4 uGIBox;
uniform vec2 uGIVolTiles;
uniform float uGILmLen, uTime, uFogD, uMist, uGround, uGIShadeOn;
uniform highp sampler2DShadow tGIMoon;
uniform mat4 uGIMoonM;
const float MAXD = 105.0;
void main() {
  float z = texture(tDepth, vUv).r;
  vec4 vp = uInvProj * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  vec3 v = vp.xyz / vp.w;
  float dist = length(v);
  vec3 d = mat3(uCamW) * (v / dist);
  o0 = vec4(0.0, 0.0, 0.0, min(dist, 400.0));
  // the stretch of the ray inside this section's box
  vec2 org = uCam.xz - uGIOrigin.xz - uGIBox.xy;
  vec2 inv = 1.0 / (abs(d.xz) + 1e-6) * mix(vec2(-1.0), vec2(1.0), step(0.0, d.xz));
  vec2 a = -org * inv, b = (uGIBox.zw - org) * inv;
  float t0 = max(max(min(a.x, b.x), min(a.y, b.y)), 0.3);
  float t1 = min(min(max(a.x, b.x), max(a.y, b.y)), min(dist, MAXD));
  if (d.y > 0.0) t1 = min(t1, 24.0 / d.y);
  if (t1 <= t0) return;
  float n = clamp(ceil((t1 - t0) / 1.6), 4.0, 36.0), dt = (t1 - t0) / n;
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float jl = fract(jit * 7.0 + 0.37);
  float cm = dot(d, uMoonDirW);
  float g = 0.55, ph = (1.0 - g * g) / (12.566 * pow(1.0 + g * g - 2.0 * g * cm, 1.5));
  vec3 sum = vec3(0.0);
  for (float i = 0.0; i < 36.0; i++) {
    if (i >= n) break;
    float t = t0 + (i + jit) * dt;
    vec3 p = uCam + d * t;
    vec2 uv = (p.xz - uGIOrigin.xz - uGIBox.xy) / uGIBox.zw;
    vec4 tp = textureLod(tGITop, uv, 0.0);
    if (tp.w < 0.99 || tp.y < 0.0 || tp.y >= uGILmLen) continue;   // another section's stretch of air
    float h = p.y - tp.x;
    if (h < 0.0 || h > ${(VOL_H * 1.15).toFixed(1)}) continue;
    // thin haze everywhere, and a low, slowly drifting mist over the snow
    vec3 q = p + uShift;
    float n1 = textureLod(tNoise, vec3(q.xz - vec2(uTime * 0.32, uTime * 0.24), h * 2.0 + uTime * 0.12).xzy / 64.0, 0.0).r;
    float n2 = textureLod(tNoise, vec3(q.xz - vec2(uTime * 0.55, uTime * 0.35), h * 2.0 - uTime * 0.1).xzy / 16.0, 0.0).r;
    float lump = smoothstep(0.38, 0.72, n1 * 0.65 + n2 * 0.35);
// it gathers in banks some tens of metres across, deep in one place and hardly there in another
    float bank = smoothstep(0.36, 0.66, textureLod(tNoise, vec3(q.x - uTime * 0.18, 13.0, q.z - uTime * 0.13) / 128.0, 0.0).r);
    float sig = uMist * (exp(-h / 9.0) * (0.45 + 0.75 * lump + 0.35 * bank) + uGround * lump * (0.35 + 1.5 * bank) * exp(-h / (0.45 + 1.3 * bank)));
    float l = clamp(h / ${VOL_H.toFixed(1)} * uGIVolDim.z - 0.5, 0.0, uGIVolDim.z - 1.0);
    float ly = min(floor(l + jl), uGIVolDim.z - 1.0);
    vec2 c = clamp(uv, 0.5 / uGIVolDim.xy, 1.0 - 0.5 / uGIVolDim.xy);
    vec4 v0 = textureLod(tGIV0, (vec2(mod(ly, uGIVolTiles.x), floor(ly / uGIVolTiles.x)) + c) / uGIVolTiles, 0.0);
    float fog = uFogD * t;
    // The moon's shafts: near the trail by the true shapes of the trees and houses, as seen from the
    // moon (shade.js). Elsewhere by the probes, which blur the edges, so those are sharpened again.
    float beam = smoothstep(0.12, 0.8, v0.a);
    vec3 m = (uGIMoonM * vec4(p - uGIOrigin, 1.0)).xyz;
    float known = uGIShadeOn * (1.0 - smoothstep(0.86, 1.0, max(abs(m.x), abs(m.y))));
    if (known > 0.0) beam = mix(beam, mix(0.42, 1.0, texture(tGIMoon, m * 0.5 + 0.5)) * (0.35 + 0.65 * beam), known);   // light strays into the shadows
    sum += sig * (v0.rgb + beam * uMoonE * ph) * exp(-fog * fog) * dt * smoothstep(MAXD, MAXD * 0.7, t);
  }
  o0.rgb = sum;
}`;

// smooths the march's grain, without smearing light across the edge of a tree
const BLUR_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o0;
uniform sampler2D tSrc;
uniform vec2 uPx;
void main() {
  vec4 c = texture(tSrc, vUv);
  vec3 s = vec3(0.0); float w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec4 t = texture(tSrc, vUv + vec2(x, y) * uPx);
    float k = exp(-float(x * x + y * y) * 0.16) / (0.02 + abs(t.a - c.a) / (c.a + 1.0));
    s += t.rgb * k; w += k;
  }
  o0 = vec4(s / w, c.a);
}`;

const VOL_AT = /* glsl */ `
uniform sampler2D tVol, tDepth;
uniform vec2 uVolPx;
uniform vec2 uProjZ;      // turns depth into distance along the view axis
uniform vec2 uTan;
vec3 volAt(vec2 uv) {
  float z = texture(tDepth, uv).r * 2.0 - 1.0;
  float vz = uProjZ.y / (z + uProjZ.x);
  float dist = min(vz * length(vec3((uv * 2.0 - 1.0) * uTan, 1.0)), 400.0);
  vec2 g = uv / uVolPx - 0.5, i = floor(g), f = g - i;
  vec3 s = vec3(0.0); float w = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 o = vec2(k & 1, k >> 1);
    vec4 t = texture(tVol, (i + o + 0.5) * uVolPx);
    vec2 b = mix(1.0 - f, f, o);
    float q = (b.x * b.y + 1e-3) / (0.02 + abs(t.a - dist) / (dist + 1.0));
    s += t.rgb * q; w += q;
  }
  return s / w;
}`;

// the first half-size copy: weighted against single hot pixels, so small bulbs do not shimmer
const FIRST_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o0;
uniform sampler2D tSrc;
uniform vec2 uPx;
uniform float uKnee;
void main() {
  vec3 s = vec3(0.0); float w = 0.0;
  for (int k = 0; k < 9; k++) {
    vec2 o = vec2(k % 3 - 1, k / 3 - 1);
    vec3 c = min(texture(tSrc, vUv + o * uPx * 1.35).rgb, vec3(40.0));
    float m = max(c.r, max(c.g, c.b));
    c *= smoothstep(uKnee * 0.35, uKnee * 1.7, m);
    float q = (o.x == 0.0 ? 2.0 : 1.0) * (o.y == 0.0 ? 2.0 : 1.0) / (1.0 + 0.12 * m);
    s += c * q; w += q;
  }
  o0 = vec4(s / w, 1.0);
}`;
const DOWN_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o0;
uniform sampler2D tSrc;
uniform vec2 uPx;
vec3 S(float x, float y) { return texture(tSrc, vUv + vec2(x, y) * uPx).rgb; }
void main() {
  vec3 c = S(0.0, 0.0) * 0.125;
  c += (S(-1.0, -1.0) + S(1.0, -1.0) + S(-1.0, 1.0) + S(1.0, 1.0)) * 0.125;
  c += (S(-2.0, 0.0) + S(2.0, 0.0) + S(0.0, -2.0) + S(0.0, 2.0)) * 0.0625;
  c += (S(-2.0, -2.0) + S(2.0, -2.0) + S(-2.0, 2.0) + S(2.0, 2.0)) * 0.03125;
  o0 = vec4(c, 1.0);
}`;
const UP_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o0;
uniform sampler2D tSrc;
uniform vec2 uPx;
uniform float uGain;
void main() {
  vec3 s = vec3(0.0);
  for (int k = 0; k < 9; k++) {
    vec2 o = vec2(k % 3 - 1, k / 3 - 1);
    s += texture(tSrc, vUv + o * uPx).rgb * (o.x == 0.0 ? 2.0 : 1.0) * (o.y == 0.0 ? 2.0 : 1.0);
  }
  o0 = vec4(s / 16.0 * uGain, 1.0);
}`;

const FINAL_FRAG = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 o0;
uniform sampler2D tScene, tBloom;
uniform vec2 uBloomPx;
uniform float uTime, uAspect, uExposure, uBloom, uGrain;
uniform mat3 uTint;    // the grade's colours (see grade.js)
uniform vec3 uGrade;   // contrast, the brightness it leaves alone, and strength of colour
${VOL_AT}
// Troy Sobotka's AgX, in Benjamin Wrensch's fit. Like film, it lets a light pale toward white as
// it grows brighter, without its hue sliding: with the ACES curve orange went yellow, and the
// blue of the night violet.
vec3 agx(vec3 c) {
  c = mat3(0.842479, 0.0423282, 0.0423757, 0.0784336, 0.878469, 0.0784336, 0.0792237, 0.0791661, 0.879143) * c;
  c = clamp((log2(max(c, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = c * c, x4 = x2 * x2;
  c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = l + (c - l) * uGrade.z;
  c = mat3(1.19688, -0.0528969, -0.0529716, -0.0980209, 1.1519, -0.0980435, -0.0990297, -0.0989612, 1.15107) * c;
  return pow(clamp(c, 0.0, 1.0), vec3(2.2));
}
void main() {
  vec3 c = texture(tScene, vUv).rgb + volAt(vUv);
  vec3 b = vec3(0.0);
  for (int k = 0; k < 4; k++) b += texture(tBloom, vUv + (vec2(k & 1, k >> 1) - 0.5) * uBloomPx).rgb * 0.25;
  c += b * uBloom;
  vec2 d = vUv - 0.5; d.x *= uAspect;
  c *= 1.0 - 0.5 * smoothstep(0.35, 1.15, length(d));
  // Contrast, by brightness alone so colours keep their hue: shadows sink and pools of light
  // stand out. It eases off in the highlights, which the tone curve then rolls away.
  float y = max(dot(c, vec3(0.2126, 0.7152, 0.0722)) / uGrade.y, 1e-4);
  c *= pow(min(y, 4.0), uGrade.x - 1.0);
  c = max(uTint * c, 0.0);
  c = agx(c * uExposure);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float n = fract(sin(dot(gl_FragCoord.xy + fract(uTime * 7.13) * vec2(91.7, 37.3), vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) * uGrain;   // grain, which also hides banding in the dark gradients
  o0 = vec4(c, 1.0);
}`;

// A block of smooth noise that repeats in every direction, for the drifting mist.
function noise3D(n = 32) {
  const h = new Float32Array(n * n * n);
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (const [cells, amp] of [[4, 0.55], [8, 0.3], [16, 0.15]]) {
    const g = Float32Array.from({ length: cells ** 3 }, rnd), k = cells / n;
    const at = (x, y, z) => g[((z % cells) * cells + (y % cells)) * cells + (x % cells)];
    const sm = (t) => t * t * (3 - 2 * t);
    for (let z = 0, i = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n; x++, i++) {
      const X = Math.floor(x * k), Y = Math.floor(y * k), Z = Math.floor(z * k);
      const u = sm(x * k - X), v = sm(y * k - Y), w = sm(z * k - Z);
      const l = (a, b, t) => a + (b - a) * t;
      h[i] += amp * l(
        l(l(at(X, Y, Z), at(X + 1, Y, Z), u), l(at(X, Y + 1, Z), at(X + 1, Y + 1, Z), u), v),
        l(l(at(X, Y, Z + 1), at(X + 1, Y, Z + 1), u), l(at(X, Y + 1, Z + 1), at(X + 1, Y + 1, Z + 1), u), v), w);
    }
  }
  const t = new THREE.Data3DTexture(Uint8Array.from(h, (v) => Math.max(0, Math.min(255, v * 255))), n, n, n);
  t.format = THREE.RedFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

const BLOOM_LEVELS = 7;
const VOL_DIV = 4;
const BLOOM = 0.16, GRAIN = 0.014;

export function makePost(renderer, scene, camera, kit, track) {
  const hdr = (o = {}) => new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, ...o });
  const depth = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
  const sceneRT = hdr({ samples: 4, depthBuffer: true, depthTexture: depth });
  const vol = hdr(), volB = hdr();
  const chain = Array.from({ length: BLOOM_LEVELS }, () => hdr());
  const mat = (frag, uniforms, o = {}) => new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader: frag, uniforms,
    depthTest: false, depthWrite: false, ...o,
  });
  const v2 = () => ({ value: new THREE.Vector2() });
  const GI_KEYS = ['tGITop', 'tGIV0', 'uGIBox', 'uGIOrigin', 'uGIVolDim', 'uGIVolTiles', 'uGILmLen', 'uMoonDirW', 'uMoonE', 'tGIMoon', 'uGIMoonM', 'uGIShadeOn'];
  const mVol = mat(VOL_FRAG, {
    tDepth: { value: depth }, tNoise: { value: noise3D() }, uInvProj: { value: camera.projectionMatrixInverse },
    uCamW: { value: camera.matrixWorld }, uCam: { value: camera.position }, uShift: kit.U.uSpkShift,
    uTime: kit.U.uTime, uFogD: { value: FOG_DENSITY }, uMist: { value: MIST.density }, uGround: { value: MIST.ground },
    ...Object.fromEntries(GI_KEYS.map((k) => [k, { value: null }])),
  }, {
    // sections add up; alpha keeps the distance to the surface
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
  });
  const mBlur = mat(BLUR_FRAG, { tSrc: { value: vol.texture }, uPx: v2() });
  const volU = { tVol: { value: volB.texture }, tDepth: { value: depth }, uVolPx: v2(), uProjZ: v2(), uTan: v2() };
  const mFirst = mat(FIRST_FRAG, { tSrc: { value: sceneRT.texture }, uPx: v2(), uKnee: { value: 0.75 } });
  const mDown = mat(DOWN_FRAG, { tSrc: { value: null }, uPx: v2() });
  const mUp = mat(UP_FRAG, { tSrc: { value: null }, uPx: v2(), uGain: { value: 1 } }, {
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  });
  const mFinal = mat(FINAL_FRAG, {
    tScene: { value: sceneRT.texture }, tBloom: { value: chain[0].texture }, uBloomPx: v2(), ...volU,
    uTime: { value: 0 }, uAspect: { value: 1 }, uBloom: { value: BLOOM }, uGrain: { value: GRAIN },
    uExposure: { value: PRESETS[0].exposure }, uGrade: { value: new THREE.Vector3(PRESETS[0].contrast, MIDDLE, PRESETS[0].colour) }, uTint: { value: gradeMatrix(PRESETS[0]) },
  });

  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(tri, null), qs = new THREE.Scene(), qc = new THREE.Camera();
  quad.frustumCulled = false;
  qs.add(quad);
  const draw = (m, target) => { quad.material = m; renderer.setRenderTarget(target); renderer.render(qs, qc); };
  const black = new THREE.Color(0), old = new THREE.Color();

  return {
    sceneRT, uniforms: { mist: mVol.uniforms, final: mFinal.uniforms, first: mFirst.uniforms },
    programs: [mVol, mBlur, mFirst, mDown, mUp, mFinal], quadScene: qs, quad, quadCam: qc,
    // how the picture is finished (grade.js), and how thick the glow, the grain and the mist are,
    // where 1 is as designed
    setLook(g, u = mFinal.uniforms) {
      u.uExposure.value = g.exposure;
      u.uGrade.value.set(g.contrast, MIDDLE, g.colour);
      u.uTint.value.copy(g.tint);
      u.uBloom.value = BLOOM * (g.glow ?? 1);
      u.uGrain.value = GRAIN * (g.grain ?? 1);
      if (g.mist !== undefined) mVol.uniforms.uMist.value = MIST.density * g.mist;
    },
    // The last frame, small, as each of these grades would finish it: rows of pixels, one picture
    // after the other.
    async preview(grades) {
      const u = mFinal.uniforms, h = 108, w = Math.max(48, Math.min(320, Math.round(h * u.uAspect.value))), n = grades.length;
      const rt = new THREE.WebGLRenderTarget(w, h * n, { depthBuffer: false }), auto = renderer.autoClear;
      const was = { exposure: u.uExposure.value, contrast: u.uGrade.value.x, colour: u.uGrade.value.z, tint: u.uTint.value.clone(), glow: u.uBloom.value / BLOOM, grain: u.uGrain.value / GRAIN };
      renderer.autoClear = false;
      grades.forEach((g, i) => {
        this.setLook({ ...g, grain: 0 });
        rt.viewport.set(0, i * h, w, h);
        draw(mFinal, rt);
      });
      this.setLook(was);
      renderer.setRenderTarget(null);
      renderer.autoClear = auto;
      const data = new Uint8Array(w * h * n * 4);
      try { await renderer.readRenderTargetPixelsAsync(rt, 0, 0, w, h * n, data); } finally { rt.dispose(); }
      return { data, w, h };
    },
    setSize(w, h, pr) {
      const W = Math.max(8, Math.floor(w * pr)), H = Math.max(8, Math.floor(h * pr));
      sceneRT.setSize(W, H);
      const vw = Math.ceil(W / VOL_DIV), vh = Math.ceil(H / VOL_DIV);
      vol.setSize(vw, vh); volB.setSize(vw, vh);
      mBlur.uniforms.uPx.value.set(1 / vw, 1 / vh);
      volU.uVolPx.value.set(1 / vw, 1 / vh);
      mFirst.uniforms.uPx.value.set(1 / W, 1 / H);
      let bw = W, bh = H;
      for (const t of chain) { bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1); t.setSize(bw, bh); }
      mFinal.uniforms.uBloomPx.value.set(1 / chain[0].width, 1 / chain[0].height);
      mFinal.uniforms.uAspect.value = w / h;
    },
    render(t) {
      const auto = renderer.autoClear;
      renderer.autoClear = true;
      renderer.setRenderTarget(sceneRT);
      renderer.render(scene, camera);
      renderer.autoClear = false;

      /* mist: one pass for each lit section near enough to matter */
      const e = camera.projectionMatrix.elements;
      volU.uProjZ.value.set(e[10], e[14]);
      volU.uTan.value.set(1 / e[0], 1 / e[5]);
      renderer.setRenderTarget(vol);
      renderer.getClearColor(old);
      const oa = renderer.getClearAlpha();
      renderer.setClearColor(black, 400);
      renderer.clear(true, false, false);
      renderer.setClearColor(old, oa);
      for (const sec of track.live) {
        if (!sec.gi.baked || !sec.group.visible) continue;
        if (sec.s0 > track.camS + 115 || sec.s1 < track.camS - 30) continue;
        for (const k of GI_KEYS) mVol.uniforms[k].value = sec.gi.uniforms[k].value;
        draw(mVol, vol);
      }
      draw(mBlur, volB);

      /* bloom */
      draw(mFirst, chain[0]);
      for (let i = 1; i < BLOOM_LEVELS; i++) {
        mDown.uniforms.tSrc.value = chain[i - 1].texture;
        mDown.uniforms.uPx.value.set(1 / chain[i - 1].width, 1 / chain[i - 1].height);
        draw(mDown, chain[i]);
      }
      for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
        mUp.uniforms.tSrc.value = chain[i].texture;
        mUp.uniforms.uPx.value.set(1 / chain[i].width, 1 / chain[i].height);
        draw(mUp, chain[i - 1]);
      }
      mFinal.uniforms.uTime.value = t;
      draw(mFinal, null);
      renderer.autoClear = auto;
    },
  };
}
