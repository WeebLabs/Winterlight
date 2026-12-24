import * as THREE from 'three';
import { hash2, noise2, fbm2, smoothstep, clamp, lerp, TAU } from '../util.js';
import { COLORS } from '../config.js';
import { makeGIState } from '../gi.js';
import { FAR_FADE, LOD_XF } from '../world/trees.js';

/*
  A stretch of the trail from s0 to s1. A section owns everything placed along it: its strip of
  ground, its trees and decorations, and the light sources they register. Its group sits at the
  centreline point at s0, so its geometry keeps small coordinates.

  Subclasses implement *build(). Everything a section needs about the path, the ground and the
  blended style comes from the track, so a new kind of section (a village, a frozen lake, a
  clearing) only decides what to put in its stretch.
*/

// lateral sample offsets of the ground strip: fine near the trail, coarse far out
const LAT_HALF = [0, 0.17, 0.34, 0.5, 0.66, 0.82, 0.97, 1.12, 1.27, 1.42, 1.57, 1.72, 1.87, 2.03, 2.2, 2.38, 2.58, 2.8, 3.05, 3.32, 3.6, 3.9, 4.22, 4.56,
  4.92, 5.3, 5.7, 6.15, 6.65, 7.2, 7.8, 8.5, 9.3, 10.2, 11.3, 12.6, 14.2, 16.5, 20, 24.5, 30, 36.5, 44, 53, 64, 76, 90];
const ROW = 0.25;       // length of the strip's rows along the trail (m)
const LATS = [...LAT_HALF.slice(1).reverse().map((x) => -x), ...LAT_HALF];
const UP = new THREE.Vector3(0, 1, 0);
const qLean = new THREE.Quaternion(), axis = new THREE.Vector3();
const q = new THREE.Quaternion(), sc = new THREE.Vector3(), v3 = new THREE.Vector3(), w = {};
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
    this.group.visible = false;   // see Track.show
    this.updaters = [];           // per-frame callbacks (t, camera)
    this.items = [];              // its trees, which neighbouring sections' bakes also trace
    this.piles = [];              // things standing in the snow, which it drifts around (see driftAround)
    this.solids = [];             // houses, as boxes that stop light in the bakes (see gi.js)
    this.zones = [];              // [s, lat, radius] of places kept clear of trees and undergrowth
    this.halos = [];              // lanterns and lit trees, round which the falling snow is seen best
    this.perches = [];            // where an owl might sit: { p, yaw, s, lat, arch }, p in its own coordinates (see wildlife.js)
    this.emit = null;             // its bulbs, as light sources for the bakes
    this.voices = [];             // things in it that make a sound: { kind, p } in its own coordinates (see sound.js)
    this.lmS0 = this.s0 - Math.floor(this.s0 / 4096) * 4096;   // s0 as the ground shader sees it
    this.gi = makeGIState();
    this.mats = this.kit.sectionMaterials(this.gi);
  }


  *build() {}                   // in steps, like groundSteps: each yield leaves the rest for a later frame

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
    // distance outside the trail's edge, exposure to the wind, and how much wider than a forest
    // trail it is here, for the same shader
    const edge = new Float32Array(N * 3);
    const E = new Float32Array((ns + 3) * nl);
    const cc = new THREE.Color(), c = {};
    // The surface on a grid with a spare row at each end, so normals can be taken from
    // neighbouring points and still match across section seams.
    const G = new Float64Array((ns + 3) * nl * 3);
    for (let i = -1; i <= ns + 1; i++) {
      if (i % 6 === 0) yield;
      const s = this.s0 + i * ROW, expo = T.windAt(s).expo, wide = T.styleAt(s).trailHalf / 1.45;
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
        edge[k] = Math.min(bare, 8); edge[k + 1] = expo; edge[k + 2] = wide;
        cc.copy(COLORS.snow).lerp(COLORS.trail, (1 - smoothstep(-0.35, 0.15, bare)) * 0.6);
        const f = 0.96 + 0.06 * fbm2(s / 6, lat / 6, 2, 77);
        col[k] = cc.r * f; col[k + 1] = cc.g * f; col[k + 2] = cc.b * f;
      }
    }
    for (let i = 0; i < this.piles.length; i++) {
      if (i % 20 === 0) yield;
      this.driftAround(this.piles[i], G, E, ns, nl);
    }
    for (let i = 0; i <= ns; i++) {
      if (i % 60 === 0) yield;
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
      if (i % 60 === 59) yield;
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
    geo.setAttribute('aEdge', new THREE.BufferAttribute(edge, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const mesh = this.snowMesh(geo);
    this.groundMesh = mesh;
    this.group.add(mesh);
    yield;
    yield* this.scatterClods(G, nl);
    yield;
    yield* this.bankTrunks({ pos, nor, col, edge }, ns, nl, sOff);
  }

  // The snow at the foot of bare trunks. The strip is too coarse for shapes this small, so each
  // trunk gets a finer patch of ground of its own, in the ground's material and lit by the same
  // lightmap. The patch starts from the strip's own surface, normals and colours and flattens out
  // into them at its rim, so there is no edge to see. The snow is not a cone: it is banked up on
  // some sides, more where the wind drives it, and hardly at all on others; it runs out over the
  // buried roots; and it stops just short of the bark, which leaves a dark crease.
  *bankTrunks(A, ns, nl, sOff) {
    const T = this.track, sd = T.seed, pos = [], nor = [], col = [], trl = [], edge = [], idx = [], c = {}, W = [0, 0, 0, 0], K = [0, 0, 0, 0];
    // where (s, lat) lies on the strip: the corners of its cell and the weight of each. It must
    // pick the same triangle as the strip draws, or the patch would dip in and out of it.
    const find = (s, lat) => {
      const x = (s - this.s0) / ROW, i = clamp(Math.floor(x), 0, ns - 1), f = x - i;
      let j = 0;
      while (j < nl - 2 && LATS[j + 1] < lat) j++;
      const g = (lat - LATS[j]) / (LATS[j + 1] - LATS[j]);
      K[0] = i * nl + j; K[1] = K[0] + nl; K[2] = K[0] + 1; K[3] = K[1] + 1;
      const y = (k) => A.pos[K[k] * 3 + 1];
      if (Math.abs(y(0) - y(3)) < Math.abs(y(1) - y(2))) {
        if (f >= g) { W[0] = 1 - f; W[1] = f - g; W[2] = 0; W[3] = g; } else { W[0] = 1 - g; W[1] = 0; W[2] = g - f; W[3] = f; }
      } else if (f + g <= 1) { W[0] = 1 - f - g; W[1] = f; W[2] = g; W[3] = 0; } else { W[0] = 0; W[1] = 1 - g; W[2] = 1 - f; W[3] = f + g - 1; }
    };
    const get = (a, n, k) => W[0] * a[K[0] * n + k] + W[1] * a[K[1] * n + k] + W[2] * a[K[2] * n + k] + W[3] * a[K[3] * n + k];
    const feet = [];
    for (const it of this.items) {
      if (it.dead || it.v.o.base <= 0.13 || Math.abs(it.lat) > 45) continue;
      T.worldAt(it.s, it.lat, w);
      feet.push([it.s, it.lat, it.v.trunkR(Math.max(0, w.y - it.pos.y) / it.H) * it.H * it.wf]);
    }
    for (const o of this.piles) if (o.r) feet.push([o.s, o.lat, o.r]);
    let spent = 0;
    for (const [s0, lat0, tr] of feet) {
      if ((spent += Math.abs(lat0) < 15 ? 3 : 1) > 6) { spent = 0; yield; }
      const near = Math.abs(lat0) < 15, S = near ? 26 : 13, rings = near ? [-0.2, 0, 0.05, 0.13, 0.25, 0.42, 0.66, 1] : [-0.2, 0.03, 0.2, 0.5, 1];
      const h = (n) => hash2(Math.round(s0 * 64), Math.round(lat0 * 64) + n * 7919, sd + 211), wd = T.windAt(s0);
      const big = clamp(tr / 0.3, 0.3, 1.25), reach = (0.42 + 0.4 * h(0)) * (0.45 + 0.55 * big) + 0.12, n0 = h(1) * 90;
      const roots = Array.from({ length: 3 + Math.floor(h(2) * 3) }, (_, k, n = 4) => [(k + 0.7 * h(3 + k)) / n * TAU + n0, 0.4 + 0.6 * h(10 + k)]);
      // height over the strip at (ds, dl) metres from the trunk's middle
      const bank = (ds, dl) => {
        const r = Math.hypot(ds, dl), d = r - tr, f = clamp(d / reach, 0, 1), a = Math.atan2(dl, ds), ux = ds / (r + 1e-6), uy = dl / (r + 1e-6);
        const up = 0.5 - 0.5 * (ux * wd.along + uy * wd.left), n = 0.5 + 0.9 * noise2(ux * 1.1 + n0, uy * 1.1, sd + 213);
        let y = (0.035 + 0.21 * clamp(n * (0.55 + 0.9 * up * wd.expo), 0, 1)) * big * Math.exp(-((Math.max(d, 0) / (reach * (0.26 + 0.2 * n))) ** 1.25));
        for (const [ar, k] of roots) y += 0.075 * k * big * Math.exp(-(((Math.cos(a - ar) - 1) / 0.09) ** 2) - Math.max(d, 0) / (reach * 0.5 * k));
        y += 0.028 * noise2(ds / 0.21 + n0, dl / 0.21, sd + 215) + 0.014 * noise2(ds / 0.09, dl / 0.09 + n0, sd + 217);
        y -= 0.07 * big * (1 - smoothstep(-0.02, 0.05 + 0.03 * n, d));   // the crease along the bark
        return y * (1 - smoothstep(0.55, 1, f)) - 0.012 * smoothstep(0.8, 1, f);
      };
      // The strip is squeezed or stretched along the trail on the inside and outside of a bend.
      T.sample(s0, c);
      find(s0 + 0.2, lat0); const ax = get(A.pos, 3, 0), az = get(A.pos, 3, 2);
      find(s0 - 0.2, lat0); const pull = 0.4 / Math.max(0.05, Math.hypot(ax - get(A.pos, 3, 0), az - get(A.pos, 3, 2)));
      const base = pos.length / 3;
      for (const q0 of rings) for (let k = 0; k <= S; k++) {
        const a = (k % S) / S * TAU, r = q0 < 0 ? tr * (1 + q0) : tr + reach * q0 * (0.82 + 0.18 * Math.sin(a * 2 + n0) * q0), ds = Math.cos(a) * r, dl = Math.sin(a) * r;
        find(s0 + ds * pull, lat0 + dl);
        const y = bank(ds, dl), e = 0.02, gs = (bank(ds + e, dl) - bank(ds - e, dl)) / (2 * e), gl = (bank(ds, dl + e) - bank(ds, dl - e)) / (2 * e);
        pos.push(get(A.pos, 3, 0), get(A.pos, 3, 1) + y, get(A.pos, 3, 2));
        // the strip's normal, tipped by the slope of the bank
        const ny = get(A.nor, 3, 1), fl = 1 - smoothstep(0.75, 1, q0);
        v3.set(get(A.nor, 3, 0) - ny * fl * (gs * c.dx + gl * c.nx), ny, get(A.nor, 3, 2) - ny * fl * (gs * c.dz + gl * c.nz)).normalize();
        nor.push(v3.x, v3.y, v3.z);
        // the trunk hides part of the sky, which the bake does not see
        const d = Math.max(0, r - tr), dark = 1 - (0.42 * Math.exp(-d / 0.07) + 0.2 * Math.exp(-d / 0.3)) * (1 - q0 * q0);
        for (let m = 0; m < 3; m++) col.push(get(A.col, 3, m) * (q0 < 0 ? 0.4 : dark));
        trl.push(s0 + ds * pull - sOff, lat0 + dl);
        edge.push(get(A.edge, 3, 0), get(A.edge, 3, 1), get(A.edge, 3, 2));
      }
      for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < S; k++) {
        const P = base + i * (S + 1) + k, Q = P + S + 1;
        idx.push(P, Q, P + 1, P + 1, Q, Q + 1);
      }
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry();
    for (const [name, a, n] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['aTrail', trl, 2], ['aEdge', edge, 3]]) geo.setAttribute(name, new THREE.Float32BufferAttribute(a, n));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    this.group.add(this.snowMesh(geo));
  }

  // The ground is drawn after all that stands on it: its shader is the dearest, and need not run
  // for the snow behind a tree or a house.
  snowMesh(geo) {
    const m = new THREE.Mesh(geo, this.mats.ground);
    m.renderOrder = 0.9;
    return m;
  }

  // How snow gathers around something standing in it, added to the grid of heights G.
  // o is { kind, s, lat, size }. Under a conifer the branches catch the snow, leaving a well
  // around the trunk and a lumpy ring at the drip line where they shed it. In the wind, a solid
  // thing has a hollow scoured in front of it and round its sides, and trails a tapering tail of
  // snow behind it, longer the more exposed the place is.
  driftAround(o, G, E, ns, nl) {
    if (o.kind === 'house') return this.driftHouse(o, G, E, ns, nl);
    if (o.kind === 'path') return this.treadPath(o, G, E, ns, nl);
    if (Math.abs(o.lat) > 16) return;
    const T = this.track, wd = T.windAt(o.s), x = wd.expo, z = o.size, sd = T.seed;
    const R = o.kind === 'tree' ? Math.max(0.35, z * 0.31) : o.kind === 'boulder' ? z * 0.52 : o.kind === 'stump' ? z * 0.6 : o.kind === 'log' ? z * 1.1 : o.kind === 'shrub' ? z * 0.38 : 0.12;
    const tail = { tree: 0.24 * Math.min(1, z / 5), boulder: 0.34 * z, shrub: 0.17 * z, post: 0.10, stump: 0.22 * z, log: 0.35 * z }[o.kind] * (0.25 + 0.75 * x);
    const long = { tree: 0.9 * R, boulder: 2.4 * z, shrub: 1.3 * z, post: 0.7, stump: 1.5 * z, log: 1.6 * z }[o.kind] * (0.5 + 0.7 * x);
    const scoop = { tree: 0.10 * Math.min(1, z / 5), boulder: 0.16 * z, shrub: 0.02, post: 0.05, stump: 0.1 * z, log: 0.05 * z }[o.kind] * x;
    const mound = { tree: 0, boulder: 0.05 * z, shrub: 0.11 * z, post: 0.05, stump: 0.12 * z, log: 0.22 * z }[o.kind];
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

  // The points of the grid within `reach` of (s, lat): fn(index of its height, s, lat, how far it may
  // be changed, which falls to nothing on the trail and at the ends of the section)
  near(s0, lat0, reach, E, ns, nl, fn) {
    const i0 = Math.max(-1, Math.floor((s0 - reach - this.s0) / ROW)), i1 = Math.min(ns + 1, Math.ceil((s0 + reach - this.s0) / ROW));
    for (let i = i0; i <= i1; i++) {
      const s = this.s0 + i * ROW, end = smoothstep(ROW, 1.5, Math.min(s - this.s0, this.s1 - s));
      if (end <= 0) continue;
      for (let j = 0; j < nl; j++) {
        if (Math.abs(LATS[j] - lat0) > reach) continue;
        const g = (i + 1) * nl + j, keep = end * smoothstep(-0.05, 0.45, E[g]);
        if (keep > 0) fn(g * 3 + 1, s, LATS[j], keep);
      }
    }
  }
  // Around a house the ground is made level, with snow banked against its walls, more on the side out
  // of the wind and less in front, where people come and go. o is what Decor.prop leaves in piles.
  driftHouse(o, G, E, ns, nl) {
    const wd = this.track.windAt(o.s), sd = this.track.seed;
    this.near(o.s, o.lat, Math.hypot(o.hw, o.hd) + 4, E, ns, nl, (g, s, lat, keep) => {
      const ds = s - o.s, dl = lat - o.lat, z = -o.st * ds - o.g * o.ct * dl, x = o.ct * ds - o.g * o.st * dl;
      const ex = Math.abs(x) - o.hw, ez = Math.abs(z) - o.hd, d = Math.hypot(Math.max(ex, 0), Math.max(ez, 0)), lee = clamp((ds * wd.along + dl * wd.left) / Math.hypot(ds, dl, 1), -1, 1);
      const front = z > o.hd ? 0.35 : 1, bank = d > 0 ? (0.3 + 0.22 * lee) * front * Math.exp(-(((d - 0.15) / 0.8) ** 2)) * (1 + 0.6 * noise2(s / 1.1, lat / 1.1, sd + 171)) : 0;
      G[g] = lerp(G[g], o.y + 0.02 + bank, keep * (1 - smoothstep(0.8, 3.8, d)));
    });
  }
  // a path trodden through the snow from (s, lat) to (s1, lat1)
  treadPath(o, G, E, ns, nl) {
    const ds = o.s1 - o.s, dl = o.lat1 - o.lat, L2 = ds * ds + dl * dl, sd = this.track.seed;
    this.near((o.s + o.s1) / 2, (o.lat + o.lat1) / 2, Math.sqrt(L2) / 2 + 1.6, E, ns, nl, (g, s, lat, keep) => {
      const t = clamp(((s - o.s) * ds + (lat - o.lat) * dl) / L2, 0, 1), d = Math.hypot(s - o.s - t * ds, lat - o.lat - t * dl) + 0.12 * noise2(s / 0.9, lat / 0.9, sd + 181);
      G[g] += keep * (-0.15 * (1 - smoothstep(0.42, 0.72, d)) + 0.07 * Math.exp(-(((d - 0.85) / 0.22) ** 2)) + (d < 0.5 ? 0.035 * noise2(s / 0.3, lat / 0.3, sd + 183) : 0));
    });
  }
  // the height of the snow as it is drawn, or undefined before there is any
  snowAt(s, lat) {
    const y = this.groundMesh?.geometry.attributes.position.array, nl = LATS.length;
    if (!y) return undefined;
    const x = clamp((s - this.s0) / ROW, 0, this.length / ROW - 1e-3), i = Math.floor(x), f = x - i;
    let a = 0, b = nl - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (LATS[m] <= lat) a = m; else b = m; }
    const g = clamp((lat - LATS[a]) / (LATS[b] - LATS[a]), 0, 1), h = (r, c) => y[((i + r) * nl + a + c) * 3 + 1];
    return lerp(lerp(h(0, 0), h(0, 1), g), lerp(h(1, 0), h(1, 1), g), f);
  }
  // Clears room for something of radius r at (s, lat), and the view to it for someone coming up the trail.
  makeRoom(items, s, lat, r, view = [3, 8, 14, 20, 26]) {
    this.zones.push([s, lat, r]);
    for (const it of items) {
      if (it.dead) continue;
      if (Math.hypot(it.s - s, it.lat - lat) < r + it.low * 0.9) { it.dead = true; continue; }
      const f = it.lat / lat;
      if (f > 0.03 && f < 1) for (const back of view) if (Math.abs(it.s - s + back * (1 - f)) < Math.max(0.3, it.low * 0.85) + r * 0.3 * f) it.dead = true;
    }
  }

  // Broken lumps of snow lying along the edges of the trail, a few on its floor and a few
  // thrown clear, half sunk where they landed. They are one mesh in the ground's own material,
  // so they take exactly the light of the snow they lie on.
  *scatterClods(G, nl, seed = this.track.seed) {
    const T = this.track, F = this.kit.flora.clod, e = new THREE.Euler(), v = new THREE.Vector3(), n = new THREE.Vector3(), c = {};
    const pos = [], nor = [], col = [], trl = [], edge = [], idx = [], sOff = Math.floor(this.s0 / 4096) * 4096;
    const n0 = Math.round(this.s0 * 8), n1 = Math.round(this.s1 * 8);
    for (let i = n0; i < n1; i++) {
      if (i % 150 === 0) yield;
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
        trl.push(s - sOff, lat); edge.push(1, 0, 1);
      }
      for (let k = 0; k < geo.index.count; k++) idx.push(base + geo.index.getX(k));
    }
    if (!idx.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aTrail', new THREE.Float32BufferAttribute(trl, 2));
    geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    this.group.add(this.snowMesh(geo));
  }

  /* ---- trees ---- */

  // A tree standing at (s, lat) on the ground, leaning by `lean` radians. low is how far its
  // branches reach near the ground, and girth the size of tree the snow around it sees: both
  // are small for a tree with a bare trunk.
  treeItem(s, lat, H, wf, rot, v, lod = 'hi', mat = 'plain', shade = 1, lean = 0) {
    this.track.worldAt(s, lat, w);
    const bare = v.o.base > 0.25, low = bare ? 0.03 * H : 0.33 * H * wf * Math.min(1, v.o.width), girth = bare ? Math.min(H * wf, 2.4) : H * wf * Math.min(1, v.o.width);
    const pos = new THREE.Vector3(w.x - this.ox, w.y - 0.12 - 0.6 * wellDepth(girth), w.z - this.oz);
    q.setFromAxisAngle(UP, rot);
    if (lean) q.premultiply(qLean.setFromAxisAngle(axis.set(Math.cos(rot * 3.7), 0, Math.sin(rot * 3.7)), lean));
    const m = new THREE.Matrix4().compose(pos, q, sc.set(H * wf, H, H * wf));
    return { s, lat, H, wf, rot, v, lod, mat, shade, pos, m, inv: m.clone().invert(), low, girth, dead: false, shown: false, lv: -1, prev: -1, t0: 0 };
  }

  // What grows at (s, lat). The forest changes from place to place: thickets of spruce, stands of
  // tall pines with little under them, so that one sees in between their trunks, and mixed
  // woods. Old, thin, broken and dead trees are scattered through them all. Returns how dense
  // the trees are and the odds of each kind.
  standAt(s, lat) {
    const k = fbm2(s / 58, lat / 46, 2, this.track.seed + 19);
    const pines = smoothstep(0.02, 0.3, k), thick = smoothstep(-0.08, -0.4, k);
    return {
      pines, density: lerp(1, 0.5, pines) * lerp(1, 1.25, thick),
      odds: { pine: 0.07 + 0.55 * pines, high: 0.15 * (1 + 0.5 * pines), thin: 0.1, broken: 0.035, slim: 0.2 * (1 - 0.6 * pines), forest: (0.42 + 0.3 * thick) * (1 - 0.72 * pines) },
    };
  }
  // How open the woods are beside the trail, 0 to 1: every so often the trees stand back on one
  // side, and one sees across a small clearing into the forest behind it.
  gladeAt(s, lat) {
    const side = lat > 0 ? 9.5 : 21.5, n = noise2(s / 15, side, this.track.seed + 7), a = Math.abs(lat);
    const far = 13 + 8 * noise2(s / 21, side + 4, this.track.seed + 8);
    return smoothstep(0.02, 0.42, n) * (1 - smoothstep(far, far + 5, a));
  }

  // Scatter trees on a jittered grid keyed to absolute cells, so sections share no cells and
  // the forest has no seams. Trees near the trail are kept short enough that their lowest
  // branches stay off it, which also puts the smaller trees in front; those with bare trunks may
  // stand beside it at any height.
  scatterTrees(seed = this.track.seed) {
    const T = this.track, kit = this.kit, out = [];
    const bands = [
      { cs: 4, cl: 3.6, a0: 0, a1: 28.8, lod: 'hi' },
      { cs: 6, cl: 6, a0: 28.8, a1: 70.8, lod: 'lo' },
      { cs: 7, cl: 6, a0: 70.8, a1: 88.8, lod: 'lo' },   // as far as the ground goes; the sky takes over from there
    ];
    for (const b of bands) {
      const i0 = Math.round(this.s0 / b.cs), i1 = Math.round(this.s1 / b.cs);
      const nl = Math.round((b.a1 - b.a0) / b.cl);
      for (let i = i0; i < i1; i++) {
        for (let side = -1; side <= 1; side += 2) {
          for (let k = 0; k < nl; k++) {
            const key = (side > 0 ? k : -1 - k) * 16 + b.cs;   // b.cs tells the bands apart
            const h = (n) => hash2(i, key * 16 + n, seed);
            const s = (i + 0.1 + 0.8 * h(0)) * b.cs;
            const a = b.a0 + (k + 0.1 + 0.8 * h(1)) * b.cl;
            const st = T.styleAt(s);
            const clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
            if (a < clear) continue;
            const patch = fbm2(s / 45, (side * a) / 45, 2, seed + 5), stand = this.standAt(s, side * a);
            const p = st.density * smoothstep(clear, clear + 4, a) * clamp(0.62 + 0.75 * patch, 0.06, 1) * stand.density * (1 - 0.94 * this.gladeAt(s, side * a));
            if (h(2) > p) continue;
            let pickAt = h(9) * Object.values(stand.odds).reduce((x, y) => x + y, 0), kind = 'forest';
            for (const [name, odd] of Object.entries(stand.odds)) { if ((pickAt -= odd) <= 0) { kind = name; break; } }
            const wf = 0.85 + 0.3 * h(4), tall = kind === 'pine' || kind === 'high';
            let H;
            if (tall) H = lerp(11, 18.5, h(3));
            else {
              const list = kit.trees[kind], width = Math.min(1, list[0].o.width);
              H = a < clear + 7 ? lerp(3.5, 11, Math.pow(h(3), 0.8)) : lerp(6, 17, h(3));
              H = Math.min(H * (kind === 'slim' ? 1.12 : 1), (a - st.trailHalf - 0.8) / (0.33 * wf * width));
              if (H < 1.2) continue;
              if (H < 3 || (kind !== 'slim' && H < 5)) kind = H < 2.8 ? 'sapling' : 'forest';
            }
            const list = kit.trees[kind];
            const v = list[Math.floor(h(6) * list.length) % list.length];
            const lean = 0.03 * h(8) + (h(10) < 0.08 ? 0.07 * h(11) : 0);
            out.push(this.treeItem(s, side * a, H, wf, h(5) * TAU, v, b.lod, 'plain', 0.85 + 0.25 * h(7), lean));
          }
        }
      }
    }
    // young firs along the trail edge, and out in the clearings
    const i0 = Math.round(this.s0 / 3), i1 = Math.round(this.s1 / 3);
    for (let i = i0; i < i1; i++) {
      for (let side = -1; side <= 1; side += 2) {
        for (let k = 0; k < 2; k++) {
          const h = (n) => hash2(i, side * 97 + k * 331 + n, seed + 3);
          const s = (i + h(0)) * 3, st = T.styleAt(s);
          const clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
          const a = clear - 0.6 + h(2) * (k ? 15 : 3.5);
          if (h(1) > (k ? 0.34 * this.gladeAt(s, side * a) : 0.2) * st.density) continue;
          const wf = 0.9 + 0.3 * h(4);
          const H = Math.min(0.7 + h(3) ** 1.5 * (k ? 3 : 2.1), (a - st.trailHalf - 0.3) / (0.36 * wf));
          if (H < 0.5) continue;
          const v = kit.trees.sapling[Math.floor(h(5) * 2) % 2];
          out.push(this.treeItem(s, side * a, H, wf, h(6) * TAU, v, 'hi', 'plain', 0.9 + 0.2 * h(7), 0.06 * h(8)));
        }
      }
    }
    return out;
  }

  // What grows, stands and lies between the trees: shrubs of several kinds, thickest along the
  // edge of the trail, tufts of dead grass, boulders with smaller ones around them, stumps, fallen
  // trunks, dead trees, and loose groups of birches. They take the baked light but are too thin
  // to cast shadows in it.
  scatterFlora(items, seed = this.track.seed) {
    const T = this.track, F = this.kit.flora, sets = new Map(), c = new THREE.Color();
    const push = (geo, m, shade, flex) => {
      if (!sets.has(geo)) sets.set(geo, []);
      sets.get(geo).push([m, shade, flex]);
    };
    const put = (list, h, s, lat, size, sy, rot, shade, sink, flex, lean = 0) => {
      T.worldAt(s, lat, w);
      q.setFromAxisAngle(UP, rot);
      if (lean) q.premultiply(qLean.setFromAxisAngle(axis.set(Math.cos(rot * 2.3), 0, Math.sin(rot * 2.3)), lean));
      push(list[Math.floor(h * list.length) % list.length], new THREE.Matrix4().compose(new THREE.Vector3(w.x - this.ox, w.y - sink, w.z - this.oz), q, sc.set(size, sy, size)), shade, flex);
    };
    // is there room for something of radius rad here, clear of the trees' lower branches?
    const solid = this.zones.slice();
    const free = (s, lat, rad, tuck) => !items.some((it) => !it.dead && Math.hypot(it.s - s, it.lat - lat) < it.low * tuck + rad)
      && !solid.some((o) => Math.hypot(o[0] - s, o[1] - lat) < o[2] + rad * 0.6);
    const i0 = Math.round(this.s0 / 2), i1 = Math.round(this.s1 / 2);
    for (let i = i0; i < i1; i++) {
      for (let side = -1; side <= 1; side += 2) {
        const h = (n) => hash2(i, side * 211 + n, seed + 61);
        const s = (i + h(40)) * 2, st = T.styleAt(s), clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
        // boulders, the big ones with smaller ones broken off around them
        if (h(41) < 0.09 * st.density) {
          const size = 0.45 + 1.7 * h(42) ** 2.2, a = clear - 0.8 + size * 0.55 + h(43) * 9;
          if (free(s, side * a, size * 0.4, 0.7)) {
            const n = size > 0.8 ? 1 + Math.floor(h(47) * 3) : h(47) < 0.4 ? 1 : 0;
            for (let k = 0; k <= n; k++) {
              const z = k ? size * (0.22 + 0.3 * h(130 + k)) : size, th = h(134 + k) * TAU, d = k ? size * 0.5 + z * (0.3 + 0.5 * h(138 + k)) : 0;
              const s2 = s + Math.cos(th) * d, a2 = a + Math.sin(th) * d;
              if (k && a2 < clear - 0.9) continue;
              put(F.boulder, h(44 + k * 5), s2, side * a2, z, z * (0.85 + 0.35 * h(45 + k * 5)), h(46 + k * 5) * TAU, 1, z * 0.14, 0, 0.2 * h(142 + k));
              this.piles.push({ kind: 'boulder', s: s2, lat: side * a2, size: z });
              solid.push([s2, side * a2, z * 0.45]);
            }
          }
        }
        // stumps
        if (h(60) < 0.05 * st.density) {
          const a = clear + 0.1 + h(61) ** 1.5 * 12, size = 0.45 + 0.5 * h(62);
          if (free(s, side * a, size * 0.5, 0.9)) {
            put(F.stump, h(63), s, side * a, size, size * (0.6 + 0.6 * h(64)), h(65) * TAU, 1, 0.02, 0, 0.1 * h(66));
            this.piles.push({ kind: 'stump', s, lat: side * a, size });
            solid.push([s, side * a, size * 0.5]);
          }
        }
        // fallen trunks, lying more or less along the trail
        if (h(70) < 0.032 * st.density) {
          const L = 4 + 5 * h(71), turn = (h(72) - 0.5) * 1.7 + (h(73) < 0.5 ? Math.PI : 0), ds = Math.cos(turn) * L / 2, da = Math.sin(turn) * L / 2;
          const a = clear + 0.5 + Math.abs(da) + h(74) * 9;
          const end = (k) => [s + ds * k, side * a + da * k];
          if ([-1, -0.5, 0, 0.5, 1].every((k) => free(...end(k), 0.25, 0.75))) {
            const P = [-1, 1].map((k) => { T.worldAt(...end(k), w); return new THREE.Vector3(w.x - this.ox, w.y, w.z - this.oz); });
            T.worldAt(s, side * a, w);
            const dir = P[1].clone().sub(P[0]).normalize(), z = new THREE.Vector3().crossVectors(dir, UP).normalize(), y = new THREE.Vector3().crossVectors(z, dir);
            const mid = P[0].add(P[1]).multiplyScalar(0.5);
            mid.y = Math.max(mid.y, w.y - 0.05) - 0.015 * L * h(75);
            const m = new THREE.Matrix4().makeBasis(dir, y, z).scale(sc.set(L, L, L)).setPosition(mid);
            push(F.log[Math.floor(h(76) * 3) % 3], m, 1, 0);
            for (let k = -0.9; k <= 0.9; k += 0.45) { const [ls, ll] = end(k); this.piles.push({ kind: 'log', s: ls, lat: ll, size: L * 0.07 }); solid.push([ls, ll, L * 0.12]); }
          }
        }
        // dead trees still standing
        if (h(80) < 0.05 * st.density) {
          const a = clear + 0.6 + h(81) * 18, H = 4 + 6.5 * h(82);
          if (free(s, side * a, 0.4, 0.8)) {
            put(F.snag, h(83), s, side * a, H, H, h(84) * TAU, 1, 0.1, 0.35, 0.02 + 0.12 * h(85) ** 2);
            this.piles.push({ kind: 'post', s, lat: side * a, size: 1, r: 0.026 * H });
            solid.push([s, side * a, 0.3]);
          }
        }
        if (h(50) < 0.30 * st.density * smoothstep(0.0, 0.35, fbm2(s / 30, side * 5, 2, seed + 83) + 0.12)) {
          const a = clear + 0.6 + h(51) ** 1.4 * 22, H = 7 + 7 * h(52);
          if (free(s, side * a, 0.3, 0.55)) {
            put(F.birch, h(53), s, side * a, H, H, h(54) * TAU, 0.9 + 0.2 * h(55), 0.15, 1.5);
            this.piles.push({ kind: 'post', s, lat: side * a, size: 1, r: 0.013 * H });
          }
        }
        for (let k = 0; k < 4; k++) {
          const s = (i + h(k * 9)) * 2, st = T.styleAt(s), clear = Math.max(st.trailHalf + 1.7, st.clearHalf);
          const a = clear - 0.7 + h(k * 9 + 1) * [3, 8, 18, 7][k], lat = side * a;
          const thick = 0.45 + 1.0 * fbm2(s / 16, lat / 16, 2, seed + 71);
          if (h(k * 9 + 2) > thick * st.density) continue;
          // each patch of ground favours one kind over the others
          const n = fbm2(s / 11, lat / 11 + 40, 2, seed + 73) + 0.5 * (h(k * 9 + 8) - 0.5), kind = n > 0.24 ? 'grass' : n > 0.0 ? 'snowBush' : n > -0.27 || h(k + 120) < 0.55 ? 'shrub' : 'berry';
          const big = { grass: 0.65, snowBush: 0.95, shrub: 0.9, berry: 1.15 }[kind];
          const size = Math.min((0.7 + 1.3 * h(k * 9 + 3) ** 1.6) * big, (a - st.trailHalf) * 0.85);
          if (size < 0.3 || !free(s, lat, 0.2 * size, 0.8)) continue;
          const count = kind === 'grass' ? 1 + Math.floor(h(k + 124) * 3) : 1;
          for (let g = 0; g < count; g++) {
            const s2 = s + (g ? (h(150 + k * 6 + g) - 0.5) * 0.9 : 0), l2 = lat + (g ? side * h(170 + k * 6 + g) * 0.6 : 0);
            put(F[kind], h(k * 9 + 4 + g * 7), s2, l2, size * (1 - 0.2 * g), size * (1 - 0.2 * g) * (0.75 + 0.35 * h(k * 9 + 5)), h(k * 9 + 6 + g) * TAU, 0.85 + 0.35 * h(k * 9 + 7), kind === 'snowBush' ? 0.08 * size : 0.04, kind === 'snowBush' ? 1 : 2.2);
          }
          this.piles.push({ kind: 'shrub', s, lat, size: kind === 'grass' ? size * 0.5 : size });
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
    for (const it of items) if (!it.dead) this.piles.push({ kind: 'tree', s: it.s, lat: it.lat, size: it.girth });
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
      const lods = it0.v.geos.map(mk);
      this.treeSets.push({ list, lods, was: lods.map(() => []), new: lods.map(() => Infinity) });
    }
    this.lodT = -1;
    this.sorted = 0;
    this.updaters.push((t, cam) => this.cullTrees(t, cam));
  }

  // A tree that changes level dissolves from the old geometry to the new over LOD_XF seconds:
  // for that time it is drawn at both levels, with complementary patterns of dropped pixels
  // (see the tree shader in kit.js). The instance colour carries this: red is the tree's shade,
  // green when the change began (on the clock in uLodNow), and blue whether this copy is
  // steady (0), coming in (1) or going out (2).
  cullTrees(_t, cam) {
    const t = performance.now() / 1000;   // wall time, so it keeps up while the walk is paused
    if (t - this.lodT < LOD_EVERY || !this.group.visible) return;
    this.lodT = t;
    // the sections take turns, rather than all at once in one frame
    if (!this.sorted++) this.lodT -= LOD_EVERY * ((this.s0 * 0.0137) % 1);
    const now = this.kit.U.uLodNow.value;
    cam.updateMatrixWorld();
    pv.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frustum.setFromProjectionMatrix(pv);
    cp.copy(cam.position).sub(this.group.position);
    const gp = this.group.position;
    // the rest of what stands in the snow dissolves at the same distance as the trees; what is
    // wholly beyond it need not be drawn
    if (!this.rest) {
      const M = this.mats, trees = new Set(this.treeSets.flatMap((set) => set.lods));
      this.rest = this.group.children.filter((m) => m.isInstancedMesh && !trees.has(m) && [M.flora, M.tree, M.treeLit].includes(m.material));
      for (const m of this.rest) if (!m.boundingSphere) m.computeBoundingSphere();
    }
    for (const m of this.rest) m.visible = m.boundingSphere.center.distanceTo(cp) - m.boundingSphere.radius < LOD_FAR;
    for (const set of this.treeSets) {
      const n = set.lods.map(() => 0), near = set.lods.map(() => LOD_FAR);
      // only what has changed since the last sort is sent to the graphics card
      const put = (it, l, mode) => {
        const m = set.lods[l], i = n[l]++, was = (set.was[l][i] ??= {});
        near[l] = Math.min(near[l], it.d);
        const t0 = mode ? it.t0 : 0;
        if (was.it === it && was.mode === mode && was.t0 === t0) return;
        was.it = it; was.mode = mode; was.t0 = t0;
        m.setMatrixAt(i, it.m);
        m.setColorAt(i, cc.setRGB(it.shade, t0, mode));
        set.new[l] = Math.min(set.new[l], i);
      };
      for (const it of set.list) {
        const d = it.d = it.c.distanceTo(cp);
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
        m.visible = n[l] > 0;
        m.renderOrder = 0.1 + near[l] / 1000;   // nearest first, so that they hide the rest before it is shaded
        const from = set.new[l];
        if (from >= n[l]) return;
        set.new[l] = Infinity;
        for (const [a, k] of [[m.instanceMatrix, 16], [m.instanceColor, 3]]) { a.addUpdateRange(from * k, (n[l] - from) * k); a.needsUpdate = true; }
      });
    }
  }
}
