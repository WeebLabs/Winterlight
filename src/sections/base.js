import * as THREE from 'three';
import { hash2, noise2, fbm2, smoothstep, clamp, lerp, TAU } from '../util.js';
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
const LAT_HALF = [0, 0.17, 0.34, 0.5, 0.66, 0.82, 0.97, 1.12, 1.27, 1.42, 1.57, 1.72, 1.87, 2.03, 2.2, 2.38, 2.58, 2.8, 3.05, 3.32, 3.6, 3.9, 4.22, 4.56,
  4.92, 5.3, 5.7, 6.15, 6.65, 7.2, 7.8, 8.5, 9.3, 10.2, 11.3, 12.6, 14.2, 16.5, 20, 24.5, 30, 36.5, 44, 53, 64, 76, 90];
const ROW = 0.25;       // length of the strip's rows along the trail (m)
const LATS = [...LAT_HALF.slice(1).reverse().map((x) => -x), ...LAT_HALF];
const UP = new THREE.Vector3(0, 1, 0);
const q = new THREE.Quaternion(), sc = new THREE.Vector3(), w = {};
const cc = new THREE.Color(), cp = new THREE.Vector3(), pv = new THREE.Matrix4();
const frustum = new THREE.Frustum(), sph = new THREE.Sphere();
const LOD_FULL = 14;    // trees nearer than this (m) get the full geometry
const LOD_NEAR = 30;    // and nearer than this, the next, still with separate sprigs (see FILL_FADE in trees.js)
const LOD_MID = 60;     // and nearer than this, the middle one
const LOD_LO = 100;     // and nearer than this, the light one; beyond it, the lightest
const LOD_FAR = FAR_FADE[1] + 2;   // beyond this they have dissolved into the fog (see FAR_FADE)
const LOD_EVERY = 0.2;  // seconds between re-sorts
const LOD_HYST = 1;     // a tree must be this far (m) past a boundary to change back
// how deep the snow is hollowed around the trunk of a tree H metres tall (m)
const wellDepth = (H) => Math.min(0.34, 0.03 + 0.04 * H);
const lodAt = (d) => (d < LOD_FULL ? 0 : d < LOD_NEAR ? 1 : d < LOD_MID ? 2 : d < LOD_LO ? 3 : 4);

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
    this.piles = [];              // things standing in the snow, which it drifts around (see driftAround)
    this.emit = null;             // its bulbs, as light sources for the bakes
    this.voices = [];             // things in it that make a sound: { kind, p } in its own coordinates (see sound.js)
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

  /* ---- ground: a strip following the centreline, fine enough near the trail to hold the humps
     of its floor and the broken line of snow along its edges. It is built
     after build(), once everything the snow gathers around is in this.piles, a few rows at a
     time: each yield is a chance for the track to get on with drawing a frame ---- */
  *groundSteps() {
    const T = this.track, nl = LATS.length, ns = Math.round(this.length / ROW);
    const N = (ns + 1) * nl;
    const pos = new Float32Array(N * 3), nor = new Float32Array(N * 3), col = new Float32Array(N * 3);
    // (s, lat) for the trail detail in the ground shader; s is taken mod 4096 m per section,
    // and every pattern in that shader repeats exactly over 4096 m, so the detail has no seams
    const trl = new Float32Array(N * 2), sOff = Math.floor(this.s0 / 4096) * 4096;
    // distance outside the trail's edge, and exposure to the wind, for the same shader
    const edge = new Float32Array(N * 2);
    const E = new Float32Array((ns + 3) * nl);
    const cc = new THREE.Color(), c = {};
    // The surface on a grid with a spare row at each end, so normals can be taken from
    // neighbouring points and still match across section seams.
    const G = new Float64Array((ns + 3) * nl * 3);
    for (let i = -1; i <= ns + 1; i++) {
      if (i % 6 === 0) yield;
      const s = this.s0 + i * ROW, expo = T.windAt(s).expo;
      T.sample(s, c);
      for (let j = 0; j < nl; j++) {
        const lat = LATS[j], g = ((i + 1) * nl + j) * 3, ed = T.edgeDist(s, lat);
        E[(i + 1) * nl + j] = ed;
        G[g] = c.x + lat * c.nx - this.ox; G[g + 1] = T.groundH(s, lat, ed); G[g + 2] = c.z + lat * c.nz - this.oz;
        if (i < 0 || i > ns) continue;
        const bare = lerp(ed, Math.max(ed, 1), T.cover);   // drifted snow has buried the prints
        const v = i * nl + j, k = v * 3;
        pos[k] = G[g]; pos[k + 2] = G[g + 2];
        trl[v * 2] = s - sOff; trl[v * 2 + 1] = lat;
        edge[v * 2] = Math.min(bare, 8); edge[v * 2 + 1] = expo;
        cc.copy(COLORS.snow).lerp(COLORS.trail, (1 - smoothstep(-0.35, 0.15, bare)) * 0.6);
        const f = 0.96 + 0.06 * fbm2(s / 6, lat / 6, 2, 77);
        col[k] = cc.r * f; col[k + 1] = cc.g * f; col[k + 2] = cc.b * f;
      }
    }
    for (let i = 0; i < this.piles.length; i++) {
      if (i % 20 === 0) yield;
      this.driftAround(this.piles[i], G, E, ns, nl);
    }
    yield;
    for (let i = 0; i <= ns; i++) {
      for (let j = 0; j < nl; j++) {
        const g = ((i + 1) * nl + j) * 3, k = (i * nl + j) * 3; pos[k + 1] = G[g + 1];
        const a = g + nl * 3, b = g - nl * 3;
        const l = j < nl - 1 ? g + 3 : g, r = j > 0 ? g - 3 : g;
        const sx = G[a] - G[b], sy = G[a + 1] - G[b + 1], sz = G[a + 2] - G[b + 2];
        const lx = G[l] - G[r], ly = G[l + 1] - G[r + 1], lz = G[l + 2] - G[r + 2];
        const nx = sy * lz - sz * ly, ny = sz * lx - sx * lz, nz = sx * ly - sy * lx, m = Math.hypot(nx, ny, nz) || 1;
        nor[k] = nx / m; nor[k + 1] = ny / m; nor[k + 2] = nz / m;
      }
    }
    yield;
    const idx = new Uint32Array(ns * (nl - 1) * 6);
    let o = 0;
    for (let i = 0; i < ns; i++) {
      for (let j = 0; j < nl - 1; j++) {
        const A = i * nl + j, B = (i + 1) * nl + j, C = i * nl + j + 1, D = (i + 1) * nl + j + 1;
        // split each cell along its flatter diagonal, so crests that cross the grid stay clean
        if (Math.abs(pos[A * 3 + 1] - pos[D * 3 + 1]) < Math.abs(pos[B * 3 + 1] - pos[C * 3 + 1])) {
          idx[o++] = A; idx[o++] = B; idx[o++] = D;
          idx[o++] = A; idx[o++] = D; idx[o++] = C;
        } else {
          idx[o++] = A; idx[o++] = B; idx[o++] = C;
          idx[o++] = C; idx[o++] = B; idx[o++] = D;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aTrail', new THREE.BufferAttribute(trl, 2));
    geo.setAttribute('aEdge', new THREE.BufferAttribute(edge, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.mats.ground);
    this.groundMesh = mesh;
    this.group.add(mesh);
    yield;
    this.scatterClods(G, nl);
  }

  // How snow gathers around something standing in it, added to the grid of heights G.
  // o is { kind, s, lat, size }. Under a conifer the branches catch the snow, leaving a well
  // around the trunk and a lumpy ring at the drip line where they shed it. In the wind, a solid
  // thing has a hollow scoured in front of it and round its sides, and trails a tapering tail of
  // snow behind it, longer the more exposed the place is.
  driftAround(o, G, E, ns, nl) {
    if (Math.abs(o.lat) > 16) return;
    const T = this.track, wd = T.windAt(o.s), x = wd.expo, z = o.size, sd = T.seed;
    const R = o.kind === 'tree' ? Math.max(0.35, z * 0.31) : o.kind === 'boulder' ? z * 0.52 : o.kind === 'shrub' ? z * 0.38 : 0.12;
    const tail = { tree: 0.24 * Math.min(1, z / 5), boulder: 0.34 * z, shrub: 0.17 * z, post: 0.10 }[o.kind] * (0.25 + 0.75 * x);
    const long = { tree: 0.9 * R, boulder: 2.4 * z, shrub: 1.3 * z, post: 0.7 }[o.kind] * (0.5 + 0.7 * x);
    const scoop = { tree: 0.10 * Math.min(1, z / 5), boulder: 0.16 * z, shrub: 0.02, post: 0.05 }[o.kind] * x;
    const mound = { tree: 0, boulder: 0.05 * z, shrub: 0.11 * z, post: 0.05 }[o.kind];
    const well = o.kind === 'tree' ? wellDepth(z) * (1 - 0.4 * x) : 0, ring = o.kind === 'tree' ? 0.13 * Math.min(1, z / 6) : 0;
    const reach = R * 1.6 + long * 2.2;
    const i0 = Math.max(-1, Math.floor((o.s - reach - this.s0) / ROW)), i1 = Math.min(ns + 1, Math.ceil((o.s + reach - this.s0) / ROW));
    for (let i = i0; i <= i1; i++) {
      const s = this.s0 + i * ROW, ds = s - o.s;
      // nothing right at the ends of the section, where the next one's ground must meet it
      const end = smoothstep(ROW, 1.5, Math.min(s - this.s0, this.s1 - s));
      if (end <= 0) continue;
      for (let j = 0; j < nl; j++) {
        const dl = LATS[j] - o.lat, r = Math.hypot(ds, dl);
        if (r > reach) continue;
        const g = (i + 1) * nl + j, keep = end * smoothstep(-0.05, 0.45, E[g]);   // the trail stays trodden
        if (keep <= 0) continue;
        const f = r / R, dn = ds * wd.along + dl * wd.left, ac = dl * wd.along - ds * wd.left;   // downwind, across
        let y = mound * Math.exp(-f * f);
        if (well) y -= well * (1 - smoothstep(0.12, 0.9, f));
        if (ring && f < 2) y += ring * Math.exp(-(((f - 1.05) / 0.24) ** 2)) * Math.max(0, 0.5 + 0.9 * noise2(s / 0.7, LATS[j] / 0.7, sd + 131));
        if (dn > 0) {
          const wide = R * (0.95 - 0.55 * Math.min(1, dn / (R + long * 1.6)));
          y += tail * smoothstep(0.1, 0.9, dn / R) * Math.exp(-Math.max(0, dn - R) / long) * Math.exp(-((ac / wide) ** 2));
        }
        if (scoop) y -= scoop * Math.exp(-(((f - 1.15) / 0.35) ** 2)) * smoothstep(0.35, -0.5, dn / (r + 1e-3));
        G[g * 3 + 1] += y * keep;
      }
    }
  }

  // Broken lumps of snow lying along the edges of the trail, a few on its floor and a few
  // thrown clear, half sunk where they landed. They are one mesh in the ground's own material,
  // so they take exactly the light of the snow they lie on.
  scatterClods(G, nl, seed = this.track.seed) {
    const T = this.track, F = this.kit.flora.clod, e = new THREE.Euler(), v = new THREE.Vector3(), n = new THREE.Vector3(), c = {};
    const pos = [], nor = [], col = [], trl = [], edge = [], idx = [], sOff = Math.floor(this.s0 / 4096) * 4096;
    const n0 = Math.round(this.s0 * 8), n1 = Math.round(this.s1 * 8);
    for (let i = n0; i < n1; i++) {
      const h = (k) => hash2(i, k, seed + 97);
      const left = h(0) < 0.5, side = left ? 1 : -1, s = (i + h(1)) / 8;
      // thick in some stretches and absent in others, like the heaps they broke from
      const row = T.rowAt(s), b = row.sides[left ? 1 : 0];
      if (h(2) > 0.12 + 0.9 * b.heap) continue;
      const lat = row.mid + side * (b.edge + 0.12 + (h(3) + h(4) - 1) * (h(5) < 0.2 ? 1.1 : 0.4));
      if (T.tongueH(s, lat) > 0.04) continue;   // buried
      const size = 0.014 + 0.06 * h(6) ** 3;
      // height of the strip there
      const fi = clamp((s - this.s0) / ROW, 0, (G.length / 3 / nl) - 3.001), ii = Math.floor(fi), ft = fi - ii;
      let j = 0;
      while (j < nl - 2 && LATS[j + 1] < lat) j++;
      const fl = (lat - LATS[j]) / (LATS[j + 1] - LATS[j]), at = (a, d) => G[((ii + 1 + a) * nl + j + d) * 3 + 1];
      const y = lerp(lerp(at(0, 0), at(0, 1), fl), lerp(at(1, 0), at(1, 1), fl), ft) + size * (0.05 + 0.3 * h(7));
      T.sample(s, c);
      const px = c.x + lat * c.nx - this.ox, pz = c.z + lat * c.nz - this.oz;
      q.setFromEuler(e.set((h(8) - 0.5) * 0.9, h(9) * TAU, (h(10) - 0.5) * 0.9));
      sc.set(size * (0.85 + 0.5 * h(11)), size * (0.65 + 0.3 * h(12)), size);
      const geo = F[Math.floor(h(13) * F.length) % F.length], gp = geo.attributes.position, gn = geo.attributes.normal, base = pos.length / 3;
      for (let k = 0; k < gp.count; k++) {
        v.fromBufferAttribute(gp, k).multiply(sc).applyQuaternion(q);
        // light passes through a lump this small, so it shades softly
        n.fromBufferAttribute(gn, k).applyQuaternion(q).lerp(UP, 0.6).normalize();
        pos.push(px + v.x, y + v.y, pz + v.z); nor.push(n.x, n.y, n.z);
        const f = 0.82 + 0.18 * clamp(v.y / size + 0.4, 0, 1);   // darker where it meets the snow
        col.push(COLORS.snow.r * f, COLORS.snow.g * f, COLORS.snow.b * f);
        trl.push(s - sOff, lat); edge.push(1, 0);
      }
      for (let k = 0; k < geo.index.count; k++) idx.push(base + geo.index.getX(k));
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aTrail', new THREE.Float32BufferAttribute(trl, 2));
    geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 2));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    this.group.add(new THREE.Mesh(geo, this.mats.ground));
  }

  /* ---- trees ---- */

  // a tree standing at (s, lat) on the ground
  treeItem(s, lat, H, wf, rot, v, lod = 'hi', mat = 'plain', shade = 1) {
    this.track.worldAt(s, lat, w);
    const pos = new THREE.Vector3(w.x - this.ox, w.y - 0.12 - 0.6 * wellDepth(H), w.z - this.oz);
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
    const put = (geo, s, lat, size, sy, rot, shade, sink, flex) => {
      T.worldAt(s, lat, w);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(w.x - this.ox, w.y - sink, w.z - this.oz), q.setFromAxisAngle(UP, rot), sc.set(size, sy, size));
      if (!sets.has(geo)) sets.set(geo, []);
      sets.get(geo).push([m, shade, flex]);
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
          put(F.shrub[Math.floor(h(k * 9 + 4) * 4) % 4], s, side * a, size, size * (0.75 + 0.35 * h(k * 9 + 5)), h(k * 9 + 6) * TAU, 1.0 + 0.35 * h(k * 9 + 7), 0.04, 2.2);
          this.piles.push({ kind: 'shrub', s, lat: side * a, size });
        }
        const s = (i + h(40)) * 2, st = T.styleAt(s), clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
        if (h(41) < 0.07 * st.density) {
          const size = 0.5 + 1.1 * h(42) ** 2, a = clear - 0.8 + size * 0.5 + h(43) * 7;
          if (free(s, side * a, size * 0.4, 0.7)) {
            put(F.boulder[Math.floor(h(44) * 3) % 3], s, side * a, size, size * (0.8 + 0.3 * h(45)), h(46) * TAU, 1, size * 0.12, 0);
            this.piles.push({ kind: 'boulder', s, lat: side * a, size });
          }
        }
        if (h(50) < 0.30 * st.density * smoothstep(0.0, 0.35, fbm2(s / 30, side * 5, 2, seed + 83) + 0.12)) {
          const a = clear + 0.6 + h(51) ** 1.4 * 22, H = 7 + 7 * h(52);
          if (free(s, side * a, 0.3, 0.55)) put(F.birch[Math.floor(h(53) * 4) % 4], s, side * a, H, H, h(54) * TAU, 0.9 + 0.2 * h(55), 0.15, 1.5) || this.piles.push({ kind: 'post', s, lat: side * a, size: 1 });
        }
      }
    }
    for (const [geo, list] of sets) {
      const mesh = new THREE.InstancedMesh(geo, this.mats.flora, list.length);
      list.forEach(([m, shade, flex], i) => { mesh.setMatrixAt(i, m); mesh.setColorAt(i, c.setRGB(shade, flex, -1)); });   // see treeShader in kit.js
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
  }

  // Trees are drawn as instanced meshes, five per variant and material, from full geometry down
  // to the lightest. A few times a second each section sorts its trees between them by distance,
  // and leaves out trees outside the view or lost in the fog.
  addTrees(items) {
    for (const it of items) if (!it.dead) this.piles.push({ kind: 'tree', s: it.s, lat: it.lat, size: it.H * it.wf });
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
      this.treeSets.push({ list, lods: it0.v.geos.map(mk) });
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
      const n = set.lods.map(() => 0);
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
