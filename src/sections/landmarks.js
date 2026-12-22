import * as THREE from 'three';
import { Shape, V } from '../world/shape.js';
import { ICE } from '../world/props.js';
import { WARM, CLASSIC } from '../world/decor.js';
import { pick, TAU } from '../util.js';

/*
  Places worth stopping for along the forest trail. The track's plan says which kind a section has
  and where (Track.nextSpec): mark is { kind, s, side }. Each clears the trees it needs to and
  dresses the place.
*/
export function addLandmark(sec, decor, items, mark, r) {
  KINDS[mark.kind]?.(sec, decor, items, mark, r, sec.kit.things, sec.track.styleAt(mark.s).trailHalf);
}

const firTree = (sec, items, s, lat, H, r) => {
  const it = sec.treeItem(s, lat, H, 1, r() * TAU, pick(r, sec.kit.trees.showy), 'hi', 'lit', 1);
  it.used = true;
  items.push(it);
  return it;
};

const KINDS = {
  // the trail lined with candles in lanterns of ice
  candles(sec, decor, items, { s }, r, K, half) {
    for (let k = -9; k <= 9; k++) for (const g of [-1, 1]) {
      if (r() < 0.08) continue;
      const lat = g * (half + 0.62 + 0.22 * r()), at = s + (k + (g > 0 ? 0.5 : 0)) * 2.1 + 0.4 * (r() - 0.5);
      decor.iceLantern(at, lat);
      sec.zones.push([at, lat, 0.45]);
    }
  },

  // a woodcutter's cabin with a fire in the hearth
  cabin(sec, decor, items, { s, side }, r, K, half) {
    const lat = side * 11.5, turn = 0.5;
    sec.makeRoom(items, s, lat, 5.6);
    sec.zones.push([s - 4, side * 6.5, 2.2], [s, side * 6, 2]);
    decor.prop(K.cabin, s, lat, { turn, lights: r() < 0.6 ? CLASSIC : WARM, edges: [1, 2, 3], pile: 'house' });
    decor.prop(K.woodpile, s + 3.9, side * 8.2, { turn: 0.5, pile: 'shrub' });
    decor.prop(pick(r, K.snowman), s - 4.6, side * 6.4, { turn: 0.6 });
    decor.prop(K.sleigh, s - 6.4, side * 10.5, { turn: 0.9 });
    sec.zones.push([s - 6.4, side * 10.5, 1.8]);
    sec.piles.push({ kind: 'path', s: s - 1.9, lat: side * 8.4, s1: s - 3.2, lat1: side * (half + 0.2) });
    const it = firTree(sec, items, s + 5.6, side * 7.4, 3.6, r);
    decor.christmasTree(it, false, 'c9');
    for (const [a, b] of [[-3.7, half + 0.8], [-2.5, half + 0.8]]) decor.iceLantern(s + a, side * b);
  },

  // a stone bridge over a frozen brook
  bridge(sec, decor, items, mark, r, K) {
    const T = sec.track, c = T.sample(mark.s), P = new Shape();
    for (let a = 2; a < 46; a += 1.6) for (const g of [-1, 1]) {
      const at = T.brookS(mark, g * a);
      sec.zones.push([at, g * a, 2.0]);
      for (const it of items) if (!it.dead && Math.hypot(it.s - at, it.lat - g * a) < 1.9 + Math.min(it.low, 2.2)) it.dead = true;
    }
    for (const it of items) if (Math.abs(it.s - mark.s) < 6 && Math.abs(it.lat) < 4.5) it.dead = true;
    // no trees between the walker and the view up the brook, which runs away from the trail on one side
    for (const it of items) if (!it.used && it.lat * mark.side > 0 && Math.abs(it.lat) < 20 && it.s > mark.s - 12 && it.s < T.brookS(mark, it.lat)) it.dead = it.dead || it.H > 1.6;
    decor.prop(K.bridge, mark.s, 0, { lights: WARM, mini: true, y: T.elevAt(mark.s) - 0.1 });
    // the ice, about the middle of the bridge
    const o = V(c.x - sec.ox, 0, c.z - sec.oz), p = {}, up = V(0, 1, 0), dark = new THREE.Color('#0c1a26');
    for (const g of [-1, 1]) {
      const start = P.count; let n = 0;
      for (let a = 1.9; a < 46; a += 0.8, n++) for (let k = -4; k <= 4; k++) {
        const lat = g * a;
        T.sample(T.brookS(mark, lat) + k * 0.42, p);
        P.vert(V(p.x + lat * p.nx - sec.ox - o.x, T.brookBed(mark, lat) + 0.13, p.z + lat * p.nz - sec.oz - o.z), up, dark, 0, 0, Math.max(0, Math.abs(k) / 4 - 0.45) * 0.6, ICE);
      }
      P.grid(start, n, 9);
    }
    const ice = P.done();
    ice.userData = {};
    decor.put(ice, 'flora', new THREE.Matrix4().setPosition(o));
  },

  // a wayside shrine full of candles
  shrine(sec, decor, items, { s, side }, r, K, half) {
    const lat = side * (half + 1.75);
    sec.makeRoom(items, s, lat, 1.6);
    decor.prop(K.shrine, s, lat, { turn: 0.55, pile: 'shrub' });
    sec.piles.push({ kind: 'path', s: s - 0.4, lat: side * (half + 1.1), s1: s - 0.9, lat1: side * half });
    for (const [a, b] of [[-1.35, 0.9], [-1.7, 1.55], [0.75, 0.75], [-0.95, 2.35]]) decor.iceLantern(s + a, side * (half + b));
    decor.prop(K.bench, s + 3.4, side * (half + 1.5), { turn: 0.2, pile: 'shrub' });
    sec.zones.push([s + 3.4, side * (half + 1.5), 1.1]);
  },

  // a sleigh full of parcels left beside a tree
  sleigh(sec, decor, items, { s, side }, r, K, half) {
    const lat = side * (half + 2.5);
    sec.makeRoom(items, s, lat, 2.2);
    decor.prop(K.sleigh, s, lat, { turn: 0.35 });
    sec.makeRoom(items, s + 4.2, side * (half + 4.4), 2.2);
    const it = firTree(sec, items, s + 4.2, side * (half + 4.4), 5.2, r);
    decor.christmasTree(it, false, 'mini');
    decor.prop(pick(r, K.parcels), s + 2.7, side * (half + 2.7), { turn: 0.4 });
    decor.prop(K.signpost, s - 3.6, side * (half + 1.0), { turn: 0.9, pile: 'post' });
  },

  // a bandstand in a clearing, strung with coloured lights
  bandstand(sec, decor, items, { s, side }, r, K, half) {
    const lat = side * 9.5;
    sec.makeRoom(items, s, lat, 5);
    sec.zones.push([s - 3, side * 5, 2]);
    decor.prop(K.bandstand, s, lat, { turn: 0.45, lights: CLASSIC, pile: 'house' });
    sec.piles.push({ kind: 'path', s: s - 1.4, lat: side * 6.9, s1: s - 2.8, lat1: side * half });
    decor.prop(K.bench, s - 5.2, side * 6.6, { turn: 0.3, pile: 'shrub' });
    for (const [a, b, H] of [[4.6, 7.4, 3.2], [-4.8, 11.5, 4.2]]) decor.christmasTree(firTree(sec, items, s + a, side * b, H, r), false, 'warm');
  },
};
