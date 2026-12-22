import * as THREE from 'three';
import { makeTreeVariants, makeNeedleTexture, NEEDLE_TEX, FILL_FADE, FAR_FADE, LOD_XF } from './trees.js';
import { makeFlora, makeTwigTexture } from './flora.js';
import { COLORS, FOG_DENSITY, MOON_DIR } from '../config.js';
import { LAT_MAX, LAT_POW, VOL_H } from '../gi.js';

/*
  Assets shared by every section: tree variants, materials and the uniforms they read.
  Sections own only their instance data, so building and dropping one is cheap.
*/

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
uniform float uGIDefY, uGILmS0, uGILmLen;
vec2 giAtlas(vec2 uv, float layer) {
  vec2 c = clamp(uv, 0.5 / uGIVolDim.xy, 1.0 - 0.5 / uGIVolDim.xy);
  return (vec2(mod(layer, uGIVolTiles.x), floor(layer / uGIVolTiles.x)) + c) / uGIVolTiles;
}
vec3 giIrradiance(vec3 wp, vec3 n, out float moonVis) {
  vec3 lp = wp - uGIOrigin;
  vec2 uv = clamp((lp.xz - uGIBox.xy) / uGIBox.zw, 0.0, 1.0);
  vec4 tp = texture2D(tGITop, uv);
  float l = (lp.y - (tp.w > 0.5 ? tp.x : uGIDefY)) / ${VOL_H.toFixed(1)} * uGIVolDim.z - 0.5;
  float l0 = clamp(floor(l), 0.0, uGIVolDim.z - 1.0), l1 = min(l0 + 1.0, uGIVolDim.z - 1.0), f = clamp(l - l0, 0.0, 1.0);
  vec2 a = giAtlas(uv, l0), b = giAtlas(uv, l1);
  vec4 v0 = mix(texture2D(tGIV0, a), texture2D(tGIV0, b), f);
  vec3 v1 = mix(texture2D(tGIV1, a).xyz, texture2D(tGIV1, b).xyz, f);
  moonVis = v0.a;
  float lum = max(dot(v0.rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-5);
  return PI * v0.rgb * max(1.0 + (2.0 / 3.0) * dot(v1, n) / lum, 0.0);
}
float giLatToU(float lat) { return sign(lat) * pow(min(abs(lat) / ${LAT_MAX.toFixed(1)}, 1.0), ${(1 / LAT_POW).toFixed(6)}); }
vec2 giLmUV(vec2 t) {
  vec2 f = vec2(giLatToU(t.y) * 0.5 + 0.5, clamp((t.x - uGILmS0) / uGILmLen, 0.0, 1.0));
  return (f * (uGILmDim - 1.0) + 0.5) / uGILmDim;
}`;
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
    vec3 E = giIrradiance(vGIW, nW, mv);
    reflectedLight.indirectDiffuse += E * BRDF_Lambert(material.diffuseColor);
    float nl = dot(nW, uMoonDirW), wr = max((nl + 0.45) / 1.45, 0.0);
    float cm = max(dot(normalize(vGIW - cameraPosition), uMoonDirW), 0.0);
    float thin = vFol.y < 0.5 ? 1.0 : (vFol.y > 1.5 ? 0.55 : 0.1);
    float through = thin * (0.16 + 1.5 * pow(cm, 5.0));
    reflectedLight.directDiffuse += mv * uMoonE * (wr * wr + through) * BRDF_Lambert(material.diffuseColor);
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
  - snow pillows let dark needles show through in clumps toward their edges, and get a bump from
    the same noise so the clumps catch the moonlight;
  - plain parts (bark, the dark core) keep their vertex colour;
  - filler sprays (only in the full detail) are drawn in toward the trunk with distance, so
    they are hidden by the time the tree switches to the middle level, which has none;
  - far away, whole trees dissolve into the fog before they are left out, rather than vanish;
  - a tree changing level of detail dissolves from one level's copy into the other's.
  The fine detail fades out as it shrinks toward a pixel, so distant trees stay calm.
*/
const v3 = (c) => `vec3(${c.r.toFixed(5)}, ${c.g.toFixed(5)}, ${c.b.toFixed(5)})`;
function treeShader(sh, lit) {
  giVertex(sh);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vTP;\nattribute vec2 aTUv, aFol;\nvarying vec2 vTUv, vFol;\nvarying float vFade;\nvarying vec2 vLod;')
    .replace('#include <color_vertex>', `#include <color_vertex>
  // the instance colour is not a colour here: red is the tree's shade, green and blue its change
  // of level (see cullTrees in sections/base.js)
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
${NOISE_GLSL}
${GI_FRAG_DECL}`)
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
  vec2 tDx = dFdx(vTUv * vec2(${NEEDLE_TEX.w}.0, ${NEEDLE_TEX.h}.0)), tDy = dFdy(vTUv * vec2(${NEEDLE_TEX.w}.0, ${NEEDLE_TEX.h}.0));
  float tLod = max(0.0, 0.5 * log2(max(dot(tDx, tDx), dot(tDy, tDy))));
  float tFw = length(fwidth(vTP));
  float tH = 0.0;
  if (vFol.y < 0.5) {
    // needle card
    diffuseColor.a = tTx.a * (1.0 + 0.3 * tLod);
    vec3 nc = diffuseColor.rgb * mix(0.45, 1.4, tTx.r);
    // frost: whole sprays are rimed in patches, on top of the lumps drawn in the texture
    float tP = smoothstep(0.34, 0.72, tnNoise(vTP * 2.3) * 0.6 + tnNoise(vTP * 9.0) * 0.4);
    float tFr = clamp(tTx.g + (0.16 + 0.5 * tP) * smoothstep(0.25, 0.95, tTx.r), 0.0, 1.0);
    diffuseColor.rgb = mix(nc, ${v3(COLORS.snow)}, clamp(tFr * vFol.x, 0.0, 1.0));
  } else if (vFol.y > 1.5) {
    // snow
    float crest = clamp(vFol.y - 2.0, 0.0, 1.0);
    float tC = tnNoise(vTP * 3.2) * 0.65 + tnNoise(vTP * 7.5) * 0.35;
    float tFine = mix(tnNoise(vTP * 26.0), 0.5, smoothstep(0.012, 0.04, tFw));
    float tClump = smoothstep(0.30, 0.74, tC + (crest - 0.38) * 1.25 + (tFine - 0.5) * 0.55);
    vec3 nCol = ${v3(COLORS.needle)} * (0.8 + 1.4 * tFine);
    diffuseColor.rgb = mix(nCol, diffuseColor.rgb, tClump);
    // the clump's rim is cut away raggedly, or its dark underside would show as a solid slab
    diffuseColor.a = smoothstep(0.10, 0.34, crest + (tC - 0.5) * 0.7 + (tFine - 0.5) * 0.25);
    tH = (tC * 0.075 + tFine * 0.02) * (1.0 - smoothstep(0.02, 0.08, tFw));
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
function treeOBC(sh) { Object.assign(sh.uniforms, this.userData.gi.uniforms); sh.uniforms.tNeedle = this.userData.tex ?? this.userData.U.tNeedle; sh.uniforms.uLodNow = this.userData.U.uLodNow; treeShader(sh, false); }
function treeLitOBC(sh) { Object.assign(sh.uniforms, this.userData.gi.uniforms); sh.uniforms.tNeedle = this.userData.U.tNeedle; sh.uniforms.uLodNow = this.userData.U.uLodNow; treeShader(sh, true); }
function ornOBC(sh) {
  Object.assign(sh.uniforms, this.userData.gi.uniforms);
  giVertex(sh);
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
  Ground snow. On top of the strip's own shape (track.js), the shader adds detail as a height
  field, shaded by bumping the normal:
  - everywhere: soft drifts, wind ripples running across the wind, and fine grain, in world
    space, repeating every 256 m so they survive the scene's rebasing (uSpkShift);
  - on the trail, in (s, lat): boot prints from five walkers of different ages, overlapping,
    with snow pushed up around them; lumpy packed snow between them; and a sled's two runner
    grooves, which come and go. Every pattern along the trail repeats over exactly 4096 m.
  Each kind of detail fades out as it shrinks toward a pixel, so the snow stays calm far away.
  Lighting adds a soft gloss toward the moon, which shows most at low angles, and glints.
*/
function groundOBC(sh) {
    Object.assign(sh.uniforms, this.userData.gi.uniforms);
    sh.uniforms.uSpkShift = this.userData.U.uSpkShift;
    sh.uniforms.uSpkLight = this.userData.U.uSpkLight;
    giVertex(sh);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSpkW;\nattribute vec2 aTrail;\nvarying vec2 vTrail;\nvarying float vTrailS;\nuniform float uGILmS0;')
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vSpkW = (modelMatrix * vec4(transformed, 1.0)).xyz;\n  vTrail = aTrail;\n  vTrailS = aTrail.x - uGILmS0;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSpkW;
varying vec2 vTrail;
varying float vTrailS;
uniform vec3 uSpkShift, uSpkLight;
vec3 spkHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
${NOISE_GLSL}
${GI_FRAG_DECL}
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
float sNoise(float l, vec2 c, vec2 P, float seed) {
  float i0 = floor(uGILmS0 / c.x);
  vec2 p = vec2((gTS + (uGILmS0 - i0 * c.x)) / c.x, l / c.y);
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  i.x += i0;
  vec2 a = mod(i, P), b = mod(i + 1.0, P);
  return mix(mix(tnHash(vec3(a, seed)), tnHash(vec3(b.x, a.y, seed)), f.x),
             mix(tnHash(vec3(a.x, b.y, seed)), tnHash(vec3(b, seed)), f.x), f.y);
}
// a boot print's outline: negative inside. p is (toward the toe, across), in metres
float bootD(vec2 p) {
  float t = clamp((p.x + 0.085) / 0.15, 0.0, 1.0);
  return length(vec2(p.x - mix(-0.085, 0.065, t), p.y)) - mix(0.042, 0.054, t);
}
float gPrint, gCrumb;
// One walker's prints along the trail: a step every 'stride' m (which divides 4096), feet 0.2 m
// apart about the line 'line', heading +s (dir 1) or -s (dir -1). Pits go into pit, the snow
// pushed up around them into rim, and how much of a print covers the point into mark.
void walker(vec2 t, float line, float stride, float N, float dir, float depth, float soft, float seed,
            inout float pit, inout float rim, inout float mark) {
  float i0 = floor(uGILmS0 / stride), st = (gTS + (uGILmS0 - i0 * stride)) / stride;   // see sNoise
  float i = i0 + floor(st), f = fract(st);
  float side = mod(i, 2.0) < 1.0 ? -1.0 : 1.0;
  float ci = mod(i, N);
  vec3 h = vec3(tnHash(vec3(ci, seed, 7.0)), tnHash(vec3(ci, seed, 11.0)), tnHash(vec3(ci, seed, 13.0)));
  vec2 d = vec2((f - 0.5 - (h.x - 0.5) * 0.12) * stride, t.y - line - side * 0.1 - (h.y - 0.5) * 0.05);
  float ang = side * (0.08 + 0.14 * h.z);   // toes turned out
  d = vec2(d.x * cos(ang) + d.y * sin(ang), -d.x * sin(ang) + d.y * cos(ang));
  d.x *= dir;
  float sd = bootD(d) + (h.z - 0.5) * 0.014 + gCrumb;
  float here = step(h.y, 0.94);   // now and then a print is missing
  float p = (1.0 - smoothstep(-soft, soft, sd)) * here;
  float r = exp(-pow((sd - soft * 1.4) / (soft * 1.6 + 0.012), 2.0)) * here;
  pit = min(pit, -depth * p * (0.85 + 0.3 * h.x));
  rim = max(rim, depth * 0.3 * r);
  mark = max(mark, p * (depth / 0.04));
}
// trail detail as a height field in (s, lat); fw is the size of a pixel there, in metres
float trailHeight(vec2 t, float fw) {
  float s = t.x, l = t.y;
  float k = 6.2831853 / 4096.0;
  float wander = 0.32 * sin(s * k * 32.0) + 0.12 * sin(s * k * 100.0 + 1.0);
  float onTrail = 1.0 - smoothstep(0.9, 1.4, abs(l));
  gPrint = 0.0;
  gCrumb = (sNoise(l, vec2(0.04), vec2(102400.0, 4096.0), 43.0) - 0.5) * 0.022;   // crumbled edges
  if (onTrail <= 0.0) return 0.0;
  // sled runners, half filled in places
  float c = abs(l - wander) - 0.27;
  float runs = smoothstep(0.45, 0.75, pNoise(vec2(s / 3.2, 0.5), vec2(1280.0, 64.0), 31.0));
  float runner = (exp(-c * c / 0.0022) * 0.016 - exp(-pow(abs(c) - 0.06, 2.0) / 0.0012) * 0.003) * runs;
  // boot prints from five walkers, from fresh and crisp to old and half drifted over, some going
  // each way, so the middle of the trail is churned
  float pit = 0.0, rim = 0.0;
  float printFade = 1.0 - smoothstep(0.015, 0.05, fw);
  if (printFade > 0.0) {
    walker(t, -0.42 + 0.14 * sin(s * k * 45.0 + 2.0) - wander * 0.3, 0.64, 6400.0, 1.0, 0.042, 0.032, 3.0, pit, rim, gPrint);
    walker(t, -0.08 + 0.1 * sin(s * k * 61.0), 0.8, 5120.0, 1.0, 0.036, 0.036, 5.0, pit, rim, gPrint);
    walker(t, 0.3 + 0.12 * sin(s * k * 37.0 + 4.0) + wander * 0.2, 0.512, 8000.0, -1.0, 0.03, 0.034, 9.0, pit, rim, gPrint);
    walker(t, 0.05 + 0.2 * sin(s * k * 23.0 + 1.0), 0.64, 6400.0, -1.0, 0.026, 0.045, 13.0, pit, rim, gPrint);
    walker(t, -0.28 + 0.16 * sin(s * k * 29.0 + 5.0), 0.8, 5120.0, 1.0, 0.024, 0.055, 17.0, pit, rim, gPrint);
    gPrint *= printFade;
  }
  float prints = (pit + rim * (1.0 - min(gPrint, 1.0))) * printFade;
  // lumpy packed snow between the prints
  float packed = (sNoise(l, vec2(0.16), vec2(25600.0, 4096.0), 41.0) - 0.5) * 0.016 * (1.0 - smoothstep(0.015, 0.045, fw))
    + (sNoise(l, vec2(0.4), vec2(10240.0, 4096.0), 42.0) - 0.5) * 0.042 * (1.0 - smoothstep(0.05, 0.16, fw))
    + (sNoise(l, vec2(0.8, 0.5), vec2(5120.0, 4096.0), 44.0) - 0.5) * 0.05 * (1.0 - smoothstep(0.1, 0.3, fw));
  return (-runner + prints + packed) * onTrail;
}
// wind-shaped detail in world space: everything repeats every 256 m
float windHeight(vec2 x, float fw, float trail) {
  float h = 0.0;
  // soft drifts
  h += (pNoise(x / 3.2, vec2(80.0), 51.0) - 0.5) * 0.07 * (1.0 - smoothstep(0.4, 1.2, fw));
  h += (pNoise(x / 1.6, vec2(160.0), 52.0) - 0.5) * 0.03 * (1.0 - smoothstep(0.2, 0.6, fw));
  // ripples across the wind, which blows along (4, 3) / 5; bent by the drifts
  vec2 w = vec2(4.0 * x.x + 3.0 * x.y, -3.0 * x.x + 4.0 * x.y);
  float bend = pNoise(x / 3.2, vec2(80.0), 53.0) * 3.0;
  float rp = 1.0 - smoothstep(0.035, 0.11, fw);
  if (rp > 0.0) {
    float r1 = pNoise(vec2(w.x * 0.625 + bend, w.y * 0.125), vec2(160.0, 32.0), 54.0); r1 = 4.0 * r1 * (1.0 - r1);
    float r2 = pNoise(vec2(w.x * 1.5625 + bend * 2.0, w.y * 0.3125), vec2(400.0, 80.0), 55.0); r2 = 4.0 * r2 * (1.0 - r2);
    h += (r1 * r1 * 0.010 + r2 * r2 * 0.004 * (1.0 - smoothstep(0.015, 0.04, fw))) * rp * (1.0 - 0.85 * trail);
  }
  // grain
  h += (pNoise(x / 0.064, vec2(4000.0), 56.0) - 0.5) * 0.004 * (1.0 - smoothstep(0.006, 0.018, fw));
  return h;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec2 gX = vSpkW.xz + uSpkShift.xz;
  float gFwW = length(fwidth(gX));
  float gFw = length(fwidth(vTrail));
  float gTrail = 1.0 - smoothstep(0.9, 1.4, abs(vTrail.y));
  float gH = windHeight(gX, gFwW, gTrail);
  // The trail's slope is measured across a small step in each direction. Screen derivatives of
  // the height itself come in 2 x 2 pixel blocks, which showed as steps along the prints' edges.
  vec2 gG = vec2(0.0);
  gPrint = 0.0;
  if (gTrail > 0.0) {
    float e = max(gFw * 0.7, 0.004);
    gTS = vTrailS + e;
    float hs = trailHeight(vTrail + vec2(e, 0.0), gFw);
    gTS = vTrailS;
    float hl = trailHeight(vTrail + vec2(0.0, e), gFw), h0 = trailHeight(vTrail, gFw);
    gG = vec2(hs - h0, hl - h0) / e;
  }
  // packed snow in prints is a little greyer, and faint drifts of brighter, finer snow lie on top
  diffuseColor.rgb *= (1.0 - min(gPrint, 1.0) * 0.06) * (0.97 + 0.06 * pNoise(gX / 2.56, vec2(100.0), 57.0));
  vec3 gN0 = normalize(vNormal);   // the strip's own normal, before the detail`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  {
    vec3 nW = inverseTransformDirection(normal, viewMatrix);
    vec4 lm = texture2D(tGILM, giLmUV(vTrail));
    // The baked light is for the strip's smooth surface. Most of it comes from the sky above, so
    // the detail turned away from the sky gets less of it, and the inside of a print less again.
    vec3 n0W = inverseTransformDirection(gN0, viewMatrix);
    float sky = (1.0 + nW.y) / (1.0 + n0W.y);
    float cav = 1.0 - 0.45 * min(gPrint, 1.0);
    reflectedLight.indirectDiffuse += lm.rgb * sky * cav * BRDF_Lambert(material.diffuseColor);
    float nl = max(dot(nW, uMoonDirW), 0.0);
    reflectedLight.directDiffuse += lm.a * uMoonE * nl * (1.0 - 0.2 * min(gPrint, 1.0)) * BRDF_Lambert(material.diffuseColor);
    // a broad gloss toward the moon (GGX, roughness 0.5), strongest at low angles
    vec3 L = normalize((viewMatrix * vec4(uMoonDirW, 0.0)).xyz), V = normalize(vViewPosition), Hh = normalize(L + V);
    float nv = max(dot(normal, V), 1e-3), nh = max(dot(normal, Hh), 0.0), vh = max(dot(V, Hh), 0.0);
    float a2 = 0.0625, dd = nh * nh * (a2 - 1.0) + 1.0;
    float D = a2 / (PI * dd * dd), kk = 0.125;
    float G = 0.25 / ((nl * (1.0 - kk) + kk) * (nv * (1.0 - kk) + kk));
    float F = 0.03 + 0.97 * pow(1.0 - vh, 5.0);
    reflectedLight.directSpecular += lm.a * uMoonE * nl * D * G * F * 0.8;
  }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec2 tS = vec2(dFdx(vTrailS), dFdy(vTrailS)), tL = vec2(dFdx(vTrail.y), dFdy(vTrail.y));
    vec2 dH = vec2(dFdx(gH), dFdy(gH)) + gG.x * tS + gG.y * tL;
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
    vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1) * faceDirection;
    normal = normalize(abs(det) * normal - sign(det) * (dH.x * r1 + dH.y * r2));
  }`)
      .replace('#include <opaque_fragment>', `{
  vec3 q = (vSpkW + uSpkShift) * 22.0;
  vec3 cell = mod(floor(q), 5632.0);
  vec3 h = spkHash(cell);
  if (h.x > 0.962) {
    vec3 f = fract(q) - 0.5 - (h.yzx - 0.5) * 0.5;
    float dotMask = 1.0 - smoothstep(0.07, 0.18, length(f));
    vec3 V = normalize(cameraPosition - vSpkW);
    vec3 facet = normalize(vec3(h.y - 0.5, 0.55, h.z - 0.5));
    float g = pow(max(dot(facet, normalize(V + uSpkLight)), 0.0), 70.0);
    float fade = 1.0 - smoothstep(5.0, 15.0, length(cameraPosition - vSpkW));
    float lit = dot(reflectedLight.directDiffuse, vec3(0.3, 0.6, 0.1));
    outgoingLight += vec3(0.85, 0.92, 1.0) * g * dotMask * fade * lit * 30.0;
  }
}
#include <opaque_fragment>`);
}

export function makeKit() {
  const U = {
    uTime: { value: 0 },
    uPxScale: { value: 800 },       // drawing-buffer pixels per radian at the centre of view
    uMinPx: { value: 1.6 },         // smallest drawn size of a bulb, in pixels
    uFogDensity: { value: FOG_DENSITY },
    uSpkShift: { value: new THREE.Vector3() },   // scene origin, mod 256 m, so glints survive a rebase
    uSpkLight: { value: MOON_DIR.clone() },
    tNeedle: { value: makeNeedleTexture() },
    uLodNow: { value: 0 },         // wall clock (s) for trees changing level of detail
  };

  /* ---- trees ---- */
  const trees = makeTreeVariants();
  const flora = makeFlora(), twigTex = makeTwigTexture();

  /* ---- per-section materials ----
     Each section has its own baked lighting, so it gets its own materials. Their onBeforeCompile
     functions are shared, so every section's materials use the same compiled shaders. */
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
    uniforms: { uTime: U.uTime, uPxScale: U.uPxScale, uMinPx: U.uMinPx, uFogDensity: U.uFogDensity },
    vertexShader: /* glsl */ `
      uniform float uTime, uPxScale, uMinPx, uFogDensity;
      attribute vec3 aColor;
      attribute float aSize, aPhase;
      varying vec3 vColor;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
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
        float core = exp(-r2 * 40.0);
        float halo = exp(-r2 * 5.0) * 0.10;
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

  const shape = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5, rad = i % 2 ? 0.42 : 1;
    if (i === 0) shape.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else shape.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  const starGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.18, bevelEnabled: false }).translate(0, 0, -0.09);
  starGeo.userData.shared = true;
  const starMat = new THREE.MeshBasicMaterial({ color: COLORS.warm.clone().multiplyScalar(7) });

  const glassMat = new THREE.MeshBasicMaterial({ color: COLORS.warm.clone().multiplyScalar(3.2) });

  return { U, trees, flora, glassMat, sectionMaterials, bulbMat, hazeMat, quad, ornGeo, wireMat, starGeo, starMat };
}
