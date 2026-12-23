import * as THREE from 'three';
import { COLORS, MOON_DIR } from '../config.js';

/*
  The far country all round the trail: snowy mountains, and three ridges of forest at their feet,
  each paler than the one in front. It is too far off to change as the walker moves, so it is drawn
  once, at the start, as one long picture of the whole horizon, and the sky (sky.js) lays that over
  itself.

  The mountains are a real landscape of ridges and valleys, nearly fifty kilometres across, with
  the walker in the middle. Each spot of the picture looks along its ray to where it meets the land,
  and is lit there by the moon, unless another mountain is in the way, and by the sky. Steep faces
  are bare rock, the rest is snow, and the valley floors are wooded.

  In the picture, across is the bearing (one turn), up is the sine of the height above the horizon,
  from 0 to RANGE_H. The colour is multiplied by a, which is how much of the sky it covers.
*/

export const RANGE_H = 0.30;
const LAND = 3072, KM = 24;           // the map of heights, and how far it reaches each way (km)
const TILES = 32;

const VERT = /* glsl */ `
in vec3 position;
uniform vec4 uTile;
out vec2 vUv;
void main() { vUv = uTile.xy + (position.xy * 0.5 + 0.5) * uTile.zw; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const LAND_GLSL = /* glsl */ `
precision highp float;
uint ih(uint n) { n = (n ^ (n >> 16u)) * 0x7feb352du; n = (n ^ (n >> 15u)) * 0x846ca68bu; return n ^ (n >> 16u); }
float hs(ivec2 p, int s) { return float(ih(uint(p.x) * 0x27d4eb2du ^ ih(uint(p.y) + uint(s) * 0x9e3779b1u)) >> 8u) / 16777216.0; }
// smooth noise in 0..1 with its slope
vec3 vn(vec2 p, int s) {
  ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hs(i, s), b = hs(i + ivec2(1, 0), s), c = hs(i + ivec2(0, 1), s), d = hs(i + ivec2(1, 1), s);
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * (vec2(b - a, c - a) + k * u.yx));
}
// gradient noise, about -0.9..0.9, with its slope: it has no grain along the axes, as the noise above has
vec2 gd(ivec2 p, int s) { float a = hs(p, s) * 6.2831853; return vec2(cos(a), sin(a)) * 1.5; }
vec3 gn(vec2 p, int s) {
  ivec2 i = ivec2(floor(p)); vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec2 ga = gd(i, s), gb = gd(i + ivec2(1, 0), s), gc = gd(i + ivec2(0, 1), s), ge = gd(i + ivec2(1, 1), s);
  float a = dot(ga, f), b = dot(gb, f - vec2(1.0, 0.0)), c = dot(gc, f - vec2(0.0, 1.0)), d = dot(ge, f - 1.0), k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y,
    ga + (gb - ga) * u.x + (gc - ga) * u.y + (ga - gb - gc + ge) * u.x * u.y + du * (vec2(b - a, c - a) + k * u.yx));
}
// The height of the land (km). Folding the noise gives sharp crests; finer folds fade where the land
// is already steep, so gullies run down the faces between smooth crests, as water and ice leave them.
float land(vec2 p, int oct) {
  float r = length(p), up = smoothstep(4.5, 13.0, r) * smoothstep(23.6, 19.0, r);
  // a wide valley opens toward the moon, so that it hangs over lower hills
  float to = dot(p / max(r, 0.01), normalize(vec2(${MOON_DIR.x.toFixed(3)}, ${MOON_DIR.z.toFixed(3)})));
  up *= 1.0 - 0.52 * smoothstep(0.80, 0.99, to);
  float mass = vn(p * 0.11 + 7.3, 3).x * 0.65 + vn(p * 0.23 + 1.9, 4).x * 0.35;
  mass = smoothstep(0.24, 0.78, mass);
  vec2 q = p * 0.17 + (vec2(vn(p * 0.15, 5).x, vn(p * 0.15 + 9.0, 6).x) - 0.5) * 0.7, d = vec2(0.0);
  float h = 0.0, a = 0.5, w = 1.0;
  for (int o = 0; o < oct; o++) {
    vec3 n = gn(q, 11 + o);
    float t = n.x, l = sqrt(t * t + 0.004), k = 1.0 - l;
    d += -t / l * n.yz * a * w;
    h += a * w * k * k / (1.0 + 0.38 * dot(d, d));
    w = clamp(k * 1.25, 0.25, 1.0);
    a *= 0.47;
    q = mat2(1.62, 1.18, -1.18, 1.62) * q;
  }
  return up * (0.25 + 3.1 * h * (0.45 + 0.55 * mass)) - 0.08;
}`;
const HEIGHT_FRAG = LAND_GLSL + /* glsl */ `
in vec2 vUv;
out vec4 o0;
// in two parts, coarse and fine, as one half float holds a height only to within two metres
void main() { float h = land((vUv * 2.0 - 1.0) * ${KM.toFixed(1)}, 8), c = floor(h * 32.0 + 0.5) / 32.0; o0 = vec4(c, h - c, 0.0, 1.0); }`;

const VIEW_FRAG = LAND_GLSL + /* glsl */ `
in vec2 vUv;
out vec4 o0;
uniform sampler2D tLand;
uniform vec2 uSize;
uniform vec3 uMoon, uHorizon, uFog, uMount;
float map(vec2 p) { vec2 h = textureLod(tLand, p * ${(0.5 / KM).toFixed(6)} + 0.5, 0.0).rg; return h.r + h.g; }
// what the ray sees: colour, and 1 if it met the land
vec4 mountains(vec3 d) {
  float t = 4.0, was = t;
  bool hit = false;
  for (int i = 0; i < 1400; i++) {
    float gap = t * d.y - map(d.xz * t);
    if (gap < 0.0) { hit = true; break; }
    was = t;
    t += clamp(gap * 0.3, 0.008, 0.5);
    if (t > ${(KM - 0.2).toFixed(1)}) break;
  }
  if (!hit) return vec4(0.0);
  for (int i = 0; i < 7; i++) { float m = 0.5 * (was + t); if (m * d.y < map(d.xz * m)) t = m; else was = m; }
  vec3 p = d * t;
  float e = 0.004 + 0.0009 * t, h = land(p.xz, 11);
  vec3 n = normalize(vec3(h - land(p.xz + vec2(e, 0.0), 11), e, h - land(p.xz + vec2(0.0, e), 11)));
  // the moon, past the other mountains
  float sh = 1.0, s = 0.05;
  for (int i = 0; i < 40; i++) {
    vec3 q = p + uMoon * s;
    sh = min(sh, 0.5 + (q.y - map(q.xz)) / (s * 0.05 + 0.004));
    if (sh <= 0.0 || abs(q.x) > ${KM.toFixed(1)} || abs(q.z) > ${KM.toFixed(1)}) break;
    s *= 1.14;
  }
  sh = smoothstep(0.0, 1.0, sh);
  float rough = vn(p.xz * 6.0, 40).x * 0.5 + vn(p.xz * 15.0, 41).x * 0.3 + vn(p.xz * 40.0, 42).x * 0.2;
  float rock = smoothstep(0.70, 0.52, n.y + (rough - 0.5) * 0.34) * 0.85;
  float wood = smoothstep(0.85, 0.45, p.y + (rough - 0.5) * 0.6) * smoothstep(0.42, 0.62, n.y) * 0.8;
  float white = mix(mix(1.0, 0.16, rock), 0.10, wood);
  vec3 c = white * (uMount * (0.20 + 0.16 * n.y) + (uMount * 1.55 + 0.022) * 1.75 * max(dot(n, uMoon), 0.0) * sh);
  // the air between, thickest low down
  float air = 0.20 + 0.42 * (1.0 - exp(-t / 20.0));
  return vec4(mix(c, uHorizon * 0.9, clamp(air + 0.42 * smoothstep(0.085, 0.0, d.y), 0.0, 1.0)), 1.0);
}
// skyline of the ridge the trees stand on
float ridge(float az, int s) {
  float h = 0.0, a = 0.5; int P = 3;
  for (int o = 0; o < 6; o++) { float x = az * float(P), i = floor(x), f = smoothstep(0.0, 1.0, x - i); h += a * mix(hs(ivec2(int(mod(i, float(P))), o), s), hs(ivec2(int(mod(i + 1.0, float(P))), o), s), f); a *= 0.5; P *= 2; }
  return h;
}
// the top of a row of n spruces to a turn, above its ridge: narrow spires whose boughs step in and out
float spruces(float az, int n, int s, float tall) {
  float x = az * float(n), top = 0.0;
  for (int k = -2; k <= 2; k++) {
    float c = floor(x) + float(k); ivec2 id = ivec2(int(mod(c, float(n))), 0);
    float r1 = hs(id, s), r2 = hs(id + ivec2(0, 1), s), r3 = hs(id + ivec2(0, 2), s);
    float dx = (x - c - r1) * 6.2831853 / float(n) / tall, H = 0.42 + 0.58 * r2 * r2 + 0.18 * r3, w = H * (0.17 + 0.09 * r3);
    float y = 1.0 - abs(dx) / w;
    if (y <= 0.0) continue;
    y = pow(y, 1.12) + 0.13 * (abs(fract(y * (4.0 + 4.0 * r1) + sign(dx) * 0.2) - 0.5) - 0.25) * smoothstep(1.0, 0.8, y);
    top = max(top, H * y);
  }
  return top * tall;
}
void main() {
  vec4 sum = vec4(0.0);
  for (int k = 0; k < 6; k++) {
    vec2 uv = vUv + (vec2(float(k) / 6.0, fract(float(k) * 0.618 + 0.1)) + vec2(1.0 / 12.0, 0.05) - 0.5) / uSize;
    float az = uv.x, e = uv.y * ${RANGE_H.toFixed(3)}, a = az * 6.2831853, ce = sqrt(1.0 - e * e);
    vec3 d = vec3(sin(a) * ce, e, -cos(a) * ce);
    vec4 c = vec4(-1.0);
    for (int f = 2; f >= 0; f--) {
      // two rows of trees to a ridge, nearest ridge first
      float g = float(f), base = mix(0.040 - 0.013 * g, 0.108 - 0.028 * g, ridge(az, 60 + f)), tall = 0.0125 + 0.0065 * g;
      float row = spruces(az, 1500 - 380 * f, 70 + f, tall), front = spruces(az + 0.31, 1300 - 330 * f, 80 + f, tall) - tall * 0.42;
      float below = base + max(row, front) - e;
      if (below < 0.0) continue;
      // moonlight catches the snowy crowns; lower down they sink into the mist of the valley
      float n = 6.2831853 / tall, crown = vn(vec2(az * n * 3.2, e / tall * 5.0), 90 + f).x * 0.6 + vn(vec2(az * n * 7.0, e / tall * 11.0), 95 + f).x * 0.4;
      float bright = smoothstep(0.46, 0.78, crown + 0.10 * step(e, base + front)) * (0.50 - 0.12 * g);
      vec3 t = mix(uHorizon * (0.50 - 0.15 * g), uMount * 0.62, bright);
      c = vec4(mix(t, mix(uHorizon, uFog, 0.45 + 0.2 * g) * (0.92 - 0.08 * g), smoothstep(0.012, 0.055, below) * 0.8), 1.0);
      break;
    }
    sum += c.a < 0.0 ? mountains(d) : c;
  }
  o0 = sum / 6.0;
}`;

// Draws the picture, a piece at each step, so that no frame waits long for it.
export function* drawRange(renderer) {
  const W = Math.min(8192, renderer.capabilities.maxTextureSize), H = 512;
  const target = (w, h, o) => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, ...o });
  const heights = target(LAND, LAND, { format: THREE.RGFormat });
  const out = target(W, H, { wrapS: THREE.RepeatWrapping });
  out.texture.anisotropy = 4;
  const tile = { value: new THREE.Vector4(0, 0, 1, 1) };
  const mat = (fragmentShader, uniforms) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: VERT, fragmentShader, uniforms: { uTile: tile, ...uniforms }, depthTest: false, depthWrite: false });
  const height = mat(HEIGHT_FRAG, {});
  const view = mat(VIEW_FRAG, {
    tLand: { value: heights.texture }, uSize: { value: new THREE.Vector2(W, H) }, uMoon: { value: MOON_DIR },
    uHorizon: { value: COLORS.horizon }, uFog: { value: COLORS.fog }, uMount: { value: COLORS.mountain },
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), height), scene = new THREE.Scene(), cam = new THREE.Camera();
  quad.frustumCulled = false;
  scene.add(quad);
  const draw = (t, material, x, w, h) => {
    const saved = renderer.getRenderTarget(), auto = renderer.autoClear;
    quad.material = material;
    renderer.autoClear = false;
    t.viewport.set(x, 0, w, h);
    renderer.setRenderTarget(t);
    renderer.render(scene, cam);
    renderer.setRenderTarget(saved);
    renderer.autoClear = auto;
  };
  for (const m of [height, view]) { quad.material = m; yield renderer.compileAsync(scene, cam); }
  draw(heights, height, 0, LAND, LAND);
  yield null;
  for (let k = 0; k < TILES; k++) {
    tile.value.set(k / TILES, 0, 1 / TILES, 1);
    if (k === TILES - 1) { out.texture.generateMipmaps = true; out.texture.minFilter = THREE.LinearMipmapLinearFilter; }
    draw(out, view, k * W / TILES, W / TILES, H);
    yield null;
  }
  heights.dispose(); height.dispose(); view.dispose(); quad.geometry.dispose();
  return out.texture;
}
