import * as THREE from 'three';
import { COLORS, HUES, MIXED, MOON_DIR } from './config.js';
import { ShadeBaker, NO_MOON } from './shade.js';

/*
  Baked global illumination, path traced on the GPU, one section at a time.

  A section is baked once it is built and the section after it exists (so light from the
  neighbours' decorations and the neighbours' trees are both in the scene). Sections are built
  about 340 m ahead, so a bake has half a minute or more to finish, and runs in small slices
  each frame. Nothing is shown until its bake is done.

  Scene model the rays are traced against, in the section's local frame:
    top map   a top-down map (0.5 m texels) of ground height, distance along the trail and
              sideways offset, rendered from the ground strip
    density   foliage as a participating medium: extinction per metre, voxelised from every
              tree in the section and its neighbours, 0.5 m voxels, following the terrain up to
              DEN_H above it
    emitters  the bulbs (a subset with the same power when there are many), as point lights

  What is baked:
    lightmap  the ground, laid out in (along, across) the trail with fine texels near it:
              irradiance from the sky, the bulbs and all bounces (rgb), and moon visibility (a)
    probes    a terrain-following grid (1 m) for everything above the ground: mean incoming
              radiance (rgb) and moon visibility (a) in one texture, and the luminance-weighted
              direction of incoming light (first-order spherical harmonics) in another

  The moon's light is kept as visibility rather than irradiance, so materials can apply it with
  their own per-pixel normals and keep crisp shading on footprints and snow clumps.

  Bounces: pass 0 gathers direct light only. Each later pass looks up the previous pass's
  lightmap and probes wherever a ray lands on snow or in foliage, so pass k carries k bounces.
*/

export const DEN_H = 20, VOL_H = 20;      // heights covered above the ground (m)
const DEN_RES = 0.5, VOL_RES = 1.0, TOP_RES = 0.5;
const LM_DS = 0.2, LM_W = 192;           // lightmap: 0.2 m along the trail, 192 texels across
export const LAT_MAX = 90, LAT_POW = 1.7; // lightmap's across-trail mapping (fine near the trail)
const BOX_LAT = 52, MARGIN = 20;          // traced region: ±52 m across, 20 m past each end
const PASSES = 3;
// Each pass is traced in slices of SLICE_SPP rays per texel, added up across the whole target,
// rather than all rays for a few rows at a time: a draw then has many short-lived pixels, which
// keeps the GPU busy without any one draw running long. Bulbs are sampled in BULB_SLICES of them.
const SLICE_SPP = 2, LM_SLICES = 16, VOL_SLICES = 12, BULB_SLICES = 4;
const SLICE_FRAGS = 90000;   // pixels per draw at speed 1
const BULB_COST = 0.35;      // the share of that for a draw that also looks at every bulb
const GULP = 1;              // the least work worth a slice, in units of speed x frames
const WORK = 600, WORK_SHADE = 130, WORK_MIN = 40;   // speed x frames for a section, for its shadows, and to allow for at the end
const MAX_EMIT = 256, STRONG = 2.5;   // most light sources in a bake, and the power that earns a bulb its own place
export const BULB_I = 0.34;                      // intensity of one bulb, as seen by the bake
export const SKY_L = COLORS.hemiSky.clone().multiplyScalar(0.29);   // sky radiance
export const MOON_E = COLORS.moon.clone().multiplyScalar(1.35);         // moon irradiance

const VERT = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const HEAD = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
#define PI 3.14159265
const float SIGMA_MAX = 2.0;
uniform sampler2D tTop;
uniform vec4 uBox;          // x0, z0, width, depth (section-local)
uniform float uDefY;
float latToU(float lat) { return sign(lat) * pow(min(abs(lat) / ${LAT_MAX.toFixed(1)}, 1.0), ${(1 / LAT_POW).toFixed(6)}); }
vec2 atlasUV(vec2 uv, float layer, vec3 dim, vec2 tiles) {
  vec2 c = clamp(uv, 0.5 / dim.xy, 1.0 - 0.5 / dim.xy);
  return (vec2(mod(layer, tiles.x), floor(layer / tiles.x)) + c) / tiles;
}
`;

const TRACE = /* glsl */ `
uniform sampler2D tDen;
uniform vec3 uDenDim;
uniform vec2 uDenTiles;
uniform sampler2D tEmit;
uniform int uNEmit;
uniform vec3 uHue[${HUES.length}], uMoonDir, uMoonE, uSkyL;   // uHue: the light of a bulb of each colour
uniform sampler2D tLM;      // previous pass
uniform vec2 uLmDim;
uniform float uLmLen;
uniform sampler2D tV0, tV1; // previous pass
uniform vec3 uVolDim;
uniform vec2 uVolTiles;
uniform int uFirst;
uniform uint uSeed;
uniform int uSpp;           // rays per texel in this slice
uniform float uWeight;      // this slice's share of the final average
uniform float uBulbScale;   // 0 in slices that skip the bulbs, else (slices / bulb slices)
const float SNOW_ALB = 0.82, FOL_ALB = 0.35;

uint rs;
uint pcg(uint v) { uint s = v * 747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
float rnd() { rs = pcg(rs); return float(rs) * (1.0 / 4294967296.0); }

vec4 topAt(vec2 uv) { vec4 t = texture(tTop, uv); return t.w > 0.5 ? t : vec4(uDefY, 0.0, 0.0, 0.0); }
float denAt(vec2 uv, float h) {
  float l = h / ${DEN_H.toFixed(1)} * uDenDim.z - 0.5;
  float l0 = clamp(floor(l), 0.0, uDenDim.z - 1.0), l1 = min(l0 + 1.0, uDenDim.z - 1.0), f = clamp(l - l0, 0.0, 1.0);
  return mix(texture(tDen, atlasUV(uv, l0, uDenDim, uDenTiles)).r, texture(tDen, atlasUV(uv, l1, uDenDim, uDenTiles)).r, f) * SIGMA_MAX;
}
vec3 topNormal(vec2 xz) {
  vec2 e = vec2(0.5, 0.0);
  float hx0 = topAt((xz - e.xy - uBox.xy) / uBox.zw).x, hx1 = topAt((xz + e.xy - uBox.xy) / uBox.zw).x;
  float hz0 = topAt((xz - e.yx - uBox.xy) / uBox.zw).x, hz1 = topAt((xz + e.yx - uBox.xy) / uBox.zw).x;
  return normalize(vec3(hx0 - hx1, 1.0, hz0 - hz1));
}

// March a ray through the foliage until it collides (optical depth tau reached), hits the
// ground, or escapes. Returns 0 sky (out the top), 1 ground, 2 foliage, 3 out the side.
int march(vec3 o, vec3 d, float tau, out vec3 hp) {
  float st = 0.35, t = st * rnd(), acc = 0.0;
  for (int i = 0; i < 120; i++) {
    vec3 p = o + d * t;
    vec2 uv = (p.xz - uBox.xy) / uBox.zw;
    hp = p;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0 || t > 70.0) return 3;
    float h = p.y - topAt(uv).x;
    if (h < 0.0) return 1;
    if (h > ${DEN_H.toFixed(1)}) { if (d.y > 0.0) return 0; }
    else { acc += denAt(uv, h) * st; if (acc > tau) return 2; }
    st = 0.35 + t * 0.012;
    t += st;
  }
  return 3;
}
// transmittance along a segment, ignoring the first 'skip' metres (light leaving a bulb)
float transmit(vec3 o, vec3 d, float maxT, float skip) {
  float st = 0.35, t = st * rnd() + 0.05, acc = 0.0;
  for (int i = 0; i < 160; i++) {
    if (t > maxT) break;
    vec3 p = o + d * t;
    vec2 uv = (p.xz - uBox.xy) / uBox.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) break;
    float h = p.y - topAt(uv).x;
    if (h < 0.0) return 0.0;
    if (h > ${DEN_H.toFixed(1)}) { if (d.y > 0.0) break; }
    else if (t > skip) { acc += denAt(uv, h) * st; if (acc > 7.0) return 0.0; }
    st = 0.35 + t * 0.01;
    t += st;
  }
  return exp(-acc);
}

vec3 skyL(vec3 d) {
  return uSkyL * (0.6 + 0.6 * max(d.y, 0.0)) + uSkyL * 0.6 * pow(max(dot(d, uMoonDir), 0.0), 12.0);
}
// light from beyond the traced region: the forest goes on, so low rays see dim woods
vec3 sideL(vec3 d) { return mix(uSkyL * 0.15, skyL(d), smoothstep(0.05, 0.45, d.y)); }

vec2 lmUV(float sRel, float lat) {
  vec2 f = vec2(latToU(lat) * 0.5 + 0.5, clamp(sRel / uLmLen, 0.0, 1.0));
  return (f * (uLmDim - 1.0) + 0.5) / uLmDim;
}
vec3 groundRad(vec3 p) {
  if (uFirst == 1) return vec3(0.0);
  vec4 tp = topAt((p.xz - uBox.xy) / uBox.zw);
  vec4 lm = texture(tLM, lmUV(tp.y, tp.z));
  vec3 n = topNormal(p.xz);
  return (lm.rgb + lm.a * uMoonE * max(dot(n, uMoonDir), 0.0)) * SNOW_ALB / PI;
}
void probeAt(vec3 p, out vec4 v0, out vec3 v1) {
  vec2 uv = clamp((p.xz - uBox.xy) / uBox.zw, 0.0, 1.0);
  float l = (p.y - topAt(uv).x) / ${VOL_H.toFixed(1)} * uVolDim.z - 0.5;
  float l0 = clamp(floor(l), 0.0, uVolDim.z - 1.0), l1 = min(l0 + 1.0, uVolDim.z - 1.0), f = clamp(l - l0, 0.0, 1.0);
  vec2 a = atlasUV(uv, l0, uVolDim, uVolTiles), b = atlasUV(uv, l1, uVolDim, uVolTiles);
  v0 = mix(texture(tV0, a), texture(tV0, b), f);
  v1 = mix(texture(tV1, a).xyz, texture(tV1, b).xyz, f);
}
vec3 foliageRad(vec3 p) {
  if (uFirst == 1) return vec3(0.0);
  vec4 v0; vec3 v1;
  probeAt(p, v0, v1);
  return FOL_ALB * (v0.rgb + v0.a * uMoonE / (4.0 * PI));
}
vec3 rayRad(vec3 o, vec3 d) {
  vec3 hp;
  int k = march(o, d, -log(max(rnd(), 1e-6)), hp);
  if (k == 0) return skyL(d);
  if (k == 3) return sideL(d);
  if (k == 1) return groundRad(hp);
  return foliageRad(hp);
}

// Bulbs: the exact unshadowed total, times the visibility of a few bulbs picked in proportion
// to their contribution (stratified). 'hemi' weights by the cosine to n (a surface).
// dirE gets the luminance-weighted direction, for the probes.
// An emitter's w holds its power plus 64 times the number of its colour, plus 1024 if it is hooded:
// a street lamp under its cap, or a window, whose lamp hangs from the ceiling. Most of the light of
// those goes down onto the snow close by, and little of it far along the street.
float thrown(float w, vec3 L, float d2) {
  float p = mod(w, 64.0);
  return w < 1024.0 ? p : p * mix(0.10, 1.0, smoothstep(0.10, 0.62, L.y * inversesqrt(d2)));
}
vec3 bulbs(vec3 p, vec3 n, bool hemi, out vec3 dirE) {
  dirE = vec3(0.0);
  float S = 0.0, by[${HUES.length}];
  for (int h = 0; h < ${HUES.length}; h++) by[h] = 0.0;
  for (int i = 0; i < ${MAX_EMIT}; i++) {
    if (i >= uNEmit) break;
    vec4 e = texelFetch(tEmit, ivec2(i, 0), 0);
    vec3 L = e.xyz - p;
    float d2 = max(dot(L, L), 0.3);
    float c = hemi ? max(dot(n, L) * inversesqrt(d2), 0.0) : 1.0;
    int h = int(mod(e.w, 1024.0) / 64.0);
    c *= thrown(e.w, L, d2) / d2;
    S += c;
    by[h] += c;
  }
  if (S <= 0.0) return vec3(0.0);
  vec3 sum = vec3(0.0);
  for (int h = 0; h < ${HUES.length}; h++) sum += uHue[h] * by[h];
  const int K = 1;
  int k = 0;
  float acc = 0.0, target = rnd() / float(K) * S, vis = 0.0;
  for (int i = 0; i < ${MAX_EMIT}; i++) {
    if (i >= uNEmit || k >= K) break;
    vec4 e = texelFetch(tEmit, ivec2(i, 0), 0);
    vec3 L = e.xyz - p;
    float d2 = max(dot(L, L), 0.3);
    float c = hemi ? max(dot(n, L) * inversesqrt(d2), 0.0) : 1.0;
    acc += thrown(e.w, L, d2) * c / d2;
    while (k < K && acc >= target) {
      float dist = sqrt(d2);
      vec3 dir = L / dist;
      float v = transmit(p, dir, dist, max(dist - 0.7, 0.0));
      vis += v;
      dirE += dir * v;
      k++;
      target = (float(k) + rnd()) / float(K) * S;
    }
  }
  dirE *= dot(sum, vec3(0.2126, 0.7152, 0.0722)) / float(K);
  return sum * vis / float(K);
}

float moonVis(vec3 p) {
  vec3 d = normalize(uMoonDir + (vec3(rnd(), rnd(), rnd()) - 0.5) * 0.009);   // across the moon's disc
  return transmit(p, d, 90.0, 0.0);
}
vec3 cosDir(vec3 n) {
  float a = rnd() * 2.0 * PI, r = sqrt(rnd());
  vec3 t = normalize(abs(n.y) < 0.9 ? cross(n, vec3(0, 1, 0)) : cross(n, vec3(1, 0, 0)));
  vec3 b = cross(n, t);
  return normalize(t * (r * cos(a)) + b * (r * sin(a)) + n * sqrt(max(1.0 - r * r, 0.0)));
}
vec3 sphDir() {
  float z = rnd() * 2.0 - 1.0, a = rnd() * 2.0 * PI, r = sqrt(max(1.0 - z * z, 0.0));
  return vec3(r * cos(a), z, r * sin(a));
}
`;

// top-down map of the ground: height, distance along the trail, sideways offset, coverage
const TOP_FRAG = /* glsl */ `${HEAD}
in vec3 vP;
in vec2 vSL;
out vec4 o0;
void main() { o0 = vec4(vP.y, vSL, 1.0); }`;
const TOP_VERT = /* glsl */ `
in vec3 position;
in vec2 aTrail;
uniform vec4 uBox;
uniform vec3 uOff;    // that section's origin relative to this one's
uniform float uSOff;  // turns its aTrail.x into distance from this section's start
out vec3 vP;
out vec2 vSL;
void main() {
  vP = position + uOff;
  vSL = vec2(aTrail.x + uSOff, aTrail.y);
  gl_Position = vec4((vP.xz - uBox.xy) / uBox.zw * 2.0 - 1.0, 0.0, 1.0);
}`;

// the ground strip rasterised into lightmap space: where each texel is, and its normal
const LMPOS_VERT = /* glsl */ `
in vec3 position;
in vec3 normal;
in vec2 aTrail;
uniform float uLmS0, uLmLen;
uniform vec2 uLmDim;
out vec3 vP;
out vec3 vN;
float latToU(float lat) { return sign(lat) * pow(min(abs(lat) / ${LAT_MAX.toFixed(1)}, 1.0), ${(1 / LAT_POW).toFixed(6)}); }
void main() {
  vP = position; vN = normal;
  vec2 f = vec2(latToU(aTrail.y) * 0.5 + 0.5, (aTrail.x - uLmS0) / uLmLen);
  gl_Position = vec4((f * (uLmDim - 1.0) + 0.5) / uLmDim * 2.0 - 1.0, 0.0, 1.0);
}`;
const LMPOS_FRAG = /* glsl */ `
precision highp float;
in vec3 vP;
in vec3 vN;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
void main() { o0 = vec4(vP, 1.0); o1 = vec4(normalize(vN), 1.0); }`;

// foliage density, voxelised from the trees
const DEN_FRAG = /* glsl */ `${HEAD}
uniform vec3 uDenDim;
uniform vec2 uDenTiles;
uniform sampler2D tTrees, tGrid, tSolid;
uniform int uNSolid;
uniform float uCell;
out vec4 o0;
float treeDen(int i, vec2 xz, float y) {
  vec4 a = texelFetch(tTrees, ivec2(i, 0), 0);   // x, z, base y, height
  vec4 b = texelFetch(tTrees, ivec2(i, 1), 0);   // crown scale, lowest tier, tiers, how round
  vec4 c = texelFetch(tTrees, ivec2(i, 2), 0);   // where it broke off, how dense, whether its trunk shows
  float yu = (y - a.z) / a.w;
  float dist = length(xz - a.xy);
  if (yu > min(1.03, c.x)) return 0.0;
  float stem = c.z > 0.5 && yu < b.y + 0.2 ? 1.1 * smoothstep(0.6, 0.25, dist) : 0.0;
  if (yu < b.y - 0.06) return stem;
  float span = 0.93 - b.y;
  float u = clamp((yu + 0.04 - b.y) / span, 0.0, 1.0);
  float r = b.x * mix(0.33 * pow(1.0 - u, 0.95) + 0.03, 0.05 + 0.15 * pow(sin(PI * (0.12 + 0.78 * u)), 0.8), b.w);   // crownR in trees.js
  r *= 0.82 + 0.18 * fract((yu - b.y) / span * (b.z - 1.0));   // gaps between the tiers
  return max(stem, 1.1 * c.y * smoothstep(r, r * 0.7, dist));
}
// houses: a box with a pitched roof on it. Its faces are drawn in a little, or the light on its
// walls would be read from inside them.
float solidDen(int i, vec2 xz, float y) {
  vec4 a = texelFetch(tSolid, ivec2(i, 0), 0);   // x, z, cosine and sine of its turn
  vec4 b = texelFetch(tSolid, ivec2(i, 1), 0);   // half its width, half its depth, height of its walls, rise of the ridge
  vec4 c = texelFetch(tSolid, ivec2(i, 2), 0);   // height of its foot, whether the ridge runs along its width
  vec2 d = xz - a.xy, q = abs(vec2(a.z * d.x - a.w * d.y, a.w * d.x + a.z * d.y));
  float across = c.y > 0.5 ? q.y / b.y : q.x / b.x;
  vec2 k = smoothstep(b.xy + 0.05, b.xy - 0.35, q);
  float top = c.x + b.z + b.w * (1.0 - across) - 0.1;
  return 2.0 * k.x * k.y * smoothstep(top + 0.2, top - 0.3, y);
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 n = ivec2(uDenDim.xy);
  int tx = px.x / n.x, ty = px.y / n.y;
  float layer = float(ty * int(uDenTiles.x) + tx);
  if (layer >= uDenDim.z) { o0 = vec4(0.0); return; }
  vec2 uv = (vec2(px - ivec2(tx, ty) * n) + 0.5) / uDenDim.xy;
  vec2 xz = uBox.xy + uv * uBox.zw;
  vec4 tp = texture(tTop, uv);
  float y = (tp.w > 0.5 ? tp.x : uDefY) + (layer + 0.5) * ${DEN_H.toFixed(1)} / uDenDim.z;
  ivec2 cell = ivec2(floor((xz - uBox.xy) / uCell));
  float d = 0.0;
  for (int k = 0; k < 4; k++) {
    vec4 ids = texelFetch(tGrid, ivec2(cell.x * 4 + k, cell.y), 0);
    for (int c = 0; c < 4; c++) {
      if (ids[c] < 0.0) continue;
      d += treeDen(int(ids[c]), xz, y);
    }
  }
  for (int i = 0; i < 64; i++) { if (i >= uNSolid) break; d += solidDen(i, xz, y); }
  o0 = vec4(min(d / SIGMA_MAX, 1.0), 0.0, 0.0, 1.0);
}`;

// lightmap texels: sky, bounces and bulbs over the hemisphere, plus moon visibility
const LM_FRAG = /* glsl */ `${HEAD}${TRACE}
uniform sampler2D tPos, tNor;
out vec4 o0;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(tPos, px, 0);
  vec4 N4 = texelFetch(tNor, px, 0);
  // texels the strip only grazed take a neighbour's position
  for (int k = 1; k <= 2 && P.w < 0.5; k++) {
    ivec2 q = px + ivec2(0, -k);
    if (texelFetch(tPos, q, 0).w > 0.5) { P = texelFetch(tPos, q, 0); N4 = texelFetch(tNor, q, 0); break; }
    q = px + ivec2(0, k);
    if (texelFetch(tPos, q, 0).w > 0.5) { P = texelFetch(tPos, q, 0); N4 = texelFetch(tNor, q, 0); break; }
    q = px + ivec2(-k, 0);
    if (texelFetch(tPos, q, 0).w > 0.5) { P = texelFetch(tPos, q, 0); N4 = texelFetch(tNor, q, 0); break; }
    q = px + ivec2(k, 0);
    if (texelFetch(tPos, q, 0).w > 0.5) { P = texelFetch(tPos, q, 0); N4 = texelFetch(tNor, q, 0); break; }
  }
  if (P.w < 0.5) { o0 = vec4(uSkyL * PI * 0.5, 0.5) * uWeight; return; }
  vec3 n = normalize(N4.xyz);
  vec2 uv = (P.xz - uBox.xy) / uBox.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { o0 = vec4(uSkyL * PI * 0.45, 0.45) * uWeight; return; }
  rs = pcg(uint(px.x) + pcg(uint(px.y) * 7919u + pcg(uSeed)));
  vec3 p = P.xyz + n * 0.06;
  vec3 E = vec3(0.0);
  for (int i = 0; i < 16; i++) { if (i >= uSpp) break; E += rayRad(p, cosDir(n)); }
  E *= PI / float(uSpp);
  if (uBulbScale > 0.0) { vec3 dirE; E += bulbs(p, n, true, dirE) * uBulbScale; }
  o0 = vec4(E, moonVis(p)) * uWeight;
}`;

// probes: mean radiance and its first-order directional term over the whole sphere
const VOL_FRAG = /* glsl */ `${HEAD}${TRACE}
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 n = ivec2(uVolDim.xy);
  int tx = px.x / n.x, ty = px.y / n.y;
  float layer = float(ty * int(uVolTiles.x) + tx);
  if (layer >= uVolDim.z) { o0 = vec4(0.0); o1 = vec4(0.0); return; }
  vec2 uv = (vec2(px - ivec2(tx, ty) * n) + 0.5) / uVolDim.xy;
  vec4 tp = texture(tTop, uv);
  if (tp.w < 0.5 || abs(tp.z) > ${(BOX_LAT + 4).toFixed(1)}) {
    o0 = vec4(uSkyL * 0.35, 0.4) * uWeight;
    o1 = vec4(0.0, 0.3 * dot(uSkyL, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0) * uWeight;
    return;
  }
  vec3 p = vec3(uBox.x + uv.x * uBox.z, tp.x + (layer + 0.5) * ${VOL_H.toFixed(1)} / uVolDim.z, uBox.y + uv.y * uBox.w);
  rs = pcg(uint(px.x) + pcg(uint(px.y) * 7919u + pcg(uSeed + 17u)));
  vec3 L0 = vec3(0.0), L1 = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    if (i >= uSpp) break;
    vec3 d = sphDir();
    vec3 L = rayRad(p, d);
    L0 += L;
    L1 += dot(L, vec3(0.2126, 0.7152, 0.0722)) * d;
  }
  L0 /= float(uSpp);
  L1 *= 3.0 / float(uSpp);
  if (uBulbScale > 0.0) {
    vec3 dirE;
    vec3 Eb = bulbs(p, vec3(0.0, 1.0, 0.0), false, dirE) * uBulbScale;
    L0 += Eb / (4.0 * PI);
    L1 += 3.0 / (4.0 * PI) * dirE * uBulbScale;
  }
  o0 = vec4(L0, moonVis(p)) * uWeight;
  o1 = vec4(L1, 1.0) * uWeight;
}`;

/* ---------------------------------------------------------------------------------------- */

function rawMat(vert, frag, uniforms) {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: vert, fragmentShader: frag, uniforms,
    depthTest: false, depthWrite: false,
  });
}
function rt(w, h, o = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    type: o.type ?? THREE.HalfFloatType, format: o.format ?? THREE.RGBAFormat, count: o.count ?? 1,
    minFilter: o.filter ?? THREE.LinearFilter, magFilter: o.filter ?? THREE.LinearFilter,
    depthBuffer: false, generateMipmaps: false,
  });
}
const tilesFor = (n) => { const tx = Math.ceil(Math.sqrt(n)); return [tx, Math.ceil(n / tx)]; };

// A section's GI textures and placement, shared by its materials' uniforms.
export function makeGIState() {
  const blank = new THREE.DataTexture(new Uint16Array(4), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  blank.needsUpdate = true;
  const lit = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  lit.needsUpdate = true;
  return {
    baked: false,
    uniforms: {
      tGIShade: { value: lit }, tGIMoon: { value: NO_MOON.depthTexture }, uGIMoonM: { value: new THREE.Matrix4() }, uGIShadeOn: { value: 0 },   // see shade.js
      tGITop: { value: blank }, tGIV0: { value: blank }, tGIV1: { value: blank }, tGILM: { value: blank },
      uGIBox: { value: new THREE.Vector4(0, 0, 1, 1) },
      uGIDefY: { value: 0 },
      uGIVolDim: { value: new THREE.Vector3(1, 1, 1) },
      uGIVolTiles: { value: new THREE.Vector2(1, 1) },
      uGILmDim: { value: new THREE.Vector2(1, 1) },
      uGILmS0: { value: 0 },
      uGILmLen: { value: 1 },
      uGIOrigin: { value: new THREE.Vector3() },
      uMoonDirW: { value: MOON_DIR },
      uMoonE: { value: MOON_E },
    },
    keep: [],   // render targets to dispose with the section
  };
}

export class GIBaker {
  constructor(renderer, needle) {
    this.renderer = renderer;
    this.shade = new ShadeBaker(renderer, needle);
    this.jobs = [];
    this.speed = 0.3;        // work per frame
    this.owed = 0;           // work put by for the next slice
    this.quadScene = new THREE.Scene();
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Mesh(tri, null);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
    this.cam = new THREE.Camera();
    const common = () => ({
      tTop: { value: null }, uBox: { value: new THREE.Vector4() }, uDefY: { value: 0 },
    });
    const trace = () => ({
      ...common(),
      tDen: { value: null }, uDenDim: { value: new THREE.Vector3() }, uDenTiles: { value: new THREE.Vector2() },
      tEmit: { value: null }, uNEmit: { value: 0 },
      uHue: { value: HUES.map((h) => h.clone().multiplyScalar(BULB_I)) },
      uMoonDir: { value: MOON_DIR }, uMoonE: { value: MOON_E }, uSkyL: { value: SKY_L },
      tLM: { value: null }, uLmDim: { value: new THREE.Vector2() }, uLmLen: { value: 1 },
      tV0: { value: null }, tV1: { value: null }, uVolDim: { value: new THREE.Vector3() }, uVolTiles: { value: new THREE.Vector2() },
      uFirst: { value: 1 }, uSeed: { value: 0 },
      uSpp: { value: SLICE_SPP }, uWeight: { value: 1 }, uBulbScale: { value: 0 },
    });
    this.mTop = rawMat(TOP_VERT, TOP_FRAG, { ...common(), uOff: { value: new THREE.Vector3() }, uSOff: { value: 0 } });
    this.mTop.side = THREE.DoubleSide;
    this.mLmPos = rawMat(LMPOS_VERT, LMPOS_FRAG, { uLmS0: { value: 0 }, uLmLen: { value: 1 }, uLmDim: { value: new THREE.Vector2() } });
    this.mLmPos.side = THREE.DoubleSide;
    this.mDen = rawMat(VERT, DEN_FRAG, {
      ...common(), uDenDim: { value: new THREE.Vector3() }, uDenTiles: { value: new THREE.Vector2() },
      tTrees: { value: null }, tGrid: { value: null }, uCell: { value: 4 }, tSolid: { value: null }, uNSolid: { value: 0 },
    });
    this.mLm = rawMat(VERT, LM_FRAG, { ...trace(), tPos: { value: null }, tNor: { value: null } });
    this.mVol = rawMat(VERT, VOL_FRAG, trace());
    for (const m of [this.mLm, this.mVol]) {
      m.blending = THREE.CustomBlending;
      m.blendEquation = THREE.AddEquation;
      m.blendSrc = THREE.OneFactor;
      m.blendDst = THREE.OneFactor;
    }
    this.programs = [this.mTop, this.mLmPos, this.mDen, this.mLm, this.mVol];
  }

  get busy() { return this.jobs.length > 0; }
  isQueued(sec) { return this.jobs.some((j) => j.sec === sec); }

  enqueue(sec, prev, next) {
    if (sec.gi.baked || this.isQueued(sec)) return;
    this.jobs.push({ sec, prev, next, stage: 'setup' });
  }
  cancel(sec) {
    const i = this.jobs.findIndex((j) => j.sec === sec);
    if (i < 0) return;
    this.dropTemps(this.jobs[i]);
    this.jobs.splice(i, 1);
  }

  // Do a slice of baking. boost > 1 does more (at start-up). `left` is how long there is until the
  // section must be ready (s), and `base` the display's interval. The work is spread evenly over
  // most of that time, as hurrying only makes frames late.
  step(boost = 1, left = Infinity, base = 1 / 60) {
    if (!this.jobs.length) return;
    const job = this.jobs[0];
    if (boost === 1) {
      const todo = Math.max(WORK_MIN, (job.work ?? WORK) - (job.did ?? 0)), frames = Math.max(1, left / Math.max(base, 1 / 60));
      this.speed = Math.min(2, Math.max(0.12, (1.25 * todo) / frames));
    }
    // Any slice, however thin, costs about a millisecond of the graphics card's time to set up. So
    // it is done a gulp at a time, every few frames, and the frames between make up for it.
    this.owed += this.speed * boost;
    if (this.owed < GULP) return;
    const work = this.owed;
    this.owed = 0;
    job.did = (job.did ?? 0) + work;
    const r = this.renderer;
    const saved = { target: r.getRenderTarget(), autoClear: r.autoClear, color: r.getClearColor(new THREE.Color()), alpha: r.getClearAlpha() };
    r.autoClear = false;
    this.advance(job, work);
    r.setRenderTarget(saved.target);
    r.autoClear = saved.autoClear;
    r.setClearColor(saved.color, saved.alpha);
    if (job.stage === 'done') this.jobs.shift();
  }

  draw(mat, target, y0 = 0, rows = Infinity) {
    const r = this.renderer;
    this.quad.material = mat;
    const h = target.height;
    target.scissor.set(0, y0, target.width, Math.min(rows, h - y0));
    target.scissorTest = true;
    r.setRenderTarget(target);
    r.render(this.quadScene, this.cam);
    target.scissorTest = false;
  }

  advance(job, speed) {
    switch (job.stage) {
      case 'setup': this.setup(job); job.stage = 'density'; job.row = 0; return;
      case 'density': {
        const rows = Math.max(8, Math.ceil(300 * speed));
        this.draw(this.mDen, job.den, job.row, rows);
        job.row += rows;
        if (job.row >= job.den.height) {
          Object.assign(job, { stage: 'pass', pass: 0, part: 'lm', row: 0, slice: 0, baseSeed: job.sec.spec.seed >>> 0 });
          // how much there is to do, in the units of `speed` (the slices with bulbs count for more)
          const one = (t, n) => (t.width * t.height * (n - BULB_SLICES + BULB_SLICES / BULB_COST)) / SLICE_FRAGS;
          job.work = (job.did ?? 0) + PASSES * (one(job.lm[0], LM_SLICES) + one(job.vol[0], VOL_SLICES)) + WORK_SHADE;
          this.bindPass(job);
        }
        return;
      }
      case 'pass': {
        const lm = job.part === 'lm';
        const target = lm ? job.lm[job.pass % 2] : job.vol[job.pass % 2];
        const slices = lm ? LM_SLICES : VOL_SLICES;
        const mat = lm ? this.mLm : this.mVol;
        if (job.slice === 0 && job.row === 0) {   // a fresh sum for this pass
          this.renderer.setRenderTarget(target);
          this.renderer.setClearColor(0x000000, 0);
          this.renderer.clear(true, false, false);
        }
        const u = mat.uniforms, every = slices / BULB_SLICES;
        u.uWeight.value = 1 / slices;
        u.uBulbScale.value = job.slice % every === 0 ? every : 0;
        u.uSeed.value = (job.baseSeed ^ Math.imul(job.pass * 64 + job.slice + 1, 0x9e3779b1)) >>> 0;
        const bulbSlice = u.uBulbScale.value > 0;   // these also loop over every bulb: about 3x the cost
        const rows = Math.max(4, Math.round((SLICE_FRAGS * speed * (bulbSlice ? BULB_COST : 1)) / target.width));
        this.draw(mat, target, job.row, rows);
        job.row += rows;
        if (job.row >= target.height) {
          job.row = 0;
          job.slice++;
          if (job.slice >= slices) {
            job.slice = 0;
            if (lm) job.part = 'vol';
            else {
              job.part = 'lm';
              job.pass++;
              if (job.pass >= PASSES) job.stage = 'shade'; else this.bindPass(job);
            }
          }
        }
        return;
      }
      case 'shade':
        if (this.shade.step(job, speed)) { this.finish(job); job.stage = 'done'; }
    }
  }

  // uniforms for pass job.pass: read the previous pass's results, write into the other buffer
  bindPass(job) {
    const k = job.pass, prevLm = job.lm[(k + 1) % 2], prevVol = job.vol[(k + 1) % 2];
    for (const m of [this.mLm, this.mVol]) {
      const u = m.uniforms;
      this.bindCommon(u, job);
      u.tDen.value = job.den.texture;
      u.uDenDim.value.copy(job.denDim);
      u.uDenTiles.value.copy(job.denTiles);
      u.tEmit.value = job.emit;
      u.uNEmit.value = job.nEmit;
      u.tLM.value = prevLm.texture;
      u.uLmDim.value.set(LM_W, job.lmH);
      u.uLmLen.value = job.sec.length;
      u.tV0.value = prevVol.textures[0];
      u.tV1.value = prevVol.textures[1];
      u.uVolDim.value.copy(job.volDim);
      u.uVolTiles.value.copy(job.volTiles);
      u.uFirst.value = k === 0 ? 1 : 0;
    }
    this.mLm.uniforms.tPos.value = job.lmPos.textures[0];
    this.mLm.uniforms.tNor.value = job.lmPos.textures[1];
  }
  bindCommon(u, job) {
    u.tTop.value = job.top.texture;
    u.uBox.value.copy(job.box);
    u.uDefY.value = job.defY;
  }

  setup(job) {
    const sec = job.sec, T = sec.track, r = this.renderer;
    const ox = sec.ox, oz = sec.oz;

    /* the traced region: everything within BOX_LAT of the centreline, MARGIN past each end */
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, ysum = 0, yn = 0;
    const c = {};
    for (let s = sec.s0 - MARGIN; s <= sec.s1 + MARGIN; s += 4) {
      T.sample(s, c);
      for (const lat of [-BOX_LAT, BOX_LAT]) {
        const x = c.x + lat * c.nx - ox, z = c.z + lat * c.nz - oz;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      }
      ysum += c.y; yn++;
    }
    x0 = Math.floor(x0); z0 = Math.floor(z0);
    const bw = Math.ceil(x1 - x0), bd = Math.ceil(z1 - z0);
    job.box = new THREE.Vector4(x0, z0, bw, bd);
    job.defY = ysum / yn;

    /* top map, rendered from this section's ground strip and its neighbours' */
    job.top = rt(Math.ceil(bw / TOP_RES), Math.ceil(bd / TOP_RES));
    const tu = this.mTop.uniforms;
    tu.uBox.value.copy(job.box);
    r.setRenderTarget(job.top);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    const sc = new THREE.Scene();
    for (const s of [job.prev, sec, job.next]) {
      if (!s || !s.groundMesh) continue;
      const mesh = new THREE.Mesh(s.groundMesh.geometry, this.mTop);
      mesh.frustumCulled = false;
      sc.add(mesh);
      tu.uOff.value.set(s.ox - ox, 0, s.oz - oz);
      tu.uSOff.value = s.s0 - s.lmS0 - sec.s0;
      r.render(sc, this.cam);   // one render each, so each gets its own offsets
      sc.remove(mesh);
    }

    /* lightmap positions and normals, from the section's own ground strip */
    job.lmH = Math.round(sec.length / LM_DS) + 1;
    job.lmPos = rt(LM_W, job.lmH, { type: THREE.FloatType, count: 2, filter: THREE.NearestFilter });
    const gmesh = sec.groundMesh;
    const lu = this.mLmPos.uniforms;
    lu.uLmS0.value = sec.lmS0;
    lu.uLmLen.value = sec.length;
    lu.uLmDim.value.set(LM_W, job.lmH);
    const lmMesh = new THREE.Mesh(gmesh.geometry, this.mLmPos);
    lmMesh.frustumCulled = false;
    const sc2 = new THREE.Scene();
    sc2.add(lmMesh);
    r.setRenderTarget(job.lmPos);
    r.clear(true, false, false);
    r.render(sc2, this.cam);

    /* trees from this section and its neighbours, and a 4 m grid of which trees touch each cell */
    const trees = [];
    for (const s of [job.prev, sec, job.next]) {
      if (!s || !s.items) continue;
      const dx = s.ox - ox, dz = s.oz - oz;
      for (const it of s.items) {
        if (it.dead) continue;
        const x = it.pos.x + dx, z = it.pos.z + dz, R = it.H * it.wf * it.v.o.width * 0.36;
        if (x + R < x0 || x - R > x0 + bw || z + R < z0 || z - R > z0 + bd) continue;
        const o = it.v.o;
        trees.push({ x, z, y: it.pos.y, H: it.H, cs: it.H * it.wf * o.width, base: o.base, T: o.tiers, R, o });
      }
    }
    const nT = Math.min(trees.length, 4096);
    const td = new Float32Array(nT * 3 * 4);
    for (let i = 0; i < nT; i++) {
      const t = trees[i];
      td.set([t.x, t.z, t.y, t.H], i * 4);
      td.set([t.cs, t.base, t.T, t.o.round], (nT + i) * 4);
      td.set([t.o.snap, t.o.dens, t.base > 0.14 ? 1 : 0, 0], (2 * nT + i) * 4);
    }
    job.trees = new THREE.DataTexture(nT ? td : new Float32Array(12), Math.max(nT, 1), 3, THREE.RGBAFormat, THREE.FloatType);
    job.trees.needsUpdate = true;
    const CELL = 4, gw = Math.ceil(bw / CELL), gd = Math.ceil(bd / CELL);
    const grid = new Float32Array(gw * 4 * gd * 4).fill(-1), count = new Uint8Array(gw * gd);
    for (let i = 0; i < nT; i++) {
      const t = trees[i];
      const cx0 = Math.max(0, Math.floor((t.x - t.R - x0) / CELL)), cx1 = Math.min(gw - 1, Math.floor((t.x + t.R - x0) / CELL));
      const cz0 = Math.max(0, Math.floor((t.z - t.R - z0) / CELL)), cz1 = Math.min(gd - 1, Math.floor((t.z + t.R - z0) / CELL));
      for (let cz = cz0; cz <= cz1; cz++) {
        for (let cx = cx0; cx <= cx1; cx++) {
          const k = cz * gw + cx;
          if (count[k] >= 16) continue;
          grid[(cz * gw * 4 + cx * 4) * 4 + count[k]] = i;
          count[k]++;
        }
      }
    }
    job.grid = new THREE.DataTexture(grid, gw * 4, gd, THREE.RGBAFormat, THREE.FloatType);
    job.grid.needsUpdate = true;

    /* density atlas */
    const dn = new THREE.Vector3(Math.ceil(bw / DEN_RES), Math.ceil(bd / DEN_RES), Math.round(DEN_H / DEN_RES));
    const [dtx, dty] = tilesFor(dn.z);
    job.denDim = dn;
    job.denTiles = new THREE.Vector2(dtx, dty);
    job.den = rt(dn.x * dtx, dn.y * dty, { type: THREE.UnsignedByteType, format: THREE.RedFormat });
    const du = this.mDen.uniforms;
    this.bindCommon(du, job);
    du.uDenDim.value.copy(dn);
    du.uDenTiles.value.copy(job.denTiles);
    du.tTrees.value = job.trees;
    du.tGrid.value = job.grid;
    du.uCell.value = CELL;
    const solids = [job.prev, sec, job.next].flatMap((s) => (s?.solids ?? []).map((b) => ({ ...b, x: b.x + s.ox - ox, z: b.z + s.oz - oz }))).slice(0, 64), nS = Math.max(1, solids.length);
    const sd = new Float32Array(nS * 12);
    solids.forEach((b, i) => { sd.set([b.x, b.z, b.cos, b.sin], i * 4); sd.set([b.hx, b.hz, b.h, b.rise], (nS + i) * 4); sd.set([b.y, b.along === 'x' ? 1 : 0, 0, 0], (2 * nS + i) * 4); });
    job.solids = new THREE.DataTexture(sd, nS, 3, THREE.RGBAFormat, THREE.FloatType);
    job.solids.needsUpdate = true;
    du.tSolid.value = job.solids;
    du.uNSolid.value = solids.length;

    /* Emitters: every bulb nearby, or when there are too many, a subset carrying the same total
       power. The strong lights, such as lanterns, are always in it with their own power. The rest
       are picked at even steps of running power, so each one picked stands for its neighbours,
       and has the mixed colour of a mixed string if it stands for many. */
    const bulbs = [];
    for (const s of [job.prev, sec, job.next]) {
      if (!s || !s.emit) continue;
      const dx = s.ox - ox, dz = s.oz - oz, e = s.emit;
      for (let i = 0; i < e.n; i++) {
        const x = e.pos[i * 3] + dx, y = e.pos[i * 3 + 1], z = e.pos[i * 3 + 2] + dz;
        if (x < x0 - 15 || x > x0 + bw + 15 || z < z0 - 15 || z > z0 + bd + 15) continue;
        bulbs.push([x, y, z, e.power[i], e.hue[i], e.hood[i]]);
      }
    }
    let list = bulbs;
    if (bulbs.length > MAX_EMIT) {
      const strong = bulbs.filter((b) => b[3] >= STRONG).sort((a, b) => b[3] - a[3]);
      list = strong.slice(0, MAX_EMIT / 2);
      const weak = bulbs.filter((b) => b[3] < STRONG).concat(strong.slice(MAX_EMIT / 2)), n = MAX_EMIT - list.length;
      const step = weak.reduce((a, b) => a + b[3], 0) / n;
      let run = 0, next = step / 2;
      weak.forEach((b, i) => {
        run += b[3];
        const many = step > b[3] * 2.5 && [1, 2, 3].some((k) => weak[i + k] && weak[i + k][4] !== b[4]);
        while (next < run && list.length < MAX_EMIT) { list.push([b[0], b[1], b[2], step, many ? MIXED : b[4], b[5]]); next += step; }
      });
    }
    const ne = list.length, ed = new Float32Array(Math.max(ne, 1) * 4);
    list.forEach((b, i) => ed.set([b[0], b[1], b[2], Math.min(b[3], 63) + 64 * b[4] + 1024 * b[5]], i * 4));
    job.emit = new THREE.DataTexture(ed, Math.max(ne, 1), 1, THREE.RGBAFormat, THREE.FloatType);
    job.emit.needsUpdate = true;
    job.nEmit = ne;

    /* outputs, double-buffered between passes */
    const vn = new THREE.Vector3(Math.ceil(bw / VOL_RES), Math.ceil(bd / VOL_RES), Math.round(VOL_H / VOL_RES));
    const [vtx, vty] = tilesFor(vn.z);
    job.volDim = vn;
    job.volTiles = new THREE.Vector2(vtx, vty);
    job.vol = [rt(vn.x * vtx, vn.y * vty, { count: 2 }), rt(vn.x * vtx, vn.y * vty, { count: 2 })];
    job.lm = [rt(LM_W, job.lmH), rt(LM_W, job.lmH)];
    for (const t of [...job.vol, ...job.lm]) {
      r.setRenderTarget(t);
      r.clear(true, false, false);
    }
  }

  finish(job) {
    const g = job.sec.gi, u = g.uniforms, last = (PASSES - 1) % 2;
    u.tGITop.value = job.top.texture;
    u.tGIV0.value = job.vol[last].textures[0];
    u.tGIV1.value = job.vol[last].textures[1];
    u.tGILM.value = job.lm[last].texture;
    u.uGIBox.value.copy(job.box);
    u.uGIDefY.value = job.defY;
    u.uGIVolDim.value.copy(job.volDim);
    u.uGIVolTiles.value.copy(job.volTiles);
    u.uGILmDim.value.set(LM_W, job.lmH);
    u.uGILmS0.value = job.sec.lmS0;
    u.uGILmLen.value = job.sec.length;
    g.keep.push(job.top, job.vol[last], job.lm[last]);
    job.vol[last] = null;
    job.lm[last] = null;
    job.top = null;
    this.dropTemps(job);
    g.baked = true;
  }

  dropTemps(job) {
    this.shade.drop(job);
    for (const k of ['top', 'lmPos', 'den']) if (job[k]) { job[k].dispose(); job[k] = null; }
    for (const k of ['vol', 'lm']) if (job[k]) for (const t of job[k]) t?.dispose();
    for (const k of ['trees', 'grid', 'emit', 'solids']) if (job[k]) { job[k].dispose(); job[k] = null; }
  }

  // shader warm-up: run each bake program once on a tiny target so none compiles mid-walk
  warm() {
    const r = this.renderer, t = rt(4, 4), t2 = rt(4, 4, { count: 2 });
    const saved = r.getRenderTarget();
    for (const m of [this.mDen, this.mLm, this.mVol]) {
      for (const [k, u] of Object.entries(m.uniforms)) if (k.startsWith('t') && u.value === null) u.value = t.texture;
      this.draw(m, m === this.mVol ? t2 : t);
    }
    r.setRenderTarget(saved);
    t.dispose(); t2.dispose();
  }
}
