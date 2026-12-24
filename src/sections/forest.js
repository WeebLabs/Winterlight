import { Section } from './base.js';
import { Decor, WARM, CLASSIC } from '../world/decor.js';
import { addLandmark } from './landmarks.js';
import { rng, pick, TAU } from '../util.js';

/*
  A stretch of forest trail, sparsely dressed for Christmas:
  - now and then a fully decorated tree close to the trail, lit with warm-white bulbs,
    ornaments and a star, sometimes with a second one glowing deeper in the woods;
  - small lit trees far back in the woods, seen through gaps;
  - strings of lights hung between trailside trees, often in short chains, and now and then
    one strung across the trail overhead;
  - the odd tree with a loose garland of lights wound up it.
  How much decoration there is follows the blended style's `decor`, so it thins out toward a
  village or anything else that wants a quieter approach.
*/
export class ForestSection extends Section {
  *build() {
    const T = this.track, kit = this.kit;
    const r = rng(this.spec.seed);
    const items = this.scatterTrees();
    const decor = new Decor(this, r);
    const live = () => items.filter((it) => !it.dead);

    yield;
    /* ---- a place worth stopping for ---- */
    if (this.spec.mark) addLandmark(this, decor, items, this.spec.mark, r);

    yield;
    /* ---- decorated trees ---- */
    const want = [r() < 0.8, r() < 0.3];
    want.forEach((on, k) => {
      if (!on) return;
      const s = this.s0 + 15 + r() * (this.length - 30);
      const st = T.styleAt(s);
      if (st.decor < 0.5) return;
      const side = r() < 0.5 ? -1 : 1;
      const H = 6.5 + r() * 3, wf = 0.95 + r() * 0.12;
      const a = Math.max(st.trailHalf, st.clearHalf) + 0.6 + 0.31 * H * wf + (k ? 9 + r() * 10 : 1 + r() * 2.5);
      const lat = side * a, room = 0.36 * H * wf;
      if (this.zones.some(([zs, zl, q]) => Math.hypot(zs - s, zl - lat) < q + room)) return;
      // make room, and clear the view to it from the trail
      for (const it of items) {
        if (it.dead) continue;
        const ds = it.s - s, dl = it.lat - lat, need = room + it.low * 0.9 + 0.3;
        if (ds * ds + dl * dl < need * need) it.dead = true;
        else if (Math.sign(it.lat) === side && Math.abs(it.lat) < a && Math.abs(ds) < room + it.low) it.dead = true;
      }
      const it = this.treeItem(s, lat, H, wf, r() * TAU, pick(r, kit.trees.showy), 'hi', 'lit', 1);
      it.used = true;
      items.push(it);
      const how = r();
      decor.christmasTree(it, false, how < 0.62 ? 'warm' : how < 0.76 ? 'candle' : how < 0.89 ? 'mini' : 'c9');
    });

    yield;
    /* ---- a small tree lit far back in the woods, where there is a gap to see it through ---- */
    for (let k = 0; k < 2; k++) {
      let best = null;
      for (let n = 0; n < 14; n++) {
        const s = this.s0 + 8 + r() * (this.length - 16), side = r() < 0.5 ? -1 : 1, a = 15 + r() * 22, H = 3 + r() * 2.5;
        if (T.styleAt(s).decor < 0.5 || a < T.clearAt(s) + 8 || this.zones.some(([zs, zl, q]) => Math.hypot(zs - s, zl - side * a) < q + 2)) continue;
        // the trees standing between it and someone coming up the trail, 8 to 26 m short of it
        const block = [];
        for (const it of items) {
          if (it.dead || it.used) continue;
          const near = Math.hypot(it.s - s, it.lat - side * a) < it.low + 0.33 * H;
          let hides = near ? 9 : 0;
          for (const back of [8, 14, 20, 26]) {
            const f = it.lat / (side * a), at = s - back * (1 - f);
            if (f > 0.03 && f < 1 && Math.abs(it.s - at) < Math.max(0.3, it.low * 0.8)) hides++;
          }
          if (hides) block.push([hides, it]);
        }
        const cost = block.reduce((x, b) => x + Math.min(b[0], 4), 0);
        if (!best || cost < best.cost) best = { cost, s, lat: side * a, H, block };
      }
      if (!best || best.cost > 16) continue;
      for (const [n, it] of best.block) if (n > 1) it.dead = true;
      const it = this.treeItem(best.s, best.lat, best.H, 1, r() * TAU, pick(r, kit.trees.showy), 'hi', 'lit', 1);
      it.used = true;
      items.push(it);
      decor.christmasTree(it, true);
    }

    yield;
    /* ---- strings of lights between trailside trees ---- */
    for (const side of [-1, 1]) {
      const near = live()
        .filter((it) => !it.used && Math.sign(it.lat) === side && it.H >= 3.2 && Math.abs(it.lat) < T.clearAt(it.s) + 7)
        .sort((a, b) => a.s - b.s);
      let chain = false, set = WARM;
      for (let i = 0; i + 1 < near.length; i++) {
        const A = near[i], B = near[i + 1];
        const d = A.pos.distanceTo(B.pos);
        if (d < 2.5 || d > 13 || r() > (chain ? 0.65 : 0.36) * T.styleAt(A.s).decor) { chain = false; continue; }
        if (!chain) set = r() < 0.2 ? CLASSIC : WARM;
        decor.span(decor.anchor(A, B.pos, 1.9 + r() * 1.1), A, decor.anchor(B, A.pos, 1.9 + r() * 1.1), B, 0.08 + r() * 0.06, set);
        chain = true;
      }
    }

    yield;
    /* ---- a string across the trail overhead ---- */
    const nOver = (r() < 0.8 ? 1 : 0) + (r() < 0.3 ? 1 : 0);
    for (let k = 0; k < nOver; k++) {
      const s = this.s0 + 10 + r() * (this.length - 20);
      if (T.styleAt(s).decor < 0.5) continue;
      const best = (side) => {
        let bi = null, bd = 1e9;
        for (const it of live()) {
          if (it.used || Math.sign(it.lat) !== side || it.H < 4.5 || Math.abs(it.lat) > T.clearAt(it.s) + 7) continue;
          const d = Math.abs(it.s - s);
          if (d < 9 && d < bd) { bd = d; bi = it; }
        }
        return bi;
      };
      const L = best(1), R = best(-1);
      if (!L || !R) continue;
      const A = decor.anchor(L, R.pos, 3.5 + r() * 0.7), B = decor.anchor(R, L.pos, 3.5 + r() * 0.7);
      const sag = 0.05 + r() * 0.04, low = Math.min(A.y, B.y) - sag * A.distanceTo(B);
      if (low - T.groundH((L.s + R.s) / 2, 0) < 2.6) continue;
      decor.span(A, L, B, R, sag);
    }

    yield;
    /* ---- garlands ---- */
    for (const it of live()) {
      if (it.used || it.v.o.base > 0.14 || it.H < 1.4 || it.H > 10 || Math.abs(it.lat) > T.clearAt(it.s) + 9) continue;
      if (r() < 0.17 * T.styleAt(it.s).decor) {
        it.used = true;
        decor.garland(it, r() < 0.2 ? CLASSIC : WARM);
      }
    }

    yield;
    /* ---- a lantern on a post beside the trail ---- */
    for (let k = 0; k < 2; k++) {
      const s = this.s0 + 12 + (k + r()) * (this.length - 24) / 2, st = T.styleAt(s);
      if (r() > (k ? 0.45 : 0.75) * st.decor) continue;
      const lat = (r() < 0.5 ? -1 : 1) * (st.trailHalf + 0.75 + r() * 0.4);
      if (!this.zones.some(([zs, zl, q]) => Math.hypot(zs - s, zl - lat) < q + 0.4)) decor.lantern(s, lat);
    }

    yield;
    this.scatterFlora(items);
    this.items = items;
    yield;
    this.addTrees(items);
    yield;
    decor.finish();
  }
}
