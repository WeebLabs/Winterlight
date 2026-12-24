import * as THREE from 'three';
import { MOON_DIR } from './config.js';

/*
  Baked shadows of real shapes, the last step of a section's bake.

  The path tracer in gi.js sees trees as soft clouds and houses as plain boxes, half a metre at a
  time, and small things not at all. Here the true shapes throw their shadows. For each of many
  points on the lights, everything is drawn as seen from that point, and each spot of ground then
  asks whether it was seen too. Averaged, that gives soft-edged shadows for the cost of a few
  hundred cheap draws, spread over the frames before the section comes into view.

  What is baked, over the ground within SH_LAT of the trail (the map is finest at its middle):
    r  how much of the moon's disc is in sight, past everything
    g  how much of the lamplight gets past the small things
    b  how much of the sky's light gets past them
  The last two scale the path traced light, which already knows about trees and houses.
  Beside it there is a depth map as seen from the moon, by which things that are not ground find
  the moon's shadows on themselves.
*/

export const SH_LAT = 20;
const SH_A = 8;                       // the map is even out to about here, then coarser
const SH_K = Math.asinh(SH_LAT / SH_A);
const SH_W = 1024, SH_DS = 0.05;      // texels across the trail, metres of trail to a texel
const DEPTH = [4096, 2048];           // the largest view from a light
const MOON_N = 8, SKY_N = 32, LAMP_JIT = 4, WEAK_N = 72, LAMPS = 26;
const MOON_R = 0.011;                 // the moon's disc and the bright haze right round it (radians)
const STRONG = 5;                     // power that earns a lamp its own shadows
const REACH = 11;                     // how far a lamp throws shadows (m)
const TREE_LOD = 2;

// from a distance to the side of the trail to the map, for the ground shader
export const SHADE_GLSL = /* glsl */ `
float shU(float lat) { return asinh(lat / ${SH_A.toFixed(1)}) * ${(0.5 / SH_K).toFixed(6)} + 0.5; }`;

const CAST_VERT = /* glsl */ `
in vec3 position;
in vec2 aTUv, aFol;
in mat4 instanceMatrix;
uniform mat4 modelMatrix, uL;
out vec2 vUv, vFol;
void main() { vUv = aTUv; vFol = aFol; gl_Position = uL * (modelMatrix * instanceMatrix * vec4(position, 1.0)); }`;
const CAST_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tNeedle;
in vec2 vUv, vFol;
out vec4 o0;
void main() {
  if (vFol.y < 0.5 && texture(tNeedle, vUv).a < 0.62) discard;
  if (vFol.y > 1.5 && vFol.x < 0.5) { vec2 q = abs(vUv); if (pow(q.x * q.x * q.x + q.y * q.y * q.y, 0.3333) > 0.85) discard; }
  o0 = vec4(1.0);
}`;
const HIT_VERT = /* glsl */ `
in vec3 position, normal;
in vec2 aTrail;
uniform float uS0, uLen;
out vec3 vP, vN;
${SHADE_GLSL}
void main() {
  vP = position; vN = normal;
  gl_Position = vec4(shU(aTrail.y) * 2.0 - 1.0, (aTrail.x - uS0) / uLen * 2.0 - 1.0, 0.0, 1.0);
}`;
const HIT_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D tDepth;
uniform mat4 uL;
uniform vec2 uScale;     // the part of the target the view fills
uniform vec4 uAdd;      // what a spot in sight of the light gains
uniform vec4 uLamp;     // a lamp's place and power, or no power for a light far away
in vec3 vP, vN;
out vec4 o0;
void main() {
  vec4 c = uL * vec4(vP + vN * 0.012, 1.0);
  vec3 q = c.xyz / c.w * 0.5 + 0.5;
  bool in01 = c.w > 0.0 && q.x > 0.0 && q.y > 0.0 && q.x < 1.0 && q.y < 1.0 && q.z < 1.0;
  float v = in01 && texture(tDepth, q.xy * uScale).r < q.z ? 0.0 : 1.0;
  if (uLamp.w <= 0.0) { o0 = uAdd * v; return; }
  vec3 L = uLamp.xyz - vP;
  float d2 = dot(L, L), w = uLamp.w * max(dot(normalize(vN), L) / sqrt(d2) + 0.04, 0.0) / (d2 + 0.4);
  // its shadows fade out before the edge of the view from it
  v = mix(v, 1.0, smoothstep(${(REACH * 0.55).toFixed(2)}, ${(REACH * 0.95).toFixed(2)}, length(L.xz)));
  o0 = vec4(0.0, w * v, 0.0, w);
}`;
const FULL_VERT = 'in vec3 position; void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }';
const END_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D tSum;
out vec4 o0;
void main() {
  vec4 s = texelFetch(tSum, ivec2(gl_FragCoord.xy), 0);
  o0 = vec4(s.r, (s.g + 1e-3) / (s.a + 1e-3), s.b, 1.0);
}`;

const raw = (vertexShader, fragmentShader, uniforms, o = {}) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader, fragmentShader, uniforms, side: THREE.DoubleSide, depthTest: false, depthWrite: false, ...o });
const add = { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor };
const UP = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(), sph = new THREE.Vector3();
const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };

export function depthTarget(w, h, compare) {
  const t = new THREE.WebGLRenderTarget(w, h, { format: THREE.RedFormat, type: THREE.UnsignedByteType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
  t.depthTexture = new THREE.DepthTexture(w, h, compare ? THREE.UnsignedShortType : THREE.UnsignedIntType);
  if (compare) { t.depthTexture.compareFunction = THREE.LessEqualCompare; t.depthTexture.minFilter = t.depthTexture.magFilter = THREE.LinearFilter; }
  return t;
}

// What stands in for a section's moon map until it is baked: a shadow sampler with no real depth map
// bound to it makes the driver refuse the whole draw.
export const NO_MOON = depthTarget(1, 1, true);

export class ShadeBaker {
  constructor(renderer, needle) {
    this.renderer = renderer;
    this.cam = new THREE.Camera();
    this.uL = { value: new THREE.Matrix4() };
    const cast = (tex) => raw(CAST_VERT, CAST_FRAG, { uL: this.uL, tNeedle: tex }, { depthTest: true, depthWrite: true, colorWrite: false });
    this.mTree = cast(needle);
    this.mFlora = null;   // made when the first section shows which texture its twigs use
    this.cast = cast;
    this.mHit = raw(HIT_VERT, HIT_FRAG, { uL: this.uL, tDepth: { value: null }, uScale: { value: new THREE.Vector2(1, 1) }, uAdd: { value: new THREE.Vector4() }, uLamp: { value: new THREE.Vector4() }, uS0: { value: 0 }, uLen: { value: 1 } }, add);
    this.mEnd = raw(FULL_VERT, END_FRAG, { tSum: { value: null } });
    this.depth = null;
    renderer.setRenderTarget(NO_MOON);
    renderer.clear();
    renderer.setRenderTarget(null);
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new THREE.Scene();
    const m = new THREE.Mesh(tri, this.mEnd);
    m.frustumCulled = false;
    this.quad.add(m);
    this.scene = new THREE.Scene();
    this.ground = new THREE.Scene();
  }

  floraMat(sec) { return (this.mFlora ??= this.cast(sec.mats.flora.userData.tex)); }

  // Everything that throws shadows, copied by reference from the sections near `sec`, in its own
  // coordinates: the small things, the houses, and the trees.
  gather(sec, prev, next) {
    const small = [], houses = [], trees = [];
    const copy = (geo, mat, inst, count, dx, dz) => {
      const m = new THREE.InstancedMesh(geo, mat, 0);
      m.instanceMatrix = inst; m.count = count;
      m.frustumCulled = false; m.matrixAutoUpdate = false;
      m.matrix.makeTranslation(dx, 0, dz);
      return m;
    };
    for (const s of [prev, sec, next]) {
      if (!s) continue;
      const dx = s.ox - sec.ox, dz = s.oz - sec.oz;
      // only what stands in the group itself: lanterns' heads hang in groups of their own, and move
      for (const o of s.group.children) {
        if (o.isInstancedMesh && o.material === s.mats.flora) (o.geometry.userData.house ? houses : small).push(copy(o.geometry, this.floraMat(sec), o.instanceMatrix, o.instanceMatrix.count, dx, dz));
      }
      const sets = new Map();
      for (const it of s.items ?? []) {
        if (it.dead || Math.abs(it.lat) > 70) continue;
        // where its shadow falls, roughly: only trees whose shadows can reach the map matter
        const reach = it.H / MOON_DIR.y, a = Math.max(0, Math.abs(it.lat) - SH_LAT - it.H * 0.3);
        if (a > reach || it.s < sec.s0 - reach - 6 || it.s > sec.s1 + reach + 6) continue;
        const geo = it.v.geos[TREE_LOD];
        if (!sets.has(geo)) sets.set(geo, []);
        sets.get(geo).push(it.m);
      }
      for (const [geo, list] of sets) {
        const inst = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 16), 16);
        list.forEach((m, i) => m.toArray(inst.array, i * 16));
        const mesh = copy(geo, this.mTree, inst, list.length, dx, dz);
        mesh.own = true;
        trees.push(mesh);
      }
    }
    return { small, houses, trees };
  }

  // a view along -d that just holds the ground near the trail, and what stands on it up to h
  view(job, d, h, out) {
    const right = v.set(job.chord.x, 0, job.chord.z).addScaledVector(d, -job.chord.dot(d)).normalize().clone(), up = new THREE.Vector3().crossVectors(d, right).normalize();
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of job.pts) for (const y of h ? [0, h] : [0]) [right, up, d].forEach((a, i) => { const k = p.dot(a) + y * a.y; lo[i] = Math.min(lo[i], k); hi[i] = Math.max(hi[i], k); });
    hi[2] += 75; lo[2] -= 3;
    const s = [0, 1].map((i) => 2 / (hi[i] - lo[i] + 1)), c = [0, 1].map((i) => (hi[i] + lo[i]) / 2), z = 2 / (hi[2] - lo[2]);
    return out.set(
      right.x * s[0], right.y * s[0], right.z * s[0], -c[0] * s[0],
      up.x * s[1], up.y * s[1], up.z * s[1], -c[1] * s[1],
      -d.x * z, -d.y * z, -d.z * z, (hi[2] + lo[2]) / 2 * z, 0, 0, 0, 1);
  }
  // a view straight down from a lamp at p, wide enough to hold the ground REACH metres around it
  down(p, drop, out) {
    const k = drop / REACH, n = 0.16, f = drop + 4;
    return out.set(k, 0, 0, -k * p.x, 0, 0, -k, k * p.z, 0, -(f + n) / (f - n), 0, (f + n) / (f - n) * p.y - 2 * f * n / (f - n), 0, -1, 0, p.y);
  }

  // Gets a job ready, a piece at a time: each yield leaves the rest for the next frame.
  *begin(job) {
    const { sec, prev, next } = job, T = sec.track, h = Math.min(4096, Math.round(sec.length / SH_DS));
    const c = {};
    const st = Object.assign(job.shade, { step: 0, mesh: 0, list: [], chord: null, pts: [] });
    st.cast = this.gather(sec, prev, next);
    yield;
    const a = T.worldAt(sec.s0, 0), ax = a.x, az = a.z, b = T.worldAt(sec.s1, 0);
    st.chord = new THREE.Vector3(b.x - ax, 0, b.z - az).normalize();
    for (let s = sec.s0; s <= sec.s1 + 0.1; s += 5) for (const lat of [-SH_LAT, 0, SH_LAT]) { T.worldAt(s, lat, c); st.pts.push(new THREE.Vector3(c.x - sec.ox, c.y, c.z - sec.oz)); }

    st.sum = new THREE.WebGLRenderTarget(SH_W, h, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
    this.renderer.initRenderTarget(st.sum);
    yield;
    st.moon = depthTarget(3072, 2048, true);
    this.renderer.initRenderTarget(st.moon);
    yield;
    this.depth ??= depthTarget(...DEPTH, false);
    const g = new THREE.Mesh(sec.groundMesh.geometry, this.mHit);
    g.frustumCulled = false;
    st.ground = g;
    yield;

    /* the points on the lights */
    const L = st.list, all = [...st.cast.small, ...st.cast.houses, ...st.cast.trees];
    const e1 = new THREE.Vector3().crossVectors(MOON_DIR, UP).normalize(), e2 = new THREE.Vector3().crossVectors(MOON_DIR, e1);
    L.push({ keep: true, meshes: all, mat: this.view(st, MOON_DIR, 9, new THREE.Matrix4()), size: [3072, 2048] });
    for (let i = 0; i < MOON_N; i++) {
      const r = Math.sqrt((i + 0.5) / MOON_N) * MOON_R, t = i * 2.39996;
      const d = MOON_DIR.clone().addScaledVector(e1, r * Math.cos(t)).addScaledVector(e2, r * Math.sin(t)).normalize();
      L.push({ meshes: all, mat: this.view(st, d, 0, new THREE.Matrix4()), size: DEPTH, add: [1 / MOON_N, 0, 0, 0] });
    }
    for (let i = 0; i < SKY_N; i++) {
      const u = (i + 0.5) / SKY_N, r = Math.sqrt(u) * 0.985, t = i * 2.39996, d = new THREE.Vector3(r * Math.cos(t), Math.sqrt(1 - r * r), r * Math.sin(t));
      L.push({ meshes: st.cast.small, mat: this.view(st, d, 0, new THREE.Matrix4()), size: [2048, 1024], add: [0, 0, 1 / SKY_N, 0] });
    }
    /* lamps: the strong ones each on their own, from a few points in the flame; the many small
       ones by a sample of them that has their power between them */
    const strong = [], weak = [];
    for (const s of [prev, sec, next]) {
      const e = s?.emit;
      if (!e) continue;
      for (let i = 0; i < e.n; i++) {
        const p = new THREE.Vector3(e.pos[i * 3] + s.ox - sec.ox, e.pos[i * 3 + 1], e.pos[i * 3 + 2] + s.oz - sec.oz);
        let best = Infinity, y = 0;
        for (const o of st.pts) { const d = (o.x - p.x) ** 2 + (o.z - p.z) ** 2; if (d < best) { best = d; y = o.y; } }
        if (best > 15 * 15) continue;
        (e.power[i] >= STRONG ? strong : weak).push({ p, power: e.power[i], drop: Math.max(0.12, p.y - y) + 0.3 });
      }
    }
    yield;
    strong.sort((p, q) => q.power - p.power);
    weak.push(...strong.splice(LAMPS));
    const lamp = (o, power, spread, i) => {
      const p = o.p.clone();
      sph.set(halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5, halton(i + 1, 5) - 0.5).multiplyScalar(spread);
      p.add(sph);
      L.push({ meshes: st.cast.small, mat: this.down(p, o.drop, new THREE.Matrix4()), size: [2048, 2048], lamp: [p.x, p.y, p.z, power] });
    };
    for (const o of strong) for (let i = 0; i < LAMP_JIT; i++) lamp(o, o.power / LAMP_JIT, 0.07, i);
    const n = Math.min(WEAK_N, weak.length), step = weak.reduce((q, o) => q + o.power, 0) / Math.max(n, 1);
    let run = 0, at = step / 2, k = 0;
    for (const o of weak) { run += o.power; while (at < run && k < n) { lamp(o, step, 0, k++); at += step; } }

    const r = this.renderer;
    r.setRenderTarget(st.sum);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
  }

  // Draws a few of the views; returns true once they are all done. Trees are heavy, so a view that
  // has them is spread over several frames.
  step(job, speed) {
    const st = (job.shade ??= {}), r = this.renderer;
    st.start ??= this.begin(job);
    if (!st.ready) { st.ready = !!st.start.next().done; return false; }
    let left = 1.2e6 * speed + 1;
    while (left > 0) {
      const o = st.list[st.step];
      if (!o) { this.end(job); return true; }
      const target = o.keep ? st.moon : this.depth;
      target.viewport.set(0, 0, ...o.size);
      r.setRenderTarget(target);
      if (st.mesh === 0) { target.scissorTest = false; r.clear(false, true, false); }
      this.uL.value.copy(o.mat);
      this.scene.clear();
      for (; st.mesh < o.meshes.length && left > 0; st.mesh++) {
        const m = o.meshes[st.mesh];
        this.scene.add(m);
        left -= (m.geometry.index?.count ?? m.geometry.attributes.position.count) / 3 * m.count;
      }
      if (this.scene.children.length) r.render(this.scene, this.cam);
      if (st.mesh < o.meshes.length) return false;
      st.mesh = 0; st.step++;
      if (o.keep) continue;
      const u = this.mHit.uniforms;
      u.tDepth.value = this.depth.depthTexture;
      u.uAdd.value.set(...(o.add ?? [0, 0, 0, 0]));
      u.uLamp.value.set(...(o.lamp ?? [0, 0, 0, 0]));
      u.uS0.value = job.sec.lmS0;
      u.uLen.value = job.sec.length;
      this.ground.clear();
      this.ground.add(st.ground);
      // views smaller than the target use its lower left corner
      this.uL.value.copy(o.mat);
      u.uScale.value.set(o.size[0] / DEPTH[0], o.size[1] / DEPTH[1]);
      r.setRenderTarget(st.sum);
      r.render(this.ground, this.cam);
      left -= 4e5;
    }
    return false;
  }

  end(job) {
    const st = job.shade, r = this.renderer, g = job.sec.gi, u = g.uniforms;
    const out = new THREE.WebGLRenderTarget(st.sum.width, st.sum.height, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 8 });
    this.mEnd.uniforms.tSum.value = st.sum.texture;
    r.setRenderTarget(out);
    r.render(this.quad, this.cam);
    u.tGIShade.value = out.texture;
    u.tGIMoon.value = st.moon.depthTexture;
    u.uGIMoonM.value.copy(st.list[0].mat);
    u.uGIShadeOn.value = 1;
    g.keep.push(out, st.moon);
    st.moon = null;
    this.drop(job);
  }

  drop(job) {
    const st = job.shade;
    if (!st) return;
    st.sum?.dispose();
    st.moon?.dispose();
    this.scene.clear();
    this.ground.clear();
    for (const m of st.cast?.trees ?? []) m.dispose();   // the others share their places with the real ones
    job.shade = null;
  }
}
