import * as THREE from 'three';
import { VOL_H, MOON_E, BULB_I, makeGIState } from '../gi.js';
import { HUES, MOON_DIR } from '../config.js';
import { WIND } from './wind.js';
import { makeFlakeTexture, CELLS, CLUMPS } from './flakes.js';

/*
  Falling snow, of two kinds. Both are lit where each flake is by the baked light (the probe
  grids in gi.js) and by the lamps close by, so flakes flare gold round a lantern, turn silver
  where the moon reaches, and are hardly seen in the dark.

  Snowfall: three boxes of snow around the camera, the smaller the denser. The flakes stay where
  they are in the world and the walk carries the camera through them. Only those within a few
  metres are seen to stream past, so the smallest box is there for them: with too few, the
  distant specks take over, which only seem to fall, and the snow looks like a flat layer. Specks
  shrink and dim with distance for the same reason. Most flakes are ragged
  clumps of crystals and a few are single crystals (flakes.js). Each turns over as it falls:
  the big clumps drop fastest, and the flat crystals sway most. They ride the wind that sways
  the trees (wind.js), and slow eddies that carry neighbours along together. A flake is drawn out along its
  path by the distance it covers while a shutter is open, and the ones right by the lens are out
  of focus.

  In the dark, falling snow is seen where there is light behind or beside it, so a few more boxes
  stand still round the nearest lanterns and lit trees, thick with snow that fades out toward
  their edges (HALOS).

  Flakes wrap around the box using the camera's true world position (mod the box size), so they
  never jump when the scene origin is rebased. All their motion is made of whole numbers of
  turns of a few slow phases, which keeps it exact however long the wallpaper runs.

  Powder: a cascade of loose snow shed by a branch, now and then on its own, or from a tree that
  is clicked.
*/

const GI_KEYS = ['tGITop', 'tGIV0', 'tGIV1', 'uGIBox', 'uGIOrigin', 'uGIVolDim', 'uGIVolTiles', 'uGIDefY'];
const giUniforms = () => {
  const u = makeGIState().uniforms;
  return Object.fromEntries(GI_KEYS.map((k) => [k, { value: u[k].value }]));
};
/*
  The light a flake sends to the eye, on the same scale as the light of lying snow. Snow in the
  air passes most light on in roughly the direction it was going, so a flake between the eye and
  a lamp flares, and one with the lamp behind the viewer is dull (forward). Three parts:
  - the probes: light from all round, and which way most of it comes from;
  - the moon, where the trees let it through;
  - the few lamps nearest the walker, close to which the probes, a metre apart, are too coarse.
    Only what the probes miss is added: it falls to nothing NEAR metres from the lamp.
*/
const LAMPS = 16, NEAR = 2.6;
const FLAKE_LIGHT = /* glsl */ `
  uniform sampler2D tGITop, tGIV0, tGIV1;
  uniform vec4 uGIBox;
  uniform vec3 uGIOrigin, uGIVolDim, uMoonE, uMoonDir;
  uniform vec2 uGIVolTiles;
  uniform float uGIDefY, uGlow;
  uniform vec4 uLamp[${LAMPS}];      // where, and how strong
  uniform vec3 uLampC[${LAMPS}];
  // how much more than the average is sent on, at a cosine c from straight ahead; averages 1
  float forward(float c) { return 0.75 / pow(1.25 - c, 1.5); }
  float leaning(float c, float k) { return max(1.0 + (forward(c) - 1.0) * k, 0.1); }
  vec3 flakeLight(vec3 wp) {
    vec3 d = normalize(wp - cameraPosition);
    vec2 uv = clamp((wp.xz - uGIOrigin.xz - uGIBox.xy) / uGIBox.zw, 0.5 / uGIVolDim.xy, 1.0 - 0.5 / uGIVolDim.xy);
    vec4 tp = textureLod(tGITop, uv, 0.0);
    float l = clamp((wp.y - (tp.w > 0.5 ? tp.x : uGIDefY)) / ${VOL_H.toFixed(1)} * uGIVolDim.z - 0.5, 0.0, uGIVolDim.z - 1.0);
    float l0 = floor(l), l1 = min(l0 + 1.0, uGIVolDim.z - 1.0);
    vec2 a = (vec2(mod(l0, uGIVolTiles.x), floor(l0 / uGIVolTiles.x)) + uv) / uGIVolTiles, b = (vec2(mod(l1, uGIVolTiles.x), floor(l1 / uGIVolTiles.x)) + uv) / uGIVolTiles;
    vec4 v0 = mix(textureLod(tGIV0, a, 0.0), textureLod(tGIV0, b, 0.0), l - l0);
    vec3 v1 = mix(textureLod(tGIV1, a, 0.0).xyz, textureLod(tGIV1, b, 0.0).xyz, l - l0);
    // the mean direction of the light: its length is 0 for light from all round, 1 for a single lamp
    vec3 m = v1 / (3.0 * max(dot(v0.rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-5));
    float one = min(length(m), 1.0);
    vec3 L = v0.rgb * leaning(dot(d, m) / max(one, 1e-4), one * uGlow);
    L += v0.a * uMoonE / 12.566 * leaning(dot(d, uMoonDir), 0.5 * uGlow);
    for (int i = 0; i < ${LAMPS}; i++) {
      vec3 to = uLamp[i].xyz - wp;
      float d2 = dot(to, to), near = uLamp[i].w * max(1.0 / (d2 + 0.02) - ${(1 / (NEAR * NEAR)).toFixed(4)}, 0.0);
      if (near > 0.0) L += uLampC[i] * near * leaning(dot(d, to) / sqrt(d2 + 1e-4), min(uGlow, 1.0)) * uGlow;
    }
    return L;
  }`;
// what all falling snow shares
const LIGHT = {
  uMoonE: { value: MOON_E }, uMoonDir: { value: MOON_DIR }, uGlow: { value: 1 },
  uLamp: { value: Array.from({ length: LAMPS }, () => new THREE.Vector4()) },
  uLampC: { value: Array.from({ length: LAMPS }, () => new THREE.Vector3()) },
};
// Finds the lamps that matter most to someone at p. One that is about to drop off the list, or
// has just come onto it, counts for nothing, so none is ever switched on or off.
const best = [];
function findLamps(track, p) {
  best.length = 0;
  for (const sec of track.live) {
    const e = sec.emit, o = sec.group.position;
    if (!e || !sec.gi.baked || sec.s0 > track.camS + 30 || sec.s1 < track.camS - 10) continue;
    for (let i = 0; i < e.n; i++) {
      const x = e.pos[i * 3] + o.x, y = e.pos[i * 3 + 1] + o.y, z = e.pos[i * 3 + 2] + o.z;
      const d2 = (x - p.x) ** 2 + (y - p.y) ** 2 + (z - p.z) ** 2;
      if (d2 > 625) continue;
      // the strong ones first: a lantern some way off lights more snow than a bulb at arm's length
      const score = (e.power[i] ** 1.5 / (d2 + 12)) * (1 - d2 / 625);
      if (best.length > LAMPS && score <= best[LAMPS].score) continue;
      let k = Math.min(best.length, LAMPS);
      while (k > 0 && best[k - 1].score < score) { best[k] = best[k - 1]; k--; }
      best[k] = { score, x, y, z, power: e.power[i] * (e.hood[i] ? 0.4 : 1), hue: e.hue[i] };
    }
  }
  // The glass of a lamp hides its flame (and a hooded one sheds most of its light below), and the eye expects a swirl of lit snow round it, so near
  // a lamp there is more light than the bake's own figure for it.
  const last = best.length > LAMPS ? best[LAMPS].score : 0;
  for (let i = 0; i < LAMPS; i++) {
    const b = best[i], at = LIGHT.uLamp.value[i], c = LIGHT.uLampC.value[i];
    if (!b) { at.set(0, -1e4, 0, 0); continue; }
    at.set(b.x, b.y, b.z, b.power * (1 - last / b.score));
    const h = HUES[b.hue];
    c.set(h.r, h.g, h.b).multiplyScalar(5 * BULB_I / (4 * Math.PI));
  }
}
// a flake hides what is behind it, and shows its own light
const FLAKE_MAT = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
};
let flakeTex = null;
const flakeTexture = () => ({ value: (flakeTex ??= makeFlakeTexture()) });
const mod = (x, n) => ((x % n) + n) % n;

const FALL_T = 180, TURN_T = 240;   // seconds in one turn of the fall and sway phases
const SHUTTER = 1 / 45;
const GAIN = 3;                     // how much brighter flakes are than lying snow in the same light

// Boxes of snow round lamps, by the kind of lamp (Decor's halos): how many boxes, flakes and size.
const HALOS = [{ count: 4, n: 800, size: [5, 5, 5] }, { count: 3, n: 1700, size: [10, 9.5, 10] }];
const HALO_FAR = 34;

class FlakeBox {
  // halo: it stands round a lamp instead of moving along with the camera
  constructor(shared, n, size, scale, halo = false) {
    this.halo = halo;
    this.lamp = null;
    this.box = new THREE.Vector3(...size);
    this.n = n;
    const seed = new Float32Array(n * 3), a = new Float32Array(n * 4), b = new Float32Array(n * 2);
    for (let i = 0; i < n * 3; i++) seed[i] = Math.random();
    for (let i = 0; i < n; i++) {
      const single = Math.random() < 0.16, big = Math.random() ** 2.6;
      a[i * 4] = (single ? 0.011 + 0.009 * Math.random() : 0.012 + 0.03 * big) * scale;   // across, in metres
      const v = single ? 0.3 + 0.15 * Math.random() : 0.42 + 0.3 * big + 0.16 * Math.random();   // fall speed, m/s
      a[i * 4 + 1] = Math.max(1, Math.round((v * FALL_T) / size[1]));
      a[i * 4 + 2] = Math.random();
      a[i * 4 + 3] = single ? 1 : 0;
      const cell = single ? CLUMPS + Math.floor(Math.random() * (CELLS * CELLS - CLUMPS)) : Math.floor(Math.random() * CLUMPS);
      b[i * 2] = cell % CELLS; b[i * 2 + 1] = Math.floor(cell / CELLS);
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
    geo.setAttribute('aKind', new THREE.InstancedBufferAttribute(a, 4));
    geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(b, 2));
    geo.instanceCount = n;
    this.uniforms = {
      ...shared,
      uBox: { value: this.box },
      uCamMod: { value: new THREE.Vector3() },
      uDrift: { value: new THREE.Vector2() },
      uAt: halo ? { value: new THREE.Vector3() } : shared.uCam,
      uPart: { value: halo ? 0 : 1 }, uRound: { value: halo ? 1 : 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        #define TAU 6.2831853
        uniform float uFall, uTurn, uGain, uSize, uPart, uRound, uPxScale, uFogDensity;
        uniform vec3 uBox, uAt, uCamMod, uCamV;
        uniform vec2 uDrift, uWindV;
        attribute vec3 aSeed;
        attribute vec4 aKind;   // size, turns of the fall phase, a random number, 1 for a single crystal
        attribute vec2 aCell;
        varying vec3 vC;
        varying vec2 vUv, vP;
        varying float vSoft, vTiny, vA;
        ${FLAKE_LIGHT}
        // whole turns per phase, so nothing jumps when a phase wraps
        float turns(float lo, float hi, float r) { return floor(mix(lo, hi, r) + 0.5); }
        // where the flake is in its box, \`ago\` seconds before now
        vec3 where(float ago) {
          float y = fract(aSeed.y - aKind.y * (uFall - ago / ${FALL_T.toFixed(1)}));
          float ph = uTurn - ago / ${TURN_T.toFixed(1)}, r = aKind.z;
          vec3 p = vec3(aSeed.x * uBox.x + uDrift.x, y * uBox.y, aSeed.z * uBox.z + uDrift.y);
          p.xz -= uWindV * ago;
          // eddies, shared by flakes that are near each other
          p.x += 0.34 * sin(TAU * (aSeed.z * 2.0 + y + ph * 11.0)) + 0.16 * sin(TAU * (aSeed.x * 3.0 - y * 2.0 + ph * 19.0));
          p.z += 0.34 * cos(TAU * (aSeed.x * 2.0 - y + ph * 13.0)) + 0.16 * sin(TAU * (aSeed.z * 3.0 + y * 2.0 - ph * 23.0));
          p.y += 0.14 * sin(TAU * (aSeed.x * 2.0 + aSeed.z * 2.0 + ph * 17.0));
          // its own spiral
          float w = TAU * (ph * turns(45.0, 120.0, fract(r * 7.13)) + r), amp = mix(0.028, 0.07, aKind.w);
          p.x += amp * cos(w); p.z += amp * sin(w); p.y += amp * 0.35 * sin(2.0 * w);
          return p;
        }
        void main() {
          vec3 p = where(0.0);
          vec3 rel = mod(p - uCamMod + uBox * 0.5, uBox) - uBox * 0.5;
          vec3 wp = uAt + rel;
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          float depth = -mv.z, r = aKind.z;
          vec3 b = abs(rel) / uBox;
          float edge = uPart * mix(1.0 - smoothstep(0.38, 0.5, max(max(b.x, b.z), b.y)), 1.0 - smoothstep(0.16, 0.5, length(b)), uRound);
          float lens = smoothstep(0.35, 0.8, depth);
          if (depth < 0.35 || edge <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }

          vSoft = 1.0 - smoothstep(0.7, 1.9, depth);
          float d0 = aKind.x * uSize, blurW = d0 * (1.0 + 1.5 * vSoft);
          float d = max(blurW, 2.0 * depth / uPxScale);          // never under a pixel or two
          float px = d * uPxScale / depth, k = d0 / d;
          vTiny = 1.0 - smoothstep(4.0, 8.0, px);

          // turning over: a spin in its own plane, then tipped about a direction that wanders.
          // Clumps are lumpy all round, so they narrow less than flat crystals do.
          float s1 = TAU * (r + uTurn * turns(-60.0, 60.0, fract(r * 3.7))), s2 = TAU * (fract(r * 5.3) + uTurn * turns(-25.0, 25.0, fract(r * 9.1)));
          float tip = cos(TAU * (fract(r * 11.7) + uTurn * turns(25.0, 75.0, fract(r * 13.3))));
          float narrow = mix(1.0, mix(mix(0.62, 0.16, aKind.w), 1.0, abs(tip)), 1.0 - vTiny);
          vec2 q = position.xy;
          q = mat2(cos(s1), sin(s1), -sin(s1), cos(s1)) * q;
          q.y *= narrow;
          q = mat2(cos(s2), sin(s2), -sin(s2), cos(s2)) * q;

          // the path across the view while the shutter is open
          vec2 path = (mat3(viewMatrix) * (p - where(${SHUTTER.toFixed(5)}) - uCamV * ${SHUTTER.toFixed(5)})).xy;
          float len = min(length(path), 0.06), str = len / d;
          vec2 dir = path / max(length(path), 1e-5);
          q += dir * dot(q, dir) * str;
          mv.xy += q * d * 0.5;

          vec3 L = flakeLight(wp);
          // a facet catches the light for a moment
          float glint = pow(abs(tip), 60.0) * (0.35 + aKind.w) * step(0.5, fract(r * 17.9));
          float fog = exp(-pow(uFogDensity * depth, 2.0));
          float a = k * k * edge * lens * fog / (1.0 + str);
          vC = L * a * uGain * (1.0 + 1.6 * glint) * mix(1.0, 0.8, smoothstep(5.0, 20.0, depth));
          vA = a * 0.8;
          vP = position.xy;
          vUv = (aCell + 0.5 + position.xy * 0.5) / ${CELLS.toFixed(1)};
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tFlake;
        varying vec3 vC;
        varying vec2 vUv, vP;
        varying float vSoft, vTiny, vA;
        void main() {
          vec2 t = texture2D(tFlake, vUv).rg;
          float r2 = dot(vP, vP), a = mix(mix(t.r, t.g, vSoft), max(0.0, exp(-r2 * 3.0) * (1.0 - r2)), vTiny);
          if (a < 0.004) discard;
          gl_FragColor = vec4(vC * a, vA * a);
        }`,
      ...FLAKE_MAT,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }
}

export class Snowfall {
  constructor(kit) {
    this.shared = {
      uFall: { value: 0 }, uTurn: { value: 0 }, uGain: { value: GAIN }, uSize: { value: 1 },
      uPxScale: kit.U.uPxScale, uFogDensity: kit.U.uFogDensity,
      uCam: { value: new THREE.Vector3() }, uCamV: { value: new THREE.Vector3() }, uWindV: { value: new THREE.Vector2() },
      ...LIGHT, tFlake: flakeTexture(), ...giUniforms(),
    };
    this.boxes = [new FlakeBox(this.shared, 4400, [9, 7, 9], 0.8), new FlakeBox(this.shared, 8800, [20, 12, 20], 1), new FlakeBox(this.shared, 18000, [48, 24, 48], 1.1)];
    for (const [kind, h] of HALOS.entries()) for (let i = 0; i < h.count; i++) {
      const b = new FlakeBox(this.shared, h.n * 2, h.size, 1.4, true);
      b.kind = kind;
      this.boxes.push(b);
    }
    this.amount = 1;
    this.object = new THREE.Group();
    this.object.add(...this.boxes.map((b) => b.mesh));
    this.at = new THREE.Vector3();
    this.t = null;
  }
  // how much snow is falling: 1 is as designed, and 2 is every flake there is
  set amount(v) { for (const b of this.boxes) b.mesh.geometry.instanceCount = Math.round(b.n * Math.min(v, 2) / 2); }
  // how bright, how large and how much it glows round the lights: 1 is as designed
  set bright(v) { this.shared.uGain.value = GAIN * v; }
  set size(v) { this.shared.uSize.value = v; }
  set glow(v) { LIGHT.uGlow.value = v; }
  // t is the walk's own time, which stops while it is paused; sec is the section the camera is
  // in: its baked light covers all the boxes
  update(t, camera, track, sec, wind) {
    const shift = track.shift;
    findLamps(track, camera.position);
    const u = this.shared, p = camera.position, dt = this.t === null ? 0 : Math.min(0.1, Math.max(0, t - this.t));
    this.t = t;
    u.uFall.value = mod(t / FALL_T, 1);
    u.uTurn.value = mod(t / TURN_T, 1);
    // a slight drift that never stops, and the gust passing over the walker
    this.wind = 0.14 + 0.18 * wind.expo + 1.1 * wind.gustAt(p.x, p.z);
    u.uWindV.value.set(WIND[0], WIND[1]).multiplyScalar(this.wind);
    const x = p.x + shift.x, z = p.z + shift.z, v = u.uCamV.value;
    if (dt > 0) {
      v.set(x - this.at.x, p.y - this.at.y, z - this.at.z).divideScalar(dt);
      if (v.lengthSq() > 25) v.set(0, 0, 0);   // the view jumped
    }
    this.at.set(x, p.y, z);
    u.uCam.value.copy(p);
    this.placeHalos(track, p);
    for (const { box: b, uniforms: w } of this.boxes) {
      const at = w.uAt.value;
      w.uCamMod.value.set(mod(at.x + shift.x, b.x), mod(at.y, b.y), mod(at.z + shift.z, b.z));
      const d = w.uDrift.value;
      d.set(mod(d.x + WIND[0] * this.wind * dt, b.x), mod(d.y + WIND[1] * this.wind * dt, b.z));
    }
    if (sec?.gi.baked) for (const k of GI_KEYS) u[k].value = sec.gi.uniforms[k].value;
  }
  // Puts the still boxes round the nearest lamps. A lamp keeps its box for as long as it is among
  // the nearest, and its snow thins to nothing before it loses it.
  placeHalos(track, p) {
    for (const [kind, { count }] of HALOS.entries()) {
      const near = [], boxes = this.boxes.filter((b) => b.halo && b.kind === kind);
      for (const sec of track.live) {
        if (!sec.gi.baked || !sec.group.visible) continue;
        const o = sec.group.position;
        for (const h of sec.halos) {
          if (h.kind !== kind) continue;
          const d = Math.hypot(h.p.x + o.x - p.x, h.p.z + o.z - p.z);
          if (d < HALO_FAR) near.push({ h, o, d });
        }
      }
      near.sort((a, b) => a.d - b.d);
      const limit = Math.min(near[count]?.d ?? HALO_FAR, HALO_FAR);
      near.length = Math.min(near.length, count);
      for (const b of boxes) if (!near.some((e) => e.h === b.lamp)) b.lamp = null;
      for (const { h } of near) if (!boxes.some((b) => b.lamp === h)) boxes.find((b) => !b.lamp).lamp = h;
      for (const b of boxes) {
        const e = near.find((v) => v.h === b.lamp);
        b.mesh.visible = !!e;
        if (!e) continue;
        b.uniforms.uAt.value.copy(e.h.p).add(e.o);
        b.uniforms.uPart.value = Math.min(1, (limit - e.d) / 6);
      }
    }
  }
}

const FALLS = 4, PER = 420, LIFE = 5.2;   // cascades in the air at once, grains in each, seconds they last

export class Powder {
  constructor(kit) {
    const n = FALLS * PER, seed = new Float32Array(n * 4), pos = new Float32Array(n * 3), born = new Float32Array(n).fill(-1e3);
    for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aBorn', new THREE.BufferAttribute(born, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    this.next = 0;
    this.last = -1e3;
    this.auto = 9;
    this.uniforms = {
      uTime: { value: 0 }, uPxScale: kit.U.uPxScale, uFogDensity: kit.U.uFogDensity, ...LIGHT, tFlake: flakeTexture(), ...giUniforms(),
    };
    this.points = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime, uPxScale, uFogDensity;
        attribute float aBorn;
        attribute vec4 aSeed;
        varying vec3 vC;
        varying vec4 vSpin;
        varying float vSoft;
        ${FLAKE_LIGHT}
        void main() {
          float t = uTime - aBorn - aSeed.x * 1.1;
          float life = t / ${(LIFE - 0.8).toFixed(1)};
          float w = 6.2831853 * aSeed.w + t * (aSeed.z - 0.5) * 3.0, cell = floor(aSeed.w * 97.0);
          vSpin = vec4(cos(w), sin(w), mod(cell, 4.0), mod(floor(cell / 4.0), 3.0));
          vSoft = smoothstep(0.15, 0.55, aSeed.y);   // grains are little clumps, and dust is a haze
          if (life <= 0.0 || life >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vC = vec3(0.0); return; }
          // heavy grains drop, and the fine dust slows, spreads and hangs in the air
          float fine = aSeed.y, vt = mix(2.8, 0.85, fine);
          vec3 p = position;
          p.y -= vt * (t - (1.0 - exp(-t * 3.0)) / 3.0);
          p += (vec3(aSeed.z, aSeed.w, aSeed.x) - 0.5) * vec3(0.9, 0.3, 0.9) * (1.0 - exp(-t * 0.8)) * (0.5 + fine);
          p.xz += vec2(${WIND[0].toFixed(2)}, ${WIND[1].toFixed(2)}) * t * 0.3 * fine;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float depth = max(-mv.z, 0.05);
          float px = mix(0.022, 0.12, fine * fine) * (1.0 + life * fine) * uPxScale / depth, sz = max(px, 1.2), k = px / sz;
          float fog = exp(-pow(uFogDensity * depth, 2.0));
          vC = flakeLight(p) * 3.0 * k * k * fog * mix(1.5, 0.15, fine) * smoothstep(0.0, 0.06, life) * (1.0 - smoothstep(0.45, 1.0, life)) * smoothstep(0.6, 2.0, depth);
          gl_PointSize = sz * 2.4;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tFlake;
        varying vec3 vC;
        varying vec4 vSpin;
        varying float vSoft;
        void main() {
          vec2 d = gl_PointCoord * 2.0 - 1.0;
          d = mat2(vSpin.x, vSpin.y, -vSpin.y, vSpin.x) * d;
          if (max(abs(d.x), abs(d.y)) > 1.0) discard;
          vec2 t = texture2D(tFlake, (vSpin.zw + 0.5 + d * 0.5) / 4.0).rg;
          gl_FragColor = vec4(vC * mix(t.r * 1.6, t.g * 2.6, vSoft), 0.0);
        }`,
      ...FLAKE_MAT,
    }));
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
  }

  // shed snow from tree `it` of section `sec`, from about height u (0 to 1) up the crown, on
  // the side facing the camera
  shed(sec, it, u, cam) {
    const g = this.points.geometry, P = g.attributes.position, B = g.attributes.aBorn, v = new THREE.Vector3();
    const now = this.uniforms.uTime.value, o = (this.next++ % FALLS) * PER;
    const to = cam.position.clone().sub(sec.group.position).applyMatrix4(it.inv), th0 = Math.atan2(to.z, to.x);
    const spread = 0.5 + 0.4 * Math.random(), off = (Math.random() - 0.5) * 0.9;
    for (let i = 0; i < PER; i++) {
      const th = th0 + off + (Math.random() - 0.5) * spread * 2, h = Math.min(0.94, Math.max(0.1, u + (Math.random() - 0.75) * 0.24));
      const p = it.v.outerPoint(th, h, v) || v.set(Math.cos(th) * 0.12 * (1 - h), h, Math.sin(th) * 0.12 * (1 - h));
      p.applyMatrix4(it.m).add(sec.group.position);
      P.setXYZ(o + i, p.x, p.y, p.z);
      B.setX(o + i, now);
    }
    P.needsUpdate = B.needsUpdate = true;
    this.last = now;
    this.cue?.('shed', v.set(0, u, 0).applyMatrix4(it.m).add(sec.group.position), Math.min(1.3, it.H / 7));
  }

  // the tree under a ray, and how far up it: the ray against each crown's cone
  pick(track, ray) {
    let best = null, bd = 70;
    const o = new THREE.Vector3(), p = new THREE.Vector3();
    for (const sec of track.live) {
      if (!sec.group.visible) continue;
      o.copy(ray.origin).sub(sec.group.position);
      for (const it of sec.items) {
        if (it.dead || !it.shown) continue;
        const dx = it.pos.x - o.x, dz = it.pos.z - o.z, l2 = ray.direction.x ** 2 + ray.direction.z ** 2;
        const t = (dx * ray.direction.x + dz * ray.direction.z) / Math.max(l2, 1e-6);
        if (t < 0.5 || t > bd) continue;
        p.copy(o).addScaledVector(ray.direction, t);
        const u = (p.y - it.pos.y) / it.H;
        if (u < 0 || u > 1.02) continue;
        if (Math.hypot(p.x - it.pos.x, p.z - it.pos.z) < it.H * it.wf * Math.max(0.05, u < it.v.o.base - 0.05 || u > it.v.o.snap ? 0 : it.v.crownR((u - it.v.o.base) / (0.93 - it.v.o.base)))) { best = { sec, it, u }; bd = t; }
      }
    }
    return best;
  }

  update(t, camera, track, sec, wind) {
    this.uniforms.uTime.value = t;
    if (sec?.gi.baked) for (const k of GI_KEYS) this.uniforms[k].value = sec.gi.uniforms[k].value;
    this.points.visible = t - this.last < LIFE;
    // now and then a branch lets go by itself, somewhere ahead, and sooner in a gust
    if (t > this.auto || (t > this.auto - 9 && wind.gustAt(camera.position.x, camera.position.z) > 0.55)) {
      this.auto = t + 14 + Math.random() * 16;
      const c = [];
      for (const s of track.live) for (const it of s.items) {
        const d = it.s - track.camS;
        if (!it.dead && it.shown && it.H > 4 && d > 7 && d < 28 && Math.abs(it.lat) < 12) c.push([s, it]);
      }
      if (c.length) { const [s, it] = c[Math.floor(Math.random() * c.length)]; this.shed(s, it, 0.35 + Math.random() * 0.45, camera); }
    }
  }
}
