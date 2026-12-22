import * as THREE from 'three';
import { hash2, fbm2, smoothstep, clamp, lerp, TAU } from '../util.js';
import { COLORS } from '../config.js';
import { makeGIState } from '../gi.js';
import { FAR_FADE, LOD_XF } from '../world/trees.js';

/*
  A stretch of the trail from s0 to s1. A section owns everything placed along it: its strip of
  ground, its trees and decorations, and the light sources they register. Its group sits at the
  centreline point at s0, so its geometry keeps small coordinates.

  Subclasses implement build(). Everything a section needs about the path, the ground and the
  blended style comes from the track, so a new kind of section (a village, a frozen lake, a
  clearing) only decides what to put in its stretch.
*/

// lateral sample offsets of the ground strip: fine near the trail, coarse far out
const LAT_HALF = [0, 0.5, 1.0, 1.5, 2.0, 2.6, 3.3, 4.1, 5.0, 6.1, 7.4, 9.0, 11, 13.5, 16.5, 20, 24.5, 30, 36.5, 44, 53, 64, 76, 90];
const LATS = [...LAT_HALF.slice(1).reverse().map((x) => -x), ...LAT_HALF];
const UP = new THREE.Vector3(0, 1, 0);
const q = new THREE.Quaternion(), sc = new THREE.Vector3(), w = {};
const cc = new THREE.Color(), cp = new THREE.Vector3(), pv = new THREE.Matrix4();
const frustum = new THREE.Frustum(), sph = new THREE.Sphere();
const LOD_NEAR = 28;    // trees nearer than this (m) get the full geometry (see FILL_FADE in trees.js)
const LOD_MID = 60;     // and nearer than this, the middle one
const LOD_LO = 100;     // and nearer than this, the light one; beyond it, the lightest
const LOD_FAR = FAR_FADE[1] + 2;   // beyond this they have dissolved into the fog (see FAR_FADE)
const LOD_EVERY = 0.2;  // seconds between re-sorts
const LOD_HYST = 1;     // a tree must be this far (m) past a boundary to change back
const lodAt = (d) => (d < LOD_NEAR ? 0 : d < LOD_MID ? 1 : d < LOD_LO ? 2 : 3);

export class Section {
  constructor(track, spec) {
    this.track = track;
    this.kit = track.kit;
    this.spec = spec;
    this.s0 = spec.s0;
    this.s1 = spec.s0 + spec.length;
    this.length = spec.length;
    const c = track.sample(this.s0);
    this.ox = c.x;
    this.oz = c.z;
    this.group = new THREE.Group();
    this.group.visible = false;   // shown once its lighting is baked
    this.updaters = [];           // per-frame callbacks (t, camera)
    this.items = [];              // its trees, which neighbouring sections' bakes also trace
    this.emit = null;             // its bulbs, as light sources for the bakes
    this.lmS0 = this.s0 - Math.floor(this.s0 / 4096) * 4096;   // s0 as the ground shader sees it
    this.gi = makeGIState();
    this.mats = this.kit.sectionMaterials(this.gi);
  }

  onBaked() {
    this.group.visible = true;
  }

  build() {}

  place() {
    const sh = this.track.shift;
    this.group.position.set(this.ox - sh.x, 0, this.oz - sh.z);
    this.gi.uniforms.uGIOrigin.value.copy(this.group.position);
  }
  update(t, cam) {
    for (const f of this.updaters) f(t, cam);
  }
  dispose() {
    this.group.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();
      if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
    });
    for (const m of Object.values(this.mats)) m.dispose();
    for (const t of this.gi.keep) t.dispose();
  }

  /* ---- ground: a strip following the centreline, one row per metre ---- */
  buildGround() {
    const T = this.track, nl = LATS.length, ns = Math.round(this.length);
    const N = (ns + 1) * nl;
    const pos = new Float32Array(N * 3), nor = new Float32Array(N * 3), col = new Float32Array(N * 3);
    // (s, lat) for the trail detail in the ground shader; s is taken mod 4096 m per section,
    // and every pattern in that shader repeats exactly over 4096 m, so the detail has no seams
    const trl = new Float32Array(N * 2), sOff = Math.floor(this.s0 / 4096) * 4096;
    const P = (s, lat, o) => T.worldAt(s, lat, o);
    const a = {}, b = {}, c = {}, d = {}, cc = new THREE.Color();
    const e = 0.4;
    for (let i = 0; i <= ns; i++) {
      const s = this.s0 + (i * this.length) / ns;
      const tw = T.styleAt(s).trailHalf;
      for (let j = 0; j < nl; j++) {
        const lat = LATS[j], k = (i * nl + j) * 3;
        P(s, lat, w);
        pos[k] = w.x - this.ox; pos[k + 1] = w.y; pos[k + 2] = w.z - this.oz;
        trl[(i * nl + j) * 2] = s - sOff; trl[(i * nl + j) * 2 + 1] = lat;
        // normal from the global ground function, so it matches across section seams
        P(s + e, lat, a); P(s - e, lat, b); P(s, lat + e, c); P(s, lat - e, d);
        const sx = a.x - b.x, sy = a.y - b.y, sz = a.z - b.z;
        const lx = c.x - d.x, ly = c.y - d.y, lz = c.z - d.z;
        let nx = sy * lz - sz * ly, ny = sz * lx - sx * lz, nz = sx * ly - sy * lx;
        const l = Math.hypot(nx, ny, nz) || 1;
        nor[k] = nx / l; nor[k + 1] = ny / l; nor[k + 2] = nz / l;
        const trail = 1 - smoothstep(tw * 0.6, tw + 0.25, Math.abs(lat));
        cc.copy(COLORS.snow).lerp(COLORS.trail, trail * 0.8);
        const v = 0.96 + 0.06 * fbm2(s / 6, lat / 6, 2, 77);
        col[k] = cc.r * v; col[k + 1] = cc.g * v; col[k + 2] = cc.b * v;
      }
    }
    const idx = new Uint32Array(ns * (nl - 1) * 6);
    let o = 0;
    for (let i = 0; i < ns; i++) {
      for (let j = 0; j < nl - 1; j++) {
        const A = i * nl + j, B = (i + 1) * nl + j, C = i * nl + j + 1, D = (i + 1) * nl + j + 1;
        idx[o++] = A; idx[o++] = B; idx[o++] = C;
        idx[o++] = C; idx[o++] = B; idx[o++] = D;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aTrail', new THREE.BufferAttribute(trl, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.mats.ground);
    this.groundMesh = mesh;
    this.group.add(mesh);
  }

  /* ---- trees ---- */

  // a tree standing at (s, lat) on the ground
  treeItem(s, lat, H, wf, rot, v, lod = 'hi', mat = 'plain', shade = 1) {
    this.track.worldAt(s, lat, w);
    const pos = new THREE.Vector3(w.x - this.ox, w.y - 0.15, w.z - this.oz);
    const m = new THREE.Matrix4().compose(pos, q.setFromAxisAngle(UP, rot), sc.set(H * wf, H, H * wf));
    return { s, lat, H, wf, rot, v, lod, mat, shade, pos, m, inv: m.clone().invert(), dead: false, shown: false, lv: -1, prev: -1, t0: 0 };
  }

  // Scatter trees on a jittered grid keyed to absolute cells, so sections share no cells and
  // the forest has no seams. Trees near the trail are kept short enough that their lowest
  // branches stay off it, which also puts the smaller trees in front.
  scatterTrees(seed = this.track.seed) {
    const T = this.track, kit = this.kit, out = [];
    const bands = [
      { cs: 4, cl: 3.6, a0: 0, a1: 28.8, lod: 'hi' },
      { cs: 6, cl: 6, a0: 28.8, a1: 70.8, lod: 'lo' },
    ];
    for (const b of bands) {
      const i0 = Math.round(this.s0 / b.cs), i1 = Math.round(this.s1 / b.cs);
      const nl = Math.round((b.a1 - b.a0) / b.cl);
      for (let i = i0; i < i1; i++) {
        for (let side = -1; side <= 1; side += 2) {
          for (let k = 0; k < nl; k++) {
            const key = (side > 0 ? k : -1 - k) * 16 + b.cs;
            const h = (n) => hash2(i, key * 8 + n, seed);
            const s = (i + 0.1 + 0.8 * h(0)) * b.cs;
            const a = b.a0 + (k + 0.1 + 0.8 * h(1)) * b.cl;
            const st = T.styleAt(s);
            const clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
            if (a < clear) continue;
            const patch = fbm2(s / 45, (side * a) / 45, 2, seed + 5);   // glades and thickets
            const p = st.density * smoothstep(clear, clear + 4, a) * clamp(0.62 + 0.75 * patch, 0.06, 1);
            if (h(2) > p) continue;
            const wf = 0.85 + 0.3 * h(4);
            let H = a < clear + 7 ? lerp(3.5, 11, Math.pow(h(3), 0.8)) : lerp(6, 17, h(3));
            H = Math.min(H, (a - st.trailHalf - 0.8) / (0.33 * wf));
            if (H < 1.2) continue;
            const list = H < 2.8 ? kit.trees.sapling : kit.trees.forest;
            const v = list[Math.floor(h(6) * list.length) % list.length];
            out.push(this.treeItem(s, side * a, H, wf, h(5) * TAU, v, b.lod, 'plain', 0.85 + 0.25 * h(7)));
          }
        }
      }
    }
    // young firs along the trail edge
    const i0 = Math.round(this.s0 / 3), i1 = Math.round(this.s1 / 3);
    for (let i = i0; i < i1; i++) {
      for (let side = -1; side <= 1; side += 2) {
        const h = (n) => hash2(i, side * 97 + n, seed + 3);
        const s = (i + h(0)) * 3, st = T.styleAt(s);
        if (h(1) > 0.22 * st.density) continue;
        const clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
        const a = clear - 0.6 + h(2) * 3.5;
        const wf = 0.9 + 0.3 * h(4);
        const H = Math.min(0.7 + h(3) * 1.9, (a - st.trailHalf - 0.3) / (0.36 * wf));
        if (H < 0.5) continue;
        const v = kit.trees.sapling[Math.floor(h(5) * 2) % 2];
        out.push(this.treeItem(s, side * a, H, wf, h(6) * TAU, v, 'hi', 'plain', 0.9 + 0.2 * h(7)));
      }
    }
    return out;
  }

  // Undergrowth and bare trees between the spruces: frosted shrubs thickest along the edge of
  // the trail, a boulder here and there, and loose groups of birches. They take the baked light
  // but are too thin to cast shadows in it.
  scatterFlora(items, seed = this.track.seed) {
    const T = this.track, F = this.kit.flora, sets = new Map(), c = new THREE.Color();
    const put = (geo, s, lat, size, sy, rot, shade, sink) => {
      T.worldAt(s, lat, w);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(w.x - this.ox, w.y - sink, w.z - this.oz), q.setFromAxisAngle(UP, rot), sc.set(size, sy, size));
      if (!sets.has(geo)) sets.set(geo, []);
      sets.get(geo).push([m, shade]);
    };
    // is there room for something of radius rad here, clear of the spruces' lower branches?
    const free = (s, lat, rad, tuck) => !items.some((it) => !it.dead && Math.hypot(it.s - s, it.lat - lat) < it.H * it.wf * 0.33 * tuck + rad);
    const i0 = Math.round(this.s0 / 2), i1 = Math.round(this.s1 / 2);
    for (let i = i0; i < i1; i++) {
      for (let side = -1; side <= 1; side += 2) {
        const h = (n) => hash2(i, side * 211 + n, seed + 61);
        for (let k = 0; k < 3; k++) {
          const s = (i + h(k * 9)) * 2, st = T.styleAt(s), clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
          const a = clear - 0.7 + h(k * 9 + 1) * [3, 8, 18][k];
          const thick = 0.55 + 1.0 * fbm2(s / 16, (side * a) / 16, 2, seed + 71);
          if (h(k * 9 + 2) > thick * st.density) continue;
          const size = Math.min(0.7 + 1.3 * h(k * 9 + 3) ** 1.6, (a - st.trailHalf) * 0.85);
          if (size < 0.35 || !free(s, side * a, 0.2 * size, 0.8)) continue;
          put(F.shrub[Math.floor(h(k * 9 + 4) * 4) % 4], s, side * a, size, size * (0.75 + 0.35 * h(k * 9 + 5)), h(k * 9 + 6) * TAU, 1.0 + 0.35 * h(k * 9 + 7), 0.04);
        }
        const s = (i + h(40)) * 2, st = T.styleAt(s), clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
        if (h(41) < 0.07 * st.density) {
          const size = 0.5 + 1.1 * h(42) ** 2, a = clear - 0.8 + size * 0.5 + h(43) * 7;
          if (free(s, side * a, size * 0.4, 0.7)) put(F.boulder[Math.floor(h(44) * 3) % 3], s, side * a, size, size * (0.8 + 0.3 * h(45)), h(46) * TAU, 1, size * 0.12);
        }
        if (h(50) < 0.30 * st.density * smoothstep(0.0, 0.35, fbm2(s / 30, side * 5, 2, seed + 83) + 0.12)) {
          const a = clear + 0.6 + h(51) ** 1.4 * 22, H = 7 + 7 * h(52);
          if (free(s, side * a, 0.3, 0.55)) put(F.birch[Math.floor(h(53) * 4) % 4], s, side * a, H, H, h(54) * TAU, 0.9 + 0.2 * h(55), 0.15);
        }
      }
    }
    for (const [geo, list] of sets) {
      const mesh = new THREE.InstancedMesh(geo, this.mats.flora, list.length);
      list.forEach(([m, shade], i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, c.setRGB(shade, 0, 0)); });
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
  }

  // Trees are drawn as instanced meshes, four per variant and material, from full geometry down
  // to the lightest. A few times a second each section sorts its trees between them by distance,
  // and leaves out trees outside the view or lost in the fog.
  addTrees(items) {
    const groups = new Map();
    for (const it of items) {
      if (it.dead) continue;
      const key = `${it.v.id}|${it.mat}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(it);
    }
    this.treeSets = [];
    for (const list of groups.values()) {
      const it0 = list[0];
      const mat = it0.mat === 'lit' ? this.mats.treeLit : this.mats.tree;
      const mk = (geo) => {
        const m = new THREE.InstancedMesh(geo, mat, list.length);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.setColorAt(0, cc.setScalar(1));
        m.instanceColor.setUsage(THREE.DynamicDrawUsage);
        m.count = 0;
        m.frustumCulled = false;   // culled per tree below
        this.group.add(m);
        return m;
      };
      for (const it of list) {
        // a sphere around the crown, in section coordinates
        it.c = it.pos.clone();
        it.c.y += it.H * 0.5;
        it.rad = it.H * 0.6;
      }
      this.treeSets.push({ list, lods: [mk(it0.v.geoHi), mk(it0.v.geoMid), mk(it0.v.geoLo), mk(it0.v.geoFar)] });
    }
    this.lodT = -1;
    this.updaters.push((t, cam) => this.cullTrees(t, cam));
  }

  // A tree that changes level dissolves from the old geometry to the new over LOD_XF seconds:
  // for that time it is drawn at both levels, with complementary patterns of dropped pixels
  // (see the tree shader in kit.js). The instance colour carries this: red is the tree's shade,
  // green when the change began (on the clock in uLodNow), and blue whether this copy is
  // steady (0), coming in (1) or going out (2).
  cullTrees(_t, cam) {
    const t = performance.now() / 1000;   // wall time, so it keeps up while the walk is paused
    if (t - this.lodT < LOD_EVERY) return;
    this.lodT = t;
    const now = this.kit.U.uLodNow.value;
    cam.updateMatrixWorld();
    pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pv);
    cp.copy(cam.position).sub(this.group.position);
    const gp = this.group.position;
    for (const set of this.treeSets) {
      const n = [0, 0, 0, 0];
      const put = (it, l, mode) => {
        const m = set.lods[l], i = n[l]++;
        m.setMatrixAt(i, it.m);
        m.setColorAt(i, cc.setRGB(it.shade, it.t0, mode));
      };
      for (const it of set.list) {
        const d = it.c.distanceTo(cp);
        sph.center.copy(it.c).add(gp);
        sph.radius = it.rad + 1.5 + d * 0.06;   // slack for the view turning between updates
        // left out beyond LOD_FAR, where it has dissolved (the shader measures to the crown
        // centre too), and outside the view
        if (d > LOD_FAR || !frustum.intersectsSphere(sph)) { it.shown = false; continue; }
        let l = lodAt(d);
        // hysteresis, so a tree near a boundary does not change back and forth
        if (it.shown && l !== it.lv && lodAt(d + (l > it.lv ? -LOD_HYST : LOD_HYST)) === it.lv) l = it.lv;
        if (!it.shown) { it.lv = l; it.prev = -1; }
        else if (l !== it.lv) { it.prev = it.lv; it.lv = l; it.t0 = now; }
        it.shown = true;
        if (it.prev >= 0 && now - it.t0 < LOD_XF) {
          put(it, it.lv, 1);
          put(it, it.prev, 2);
        } else {
          it.prev = -1;
          put(it, it.lv, 0);
        }
      }
      set.lods.forEach((m, l) => {
        m.count = n[l];
        if (n[l]) { m.instanceMatrix.needsUpdate = true; m.instanceColor.needsUpdate = true; }
      });
    }
  }
}
