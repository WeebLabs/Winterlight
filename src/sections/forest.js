import { Section } from './base.js';
import { Decor } from '../world/decor.js';
import { rng, pick, TAU } from '../util.js';

/*
  A stretch of forest trail, sparsely dressed for Christmas:
  - now and then a fully decorated tree close to the trail, lit with warm-white bulbs,
    ornaments and a star, sometimes with a second one glowing deeper in the woods;
  - strings of lights hung between trailside trees, often in short chains, and now and then
    one strung across the trail overhead;
  - the odd tree with a loose garland of lights wound up it.
  How much decoration there is follows the blended style's `decor`, so it thins out toward a
  village or anything else that wants a quieter approach.
*/
export class ForestSection extends Section {
  build() {
    this.buildGround();
    const T = this.track, kit = this.kit;
    const r = rng(this.spec.seed);
    const items = this.scatterTrees();
    const decor = new Decor(this, r);
    const live = () => items.filter((it) => !it.dead);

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
      // make room, and clear the view to it from the trail
      for (const it of items) {
        if (it.dead) continue;
        const ds = it.s - s, dl = it.lat - lat, need = room + 0.3 * it.H * it.wf + 0.3;
        if (ds * ds + dl * dl < need * need) it.dead = true;
        else if (Math.sign(it.lat) === side && Math.abs(it.lat) < a && Math.abs(ds) < room + 0.3 * it.H) it.dead = true;
      }
      const it = this.treeItem(s, lat, H, wf, r() * TAU, pick(r, kit.trees.showy), 'hi', 'lit', 1);
      it.used = true;
      items.push(it);
      decor.christmasTree(it);
    });

    /* ---- strings of lights between trailside trees ---- */
    for (const side of [-1, 1]) {
      const near = live()
        .filter((it) => !it.used && Math.sign(it.lat) === side && it.H >= 3.2 && Math.abs(it.lat) < T.clearAt(it.s) + 7)
        .sort((a, b) => a.s - b.s);
      let chain = false;
      for (let i = 0; i + 1 < near.length; i++) {
        const A = near[i], B = near[i + 1];
        const d = A.pos.distanceTo(B.pos);
        if (d < 2.5 || d > 9.5 || r() > (chain ? 0.65 : 0.22) * T.styleAt(A.s).decor) { chain = false; continue; }
        decor.span(decor.anchor(A, B.pos, 1.9 + r() * 1.1), decor.anchor(B, A.pos, 1.9 + r() * 1.1), 0.08 + r() * 0.06);
        chain = true;
      }
    }

    /* ---- a string across the trail overhead ---- */
    const nOver = (r() < 0.5 ? 1 : 0) + (r() < 0.15 ? 1 : 0);
    for (let k = 0; k < nOver; k++) {
      const s = this.s0 + 10 + r() * (this.length - 20);
      if (T.styleAt(s).decor < 0.5) continue;
      const best = (side) => {
        let bi = null, bd = 1e9;
        for (const it of live()) {
          if (it.used || Math.sign(it.lat) !== side || it.H < 4.5 || Math.abs(it.lat) > T.clearAt(it.s) + 5) continue;
          const d = Math.abs(it.s - s);
          if (d < 6 && d < bd) { bd = d; bi = it; }
        }
        return bi;
      };
      const L = best(1), R = best(-1);
      if (!L || !R) continue;
      const A = decor.anchor(L, R.pos, 3.5 + r() * 0.7), B = decor.anchor(R, L.pos, 3.5 + r() * 0.7);
      const sag = 0.05 + r() * 0.04, low = Math.min(A.y, B.y) - sag * A.distanceTo(B);
      if (low - T.groundH((L.s + R.s) / 2, 0) < 2.6) continue;
      decor.span(A, B, sag);
    }

    /* ---- garlands ---- */
    for (const it of live()) {
      if (it.used || it.H < 1.4 || it.H > 10 || Math.abs(it.lat) > T.clearAt(it.s) + 9) continue;
      if (r() < 0.08 * T.styleAt(it.s).decor) {
        it.used = true;
        decor.garland(it);
      }
    }

    /* ---- a lantern on a post beside the trail ---- */
    for (let k = 0; k < 2; k++) {
      const s = this.s0 + 12 + (k + r()) * (this.length - 24) / 2, st = T.styleAt(s);
      if (r() > (k ? 0.35 : 0.6) * st.decor) continue;
      decor.lantern(s, (r() < 0.5 ? -1 : 1) * (st.trailHalf + 0.75 + r() * 0.4));
    }

    this.scatterFlora(items);
    this.items = items;
    this.addTrees(items);
    decor.finish();
  }
}
