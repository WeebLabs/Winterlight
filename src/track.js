import { rng, smoothstep, lerp, noise2, fbm2 } from './util.js';
import { SECTION_TYPES } from './sections/index.js';

/*
  The track is an endless trail made of sections laid end to end along one continuous
  centreline. Distance along the trail is `s`, in metres, and `lat` is the sideways offset
  from the centreline, positive to the left.

  - The plan is the queue of section specs, decided a little ahead of where anything is built.
    Each spec names a section type (see sections/index.js), its start and its length.
  - Each type carries a style: trail width, how much the trail winds, how hilly it is, tree
    density, how wide a clearing it opens and how much it is decorated. styleAt(s) blends the
    styles of neighbouring sections over BLEND metres either side of a seam, so the path, the
    ground and the trees ease from one kind of place into the next. This is the hook the
    village interludes use: a village section only has to declare a wider road and a clearing,
    and the forest on either side makes room for it.
  - The ground and the trail are pure functions of (s, lat), so neighbouring sections meet
    without seams whatever order they are built in.
  - World positions are kept in double precision on the CPU. The scene is drawn relative to
    `shift`, which jumps to the camera every kilometre (rebasing), so the GPU never sees large
    coordinates however long the walk lasts.
*/

const DS = 0.5;          // centreline sample spacing (m)
export const BLEND = 30; // half-width of the style blend at a seam (m)
const AHEAD = 340;       // build this far ahead: a section is baked once the next one exists,
                         // so everything within ~240 m is lit (fog hides all beyond ~180 m)
const BEHIND = 30;       // drop sections once they are this far behind
const REBASE = 1000;     // move the scene origin after this many metres

function mixStyle(a, b, t) {
  const o = {};
  for (const k in a) o[k] = lerp(a[k], b[k], t);
  return o;
}

export class Track {
  constructor(kit, root, opts) {
    this.kit = kit;
    this.root = root;
    this.seed = opts.seed | 0;
    this.villages = !!opts.villages;
    const r = rng(this.seed ^ 0x2545f491);
    this.ph = Array.from({ length: 6 }, () => r() * Math.PI * 2);
    this.planR = rng(this.seed ^ 0xa5a5a5);
    this.plan = [];
    this.live = [];
    this.shift = { x: 0, z: 0 };
    this.forestRun = 0;
    this.villageAfter = opts.villageAfter ?? 3 + Math.floor(this.planR() * 3);
    // centreline samples, starting 20 m before s = 0
    this.clBase = -40;
    this.xs = [0];
    this.zs = [0];
  }

  /* ---------------- plan ---------------- */

  nextSpec() {
    const prev = this.plan[this.plan.length - 1];
    const s0 = prev ? prev.s0 + prev.length : 0;
    let type = 'forest';
    if (this.villages && this.forestRun >= this.villageAfter) type = 'village';
    if (type === 'forest') this.forestRun++;
    else { this.forestRun = 0; this.villageAfter = 3 + Math.floor(this.planR() * 3); }
    const def = SECTION_TYPES[type];
    const index = prev ? prev.index + 1 : 0;
    return {
      type, def, s0, index,
      length: def.length,
      style: def.style,
      seed: (Math.imul(index + 1, 0x9e3779b1) ^ this.seed) >>> 0,
    };
  }
  ensurePlan(s) {
    for (;;) {
      const last = this.plan[this.plan.length - 1];
      if (last && last.s0 + last.length >= s + BLEND + 1) return;
      this.plan.push(this.nextSpec());
    }
  }
  specIndexAt(s) {
    for (let i = this.plan.length - 1; i >= 0; i--) if (this.plan[i].s0 <= s) return i;
    return 0;
  }
  styleAt(s) {
    this.ensurePlan(s);
    const i = this.specIndexAt(s), cur = this.plan[i];
    const prev = this.plan[i - 1], next = this.plan[i + 1];
    if (prev && s - cur.s0 < BLEND && prev.type !== cur.type) {
      return mixStyle(prev.style, cur.style, smoothstep(cur.s0 - BLEND, cur.s0 + BLEND, s));
    }
    const e = cur.s0 + cur.length;
    if (next && e - s < BLEND && next.type !== cur.type) {
      return mixStyle(cur.style, next.style, smoothstep(e - BLEND, e + BLEND, s));
    }
    return cur.style;
  }

  /* ---------------- centreline ---------------- */

  // Heading is a bounded sum of sines, so the trail meanders without ever looping back.
  // Its tightest bend has a radius of about 115 m, well beyond the ground strip's half-width.
  headingAt(s) {
    const p = this.ph;
    return this.styleAt(s).curve *
      (0.62 * Math.sin(s / 160 + p[0]) + 0.28 * Math.sin(s / 71 + p[1]) + 0.1 * Math.sin(s / 37 + p[2]));
  }
  elevAt(s) {
    const p = this.ph;
    return this.styleAt(s).elev * (1.5 * Math.sin(s / 97 + p[3]) + 0.6 * Math.sin(s / 41 + p[4]));
  }
  ensureCL(s) {
    this.ensurePlan(s);
    let n = this.clBase + this.xs.length - 1;
    while (n * DS < s) {
      const h = this.headingAt((n + 0.5) * DS);
      this.xs.push(this.xs[this.xs.length - 1] + DS * Math.sin(h));
      this.zs.push(this.zs[this.zs.length - 1] - DS * Math.cos(h));
      n++;
    }
  }
  trimCL(s) {
    const k = Math.floor(s / DS) - this.clBase;
    if (k > 0) {
      this.xs.splice(0, k);
      this.zs.splice(0, k);
      this.clBase += k;
    }
  }
  // Position (world, double precision), heading, forward and left vectors at distance s.
  sample(s, out = {}) {
    this.ensureCL(s + 1);
    const f = s / DS - this.clBase;
    const i = Math.max(0, Math.min(this.xs.length - 2, Math.floor(f)));
    const t = f - i;
    out.x = this.xs[i] + (this.xs[i + 1] - this.xs[i]) * t;
    out.z = this.zs[i] + (this.zs[i + 1] - this.zs[i]) * t;
    const h = this.headingAt(s);
    out.h = h;
    out.dx = Math.sin(h); out.dz = -Math.cos(h);     // forward
    out.nx = -Math.cos(h); out.nz = -Math.sin(h);    // left
    out.y = this.elevAt(s);
    return out;
  }

  /* ---------------- ground ---------------- */

  groundH(s, lat) {
    const st = this.styleAt(s), a = Math.abs(lat), w = st.trailHalf, sd = this.seed;
    let y = this.elevAt(s);
    y -= 0.14 * (1 - smoothstep(w * 0.55, w + 0.25, a));                       // trodden trail
    const bank = a - (w + 0.85);
    y += 0.28 * Math.exp(-(bank * bank) / 0.35) * (0.75 + 0.5 * noise2(s / 5, lat > 0 ? 3 : 9, sd));
    const open = Math.max(w + 0.6, st.clearHalf);
    y += smoothstep(open, open + 10, a) * fbm2(s / 24, lat / 24, 3, sd + 11) * 1.6;   // rolling ground
    y += (0.07 * noise2(s / 1.7, lat / 1.7, sd + 23) + 0.12 * noise2(s / 4.5, lat / 4.5, sd + 29)) * smoothstep(w + 0.2, w + 2.5, a); // drifts and lumps
    y += lat * 0.07 * Math.sin(s / 150 + this.ph[5]) * smoothstep(w, w + 25, a);      // the valley side tilts
    y += 7 * smoothstep(48, 90, a);                                                   // land rises at the edges
    return y;
  }
  // world position of a point on the ground
  worldAt(s, lat, out = {}) {
    const c = this.sample(s, out);
    out.x = c.x + lat * c.nx;
    out.z = c.z + lat * c.nz;
    out.y = this.groundH(s, lat);
    return out;
  }
  // how far from the centreline trees may stand at s
  clearAt(s) {
    const st = this.styleAt(s);
    return Math.max(st.trailHalf + 1.7, st.clearHalf);
  }

  /* ---------------- sections ---------------- */

  buildNext() {
    const last = this.live[this.live.length - 1];
    const s0 = last ? last.s1 : 0;
    this.ensurePlan(s0 + 1);
    const spec = this.plan[this.specIndexAt(s0 + 0.01)];
    this.ensureCL(spec.s0 + spec.length + BLEND + 10);
    const sec = new spec.def.cls(this, spec);
    sec.build();
    sec.place();
    this.root.add(sec.group);
    this.live.push(sec);
    this.onBuilt?.(sec);
    return sec;
  }
  needsBuild(camS) {
    const last = this.live[this.live.length - 1];
    return !last || last.s1 < camS + AHEAD;
  }
  // build everything needed at once (at startup)
  fill(camS) {
    while (this.needsBuild(camS)) this.buildNext();
  }
  update(camS) {
    if (this.needsBuild(camS)) this.buildNext();     // at most one section a frame
    while (this.live.length > 1 && this.live[0].s1 < camS - BEHIND) {
      const sec = this.live.shift();
      this.root.remove(sec.group);
      this.onDropped?.(sec);
      sec.dispose();
    }
    const keep = this.live[0].s0 - BLEND - 10;
    this.trimCL(keep - 5);
    while (this.plan.length > 2 && this.plan[0].s0 + this.plan[0].length < keep - BLEND) this.plan.shift();
  }
  // Move the scene origin to the camera once it has gone far enough. Returns true if it moved.
  rebase(wx, wz) {
    const dx = wx - this.shift.x, dz = wz - this.shift.z;
    if (dx * dx + dz * dz < REBASE * REBASE) return false;
    this.shift.x = Math.round(wx);
    this.shift.z = Math.round(wz);
    for (const sec of this.live) sec.place();
    return true;
  }
}
