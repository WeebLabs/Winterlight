import * as THREE from 'three';
import { coatShader } from './beast.js';
import { makeTreeVariants, makeNeedleTexture, FILL_FADE, FAR_FADE, LOD_XF } from './trees.js';
import { rng } from '../util.js';
import { makeFlora, makeTwigTexture } from './flora.js';
import { COLORS, FOG_DENSITY } from '../config.js';
import { LAT_MAX, LAT_POW, VOL_H, SKY_L, makeGIState } from '../gi.js';
import { SHADE_GLSL } from '../shade.js';
import { WIND, WIND_GLSL, TIE_GLSL } from './wind.js';
import { makeThings } from './props.js';

/*
  Assets shared by every section: tree variants, materials and the uniforms they read.
  Sections own only their instance data, so building and dropping one is cheap.
*/

const v3 = (c) => `vec3(${c.r.toFixed(5)}, ${c.g.toFixed(5)}, ${c.b.toFixed(5)})`;
const NOISE_GLSL = /* glsl */ `
float tnHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float tnNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tnHash(i), tnHash(i + vec3(1, 0, 0)), f.x), mix(tnHash(i + vec3(0, 1, 0)), tnHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(tnHash(i + vec3(0, 0, 1)), tnHash(i + vec3(1, 0, 1)), f.x), mix(tnHash(i + vec3(0, 1, 1)), tnHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;


/*
  Baked lighting for the standard materials (see gi.js). Three's own lights are not used: each
  material adds the section's baked irradiance as indirect light, and the moon as direct light
  scaled by its baked visibility, with the per-pixel (bumped) normal.
*/
const GI_VERT = /* glsl */ `
  vec4 giW = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    giW = instanceMatrix * giW;
  #endif
  vGIW = (modelMatrix * giW).xyz;`;
const GI_FRAG_DECL = /* glsl */ `
varying vec3 vGIW;
uniform sampler2D tGITop, tGIV0, tGIV1, tGILM;
uniform vec4 uGIBox;
uniform vec3 uGIVolDim, uGIOrigin, uMoonDirW, uMoonE;
uniform vec2 uGIVolTiles, uGILmDim;
uniform float uGIDefY, uGILmS0, uGILmLen, uGIShadeOn;
uniform sampler2D tGIShade;
uniform highp sampler2DShadow tGIMoon;
uniform mat4 uGIMoonM;
${SHADE_GLSL}
// the moon as seen past everything near the trail, where there is a map of that; elsewhere mv, the
// coarse figure. off is how far in front of the surface to ask, so that it does not shade itself.
// Real crowns are not solid: moonlight seeps down through them, from needle to needle, and comes
// back up off the lit snow around. s is what is seen past the true shapes, mv the coarse figure:
// halfway between open sky and thick wood, the most light seeps in.
float giSeep(float s, float mv) { return mix(0.07 + 0.5 * mv * (1.0 - mv), 1.0, s); }
float giMoon(vec3 wp, vec3 n, float off, float mv) {
  vec3 q = (uGIMoonM * vec4(wp - uGIOrigin + n * off + uMoonDirW * off, 1.0)).xyz;
  float in01 = uGIShadeOn * (1.0 - smoothstep(0.93, 1.0, max(abs(q.x), abs(q.y))));
  if (in01 <= 0.0) return mv;
  q = q * 0.5 + 0.5;
  // a soft edge close by, one look far off
  if (distance(wp, cameraPosition) > 35.0) return mix(mv, giSeep(texture(tGIMoon, q), mv), in01);
  vec2 e = 1.3 / vec2(textureSize(tGIMoon, 0));
  float s = texture(tGIMoon, q + vec3(e.x, e.y * 0.4, 0.0)) + texture(tGIMoon, q + vec3(-e.x * 0.4, e.y, 0.0)) + texture(tGIMoon, q + vec3(-e.x, -e.y * 0.4, 0.0)) + texture(tGIMoon, q + vec3(e.x * 0.4, -e.y, 0.0));
  return mix(mv, giSeep(s * 0.25, mv), in01);
}
vec2 giAtlas(vec2 uv, float layer) {
  vec2 c = clamp(uv, 0.5 / uGIVolDim.xy, 1.0 - 0.5 / uGIVolDim.xy);
  return (vec2(mod(layer, uGIVolTiles.x), floor(layer / uGIVolTiles.x)) + c) / uGIVolTiles;
}
void giProbe(vec3 wp, out vec4 v0, out vec3 v1) {
  vec3 lp = wp - uGIOrigin;
  vec2 uv = clamp((lp.xz - uGIBox.xy) / uGIBox.zw, 0.0, 1.0);
  vec4 tp = texture2D(tGITop, uv);
  float l = (lp.y - (tp.w > 0.5 ? tp.x : uGIDefY)) / ${VOL_H.toFixed(1)} * uGIVolDim.z - 0.5;
  float l0 = clamp(floor(l), 0.0, uGIVolDim.z - 1.0), l1 = min(l0 + 1.0, uGIVolDim.z - 1.0), f = clamp(l - l0, 0.0, 1.0);
  vec2 a = giAtlas(uv, l0), b = giAtlas(uv, l1);
  v0 = mix(texture2D(tGIV0, a), texture2D(tGIV0, b), f);
  v1 = mix(texture2D(tGIV1, a).xyz, texture2D(tGIV1, b).xyz, f);
}
float giLum(vec3 c) { return max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-5); }
vec3 giFacing(vec4 v0, vec3 v1, vec3 n) { return PI * v0.rgb * max(1.0 + (2.0 / 3.0) * dot(v1, n) / giLum(v0.rgb), 0.0); }
vec3 giIrradiance(vec3 wp, vec3 n, out float moonVis) {
  vec4 v0; vec3 v1;
  giProbe(wp, v0, v1);
  moonVis = v0.a;
  return giFacing(v0, v1, n);
}
// The shine of a surface of roughness r under a light in direction L, times the cosine (GGX).
float giShine(vec3 n, vec3 V, vec3 L, float r, float f0) {
  float nl = dot(n, L);
  if (nl <= 0.0) return 0.0;
  vec3 h = normalize(V + L);
  float a = r * r, a2 = a * a, nv = max(dot(n, V), 0.02), nh = max(dot(n, h), 0.0), k = nh * nh * (a2 - 1.0) + 1.0;
  float vis = 0.5 / (nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2));
  return a2 / (PI * k * k) * vis * nl * (f0 + (1.0 - f0) * pow(1.0 - max(dot(V, h), 0.0), 5.0));
}
float giLatToU(float lat) { return sign(lat) * pow(min(abs(lat) / ${LAT_MAX.toFixed(1)}, 1.0), ${(1 / LAT_POW).toFixed(6)}); }
vec2 giLmUV(vec2 t) {
  vec2 f = vec2(giLatToU(t.y) * 0.5 + 0.5, clamp((t.x - uGILmS0) / uGILmLen, 0.0, 1.0));
  return (f * (uGILmDim - 1.0) + 0.5) / uGILmDim;
}`;
// The shadow of an animal, from its own small map (wildlife.js), and how much of the light from all
// round it takes from the snow under it.
const BEAST_GLSL = /* glsl */ `
uniform highp sampler2DShadow tBeast;
uniform mat4 uBeastM;
uniform float uBeastOn;
uniform int uBeastN;
uniform vec4 uBeastA[4], uBeastB[4];
float beastMoon(vec3 p) {
  if (uBeastOn <= 0.0) return 1.0;
  vec3 q = (uBeastM * vec4(p, 1.0)).xyz;
  if (max(abs(q.x), abs(q.y)) > 0.995 || q.z < -1.0) return 1.0;
  q = q * 0.5 + 0.5; q.z = min(q.z, 0.9999);
  vec2 e = 1.4 / vec2(textureSize(tBeast, 0));
  float s = texture(tBeast, q + vec3(e.x, e.y * 0.4, 0.0)) + texture(tBeast, q + vec3(-e.x * 0.4, e.y, 0.0)) + texture(tBeast, q + vec3(-e.x, -e.y * 0.4, 0.0)) + texture(tBeast, q + vec3(e.x * 0.4, -e.y, 0.0));
  return mix(1.0, s * 0.25, uBeastOn);
}
float beastNear(vec3 p) {
  float o = 1.0;
  for (int i = 0; i < 4; i++) {
    if (i >= uBeastN) break;
    vec2 d = p.xz - uBeastA[i].xy, l = vec2(d.x * uBeastA[i].z - d.y * uBeastA[i].w, d.x * uBeastA[i].w + d.y * uBeastA[i].z) / uBeastB[i].xy;
    o *= 1.0 - uBeastB[i].z * exp(-dot(l, l) * 0.8);
  }
  return o;
}`;
const SKY_LEAK = [0.030, 0.055, 0.115];
const GLITTER = 9;           // how much brighter a flash is than the light falling on the snow
const GLITTER_SHARE = 0.10;  // how many of the places for a crystal hold one, 0 to 1
// Glitter. Snow is strewn with flat crystals, each a tiny mirror: it flashes when the angle between
// the eye and one of the lights is just right, and goes dark again as the viewer moves on. Every
// crystal has a place, a brightness and a random vector; the direction to the eye, turned along
// that vector, runs it through its flashes, as if past a row of lights. So nothing flickers by
// itself: the snow glitters only as the camera moves, quickly close by and slowly far off.
//
// x is the place on the ground (repeating every 256 m), with its screen derivatives, V the way to
// the eye, and the last two the light of the moon and of the lamps there. As with the powder, cells
// of one crystal each keep to a size in pixels, two octaves fading into each other, and a crystal
// is always drawn as a round point of about a pixel, however the ground is tilted.
const GLITTER_GLSL = /* glsl */ `
uniform sampler2D tRand;
uniform float uPxScale;
// four random numbers for each whole i, from a 256 x 256 texture (much cheaper than hashing)
vec4 rand4(vec2 i, float seed) { return texelFetch(tRand, ivec2(mod(i + seed * vec2(37.0, 101.0), 256.0)), 0); }
vec3 glitter(vec2 x, vec2 dx, vec2 dy, vec3 V, vec3 moonL, vec3 lampL) {
  float det = dx.x * dy.y - dx.y * dy.x, big = max(1.0, uPxScale / 1100.0), size = sqrt(big);
  if (abs(det) < 1e-12) return vec3(0.0);
  mat2 toPx = mat2(dy.y, -dx.y, -dy.x, dx.x) / det;
  float m = max(length(dx), length(dy)), L = max(log2(max(sqrt(abs(det)), m * 0.3) * 6.0 * big), -7.0), l0 = floor(L), t = L - l0;
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 2; k++) {
    float l = l0 + float(k), c = exp2(l);
    vec2 p = x / c, i = floor(p), im = mod(i, 256.0 / c), at = im + floor(im / 256.0) * vec2(59.0, 23.0);
    vec4 h = rand4(at, 91.0 + l);
    vec2 px = toPx * ((p - i - 0.5 - (h.xy - 0.5) * 0.7) * c) / size;
    float spot = exp(-dot(px, px) * 3.2);
    if (spot < 0.02) continue;
    vec4 g = rand4(at.yx, 131.0 + l);
    if (g.w < 1.0 - ${GLITTER_SHARE.toFixed(2)}) continue;   // most cells hold no crystal worth seeing
    float flash = pow(0.5 + 0.5 * cos(dot(V, vec3(h.zw, g.x) - 0.5) * 56.0 + g.y * 6.2832), 30.0);
    // a few are far brighter than the rest, and split the light a little into its colours
    float b = (g.w - 1.0) / ${GLITTER_SHARE.toFixed(2)} + 1.0; b = b * b * b + 0.08;
    vec3 tint = mix(vec3(1.0), 1.0 + cos(6.2832 * (h.z + vec3(0.0, 0.33, 0.67))), 0.28 * h.w);
    sum += (k == 0 ? 1.0 - t : t) * spot * flash * b * tint * (g.z < 0.5 ? moonL : lampL);
  }
  return sum * ${GLITTER.toFixed(1)};
}
// The part of the baked light that comes from lamps, which are warm, not from the whole blue sky.
// Raised, as crystals lit by many small lamps close by flash in more directions than by one moon.
vec3 lampPart(vec3 e) { return e * smoothstep(0.55, 1.5, e.r / max(e.b, 1e-4)) * 1.7; }`;
const GI_PROBE_LIGHT = /* glsl */ `
  {
    vec3 nW = inverseTransformDirection(normal, viewMatrix);
    float mv;
    vec3 E = giIrradiance(vGIW, nW, mv);
    reflectedLight.indirectDiffuse += E * BRDF_Lambert(material.diffuseColor);
    reflectedLight.directDiffuse += mv * uMoonE * max(dot(nW, uMoonDirW), 0.0) * BRDF_Lambert(material.diffuseColor);
  }`;
// Needles, twigs and the snow on them let light through and scatter it, so foliage is lit softly
// round to its shaded side, and glows at the edges when the moon stands behind it.
const GI_FOLIAGE_LIGHT = /* glsl */ `
  {
    vec3 nW = inverseTransformDirection(normal, viewMatrix);
    float mv;
    // the light at a wall is read a little in front of it, clear of the dark inside the house
    vec4 v0; vec3 v1;
    giProbe(vGIW + (vFol.y > 0.9 && vFol.x > 1.5 ? nW * 0.8 : vec3(0.0)), v0, v1);
    if (vFol.x > 1.5 && vFol.y > 1.5) {
      // Snow on a roof is one broad smooth face, on which every probe that lies buried in the house, or
      // in the shadow of a single bough, would show as a dark blot. So it takes its light from all
      // round, and most from the probes that see any.
      float w = giLum(v0.rgb) + 1e-3, sum = w;
      vec4 a0 = v0 * w, b0; vec3 a1 = v1 * w, b1;
      vec3 t1 = normalize(cross(nW, abs(nW.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), t2 = cross(nW, t1);
      for (int k = 0; k < 5; k++) {
        float an = float(k) * 1.2566 + 0.4;
        giProbe(vGIW + nW * 1.5 + (t1 * cos(an) + t2 * sin(an)) * 1.7, b0, b1);
        w = giLum(b0.rgb) + 1e-3; a0 += b0 * w; a1 += b1 * w; sum += w;
      }
      v0 = vec4(a0.rgb / sum, v0.a); v1 = a1 / sum;
    }
    vec3 E = giFacing(v0, v1, nW);
    mv = v0.a;
    // The night sky seen through the gaps in the crowns: too fine for the bake, whose trees are soft
    // clouds, but without it a stand with no lamps near it is one black shape.
    if (vFol.y < 0.5 || (vFol.y > 1.5 && vFol.x < 0.5)) E += vec3(${SKY_LEAK.join(', ')}) * (0.35 + 0.65 * max(nW.y, 0.0)) * smoothstep(0.0, 0.12, dot(vColor, vec3(1.0)));
    // A lamp under a thin roof reaches the probes over it, so strong and so much from below that they
    // forget the sky. But a roof always has the night sky over it, and lit trees and snow around.
    if (vFol.x > 1.5 && vFol.y > 1.5) E = max(E, ${v3(SKY_L)} * PI * (0.2 + 0.4 * max(nW.y, 0.0)) + 0.22 * PI * v0.rgb);
    reflectedLight.indirectDiffuse += E * BRDF_Lambert(material.diffuseColor);
    mv = giMoon(vGIW, nW, vFol.y < 0.9 || (vFol.y > 1.5 && vFol.x < 0.5) ? 0.16 : 0.035, mv);
    if (vFol.x > 1.5 && vFol.y > 1.5) mv = 0.3 + 0.7 * mv;   // light carries sideways within deep snow
    float nl = dot(nW, uMoonDirW), wr = max((nl + 0.45) / 1.45, 0.0);
    float cm = max(dot(normalize(vGIW - cameraPosition), uMoonDirW), 0.0);
    float thin = vFol.y < 0.5 ? 1.0 : (vFol.y > 1.5 ? 0.55 : 0.1);
    float through = thin * (0.16 + 1.5 * pow(cm, 5.0));
    reflectedLight.directDiffuse += mv * uMoonE * (wr * wr + through) * BRDF_Lambert(material.diffuseColor);
    gMoonL = mv * uMoonE; gLampL = lampPart(E);
    // Shine, by the kind of surface: wrought iron, ribbon, paint and wrapping paper most, then ice,
    // stone, timber and waxy needles, bark least. Snow and frost have none but their glitter.
    float gR = 0.0, gA = 0.0, gF = 0.04;
    if (vFol.y < 0.5) { gR = 0.52; gA = 0.55 * (1.0 - smoothstep(25.0, 40.0, distance(cameraPosition, vGIW))); }
    else if (vFol.y > 1.5 || vFol.y < 0.9) gA = 0.0;
    else if (vFol.y < 0.98) { gR = 0.55; gA = 0.8; }
    else if (vFol.y < 1.03) { gR = 0.36; gA = 1.0; gF = 0.06; }
    else if (vFol.y < 1.09) { gR = 0.66; gA = 0.7; }
    else if (vFol.y < 1.15) { gR = 0.50; gA = 0.8; }
    else if (vFol.y < 1.35) { gR = 0.55; gA = 0.7; }
    else { gR = 0.16; gA = 1.0; }
    gA *= 1.0 - smoothstep(0.22, 0.55, giLum(diffuseColor.rgb));
    if (gA > 0.0 && (vFol.y > 0.5 || distance(cameraPosition, vGIW) < 40.0)) {
      vec3 Vw = normalize(cameraPosition - vGIW);
      if (dot(nW, Vw) < 0.0) nW = -nW;
      vec3 shine = mv * uMoonE * giShine(nW, Vw, uMoonDirW, gR, gF);
      // The probes say which way most of the light comes from, and how much it keeps to that way:
      // one lamp gives a small bright spot, light from all round a broad faint one.
      float one = clamp(length(v1) / (3.0 * giLum(v0.rgb)), 0.0, 1.0);
      shine += 4.0 * PI * v0.rgb * one * giShine(nW, Vw, normalize(v1 + 1e-6), mix(0.95, gR, smoothstep(0.1, 0.75, one)), gF);
      // and the rest of the surroundings, mirrored dimly, more toward the rim
      float rim = pow(1.0 - max(dot(nW, Vw), 0.0), 5.0);
      shine += giFacing(v0, v1, reflect(-Vw, nW)) / PI * (gF + (1.0 - gR) * (1.0 - gF) * rim) * (1.0 - 0.5 * gR);
      reflectedLight.directSpecular += shine * gA;
    }
  }`;
function giVertex(sh) {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vGIW;')
    .replace('#include <project_vertex>', '#include <project_vertex>' + GI_VERT);
}

/*
  Spruce shading. The fir geometry (trees.js) tags each vertex as a needle card, snow, or plain:
  - needle cards are cut out by the needle texture, with alpha to coverage so their edges stay
    fine under multisampling; their coverage is raised as the texture shrinks into its smaller
    mipmaps, so distant trees do not thin out;
  - lumps of snow on the boughs are shaped into pads by folded noise, which gives them their
    outline, their creases and a bump that catches the moonlight; snow on anything else has a
    slightly uneven rim. Their insides, seen from below, are left out;
  - plain parts (bark, the dark core) keep their vertex colour;
  - filler sprays (only in the full detail) are drawn in toward the trunk with distance, so
    they are hidden by the time the tree switches to the middle level, which has none;
  - far away, whole trees dissolve into the fog before they are left out, rather than vanish;
  - a tree changing level of detail dissolves from one level's copy into the other's;
  - the wind sways it all (wind.js), by the same rule at every level, so the levels stay in step.
  The fine detail fades out as it shrinks toward a pixel, so distant trees stay calm.
*/
function treeShader(sh, lit) {
  giVertex(sh);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vTP;\nattribute vec2 aTUv, aFol;\nvarying vec2 vTUv, vFol;\nvarying float vFade;\nvarying vec2 vLod;\n' + WIND_GLSL)
    .replace('#include <color_vertex>', `#include <color_vertex>
  // the instance colour is not a colour here: red is the tree's shade, green and blue its change
  // of level (see cullTrees in sections/base.js). Undergrowth has no levels: its blue is -1, and
  // its green how supple it is.
  #ifdef USE_INSTANCING_COLOR
    vColor = color * instanceColor.r;
    vLod = instanceColor.gb;
  #else
    vLod = vec2(0.0);
  #endif`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
  vTUv = aTUv;
  vFol = aFol;
  #ifdef USE_INSTANCING
    vec3 tCrown = (modelMatrix * instanceMatrix * vec4(0.0, 0.5, 0.0, 1.0)).xyz;
  #else
    vec3 tCrown = (modelMatrix * vec4(0.0, 0.5, 0.0, 1.0)).xyz;
  #endif
  float tDist = distance(tCrown, cameraPosition);
  // filler sprays draw in toward the trunk, out of sight, as the tree nears the distance where
  // the middle level of detail (which has none) takes over
  if (aFol.y > 0.1 && aFol.y < 0.5) {
    transformed.xz *= 1.0 - 0.75 * smoothstep(${FILL_FADE[0].toFixed(1)}, ${FILL_FADE[1].toFixed(1)}, tDist);
  }
  vFade = 1.0 - smoothstep(${FAR_FADE[0].toFixed(1)}, ${FAR_FADE[1].toFixed(1)}, tDist);
  #ifdef USE_INSTANCING_COLOR
    float wFlex = instanceColor.b < -0.5 ? instanceColor.g : 1.0;
    if (wFlex > 0.0 && tDist < 100.0) {
      mat3 wI = mat3(instanceMatrix);
      vec3 wO = treeSway(wI * transformed, (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz, instanceMatrix[3].xz, length(wI[1]), wFlex);
      wO *= 1.0 - smoothstep(80.0, 100.0, tDist);
      transformed += vec3(dot(wI[0], wO) / dot(wI[0], wI[0]), dot(wI[1], wO) / dot(wI[1], wI[1]), dot(wI[2], wO) / dot(wI[2], wI[2]));
    }
  #endif
  #ifdef USE_INSTANCING
    vTP = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  #else
    vTP = position;
  #endif`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
varying vec3 vTP;
varying vec2 vTUv, vFol;
varying float vFade;
varying vec2 vLod;
uniform float uLodNow;
uniform sampler2D tNeedle;
uniform vec3 uSpkShift;
vec3 gMoonL, gLampL;
${NOISE_GLSL}
// Bark split into plates: x is how far a point is from the furrow round its plate, y a number of
// the plate's own.
vec2 barkPlates(vec3 p) {
  vec3 i = floor(p - 0.5);
  float a = 9.0, b = 9.0, id = 0.0;
  for (int k = 0; k < 8; k++) {
    vec3 c = i + vec3(k & 1, (k >> 1) & 1, k >> 2);
    float h = tnHash(c);
    vec3 d = c + 0.5 + 0.7 * (vec3(h, fract(h * 57.3), fract(h * 113.7)) - 0.5) - p;
    float l = dot(d, d);
    if (l < a) { b = a; a = l; id = fract(h * 31.7); } else b = min(b, l);
  }
  return vec2(sqrt(b) - sqrt(a), id);
}
${GI_FRAG_DECL}
${GLITTER_GLSL}`)
    // snow lying on boulders, stumps, roofs and the like glitters as the ground does
    .replace('#include <opaque_fragment>', `{
  vec2 x = vGIW.xz + uSpkShift.xz, dx = dFdx(vGIW.xz), dy = dFdy(vGIW.xz);
  float d = length(cameraPosition - vGIW);
  if (vFol.y > 1.5 && vFol.x > 0.5 && d < 45.0) outgoingLight += glitter(x, dx, dy, (cameraPosition - vGIW) / d, gMoonL, gLampL) * (1.0 - smoothstep(22.0, 45.0, d));
}
#include <opaque_fragment>`)
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>' + GI_FOLIAGE_LIGHT)
    .replace('#include <color_fragment>', `#include <color_fragment>
  // Distant trees dissolve into the fog, and a tree changing level dissolves from one level's
  // copy into the other's, through a fine, fixed pattern of dropped pixels. The two copies drop
  // complementary pixels, so between them the tree is whole.
  {
    float tDz = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (tDz > vFade) discard;
    if (vLod.y > 0.5) {
      float tK = clamp((uLodNow - vLod.x) / ${LOD_XF.toFixed(2)}, 0.0, 1.0);
      if (vLod.y < 1.5 ? tDz >= tK : tDz < tK) discard;
    }
  }
  vec4 tTx = texture2D(tNeedle, vTUv);
  vec2 tSz = vec2(textureSize(tNeedle, 0)), tDx = dFdx(vTUv) * tSz, tDy = dFdy(vTUv) * tSz;
  float tLod = max(0.0, 0.5 * log2(max(dot(tDx, tDx), dot(tDy, tDy))));
  float tFw = length(fwidth(vTP));
  float tH = 0.0;
  vec3 tNw = inverseTransformDirection(normalize(vNormal), viewMatrix);
  float tUp = tNw.y;
  if (vFol.y < 0.5) {
    // needle card
    diffuseColor.a = tTx.a * (1.0 + 0.3 * tLod);
    vec3 nc = diffuseColor.rgb * mix(0.4, 2.1, tTx.r);
    if (diffuseColor.a > 0.5) {   // the rest is cut away
    // snow lies on top: seen from below, a spray is dark, with only a little showing through
    float tTop = smoothstep(-0.25, 0.2, dot(normalize(vNormal), normalize(vViewPosition)));
    // frost: whole sprays are rimed in patches, on top of the lumps drawn in the texture
    float tP = smoothstep(0.34, 0.72, tnNoise(vTP * 2.3) * 0.6 + tnNoise(vTP * 9.0) * 0.4);
    float tFr = clamp(tTx.g * (0.8 + 0.4 * tP) * mix(0.5, 1.0, tTop) + (0.16 + 0.44 * tP) * smoothstep(0.3, 0.95, tTx.r), 0.0, 1.0);
    diffuseColor.rgb = mix(nc, ${v3(COLORS.snow)}, clamp(tFr * vFol.x, 0.0, 1.0));
    }
  } else if (vFol.y > 0.9 && vFol.y < 0.98) {
    // sawn or hewn timber, its grain running along the first texture coordinate (in metres)
    float tG = tnNoise(vec3(vTUv.x * 1.7, vTUv.y * 34.0, 3.0)) * 0.6 + tnNoise(vec3(vTUv.x * 6.0, vTUv.y * 90.0, 7.0)) * 0.4;
    float tS = 1.0 - smoothstep(0.01, 0.04, tFw);
    diffuseColor.rgb *= mix(1.0, 0.62 + 0.76 * tG, tS) * (0.86 + 0.28 * tnNoise(vTP * 1.3));
    // frost along the edges of the grain, and snow blown against the side that faces the wind
    float tBlown = dot(tNw.xz, vec2(${WIND.map((x) => (-x).toFixed(2)).join(', ')}));
    diffuseColor.rgb = mix(diffuseColor.rgb, ${v3(COLORS.snow)}, 0.10 * smoothstep(0.55, 0.8, tnNoise(vTP * 5.0)) + 0.5 * smoothstep(0.75, 1.05, tBlown * 0.6 + tnNoise(vTP * 1.7) * 0.4 + tG * 0.2) + 0.6 * smoothstep(0.75, 0.95, tUp));
    tH = tG * 0.012 * tS;
  } else if (vFol.y < 1.03 && vFol.y > 0.98 && vFol.x > 1.5) {
    // Plaster, on the pale walls of a building: laid on by hand, so never flat nor quite one colour,
    // streaked by the rain below the eaves, with damp and blown snow at its foot.
    float tK = smoothstep(0.10, 0.30, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))) * step(abs(tNw.y), 0.5);
    float tA = tnNoise(vTP * 0.9) * 0.6 + tnNoise(vTP * 2.7) * 0.4, tB = tnNoise(vTP * vec3(9.0, 7.0, 9.0)) * 0.6 + tnNoise(vTP * 31.0) * 0.4;
    float tR = tnNoise(vec3(vTP.x * 5.0, vTP.y * 0.45, vTP.z * 5.0)) * 0.6 + tnNoise(vec3(vTP.x * 17.0, vTP.y * 1.1, vTP.z * 17.0)) * 0.4;
    float tS = 1.0 - smoothstep(0.02, 0.09, tFw), tF = smoothstep(1.3, 0.3, vTP.y + (tA - 0.5) * 1.2);
    vec3 tW = vec3(0.70 + 0.60 * tA) * mix(1.0, 0.86 + 0.28 * tB, tS) * mix(vec3(1.0), vec3(0.66, 0.63, 0.60), smoothstep(0.52, 0.74, tR) * 0.7) * mix(vec3(1.0), vec3(0.62, 0.64, 0.62), tF * 0.7);
    diffuseColor.rgb *= mix(vec3(1.0), tW, tK);
    diffuseColor.rgb = mix(diffuseColor.rgb, ${v3(COLORS.snow)}, tK * 0.7 * smoothstep(0.62, 0.86, tF * 0.5 + tB * 0.5));
    tH = tK * (tB * 0.010 * tS + tA * 0.02);
  } else if (vFol.y < 0.9) {
    // the dark core: it breaks up toward its rim, or it would show as a slab between the boughs
    diffuseColor.a = vFol.x < 0.17 ? 1.0 : 1.0 - smoothstep(0.62, 0.78, vFol.x + (tnNoise(vTP * 6.0) * 0.6 + tnNoise(vTP * 17.0) * 0.4 - 0.5) * 0.9);
  } else if (vFol.y > 1.5) {
    // snow
    float crest = clamp(vFol.y - 2.0, 0.0, 1.0);
    if (vFol.x < 0.5) {
      // On a bough, the outline is worked out here rather than from the few corners of the lump. Snow
      // settles there in rounded pads, one against the next, with creases between them, and needles
      // come through where it is thin. Folded noise has just that shape.
      float tS = 1.0 - smoothstep(0.02, 0.09, tFw);
      float b1 = abs(2.0 * tnNoise(vTP * 3.6) - 1.0), b2 = abs(2.0 * tnNoise(vTP * 9.0 + 7.0) - 1.0);
      float tF = tS > 0.0 ? mix(tnNoise(vTP * 30.0), 0.5, 1.0 - tS) : 0.5, r = length(vTUv);
      float puff = b1 * 0.62 + b2 * 0.38;
      crest = (1.0 - r * r) * 0.95 + ((puff - 0.25) * 1.5 + (tF - 0.5) * 0.42) * smoothstep(0.05, 0.75, r);
      // seen edge on, a lump ends in the straight sides of its triangles: the same pads wear them away
      float tEdge = dot(normalize(vNormal), normalize(vViewPosition));
      crest = min(crest, (tEdge - 0.02) * 2.2 + (puff - 0.20) * 0.7 + (tF - 0.5) * 0.3 + 0.10);
      float rimW = max(fwidth(crest), 0.02);
      diffuseColor.a = clamp((crest - 0.16) / rimW + 0.5, 0.0, 1.0);
      // light is lost in the creases and toward the thin edge, where the needles show through
      float open = smoothstep(0.10, 0.50, crest) * (0.6 + 0.4 * smoothstep(0.0, 0.24, puff));
      diffuseColor.rgb *= mix(vec3(0.52, 0.58, 0.66), vec3(1.0), open);
      if (tEdge < 0.0) discard;
      tH = (sqrt(clamp(crest, 0.0, 1.0)) * 0.050 + b1 * 0.055 + b2 * 0.022 + tF * 0.006) * tS;
    } else {
      float tC = tnNoise(vTP * 3.2) * 0.65 + tnNoise(vTP * 7.5) * 0.35;
      float tFine = tFw < 0.04 ? mix(tnNoise(vTP * 26.0), 0.5, smoothstep(0.012, 0.04, tFw)) : 0.5;
      float tClump = smoothstep(0.30, 0.74, tC + (crest - 0.34) * 1.5 + (tFine - 0.5) * 0.4);
      diffuseColor.rgb *= 0.72 + 0.28 * tClump;   // a little grey toward the edge, where it thins
      // its rim is a little uneven, and its inside, seen from below, is left out, or it would show
      // as a solid slab
      diffuseColor.a = smoothstep(0.02, 0.20, crest + (tC - 0.5) * 0.35 + (tFine - 0.5) * 0.18);
      if (!gl_FrontFacing) discard;
      tH = (tC * 0.045 + tFine * 0.012) * (1.0 - 0.7 * min(vFol.x, 1.0)) * (1.0 - smoothstep(0.02, 0.08, tFw));
    }
  } else if (vFol.y > 1.09 && vFol.y < 1.15) {
    // stone: mottled, with frost in its hollows
    float tM = tnNoise(vTP * 5.0) * 0.6 + tnNoise(vTP * 17.0) * 0.4, tFine = tFw < 0.02 ? mix(tnNoise(vTP * 60.0), 0.5, smoothstep(0.006, 0.02, tFw)) : 0.5;
    diffuseColor.rgb *= 0.6 + 0.7 * tM + 0.35 * (tFine - 0.5);
    diffuseColor.rgb = mix(diffuseColor.rgb, ${v3(COLORS.snow)}, 0.38 * smoothstep(0.52, 0.72, tM + (tFine - 0.5) * 0.4) * (0.35 + 0.65 * max(tUp, 0.0)));
    tH = (tM * 0.05 + tFine * 0.008) * (1.0 - smoothstep(0.02, 0.08, tFw));
  } else if (vFol.y > 1.03 && vFol.y < 1.09) {
    // rough bark or timber: long plates split by dark furrows, and snow blown against the side
    // that faces the wind
    float tM = tnNoise(vec3(vTP.x * 15.0, vTP.y * 3.2, vTP.z * 15.0)) * 0.65 + tnNoise(vec3(vTP.x * 38.0, vTP.y * 9.0, vTP.z * 38.0)) * 0.35;
    float tS = 1.0 - smoothstep(0.02, 0.07, tFw);
    // each plate has its own shade, and the furrows between them wander
    vec2 tB = vec2(0.5, 0.5);
    if (tS > 0.0) tB = barkPlates(vTP * vec3(10.0, 3.0, 10.0) + (tnNoise(vTP * vec3(9.0, 5.0, 9.0)) - 0.5) * vec3(0.9, 1.6, 0.9));
    float tPl = smoothstep(0.02, 0.34, tB.x + (tM - 0.5) * 0.22);
    diffuseColor.rgb *= mix(1.42, (0.34 + 1.15 * tPl) * (0.74 + 0.36 * tB.y) * (0.7 + 0.7 * tM), tS);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.46, 0.52), 0.16 * tPl * (0.4 + 0.6 * tnNoise(vTP * 4.0)));   // rime on the plates
    float tBlown = dot(tNw.xz, vec2(${WIND.map((x) => (-x).toFixed(2)).join(', ')}));
    diffuseColor.rgb = mix(diffuseColor.rgb, ${v3(COLORS.snow)}, 0.85 * smoothstep(0.72, 0.84, tBlown * 0.6 + tM * 0.34 + 0.14 * tnNoise(vTP * 2.0) + 0.24 * (mix(tnNoise(vTP * vec3(34.0, 22.0, 34.0)), 0.5, 1.0 - tS)) + 0.42 * vFol.x));   // x: how near the snow, at the foot of a tree
    tH = (tPl * 0.022 + tM * 0.012) * tS;
  } else if (vFol.y > 1.35 && vFol.y < 1.45) {
    // the ice on a brook: dark and clear, crazed with white, under blown snow
    vec2 iP = vTP.xz;
    float tC = abs(tnNoise(vec3(iP * 1.9, 2.0)) - 0.5) + 0.35 * abs(tnNoise(vec3(iP * 5.3, 5.0)) - 0.5);
    float tM = tnNoise(vec3(iP * 0.55, 7.0)) * 0.6 + tnNoise(vec3(iP * 1.7, 9.0)) * 0.3 + tnNoise(vec3(iP * 7.0, 11.0)) * 0.1;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.52, 0.62), 0.55 * smoothstep(0.035, 0.0, tC));
    diffuseColor.rgb = mix(diffuseColor.rgb, ${v3(COLORS.snow)}, smoothstep(0.47, 0.60, tM + 0.5 * vFol.x));
  } else if (vFol.y > 1.15) {
    // birch bark: dark flecks lying across the stem
    float tM = tnNoise(vTP * vec3(7.0, 34.0, 7.0)) * 0.7 + tnNoise(vTP * vec3(3.0, 4.0, 3.0)) * 0.3;
    diffuseColor.rgb *= 1.0 - 0.82 * smoothstep(0.56, 0.66, tM) * (1.0 - smoothstep(0.03, 0.12, tFw));
  }`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec2 dH = vec2(dFdx(tH), dFdy(tH));
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1) * faceDirection;
    normal = normalize(abs(det) * normal - sign(det) * (dH.x * r1 + dH.y * r2));
  }`);
  if (lit) {
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n  totalEmissiveRadiance *= diffuseColor.rgb + 0.04;');
  }
}

// onBeforeCompile hooks for the section materials (called with the material as `this`)
function beastUniforms(sh, U) { for (const k of ['tBeast', 'uBeastM', 'uBeastOn', 'uBeastN', 'uBeastA', 'uBeastB']) sh.uniforms[k] = U[k]; }
function glitterUniforms(sh, U) { for (const k of ['tRand', 'uPxScale', 'uSpkShift']) sh.uniforms[k] = U[k]; }
function windUniforms(sh, U) { sh.uniforms.uWind = U.uWind; sh.uniforms.uWindT = U.uWindT; }
function treeOBC(sh) { Object.assign(sh.uniforms, this.userData.gi.uniforms); glitterUniforms(sh, this.userData.U); sh.uniforms.tNeedle = this.userData.tex ?? this.userData.U.tNeedle; sh.uniforms.uLodNow = this.userData.U.uLodNow; windUniforms(sh, this.userData.U); treeShader(sh, false); }
function treeLitOBC(sh) { Object.assign(sh.uniforms, this.userData.gi.uniforms); glitterUniforms(sh, this.userData.U); sh.uniforms.tNeedle = this.userData.U.tNeedle; sh.uniforms.uLodNow = this.userData.U.uLodNow; windUniforms(sh, this.userData.U); treeShader(sh, true); }
function ornOBC(sh) {
  Object.assign(sh.uniforms, this.userData.gi.uniforms);
  windUniforms(sh, this.userData.U);
  giVertex(sh);
  // it hangs on a tree: aHang is the tree's foot and height
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nattribute vec4 aHang;\n' + WIND_GLSL)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
  #ifdef USE_INSTANCING
    transformed += treeSway(instanceMatrix[3].xyz - aHang.xyz, (modelMatrix * vec4(aHang.xyz, 1.0)).xyz, aHang.xz, aHang.w, 1.0) / length(instanceMatrix[0].xyz);
  #endif`);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>\n${NOISE_GLSL}\n${GI_FRAG_DECL}`)
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>' + GI_PROBE_LIGHT)
    .replace('#include <opaque_fragment>', `{
    // polished glass: the baked light from the mirrored direction, stronger toward the rim, with
    // the points of nearby bulbs in it
    vec3 nW = inverseTransformDirection(normal, viewMatrix), Vw = normalize(cameraPosition - vGIW);
    vec3 Rw = reflect(-Vw, nW);
    float mv, fr = 0.10 + 0.75 * pow(1.0 - max(dot(nW, Vw), 0.0), 3.0);
    vec3 env = giIrradiance(vGIW, Rw, mv) / PI;
    vec3 oc = Rw * 4.0, oi = floor(oc);
    float oh = tnHash(oi + 3.0);
    vec3 of = fract(oc) - 0.5 - 0.25 * (vec3(oh, fract(oh * 7.3), fract(oh * 13.7)) - 0.5);
    env += env * step(0.62, oh) * exp(-dot(of, of) * 70.0) * 26.0;
    outgoingLight = outgoingLight * 0.85 + env * fr;
    outgoingLight += mv * uMoonE * pow(max(dot(Rw, uMoonDirW), 0.0), 220.0) * 1.5;
  }
  #include <opaque_fragment>`);
}
/*
  Ground snow, modelled on photographs of real trails. The strip's own shape (track.js) holds
  everything down to about half a metre: the sunken floor, its ragged edges and the heaps along
  them. The shader adds the rest as a height field, shaded by bending the normal:
  - everywhere: the grain of the powder (see powder), at every distance;
  - off the trail: soft drifts, and small pits where snow has dropped from the branches; where the wind gets in, ripples and a crust cut into low steps. All of it is in world space, repeating every 256 m so they survive the
    scene's rebasing (uSpkShift);
  - on the trail, in (s, lat): two beaten paths, one for each way, where people have trodden in
    each other's steps; the fresh boot prints of six walkers, who stray from them, cross and come and
    go, no two steps alike; smoothly packed snow between; and in some stretches a sled's runners. Every
    pattern along the trail repeats over exactly 4096 m;
  - along the edge: crumbled snow, thickest where the wall has broken.
  Each kind of detail fades out as it shrinks toward a pixel, so the snow stays calm far away.
  Lying snow is matt. Light enters it, scatters and leaves some way off, so shading is wrapped
  a little past the terminator, and the only shine is a slight brightening toward the moon and
  the glitter of single crystals (see glitter).
*/
function animalOBC(sh) {
  Object.assign(sh.uniforms, this.userData.gi.uniforms, this.userData.own);
  beastUniforms(sh, this.userData.U);
  coatShader(sh, { NOISE: NOISE_GLSL, DECL: GI_FRAG_DECL + BEAST_GLSL, SKY_LEAK });
}
function groundOBC(sh) {
    beastUniforms(sh, this.userData.U);
    Object.assign(sh.uniforms, this.userData.gi.uniforms);
    glitterUniforms(sh, this.userData.U);
    sh.uniforms.tLattice = this.userData.U.tLattice;
    giVertex(sh);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSpkW;\nattribute vec2 aTrail;\nattribute vec3 aEdge;\nvarying float vEdge, vExpo, vWide;\nvarying vec2 vTrail;\nvarying float vTrailS;\nuniform float uGILmS0;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vSpkW = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vTrail = aTrail;\n  vEdge = aEdge.x;\n  vExpo = aEdge.y;\n  vWide = aEdge.z;\n  vTrailS = aTrail.x - uGILmS0;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSpkW;
varying vec2 vTrail;
varying float vTrailS, vEdge, vExpo, vWide;
uniform vec3 uSpkShift;
uniform sampler2D tLattice;
vec3 gMoonL, gLampL;
${NOISE_GLSL}
${GI_FRAG_DECL}
${BEAST_GLSL}
${GLITTER_GLSL}
// Random numbers come from two 256 x 256 textures, which cost far less than hashing: tRand has
// four in each texel, and tLattice has the four at the corners of a cell of value noise. So
// these patterns repeat every 256 cells, and a cell must divide the repeats above into 256s.
float cellNoise(vec2 i, vec2 f, float seed) {
  vec4 v = texelFetch(tLattice, ivec2(mod(i + seed * vec2(37.0, 101.0), 256.0)), 0);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(v.x, v.y, f.x), mix(v.z, v.w, f.x), f.y);
}
float tNoise(vec2 p, float seed) { vec2 i = floor(p); return cellNoise(i, p - i, seed); }
// Value noise from -0.5 to 0.5 with its slope, for a single fetch: (slope, value)
vec3 tNoiseD(vec2 p, float seed) {
  vec2 i = floor(p), f = p - i, u = f * f * (3.0 - 2.0 * f);
  vec4 v = texelFetch(tLattice, ivec2(mod(i + seed * vec2(37.0, 101.0), 256.0)), 0);
  float k = v.x - v.y - v.z + v.w;
  return vec3(6.0 * f * (1.0 - f) * (vec2(v.y, v.z) - v.x + k * u.yx), v.x + (v.y - v.x) * u.x + (v.z - v.x) * u.y + k * u.x * u.y - 0.5);
}
// Powder. Snow is a heap of crystals, rough at every size, so its grain is always drawn at about
// the finest size the pixels can hold: three octaves, the finest fading in and the coarsest out
// as the camera comes nearer. Every octave stays put in the world. Alternate ones are turned (by
// 3-4-5 triangles, which keeps the 256 m repeat), or their square cells would show. Returns the
// slope and, for shading the hollows, the height, each as a share of the whole.
vec3 powder(vec2 x, float fw) {
  float L = max(log2(fw * 1.7), -8.0), l0 = floor(L), t = L - l0;
  vec3 sum = vec3(0.0);
  for (int k = 0; k < 3; k++) {
    float l = l0 + float(k), c = exp2(l), w = (k == 0 ? 1.0 - t : k == 2 ? t : 1.0) * (1.0 - smoothstep(0.05, 0.20, c));
    if (w <= 0.0) continue;
    bool odd = mod(l, 2.0) > 0.5;
    vec2 q = odd ? vec2(4.0 * x.x + 3.0 * x.y, -3.0 * x.x + 4.0 * x.y) * 0.25 : x;
    vec3 n = tNoiseD(q / c, 80.0 + l);
    if (odd) n.xy = vec2(4.0 * n.x - 3.0 * n.y, 3.0 * n.x + 4.0 * n.y) * 0.25;
    sum += n * w;
  }
  return sum * 0.5;
}
// How much ground a pixel covers, for fading detail out. Seen at a shallow angle a pixel is long
// and thin. Going by its length would wipe the detail off all but the nearest ground, and going
// by its width would let it shimmer, so this lies between the two.
float footprint(vec2 p) {
  vec2 a = dFdx(p), b = dFdy(p);
  float m = max(max(length(a), length(b)), 1e-5), n = abs(a.x * b.y - a.y * b.x) / m;
  return max(sqrt(m * n), m * 0.3) * 1.2;
}
// value noise whose lattice repeats every P cells
float pNoise(vec2 p, vec2 P, float seed) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec2 a = mod(i, P), b = mod(i + 1.0, P);
  return mix(mix(tnHash(vec3(a, seed)), tnHash(vec3(b.x, a.y, seed)), f.x),
             mix(tnHash(vec3(a.x, b.y, seed)), tnHash(vec3(b, seed)), f.x), f.y);
}
float gTS;   // distance into the section of the point being shaded
// The same for a pattern along the trail with cells c metres long and w wide. Distance along the
// trail reaches 4096 m, where a float is too coarse for detail this fine, so whole cells are
// counted from the section's start and only the distance into the section is interpolated.
float sNoise(float l, vec2 c, float seed) {
  float i0 = floor(uGILmS0 / c.x);
  vec2 p = vec2((gTS + (uGILmS0 - i0 * c.x)) / c.x, l / c.y), i = floor(p);
  return cellNoise(vec2(i.x + i0, i.y), p - i, seed);
}
// a boot print's outline: negative inside. p is (toward the toe, across), in metres, for a boot
// 25 cm long: a round heel, a narrow waist and a broad ball
float bootD(vec2 p) {
  float t = clamp((p.x + 0.085) / 0.15, 0.0, 1.0), w = (p.x + 0.022) / 0.036;
  return length(vec2(p.x - mix(-0.085, 0.065, t), p.y)) - mix(0.043, 0.055, t) + 0.004 * exp(-w * w);
}
// Old dents: up to one in each cell c (m), of random depth, size and turn. warp (in cells) pushes
// the grid about so its rows do not show, and busy (0 to 1) is how many cells have one. Returns
// how deep the point lies in the deepest, 0 to 1.
float dents(float l, vec2 c, float seed, vec2 warp, float busy) {
  float i0 = floor(uGILmS0 / c.x);   // see sNoise
  vec2 p = vec2((gTS + (uGILmS0 - i0 * c.x)) / c.x, l / c.y) + warp, i = floor(p - 0.5);
  float m = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 o = i + vec2(k & 1, k >> 1);
    vec4 h = rand4(vec2(o.x + i0, o.y), seed);
    vec2 d = p - o - 0.5 - (h.xy - 0.5) * 0.5;
    d.y += d.x * (h.x - 0.5) * 0.7;
    d.x *= 0.75 + 0.5 * h.z;
    float q = length(d) / (0.26 + 0.24 * h.y);
    float on = smoothstep(0.0, 0.25, busy - h.w);
    m = max(m, on * (0.2 + 0.8 * h.z) * (1.0 - smoothstep(0.25, 1.0, q)));
  }
  return m;
}
// Where people walk: two lines, one for each way, that wander apart and draw together, and now and
// then swap sides of a puddle or a root. Every wave has a whole number of turns in 4096 m.
const float TK = 6.2831853 / 4096.0;
// On a road, wide times as wide as a trail, they keep further apart.
vec2 lines(float s, float wide) {
  float w = 0.20 * sin(s * TK * 32.0) + 0.09 * sin(s * TK * 100.0 + 1.0);
  return w + (0.5 + 0.5 * wide) * vec2(-0.40 + 0.13 * sin(s * TK * 45.0 + 2.0) + 0.05 * sin(s * TK * 151.0), 0.38 + 0.15 * sin(s * TK * 37.0 + 4.0) + 0.05 * sin(s * TK * 173.0 + 1.0));
}
float gPrint, gCrumb;
// What changes only slowly along the trail, worked out once for the three heights a slope needs:
// the two beaten lines, how much of a sled's track there is, and where each of six walkers went,
// how they were heading, and whether they came this way at all. Nobody keeps to a line for long:
// each strays from the beaten path in a way of their own, the further the wider the road, and one
// wanders right across it.
vec2 gLn; float gRuns;
const int WALKERS = 6;
float gWay[WALKERS], gTurn[WALKERS], gCame[WALKERS];
float stray(float s, float n, float k) { return 0.55 * sin(s * TK * n + k) + 0.45 * sin(s * TK * (n * 2.0 + 17.0) + k * 2.3); }
void ways(float s, vec2 ln, float wide, out float w[WALKERS]) {
  w[0] = ln.x + 0.13 * wide * stray(s, 97.0, 0.4);
  w[1] = ln.x + 0.10 + 0.30 * wide * stray(s, 61.0, 2.1);
  w[2] = ln.y + 0.15 * wide * stray(s, 89.0, 4.0);
  w[3] = ln.y - 0.08 + 0.34 * wide * stray(s, 71.0, 5.2);
  w[4] = 1.10 * wide * stray(s, 43.0, 1.3);
  w[5] = 0.80 * wide * stray(s, 157.0, 3.1);   // a child
}
// prints: whether any could be seen here, or the walkers need not be found.
void trailSlow(float s, float wide, bool prints) {
  gLn = lines(s, wide);
  gRuns = smoothstep(0.50, 0.66, pNoise(vec2(s / 25.6, 0.5), vec2(160.0, 64.0), 31.0));
  if (!prints) return;
  float next[WALKERS];
  ways(s, gLn, wide, gWay);
  ways(s + 0.4, lines(s + 0.4, wide), wide, next);
  for (int k = 0; k < WALKERS; k++) {
    gTurn[k] = (next[k] - gWay[k]) / 0.4;
    gCame[k] = smoothstep(0.34, 0.46, tNoise(vec2(s / 16.0, float(k) * 7.0 + 0.5), 33.0) + (k == 0 || k == 2 ? 0.16 : k == 5 ? -0.10 : 0.0));
  }
}
// The prints of walker k: a step every 'stride' m (which divides 4096), feet 'gait' m either side of
// their way, heading +s (dir 1) or -s (dir -1), in boots 'size' times 25 cm long. Pits go into pit, the
// snow pushed up around them into rim, and how much of a print covers the point into mark. A print
// is deepest at the heel and the ball of the foot, with a scuff behind it where the heel came down
// through the snow, and a little snow kicked out in front. No two steps are alike: they fall short
// or long, wide or narrow, turned in or out, deep or light, and new snow has half filled some.
void walker(int k, vec2 t, float fw, float stride, float N, float dir, float gait, float size, float depth, float soft, float seed,
            inout float pit, inout float rim, inout float mark) {
  float l = t.y - gWay[k];
  if (abs(l) > gait + 0.42 || gCame[k] <= 0.0) return;   // too far to the side for any part of a print
  float i0 = floor(uGILmS0 / stride), st = (gTS + (uGILmS0 - i0 * stride)) / stride;   // see sNoise
  float i = i0 + floor(st), f = fract(st);
  float side = mod(i, 2.0) < 1.0 ? -1.0 : 1.0;
  float ci = mod(i, N);
  vec2 c = vec2(ci, floor(ci / 256.0));
  vec4 h = rand4(c, seed), g = rand4(c, seed + 1.0);
  float here = step(h.y, 0.94) * gCame[k] * smoothstep(0.0, 0.07, f) * smoothstep(1.0, 0.93, f);   // now and then a print is missing
  if (here <= 0.0) return;
  float old = smoothstep(0.45, 0.95, g.x);
  soft *= 1.0 + 1.5 * old;
  depth *= (0.55 + 0.75 * g.y) * (1.0 - 0.5 * old);
  vec2 d = vec2((f - 0.5 - (h.x - 0.5) * 0.24) * stride, l - side * gait * (0.6 + 0.8 * g.w) - (h.y - 0.5) * 0.10);
  float ang = side * dir * (0.02 + 0.22 * h.z) + (g.z - 0.5) * 0.26 + gTurn[k];   // toes turned out
  d = vec2(d.x * cos(ang) + d.y * sin(ang), -d.x * sin(ang) + d.y * cos(ang)) / size;
  d.x *= dir;
  d.y += side * 0.9 * (d.x + 0.02) * (d.x + 0.02);   // a sole curves inward
  float sd = bootD(d) + (h.z - 0.5) * 0.010 + gCrumb * (0.7 + soft * 14.0);
  float p = (1.0 - smoothstep(-soft, soft * 0.8, sd)) * here;
  float sole = 0.80 + 0.28 * exp(-pow((d.x + 0.085) / 0.045, 2.0)) + (0.05 + 0.35 * h.w) * exp(-pow((d.x - 0.05) / 0.05, 2.0));
  // the bars of the sole, broken and faint, in the few prints still sharp enough to show them
  sole += 0.05 * sin(d.x * 260.0 + 14.0 * abs(d.y) + gCrumb * 60.0) * smoothstep(0.5, 0.2, g.x) * smoothstep(0.35, 0.8, h.w) * (1.0 - smoothstep(0.004, 0.010, fw)) * smoothstep(0.0, -0.02, sd);
  // the scuff: a shallow groove, fading out behind the heel, longer when the foot was dragged
  float back = clamp((-0.12 - d.x) / (0.07 + 0.16 * h.w), 0.0, 1.0);
  float scuff = (d.x < -0.10 ? 1.0 : 0.0) * (1.0 - back) * (1.0 - smoothstep(0.015, 0.05 + soft * 0.5, abs(d.y))) * step(0.35, h.w) * here;
  float r = exp(-pow((sd - soft * 1.2) / (soft * 1.5 + 0.010), 2.0)) * here * (0.6 + (0.4 + 1.2 * g.z) * smoothstep(0.06, 0.16, d.x));
  pit = min(pit, -depth * max(p * sole, scuff * 0.4));
  rim = max(rim, depth * 0.28 * r);
  mark = max(mark, max(p, scuff * 0.5) * min(depth / 0.036, 1.1));
}
// Trail detail as a height field in (s, lat); fw is the size of a pixel there, in metres, and ed
// how far the point is outside the trail's edge. People tread in each other's steps, which wears
// two shallow, beaten paths. Between them and along the sides the snow is packed smooth, with the
// odd old step half filled in.
float trailHeight(vec2 t, float fw, float ed) {
  float s = t.x, l = t.y;
  gPrint = 0.0;
  if (ed > 0.72) return 0.0;   // clear of the edge and its crumbs
  float n1 = sNoise(l, vec2(0.16), 41.0), n2 = sNoise(l, vec2(0.04), 43.0);
  gCrumb = (n2 - 0.5) * 0.03 + (n1 - 0.5) * 0.02;   // crumbled edges of prints
  float e = ed + (n1 - 0.5) * 0.22 + (n2 - 0.5) * 0.06;
  float worn = 1.0 - smoothstep(-0.16, 0.06, e), rim = exp(-(e - 0.04) * (e - 0.04) / 0.035);
  float h = 0.0;
  vec2 ln = gLn;
  float f1 = 1.0 - smoothstep(0.07, 0.22, fw), pf = 1.0 - smoothstep(0.02, 0.075, fw), path = 0.0;
  if (worn > 0.0) {
    // the beaten paths, wider and deeper in some places than in others
    vec2 off = (l - ln) + (sNoise(l, vec2(0.64, 0.9), 63.0) - 0.5) * 0.16, wd = 0.17 + 0.07 * vec2(sNoise(0.3, vec2(1.6, 1.0), 64.0), sNoise(5.3, vec2(1.6, 1.0), 64.0));
    vec2 on = exp(-off * off / (2.0 * wd * wd));
    path = max(on.x, on.y * 0.85);
    h -= path * 0.034 * (1.0 - smoothstep(0.15, 0.4, fw));
    // packed snow undulates gently, and is rubbed smooth on top
    h += (sNoise(l, vec2(0.64, 0.32), 66.0) - 0.5) * 0.020 * f1;
    h += (sNoise(l, vec2(0.32, 0.16), 68.0) - 0.5) * 0.009 * (1.0 - smoothstep(0.05, 0.14, fw)) * (0.4 + 0.6 * path);
  }
  if (f1 > 0.0 && worn > 0.0) {
    // old steps, trodden into each other along the paths and rare between them
    vec2 wp = vec2(sNoise(l, vec2(0.64, 0.45), 63.0), sNoise(l, vec2(0.5, 0.6), 65.0)) - 0.5;
    float busy = path * (0.25 + 0.45 * sNoise(l, vec2(1.6, 0.7), 65.0)) + 0.10 + 0.20 * smoothstep(0.55, 0.8, sNoise(l, vec2(2.56, 1.3), 69.0));
    float d1 = dents(l, vec2(0.32, 0.17), 61.0, wp, busy), d2 = path > 0.15 ? dents(l + 0.07, vec2(0.25, 0.13), 67.0, wp.yx, busy) * smoothstep(0.15, 0.35, path) : 0.0;
    h -= (d1 * 0.024 + d2 * 0.014) * f1;
    gPrint = max(d1, d2) * 0.35 * f1;
  }
  // a sled pulled down the middle: two narrow runners, half filled in places
  if (gRuns > 0.0 && worn > 0.0 && fw < 0.10) {
    float c = abs(l - 0.5 * (ln.x + ln.y) - 0.10 * sin(s * TK * 61.0)) - 0.24;
    float runW = max(0.022, fw * 0.6), runF = 1.0 - smoothstep(0.03, 0.10, fw);
    h += (-exp(-c * c / (runW * runW)) * 0.015 + exp(-pow((abs(c) - 0.045) / 0.02, 2.0)) * 0.004) * gRuns * (0.55 + 0.6 * n1) * runF;
  }
  // the fresh prints of six walkers
  float pit = 0.0, prim = 0.0, mark = 0.0;
  if (pf > 0.0 && worn > 0.0) {
    walker(0, t, fw, 0.64, 6400.0, 1.0, 0.085, 1.16, 0.044, 0.014, 3.0, pit, prim, mark);
    walker(1, t, fw, 0.8, 5120.0, 1.0, 0.075, 1.22, 0.036, 0.018, 5.0, pit, prim, mark);
    walker(2, t, fw, 0.64, 6400.0, -1.0, 0.09, 1.08, 0.040, 0.015, 9.0, pit, prim, mark);
    walker(3, t, fw, 0.512, 8000.0, -1.0, 0.065, 0.98, 0.034, 0.020, 13.0, pit, prim, mark);
    walker(4, t, fw, 0.64, 6400.0, 1.0, 0.10, 1.12, 0.038, 0.014, 19.0, pit, prim, mark);
    walker(5, t, fw, 0.4, 10240.0, 1.0, 0.06, 0.74, 0.024, 0.014, 17.0, pit, prim, mark);
    h = mix(h, h * 0.45, min(mark, 1.0) * pf) + (pit + prim * (1.0 - min(mark, 1.0))) * pf;
    gPrint = max(gPrint, mark * pf);
  }
  h *= worn;
  gPrint *= worn;
  // crumbs, loose along the paths and heaped along the broken edge
  float cr = 1.0 - smoothstep(0.012, 0.035, fw);
  float loose = worn * (0.10 + 0.30 * path) + rim;
  h += loose * (n1 - 0.5) * 0.030 * (1.0 - smoothstep(0.05, 0.13, fw));
  // loose crumbs, each a little dome
  if (cr > 0.0 && loose > 0.05) {
    float some = smoothstep(0.35, 0.75, sNoise(l, vec2(0.64, 0.5), 72.0));   // in patches
    h += loose * cr * some * (0.6 + 0.8 * n2) * (dents(l, vec2(0.08), 71.0, vec2(n1 * 0.5), 0.3) * 0.012
      + dents(l + 0.02, vec2(0.04), 73.0, vec2(n1 * 0.6), 0.45) * 0.006);
  }
  return h;
}
// wind-shaped detail in world space: everything repeats every 256 m
// bend is a slow noise that bends the wind's patterns and decides where they show
float windHeight(vec2 x, float fw, float trail, float bend) {
  float h = 0.0, off = 1.0 - trail;
  if (off > 0.0) {
    // soft drifts, only where nobody has walked
    h += (tNoise(x, 52.0) - 0.5) * 0.024 * (1.0 - smoothstep(0.15, 0.45, fw)) * off;
    h += (tNoise(x * 2.0, 58.0) - 0.5) * 0.012 * (1.0 - smoothstep(0.07, 0.2, fw)) * off;
  }
  vec2 w = vec2(4.0 * x.x + 3.0 * x.y, -3.0 * x.x + 4.0 * x.y);   // along and across the wind, which blows toward (4, 3) / 5
  // where the wind gets in, it has cut the crust into low steps drawn out along it
  float cutF = (1.0 - smoothstep(0.08, 0.25, fw)) * off * vExpo;
  if (cutF > 0.0) {
    float t = pNoise(vec2(w.x * 0.125 + bend * 1.5, w.y * 0.625 + bend * 2.0), vec2(32.0, 160.0), 60.0);
    h += (smoothstep(0.40, 0.62, t) + 0.6 * smoothstep(0.66, 0.84, t)) * 0.016 * cutF * smoothstep(0.35, 0.6, bend);
  }
  float rp = (1.0 - smoothstep(0.03, 0.09, fw)) * off;
  if (rp > 0.0) {
    // ripples across the wind, bent by the drifts, in patches
    float rip = rp * vExpo * (1.0 - smoothstep(0.4, 0.65, bend));
    if (rip > 0.0) {
      float r2 = pNoise(vec2(w.x * 1.5625 + bend * 6.0, w.y * 0.3125), vec2(400.0, 80.0), 55.0);
      h += 4.0 * r2 * (1.0 - r2) * 0.011 * rip;
    }
    // pits left by snow dropping from the branches
    vec2 p = x * 2.0, i = floor(p), f = fract(p) - 0.5;
    vec4 v = rand4(i, 71.0);
    if (v.z > 0.84 + 0.14 * vExpo) {
      float q = length(f - (v.xy - 0.5) * 0.6) / (0.06 + 0.13 * v.w);
      h += (exp(-(q - 1.25) * (q - 1.25) * 9.0) * 0.25 - (1.0 - smoothstep(0.3, 1.1, q))) * 0.016 * rp;
    }
  }
  return h;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec2 gX = vSpkW.xz + uSpkShift.xz;
  float gFwW = footprint(gX);
  float gFw = footprint(vTrail);
  float gTrail = 1.0 - smoothstep(-0.2, 0.1, vEdge);
  // Slopes are measured across a small step in each direction. Screen derivatives of the height
  // itself come in 2 x 2 pixel blocks, which showed as steps along sharp edges.
  vec2 gW = vec2(0.0);
  if (gFwW < 0.45) {
    float e = max(gFwW * 0.7, 0.004), bend = pNoise(gX / 3.2, vec2(80.0), 53.0), h0 = windHeight(gX, gFwW, gTrail, bend);
    gW = (vec2(windHeight(gX + vec2(e, 0.0), gFwW, gTrail, bend), windHeight(gX + vec2(0.0, e), gFwW, gTrail, bend)) - h0) / e;
  }
  vec2 gG = vec2(0.0);
  gPrint = 0.0;
  float gCav = 0.0;
  if (vEdge < 0.7 && gFw < 0.35) {
    float e = max(gFw * 0.7, 0.004);
    trailSlow(vTrail.x, vWide, gFw < 0.075 && vEdge < 0.25);
    gTS = vTrailS + e;
    float hs = trailHeight(vTrail + vec2(e, 0.0), gFw, vEdge);
    gTS = vTrailS;
    float hl = trailHeight(vTrail + vec2(0.0, e), gFw, vEdge + sign(vTrail.y) * e), h0 = trailHeight(vTrail, gFw, vEdge);
    gCav = clamp(-h0 / 0.05, 0.0, 1.0);
    gG = vec2(hs - h0, hl - h0) / e;
  }
  // packed snow in prints is a little greyer, and faint drifts of brighter, finer snow lie on top
  diffuseColor.rgb *= (1.0 - min(gPrint, 1.0) * 0.06) * (0.97 + 0.06 * pNoise(gX / 2.56, vec2(100.0), 57.0));
  vec3 gN0 = normalize(vNormal);   // the strip's own normal, before the detail
  // The powder. On a steep bank a pattern laid on from above would be drawn out down the slope, so
  // there it is laid on from the sides as well, each by how squarely it faces the surface.
  vec3 gP = vec3(0.0);   // its slope, in world space
  float gPow = 0.0;
  if (gFwW < 0.15) {
    vec3 nW0 = inverseTransformDirection(gN0, viewMatrix), w = nW0 * nW0;
    w = w.y > 0.92 ? vec3(0.0, 1.0, 0.0) : max(w - 0.04, 0.0);
    w /= w.x + w.y + w.z;
    vec3 n = powder(gX, gFwW) * w.y;
    gP.xz = n.xy; gPow = n.z;
    if (w.x > 0.0) { n = powder(vec2(vSpkW.y, gX.y), gFwW) * w.x; gP.yz += n.xy; gPow += n.z; }
    if (w.z > 0.0) { n = powder(vec2(gX.x, vSpkW.y), gFwW) * w.z; gP.xy += n.xy; gPow += n.z; }
    // trodden snow is pressed smoother
    float soft = 1.0 - 0.35 * gTrail - 0.25 * min(gPrint, 1.0);
    gP *= 0.24 * soft;
    // the hollows between the grains are a little darker, in any light
    diffuseColor.rgb *= 1.0 + 0.26 * soft * gPow;
  }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  {
    vec3 nW = inverseTransformDirection(normal, viewMatrix);
    vec4 lm = texture2D(tGILM, giLmUV(vTrail));
    // The baked light is for the strip's smooth surface. Most of it comes from the sky above, so
    // the detail turned away from the sky gets less of it, and the inside of a print less again.
    vec3 n0W = inverseTransformDirection(gN0, viewMatrix);
    float sky = (1.0 + nW.y) / (1.0 + n0W.y);
    float cav = 1.0 - 0.34 * gCav;
    // shadows of real shapes near the trail, and how much of the lamps and the sky small things hide
    vec4 sh = texture2D(tGIShade, vec2(shU(vTrail.y), vTrailS / uGILmLen));
    float shOn = uGIShadeOn * (1.0 - smoothstep(12.0, 18.5, abs(vTrail.y)));
    lm.a = mix(lm.a, giSeep(sh.r, lm.a), shOn);
    sh.gb = mix(vec2(1.0), sh.gb, shOn);
    lm.a *= beastMoon(vSpkW);
    lm.rgb += vec3(${SKY_LEAK.map((x) => x * 0.8).join(', ')}) * smoothstep(0.0, 0.12, dot(vColor, vec3(1.0)));   // the sky through the gaps in the crowns, as on the trees
    lm.rgb *= mix(sh.b, sh.g, smoothstep(0.55, 1.5, lm.r / max(lm.b, 1e-4)));
    lm.rgb *= beastNear(vSpkW);
    reflectedLight.indirectDiffuse += lm.rgb * sky * cav * BRDF_Lambert(material.diffuseColor);
    // Wrapped, and lit a little through the snow. The floor of a hollow sees less of a low moon.
    float nl = max((dot(nW, uMoonDirW) + 0.22) / 1.22, 0.0);
    vec3 Vw = normalize(cameraPosition - vSpkW);
    float fwd = max(-dot(normalize(Vw.xz + 1e-4), normalize(uMoonDirW.xz)), 0.0) * (1.0 - max(Vw.y, 0.0));
    gMoonL = lm.a * uMoonE * (0.6 + 0.8 * fwd * fwd); gLampL = lampPart(lm.rgb);
    reflectedLight.directDiffuse += lm.a * uMoonE * nl * (0.88 + 0.30 * fwd * fwd) * (1.0 - 0.35 * gCav) * BRDF_Lambert(material.diffuseColor);
  }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec2 tS = vec2(dFdx(vTrailS), dFdy(vTrailS)), tL = vec2(dFdx(vTrail.y), dFdy(vTrail.y));
    vec2 dH = gW.x * vec2(dFdx(vSpkW.x), dFdy(vSpkW.x)) + gW.y * vec2(dFdx(vSpkW.z), dFdy(vSpkW.z)) + gG.x * tS + gG.y * tL
      + vec2(dot(gP, dFdx(vSpkW)), dot(gP, dFdy(vSpkW)));
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1) * faceDirection;
    normal = normalize(abs(det) * normal - sign(det) * (dH.x * r1 + dH.y * r2));
  }`)
      .replace('#include <opaque_fragment>', `{
  // glitter: in drifts, brighter in some than in others, and less where the snow is trodden down
  vec2 dx = dFdx(vSpkW.xz), dy = dFdy(vSpkW.xz);
  float d = length(cameraPosition - vSpkW);
  if (d < 45.0) outgoingLight += glitter(gX, dx, dy, (cameraPosition - vSpkW) / d, gMoonL, gLampL)
    * (0.25 + 1.2 * smoothstep(0.35, 0.75, tNoise(gX * 2.0, 92.0) * 0.6 + pNoise(gX / 2.56, vec2(100.0), 93.0) * 0.4)) * (1.0 - 0.45 * gTrail - 0.4 * min(gPrint, 1.0)) * (1.0 - smoothstep(22.0, 45.0, d));
}
#include <opaque_fragment>`);
}

// The random numbers behind the ground shader's patterns (see rand4 there).
function randomTextures() {
  const N = 256, r = rng(20251224), a = new Uint8Array(N * N * 4), b = new Uint8Array(N * N * 4);
  for (let i = 0; i < a.length; i++) a[i] = Math.floor(r() * 256);
  const at = (x, y) => a[((y % N) * N + (x % N)) * 4];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) b.set([at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y + 1)], (y * N + x) * 4);
  const tex = (d) => { const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat); t.needsUpdate = true; return { value: t }; };
  return { tRand: tex(a), tLattice: tex(b) };
}

export function makeKit() {
  const U = {
    uTime: { value: 0 },
    uPxScale: { value: 800 },       // drawing-buffer pixels per radian at the centre of view
    uMinPx: { value: 1.6 },         // smallest drawn size of a bulb, in pixels
    uFogDensity: { value: FOG_DENSITY },
    uSpkShift: { value: new THREE.Vector3() },   // scene origin, mod 256 m, so patterns survive a rebase
    tNeedle: { value: makeNeedleTexture() },
    ...randomTextures(),
    uWind: { value: new THREE.Vector4() }, uWindT: { value: 0 },   // set by Wind.update (wind.js)
    // the animals' shadow map, and the darkness under up to four of them (wildlife.js)
    tBeast: { value: null }, uBeastM: { value: new THREE.Matrix4() }, uBeastOn: { value: 0 }, uBeastN: { value: 0 },
    uBeastA: { value: [0, 1, 2, 3].map(() => new THREE.Vector4()) }, uBeastB: { value: [0, 1, 2, 3].map(() => new THREE.Vector4()) },
    uLodNow: { value: 0 },         // wall clock (s) for trees changing level of detail
  };

  /* ---- trees ---- */
  const trees = makeTreeVariants();
  const flora = makeFlora(), twigTex = makeTwigTexture();

  /* ---- per-section materials ----
     Each section has its own baked lighting, so it gets its own materials. Their onBeforeCompile
     functions are shared, so every section's materials use the same compiled shaders. */
  // Animals move between sections, so theirs has its own copy of the lighting's uniforms, which
  // wildlife.js points at the section each one is in.
  function animalMaterial(hair) {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0, alphaToCoverage: true }), gi = {};
    for (const [k, u] of Object.entries(makeGIState().uniforms)) gi[k] = { value: u.value };
    m.userData.gi = { uniforms: gi };
    m.userData.U = U;
    m.userData.own = { uFade: { value: 1 }, uHair: { value: hair }, uShine: { value: 1 } };
    m.onBeforeCompile = animalOBC;
    return m;
  }
  const FOLIAGE = {
    vertexColors: true, roughness: 0.88, metalness: 0,
    side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true,
  };
  function sectionMaterials(gi) {
    const make = (Cls, params, obc) => {
      const m = new Cls(params);
      m.userData.gi = gi;
      m.userData.U = U;
      m.onBeforeCompile = obc;
      return m;
    };
    const under = make(THREE.MeshStandardMaterial, { ...FOLIAGE, roughness: 0.9 }, treeOBC);
    under.userData.tex = { value: twigTex };
    return {
      flora: under,
      ground: make(THREE.MeshStandardMaterial, { vertexColors: true, roughness: 0.8, metalness: 0 }, groundOBC),
      tree: make(THREE.MeshStandardMaterial, { ...FOLIAGE }, treeOBC),
      // decorated trees also glow faintly from within, where the bulbs sit in the branches
      treeLit: make(THREE.MeshStandardMaterial, {
        ...FOLIAGE, emissive: COLORS.warm, emissiveIntensity: 0.07,
      }, treeLitOBC),
      orn: make(THREE.MeshStandardMaterial, {
        roughness: 0.28, metalness: 0.1, emissive: COLORS.warm, emissiveIntensity: 0.05,
      }, ornOBC),
    };
  }

  /* ---- bulbs: round sprites that never shrink below a pixel or two, dimming instead, so
     distant bulbs neither vanish nor sparkle as they cross pixel boundaries ---- */
  const bulbMat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uPxScale: U.uPxScale, uMinPx: U.uMinPx, uFogDensity: U.uFogDensity, uWind: U.uWind, uWindT: U.uWindT },
    vertexShader: /* glsl */ `
      uniform float uTime, uPxScale, uMinPx, uFogDensity;
      attribute vec3 aColor;
      attribute float aSize, aPhase;
      varying vec3 vColor;
      ${WIND_GLSL}
      ${TIE_GLSL}
      void main() {
        vec4 mv = modelViewMatrix * vec4(position + tieSway(position), 1.0);
        float depth = max(-mv.z, 0.05);
        float px = aSize * uPxScale / depth;
        float sz = max(px, uMinPx);
        float k = px / sz;
        float tw = 0.93 + 0.07 * sin(uTime * (0.5 + fract(aPhase * 7.31) * 0.8) + aPhase * 6.2832);
        float fog = exp(-pow(uFogDensity * depth, 2.0));
        vColor = aColor * k * k * tw * fog;
        gl_PointSize = sz * 4.0;
        gl_Position = projectionMatrix * mv;
        // A point is dropped whole once its centre leaves the view, glow and all, so bulbs fade
        // out over a thin band at the edges of the screen instead of vanishing.
        vec2 ndc = abs(gl_Position.xy / max(gl_Position.w, 1e-4));
        vColor *= smoothstep(0.0, 0.06, 1.0 - max(ndc.x, ndc.y));
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        vec2 d = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(d, d);
        if (r2 > 1.0) discard;
        // a small hot filament, and round it the light spread by the glass, the air and the lens:
        // dim enough to keep its colour, and gone at the edge of the sprite
        float core = exp(-r2 * 48.0) * 1.15;
        float halo = exp(-r2 * 11.0) * 0.055 + 0.022 * exp(-r2 * 2.6) * (1.0 - r2);
        gl_FragColor = vec4(vColor * (core + halo), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  /* ---- haze: soft light scattered by the cold air around each light ---- */
  const hazeMat = new THREE.ShaderMaterial({
    uniforms: { uFogDensity: U.uFogDensity },
    vertexShader: /* glsl */ `
      uniform float uFogDensity;
      attribute vec3 aCenter, aColor;
      attribute float aRadius;
      varying vec2 vUv;
      varying vec3 vCol;
      void main() {
        vec3 c = (modelMatrix * vec4(aCenter, 1.0)).xyz;
        vec3 toCam = cameraPosition - c;
        float dist = length(toCam);
        c += toCam / dist * min(aRadius * 0.6, dist * 0.5);   // pull toward the viewer, clear of the surfaces it glows on
        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 wp = c + (right * position.x + up * position.y) * aRadius;
        vUv = position.xy;
        float fog = exp(-pow(uFogDensity * dist, 2.0));
        float inside = smoothstep(aRadius * 0.3, aRadius * 1.3, dist);   // fade as the camera walks into it
        // and as it comes level with the camera: a glow beside the walker would otherwise sit just
        // in front of the eye and wash over the whole view, then vanish as it crossed the near plane
        float depth = -(viewMatrix * vec4(c, 1.0)).z;
        float level = smoothstep(aRadius * 0.4, aRadius * 1.2, depth);
        vCol = aColor * fog * inside * level;
        gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vCol;
      void main() {
        float r2 = dot(vUv, vUv);
        float i = max(exp(-r2 * 4.5) - 0.011, 0.0);
        gl_FragColor = vec4(vCol * i, 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const quad = new THREE.PlaneGeometry(2, 2);

  /* ---- ornaments, wire, star ---- */
  const ornGeo = new THREE.SphereGeometry(1, 18, 12);
  ornGeo.userData.shared = true;
  const wireMat = new THREE.LineBasicMaterial({ color: 0x07090c });
  wireMat.onBeforeCompile = (sh) => {
    windUniforms(sh, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\n' + WIND_GLSL + TIE_GLSL)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed += tieSway(position);');
  };

  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5, rad = i % 2 ? 0.42 : 1;
    if (i === 0) shape.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else shape.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  const starGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.18, bevelEnabled: false }).translate(0, 0, -0.09);
  starGeo.userData.shared = true;
  const starMat = new THREE.MeshBasicMaterial({ color: COLORS.warm.clone().multiplyScalar(7) });

  /* ---- lantern glass: old, frosted panes with a flame behind them. The light falls off with how
     far the line of sight passes from the flame, whose place is fixed (see lantern in flora.js) ---- */
  const glassMat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uFogDensity: U.uFogDensity },
    vertexShader: /* glsl */ `
      uniform float uFogDensity;
      varying vec3 vP, vC, vN;
      varying float vFog, vPh;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        vP = position;
        vN = normal;
        vC = (inverse(m) * vec4(cameraPosition, 1.0)).xyz;
        vPh = fract(dot(m[3].xz, vec2(0.37, 0.71))) * 40.0;
        vec4 mv = viewMatrix * m * vec4(position, 1.0);
        vFog = exp(-pow(uFogDensity * length(mv.xyz), 2.0));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec3 vP, vC, vN;
      varying float vFog, vPh;
      ${NOISE_GLSL}
      void main() {
        vec3 d = normalize(vP - vC), F = vec3(0.0, ${flora.lantern[0].flame.y.toFixed(4)}, 0.0);
        F.x += 0.003 * sin(uTime * 7.3 + vPh) * sin(uTime * 1.9 + vPh);
        vec3 q = vP - F, e = q - d * dot(q, d);          // from the flame to the line of sight
        float flick = 0.94 + 0.06 * sin(uTime * 9.1 + vPh + 2.0 * sin(uTime * 2.3 + vPh));
        e.y *= e.y > 0.0 ? 0.42 : 0.9;                   // a flame is drawn out upward
        float r = length(e), body = exp(-r * r / 0.00030) * 26.0, halo = 3.4 * exp(-r / 0.034);
        // frost creeps in from the edges of the panes
        float up = clamp((vP.y - F.y) / 0.12, -1.0, 1.0), fr = smoothstep(0.35, 0.85, abs(up) * 0.75 + 0.5 * tnNoise(vP * 60.0) * abs(up) + 0.12 * tnNoise(vP * 160.0));
        float c = mix(body + halo, halo * 0.75 + 0.55, 0.35 + 0.6 * fr) * flick + 0.35;
        vec3 col = mix(${v3(COLORS.warm)}, vec3(1.0, 0.86, 0.62), clamp(body / 20.0, 0.0, 1.0));
        gl_FragColor = vec4(col * c * vFog, 1.0);
      }`,
  });


  /* ---- windows: each pane looks into a lit room, found by following the line of sight to its
     walls, with curtains, and on the sill an arch of candles, a paper star or a small tree ---- */
  const windowMat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uFogDensity: U.uFogDensity },
    vertexShader: /* glsl */ `
      uniform float uFogDensity;
      attribute vec4 aPane, aRoom;
      varying vec4 vPane, vRoom;
      varying vec3 vRay;
      varying float vFog;
      void main() {
        mat4 m = modelMatrix;
        #ifdef USE_INSTANCING
          m = modelMatrix * instanceMatrix;
        #endif
        vec4 w = m * vec4(position, 1.0);
        vec3 N = normalize(mat3(m) * normal), T = cross(vec3(0.0, 1.0, 0.0), N), d = w.xyz - cameraPosition;
        vRay = vec3(dot(d, T), d.y, -dot(d, N));
        vPane = aPane;
        vRoom = aRoom;
        vRoom.y = fract(aRoom.y + dot(m[3].xz, vec2(0.173, 0.291)));
        vFog = exp(-pow(uFogDensity * length(d), 2.0));
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec4 vPane, vRoom;    // place on the pane, half its width, its height; what is in it, a random number, brightness, arched
      varying vec3 vRay;
      varying float vFog;
      ${NOISE_GLSL}
      void main() {
        vec2 p = vPane.xy;
        float hw = vPane.z, h = vPane.w, sd = vRoom.y, px = length(fwidth(p));
        if (vRoom.w > 0.5 && p.y > h - hw && length(vec2(p.x, p.y - h + hw)) > hw) discard;
        vec3 d = normalize(vRay);
        d.z = max(d.z, 0.06);
        // the room: 3.4 m wide, 2.6 high and as deep, with a lamp hanging in it
        vec3 o = vec3(p.x + (sd - 0.5) * 1.2, p.y, 0.0), lo = vec3(-1.7, -1.1, 0.0), hi = vec3(1.7, 1.5, 2.6);
        vec3 tt = (mix(lo, hi, step(0.0, d)) - o) / (abs(d) + 1e-4) * sign(d + 1e-5);
        float t = min(min(abs(tt.x), abs(tt.y)), tt.z);
        vec3 q = o + d * t, L = vec3((fract(sd * 7.3) - 0.5) * 1.4, 0.95, 1.3), lq = q - L;
        vec3 wall = t == tt.z ? mix(vec3(0.95, 0.74, 0.50), vec3(0.80, 0.62, 0.52), fract(sd * 3.7)) : q.y > 1.45 ? vec3(0.95, 0.88, 0.78) : q.y < -1.05 ? vec3(0.42, 0.26, 0.15) : vec3(0.86, 0.68, 0.48);
        // pictures and a shelf on the far wall
        if (t == tt.z) {
          vec2 g = vec2(q.x * 1.4 + sd * 3.0, q.y * 1.3 + 0.2), f = abs(fract(g) - 0.5);
          if (tnHash(vec3(floor(g), sd)) > 0.55 && f.x < 0.27 && f.y < 0.3) wall *= f.x > 0.23 || f.y > 0.25 ? 0.35 : 0.72;
          if (q.y < -0.25) wall *= 0.45;
        }
        vec3 c = wall * (0.42 + 1.5 / (0.6 + dot(lq, lq)));
        vec3 oc = L - o; float along = dot(oc, d), off2 = dot(oc, oc) - along * along;
        c += vec3(1.0, 0.8, 0.5) * (5.0 * exp(-off2 / 0.012) + 0.35 * exp(-off2 / 0.12));
        if (vRoom.w > 0.5) {
          // leaded church glass, a little of it coloured
          vec2 g = floor(vec2(p.x / 0.16 + 20.0, p.y / 0.225));
          float k = tnHash(vec3(g, 3.0 + floor(sd * 5.0)));
          vec3 tint = k > 0.9 ? vec3(1.1, 0.32, 0.2) : k > 0.82 ? vec3(0.45, 0.62, 1.1) : k > 0.74 ? vec3(0.5, 0.95, 0.5) : vec3(1.0, 0.86, 0.62);
          c = tint * (0.95 + 0.55 * (1.0 - p.y / h)) * (0.8 + 0.4 * tnHash(vec3(g, 9.0)));
        } else {
          // curtains, gathered to the sides
          vec2 u = p + d.xy / d.z * 0.05;
          float open = hw * (0.50 + 0.42 * pow(clamp(1.0 - u.y / h, 0.0, 1.0), 1.6) + 0.06 * (sd - 0.5)), fold = 0.78 + 0.22 * sin(u.x * 95.0 + sd * 9.0) * (1.0 - smoothstep(0.01, 0.04, px));
          vec3 cloth = mix(vec3(1.0, 0.80, 0.55), vec3(1.0, 0.42, 0.24), step(0.6, fract(sd * 11.7)));
          c = mix(c, cloth * fold * 0.72, 0.88 * smoothstep(open - 0.01 - px, open + 0.01 + px, abs(u.x)));
          vec2 s = p + d.xy / d.z * 0.10;
          if (vRoom.x > 0.5 && vRoom.x < 1.5) {
            // seven candles on an arched holder
            float dark = smoothstep(0.045 + px, 0.03, s.y);
            for (int i = -3; i <= 3; i++) {
              float x = float(i) * hw * 0.2, y = 0.36 - 0.022 * float(i * i), e = s.x - x;
              dark = max(dark, smoothstep(0.011 + px, 0.007, abs(e)) * step(s.y, y));
              vec2 r = vec2(e, (s.y - y - 0.025) * 0.55);
              c += vec3(1.0, 0.72, 0.36) * (0.9 + 0.1 * sin(uTime * 7.0 + float(i) * 2.0 + sd * 20.0)) * (9.0 * exp(-dot(r, r) / (0.00016 + px * px)) + 0.8 * exp(-length(r) / 0.035));
            }
            float ring = abs(length(vec2(s.x / (hw * 0.66), s.y / 0.30)) - 1.0);
            dark = max(dark, smoothstep(0.07 + px * 3.0, 0.04, ring) * step(0.0, s.y));
            c *= 1.0 - 0.88 * dark;
          } else if (vRoom.x > 1.5 && vRoom.x < 2.5) {
            // a folded paper star with a light in it
            vec2 r = s - vec2(0.0, h * 0.60);
            float R = hw * 0.62, a = atan(r.x, r.y), k = abs(mod(a, 0.7854) - 0.3927) / 0.3927, edge = R * mix(0.42, 1.0, pow(k, 1.6)), l = length(r);
            vec3 paper = mix(vec3(1.0, 0.30, 0.10), vec3(1.0, 0.72, 0.30), step(0.5, fract(sd * 5.3)));
            float facet = 0.72 + 0.28 * step(0.0, sin(a * 8.0));
            c = mix(c, paper * facet * (1.2 + 2.6 * exp(-l / (R * 0.4))), smoothstep(edge + 0.006 + px, edge - 0.006, l));
            c += paper * 0.35 * exp(-l / (R * 0.8));
          } else if (vRoom.x > 2.5) {
            // a small tree with coloured lights
            float y = s.y / (h * 0.78), tier = fract(y * 4.0), w = hw * 0.62 * (1.0 - y) * (0.72 + 0.4 * (1.0 - tier));
            if (y > 0.0 && y < 1.0) {
              c = mix(c, vec3(0.05, 0.11, 0.06), smoothstep(w + 0.01 + px, w - 0.005, abs(s.x)));
              vec2 g = s / 0.075, id = floor(g), f = (fract(g) - 0.5) * 0.075;
              float n = tnHash(vec3(id, sd * 40.0));
              vec3 hue = n > 0.8 ? vec3(1.0, 0.16, 0.08) : n > 0.6 ? vec3(0.15, 0.9, 0.3) : n > 0.4 ? vec3(0.2, 0.4, 1.0) : vec3(1.0, 0.62, 0.2);
              if (abs((id.x + 0.5) * 0.075) < w) c += hue * (6.0 * exp(-dot(f, f) / (0.00010 + px * px)) + 0.4 * exp(-length(f) / 0.02));
            }
          }
          // frost creeping in from the corners
          float edge = min(hw - abs(p.x), min(p.y, h - p.y)), cr = min(hw - abs(p.x), p.y);
          float fr = smoothstep(0.14, 0.0, cr + 0.10 * tnNoise(vec3(p * 22.0, sd * 9.0)) + max(p.y - 0.25, 0.0) * 0.25) + 0.35 * smoothstep(0.05, 0.0, edge);
          c = mix(c, vec3(0.95, 0.80, 0.62) * (0.65 + 0.25 * tnNoise(vec3(p * 90.0, 1.0))), clamp(fr, 0.0, 0.8));
        }
        c *= vec3(1.0, 0.74, 0.46) * 1.25 * vRoom.z;
        gl_FragColor = vec4(mix(${v3(COLORS.fog)}, c, vFog), 1.0);
      }`,
  });

  /* ---- smoke from the chimneys: puffs that rise, spread and lean with the wind ---- */
  const smokeMat = new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime, uFogDensity: U.uFogDensity },
    vertexShader: /* glsl */ `
      uniform float uTime, uFogDensity;
      attribute vec4 aPuff;
      varying vec3 vUvA;
      varying float vK, vSeed;
      void main() {
        float a = fract(uTime * 0.038 + aPuff.w), n = floor(uTime * 0.038 + aPuff.w);
        vSeed = fract(aPuff.w * 7.7 + n * 0.37 + aPuff.x * 0.13);
        vec3 c = (modelMatrix * vec4(aPuff.xyz, 1.0)).xyz;
        c.y += 6.5 * pow(a, 0.72);
        c.xz += vec2(${WIND.map((x) => x.toFixed(3)).join(', ')}) * (5.5 * a * a + 0.6 * a) + vec2(sin(vSeed * 20.0 + a * 5.0), cos(vSeed * 31.0 + a * 4.0)) * 0.35 * a;
        float dist = distance(c, cameraPosition), fog = exp(-pow(uFogDensity * dist, 2.0));
        vK = smoothstep(0.0, 0.03, a) * pow(1.0 - a, 1.7) * 0.85 * fog * smoothstep(1.0, 4.0, dist);
        vUvA = vec3(position.xy, a);
        vec4 mv = viewMatrix * vec4(c, 1.0);
        mv.xy += position.xy * (0.17 + 1.75 * pow(a, 0.85));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vUvA;
      varying float vK, vSeed;
      ${NOISE_GLSL}
      void main() {
        float r2 = dot(vUvA.xy, vUvA.xy);
        float n = tnNoise(vec3(vUvA.xy * 1.7 + vSeed * 30.0, vUvA.z * 4.0)) * 0.65 + tnNoise(vec3(vUvA.xy * 4.1 + vSeed * 50.0, vUvA.z * 7.0)) * 0.35;
        float k = max(exp(-r2 * 3.2) - 0.045, 0.0) * smoothstep(0.18, 0.75, n + 0.25 * (1.0 - r2));
        gl_FragColor = vec4(vec3(0.120, 0.150, 0.215) * (0.55 + 0.95 * n), k * vK);
      }`,
    transparent: true, depthWrite: false,
  });

  /* ---- C7 and C9 bulbs: small tapered lamps of painted glass in green sockets. The instance colour
     is the light's; the filament burns nearly white in the middle of it ---- */
  const coneGeo = new THREE.LatheGeometry([[0.0, -0.030], [0.0085, -0.030], [0.0085, -0.004], [0.0105, 0.002], [0.0155, 0.014], [0.0150, 0.024], [0.0105, 0.038], [0.0045, 0.050], [0.0, 0.054]].map(([x, y]) => new THREE.Vector2(x, y)), 10);
  coneGeo.userData.shared = true;
  const coneMat = new THREE.ShaderMaterial({
    uniforms: { uFogDensity: U.uFogDensity, uWind: U.uWind, uWindT: U.uWindT },
    vertexShader: /* glsl */ `
      uniform float uFogDensity;
      attribute vec4 aHang;       // the foot and height of the tree it is on, if any
      varying vec3 vCol, vN, vV;
      varying float vY, vFog;
      ${WIND_GLSL}
      void main() {
        vec4 p = instanceMatrix * vec4(position, 1.0);
        if (aHang.w > 0.0) p.xyz += treeSway(instanceMatrix[3].xyz - aHang.xyz, (modelMatrix * vec4(aHang.xyz, 1.0)).xyz, aHang.xz, aHang.w, 1.0);
        vec4 w = modelMatrix * p;
        vCol = instanceColor; vY = position.y;
        vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
        vV = cameraPosition - w.xyz;
        vFog = exp(-pow(uFogDensity * length(vV), 2.0));
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vCol, vN, vV;
      varying float vY, vFog;
      void main() {
        float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
        vec3 c = vY < -0.003 ? vec3(0.004, 0.016, 0.008) + vCol * 0.05 : vCol * (0.9 + 2.6 * f * f) + vec3(1.0, 0.8, 0.5) * 1.6 * pow(f, 9.0) * smoothstep(0.045, 0.015, vY);
        gl_FragColor = vec4(mix(${v3(COLORS.fog)}, c, vFog), 1.0);
      }`,
  });

  const things = makeThings(flora.lantern[0].flame.y);

  return { U, trees, flora, things, windowMat, smokeMat, coneGeo, coneMat, glassMat, sectionMaterials, animalMaterial, bulbMat, hazeMat, quad, ornGeo, wireMat, starGeo, starMat };
}
