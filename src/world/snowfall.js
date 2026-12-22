import * as THREE from 'three';
import { VOL_H, makeGIState } from '../gi.js';

/*
  Falling snow, of two kinds. Both read the baked light where each flake is (the probe grids in
  gi.js), so flakes turn gold as they drift past a lit tree and silver where the moon reaches.

  Snowfall: light snow in a box that travels with the camera. Each flake drifts and sways on its
  own timing, and wraps around the box using the camera's true world position (mod the box size),
  so flakes never jump when the scene origin is rebased. Flakes fade at the box's edges and very
  close to the lens, where they also soften, as if out of focus.

  Powder: a cascade of loose snow shed by a branch, now and then on its own, or from a tree that
  is clicked.
*/

const GI_KEYS = ['tGITop', 'tGIV0', 'uGIBox', 'uGIOrigin', 'uGIVolDim', 'uGIVolTiles', 'uGIDefY'];
const giUniforms = () => {
  const u = makeGIState().uniforms;
  return Object.fromEntries(GI_KEYS.map((k) => [k, { value: u[k].value }]));
};
const FLAKE_LIGHT = /* glsl */ `
  uniform sampler2D tGITop, tGIV0;
  uniform vec4 uGIBox;
  uniform vec3 uGIOrigin, uGIVolDim, uMoonL;
  uniform vec2 uGIVolTiles;
  uniform float uGIDefY;
  vec3 flakeLight(vec3 wp) {
    vec2 uv = clamp((wp.xz - uGIOrigin.xz - uGIBox.xy) / uGIBox.zw, 0.5 / uGIVolDim.xy, 1.0 - 0.5 / uGIVolDim.xy);
    vec4 tp = textureLod(tGITop, uv, 0.0);
    float h = wp.y - (tp.w > 0.5 ? tp.x : uGIDefY);
    float l = clamp(floor(h / ${VOL_H.toFixed(1)} * uGIVolDim.z), 0.0, uGIVolDim.z - 1.0);
    vec4 v0 = textureLod(tGIV0, (vec2(mod(l, uGIVolTiles.x), floor(l / uGIVolTiles.x)) + uv) / uGIVolTiles, 0.0);
    return v0.rgb * 3.0 + v0.a * uMoonL;
  }`;
const FLAKE_FRAG = /* glsl */ `
  varying vec3 vC;
  varying float vSoft;
  void main() {
    vec2 d = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(d, d);
    if (r2 > 1.0) discard;
    float a = mix(exp(-r2 * 7.0), exp(-r2 * 2.2) * (1.0 - r2), vSoft);
    gl_FragColor = vec4(vC * a, 1.0);
  }`;
const FLAKE_MAT = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
const MOON_L = { value: new THREE.Vector3(0.12, 0.15, 0.22) };

export class Snowfall {
  constructor(kit, n = 7000) {
    this.box = new THREE.Vector3(40, 20, 40);
    const seed = new Float32Array(n * 3), size = new Float32Array(n), rate = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      seed[i * 3] = Math.random(); seed[i * 3 + 1] = Math.random(); seed[i * 3 + 2] = Math.random();
      size[i] = 0.011 + 0.026 * Math.random() ** 2.5;
      rate[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(seed, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aRate', new THREE.BufferAttribute(rate, 1));
    this.uniforms = {
      uTime: kit.U.uTime,
      uPxScale: kit.U.uPxScale,
      uFogDensity: kit.U.uFogDensity,
      uBox: { value: this.box },
      uCam: { value: new THREE.Vector3() },
      uCamMod: { value: new THREE.Vector3() },
      uMoonL: MOON_L,
      ...giUniforms(),
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime, uPxScale, uFogDensity;
        uniform vec3 uBox, uCam, uCamMod;
        attribute float aSize, aRate;
        varying vec3 vC;
        varying float vSoft;
        ${FLAKE_LIGHT}
        void main() {
          vec3 p = position * uBox;
          float t = uTime;
          p.y -= t * (0.35 + aRate * 0.45);
          p.x += t * 0.16 + sin(t * (0.25 + aRate * 0.35) + position.z * 40.0) * 0.4;
          p.z += cos(t * (0.21 + aRate * 0.3) + position.x * 37.0) * 0.3;
          vec3 rel = mod(p - uCamMod + uBox * 0.5, uBox) - uBox * 0.5;
          vec3 wp = uCam + rel;
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          float depth = max(-mv.z, 0.05);
          float px = aSize * uPxScale / depth;
          float sz = max(px, 1.2);
          float k = px / sz;
          vec3 b = abs(rel) / uBox;
          float edge = 1.0 - smoothstep(0.36, 0.5, max(max(b.x, b.z), b.y));
          vSoft = smoothstep(3.2, 0.8, depth);
          float fog = exp(-pow(uFogDensity * depth, 2.0));
          vC = flakeLight(wp) * k * k * edge * smoothstep(0.5, 1.4, depth) * fog * 2.9 / (1.0 + vSoft * 7.0);
          gl_PointSize = sz * (2.2 + vSoft * 1.9);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: FLAKE_FRAG,
      ...FLAKE_MAT,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
  }
  // sec is the section the camera is in: its baked light covers the whole box
  update(camera, shift, sec) {
    const u = this.uniforms, b = this.box, p = camera.position;
    u.uCam.value.copy(p);
    const m = (x, n) => ((x % n) + n) % n;
    u.uCamMod.value.set(m(p.x + shift.x, b.x), m(p.y, b.y), m(p.z + shift.z, b.z));
    if (sec?.gi.baked) for (const k of GI_KEYS) u[k].value = sec.gi.uniforms[k].value;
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
      uTime: { value: 0 }, uPxScale: kit.U.uPxScale, uFogDensity: kit.U.uFogDensity, uMoonL: MOON_L, ...giUniforms(),
    };
    this.points = new THREE.Points(geo, new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime, uPxScale, uFogDensity;
        attribute float aBorn;
        attribute vec4 aSeed;
        varying vec3 vC;
        varying float vSoft;
        ${FLAKE_LIGHT}
        void main() {
          float t = uTime - aBorn - aSeed.x * 1.1;
          float life = t / ${(LIFE - 0.8).toFixed(1)};
          vSoft = 1.0;
          if (life <= 0.0 || life >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vC = vec3(0.0); return; }
          // heavy grains drop, and the fine dust slows, spreads and hangs in the air
          float fine = aSeed.y, vt = mix(2.8, 0.85, fine);
          vec3 p = position;
          p.y -= vt * (t - (1.0 - exp(-t * 3.0)) / 3.0);
          p += (vec3(aSeed.z, aSeed.w, aSeed.x) - 0.5) * vec3(0.9, 0.3, 0.9) * (1.0 - exp(-t * 0.8)) * (0.5 + fine);
          p.x += t * 0.16 * fine;
          vec4 mv = viewMatrix * vec4(p, 1.0);
          float depth = max(-mv.z, 0.05);
          float px = mix(0.022, 0.12, fine * fine) * (1.0 + life * fine) * uPxScale / depth, sz = max(px, 1.2), k = px / sz;
          float fog = exp(-pow(uFogDensity * depth, 2.0));
          vC = flakeLight(p) * k * k * fog * mix(1.5, 0.15, fine) * smoothstep(0.0, 0.06, life) * (1.0 - smoothstep(0.45, 1.0, life)) * smoothstep(0.6, 2.0, depth);
          gl_PointSize = sz * 2.4;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: FLAKE_FRAG,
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
        if (Math.hypot(p.x - it.pos.x, p.z - it.pos.z) < it.H * it.wf * it.v.o.width * (0.33 * (1 - u) + 0.03)) { best = { sec, it, u }; bd = t; }
      }
    }
    return best;
  }

  update(t, camera, track, sec) {
    this.uniforms.uTime.value = t;
    if (sec?.gi.baked) for (const k of GI_KEYS) this.uniforms[k].value = sec.gi.uniforms[k].value;
    this.points.visible = t - this.last < LIFE;
    if (t > this.auto) {   // now and then a branch lets go by itself, somewhere ahead
      this.auto = t + 10 + Math.random() * 16;
      const c = [];
      for (const s of track.live) for (const it of s.items) {
        const d = it.s - track.camS;
        if (!it.dead && it.shown && it.H > 4 && d > 7 && d < 28 && Math.abs(it.lat) < 12) c.push([s, it]);
      }
      if (c.length) { const [s, it] = c[Math.floor(Math.random() * c.length)]; this.shed(s, it, 0.35 + Math.random() * 0.45, camera); }
    }
  }
}
