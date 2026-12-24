import * as THREE from 'three';
import { Section } from './base.js';
import { Decor, WARM, CLASSIC, FEAST, POST } from '../world/decor.js';
import { rng, pick, TAU } from '../util.js';

// the highest point of a shape near (x, z)
function topOf(geo, x, z) {
  const p = geo.attributes.position;
  let y = 0;
  for (let i = 0; i < p.count; i++) if (Math.abs(p.getX(i) - x) < 0.14 && Math.abs(p.getZ(i) - z) < 0.09) y = Math.max(y, p.getY(i));
  return y;
}

/*
  A village: a street of houses either side of a wider road, with a square halfway along it.

  Its style (sections/index.js) already gives it the wider, straighter, flatter road and a
  clearing about 32 m either side, blended in and out over 30 m at each seam. build() fills that:
  - an arch over the road at each end;
  - houses in two loose rows, no two neighbours alike, each with its path, its fence and often a lit tree
    or a snowman in front, and strings of old coloured C9 bulbs or warm-white ones along the eaves;
  - the square: the church on one side, and on the other a great tree hung with coloured lights, with market
    stalls, a well and a bandstand around it;
  - street lamps, and strings of lights over the road.
*/
export class VillageSection extends Section {
  *build() {
    const T = this.track, kit = this.kit, K = kit.things, r = rng(this.spec.seed), decor = new Decor(this, r);
    const items = this.scatterTrees(), S = (x) => this.s0 + x, side = r() < 0.5 ? 1 : -1, L = this.length;
    const taken = [];   // [s, lat, radius] of what stands so far
    const free = (s, lat, q) => !taken.some((o) => Math.hypot(o[0] - s, o[1] - lat) < o[2] + q);
    const take = (s, lat, q) => { taken.push([s, lat, q]); this.zones.push([s, lat, q]); };
    const tree = (s, lat, H, style = null) => {
      const it = this.treeItem(s, lat, H, 0.95 + 0.15 * r(), r() * TAU, pick(r, style ? kit.trees.showy : kit.trees.forest), 'hi', style ? 'lit' : 'plain', 0.9 + 0.2 * r());
      it.used = true;
      items.push(it);
      take(s, lat, 0.33 * H);
      if (style) decor.christmasTree(it, false, style);
      return it;
    };

    yield;
    /* ---- the ends of the village ---- */
    for (const x of [16, L - 16]) {
      const gm = decor.prop(K.gate, S(x), 0.001, { turn: Math.PI / 2, lights: CLASSIC, y: T.groundH(S(x), 4.9) - 0.05 });
      for (const g of [-1, 1]) take(S(x), g * 4.9, 0.8);
      // an owl might sit on its ridge, to one side
      const off = (r() < 0.5 ? -1 : 1) * (1.3 + 1.2 * r()), c = T.sample(S(x)), top = new THREE.Vector3(off, topOf(K.gate.geo, off, 0), 0).applyMatrix4(gm);
      this.perches.push({ p: top, yaw: Math.atan2(c.dz, -c.dx), s: S(x), lat: 0, arch: true });
    }
    decor.prop(K.signpost, S(9), side * (T.styleAt(S(9)).trailHalf + 1.3), { turn: 0.9, pile: 'post' });

    yield;
    /* ---- the square ---- */
    const mid = S(L / 2 + 4), A = side, B = -side;
    // the church stands with its tower to the road
    const tower = new THREE.Vector3().setFromMatrixPosition(decor.prop(K.church, mid + 3, A * 15.5, { turn: 0.12, lights: null, pile: 'post' }));
    this.piles.push({ kind: 'house', s: mid + 3, lat: A * 21, y: T.groundH(mid + 3, A * 15.5), hw: 3.6, hd: 8, ct: 1, st: 0.0, g: A, size: 1 });
    this.piles.push({ kind: 'path', s: mid + 2.6, lat: A * 13, s1: mid + 1.4, lat1: A * 3.4 });
    for (const d of [0, 5, 10, 15]) take(mid + 3, A * (15.5 + d), 5);
    take(mid + 2, A * 9, 3);
    for (let k = 0; k < 6; k++) for (const g of [-1, 1]) decor.iceLantern(mid + 2 - 0.2 * (6 - k) + g * 1.15, A * (4.6 + k * 1.35));
    // the great tree
    tree(mid, B * 11.5, 11.5, 'c9');
    for (let k = 0; k < 3; k++) decor.prop(K.parcels[k], mid - 2.6 + 2.2 * k - (k === 1 ? 0.2 : 0), B * (7.9 - (k === 1 ? 0.6 : 0)), { turn: 0.3 * (1 - k) });
    // stalls around it
    [[-9.5, 7.4, 0.35], [-6.2, 13.5, 0.9], [8.6, 7.6, -0.2], [12.6, 8.6, 0.1]].forEach(([x, a, turn], k) => {
      decor.prop(K.stall[k % 3], mid + x, B * a, { turn, lights: k % 2 ? CLASSIC : WARM, mini: k % 2 === 1, pile: 'shrub' });
      take(mid + x, B * a, 2.2);
    });
    decor.prop(K.well, mid - 10.5, A * 7.6, { turn: 0.5, pile: 'shrub' }); take(mid - 10.5, A * 7.6, 1.8);
    decor.prop(K.sleigh, mid - 4.6, A * 6.1, { turn: 0.5 }); take(mid - 4.6, A * 6.1, 1.8);

    yield;
    /* ---- houses ---- */
    const rails = [];   // [s, side] of the middle of each length of fence
    let last = -1;
    const house = (s, lat, turn, far) => {
      let k = Math.floor(r() * K.house.length);
      if (k === last) k = (k + 1) % K.house.length;
      last = k;
      const H = K.house[k], q = Math.hypot(...H.size) + 0.4;
      if (!free(s, lat, q * 0.9)) return null;
      const roll = r(), lights = roll < 0.55 ? CLASSIC : roll < 0.65 ? FEAST : roll < 0.92 ? WARM : null;
      decor.prop(H, s, lat, { turn, lights, edges: far ? [1, 2, 3] : null, pile: 'house' });
      take(s, lat, q);
      return H;
    };
    for (const g of [-1, 1]) {
      for (let x = 27 + (g > 0 ? 0 : 5); x < L - 20; x += 13.5 + 2.5 * r()) {
        const s = S(x), a = 11 + 1.8 * r(), H = house(s, g * a, 0.05 + 0.22 * r(), false);
        if (!H) continue;
        const f = a - H.size[1];
        this.piles.push({ kind: 'path', s: s - 0.3, lat: g * (f - 0.6), s1: s - 0.9, lat1: g * 3.3 });
        // a fence with a gap for the path
        const posts = new Set();
        if (r() < 0.75) for (const e of [-1, 1]) for (let j = 0; j < 2; j++) {
          const d = e * (2.7 + 3 * j), at = s - 0.7 + d;
          if (!free(at, g * 5.5, 0.5)) continue;
          const len = pick(r, K.fence);
          if (rails.some(([s1, g1]) => g1 === g && Math.abs(s1 - at) < 2.9)) continue;   // the next house's fence is there
          rails.push([at, g]);
          decor.prop(len, at, g * 5.5);
          for (const k of [-1.5, 1.5]) posts.add(d + k);
        }
        // a post at every joint and at both ends
        for (const d of posts) decor.prop(K.fencePost[Math.abs(Math.round(d * 2 + x)) % 3], s - 0.7 + d, g * 5.5, { pile: 'post' });
        const yard = r(), e = r() < 0.5 ? -1 : 1, at = s + e * (2.8 + r()), b = g * 7.0;
        if (yard < 0.5) { if (free(at, b, 0.8)) tree(at, b, 2.3 + 1.2 * r(), pick(r, ['mini', 'c9', 'warm', 'candle'])); }
        else if (yard < 0.8 && free(at, b, 0.8)) { decor.prop(pick(r, K.snowman), at, b, { turn: 0.5 }); take(at, b, 0.8); }
        if (r() < 0.4 && free(s - e * (H.size[0] + 1.5), g * (a - 0.5), 1)) { decor.prop(K.woodpile, s - e * (H.size[0] + 1.5), g * (a - 0.5), { turn: 0.2, pile: 'shrub' }); take(s - e * (H.size[0] + 1.5), g * (a - 0.5), 1); }
      }
      for (let x = 22 + 10 * r(); x < L - 18; x += 17 + 7 * r()) house(S(x), g * (23 + 4 * r()), 0.5 * (r() - 0.3), true);
    }

    yield;
    /* ---- the road: lamps, and lights strung across it from house to house ---- */
    for (let x = 24, g = side; x < L - 18; x += 15.5, g = -g) { const s = S(x + 2 * r()); if (free(s, g * 4.5, 0.3)) decor.lantern(s, g * 4.5, true); }
    for (let x = 34, k = 0; x < L - 26; x += 14 + 5 * r(), k++) {
      const s = S(x), P = [-1, 1].map((g) => { const w = T.worldAt(s + g * 0.8, g * 4.75); return new THREE.Vector3(w.x - this.ox, w.y + 4.3, w.z - this.oz); });
      if (!free(s - 0.8, -4.75, 0.2) || !free(s + 0.8, 4.75, 0.2)) continue;
      P.forEach((p, i) => { decor.pole(s + (i ? 0.8 : -0.8), i ? 4.75 : -4.75, 4.45); });
      decor.span(P[0], POST, P[1], POST, 0.075, k % 3 === 1 ? WARM : CLASSIC, 0.2);
    }

    yield;
    /* ---- trees among the houses and behind them ---- */
    for (let k = 0; k < 90; k++) {
      const g = r() < 0.5 ? -1 : 1, s = S(6 + r() * (L - 12)), a = 9 + 25 * r() ** 0.8, H = 3 + 9 * r() * Math.min(1, a / 22);
      if (T.styleAt(s).clearHalf < 14 || !free(s, g * a, 0.33 * H + 0.3)) continue;
      tree(s, g * a, H);
    }
    for (let k = 0; k < 60; k++) {
      const s = S(4 + r() * (L - 8)), lat = (r() < 0.5 ? -1 : 1) * (6.2 + 18 * r()), z = 0.5 + 0.8 * r();
      if (!free(s, lat, 0.4)) continue;
      const w = T.worldAt(s, lat);
      decor.put(pick(r, kit.flora[pick(r, ['shrub', 'snowBush', 'snowBush', 'berry', 'grass'])]), 'flora', new THREE.Matrix4().makeRotationY(r() * TAU).scale(new THREE.Vector3(z, z, z)).setPosition(w.x - this.ox, w.y - 0.05, w.z - this.oz));
      this.piles.push({ kind: 'shrub', s, lat, size: z });
    }
    this.voices.push({ kind: 'bell', p: new THREE.Vector3(tower.x, tower.y + 10, tower.z) });

    for (const it of items) if (!it.dead && !it.used && !free(it.s, it.lat, it.low * 0.8)) it.dead = true;
    yield;
    this.scatterFlora(items);
    this.items = items;
    yield;
    this.addTrees(items);
    yield;
    decor.finish();
  }
}
