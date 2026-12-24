import { rng, smoothstep, lerp, clamp, hash2, noise2, fbm2 } from './util.js';
import { SECTION_TYPES } from './sections/index.js';
import { WIND } from './world/wind.js';
import { BRIDGE } from './world/props.js';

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
const AHEAD = 400;       // build this far ahead
const LIT = 300;         // and always one more than the last section that begins within this: a section
                         // is baked once the next one exists, and a village is long enough to reach past
                         // AHEAD on its own. That leaves over a minute for baking it, a little in each
                         // frame, before it can be seen (fog hides all beyond ~180 m; see DUE in main.js)
const SHOW = 230;        // sections are drawn from this near, once they are baked
const BEHIND = 30;       // drop sections once they are this far behind
const BUILD_MS = 2;       // time spent each frame on the section being built (ms)
const REBASE = 1000;     // move the scene origin after this many metres

// Places worth stopping for, one to most stretches of forest (sections/landmarks.js). They come up in
// a shuffled order, each once before any comes again.
const MARKS = ['candles', 'cabin', 'bridge', 'shrine', 'sleigh', 'bandstand'];

const TONGUE = 11;         // one drift may cross the trail in every stretch this long (m)

function mixStyle(a, b, t) {
  const o = {};
  for (const k in a) o[k] = lerp(a[k], b[k], t);
  return o;
}

const loc = {};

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
    this.first = 0;          // where the first section built starts
    this.building = null;    // the section being built, as a running buildSteps()
    this.shift = { x: 0, z: 0 };
    this.forestRun = 0;
    this.villageAfter = opts.villageAfter ?? 2 + Math.floor(this.planR() * 2);
    this.bag = [];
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
    let mark = null;
    const m = [this.planR(), this.planR(), this.planR()];
    if (type === 'forest' && m[0] < 0.9) {
      if (!this.bag.length) this.bag = MARKS.map((k) => [this.planR(), k]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      if (this.bag.at(-1) === this.lastMark) this.bag.reverse();
      mark = { kind: (this.lastMark = this.bag.pop()), s: s0 + def.length * (0.38 + 0.3 * m[1]), side: m[2] < 0.5 ? -1 : 1 };
    }
    return {
      mark,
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

  // The bridge near s, if there is one. A brook crosses the trail there: it is cut into the ground on
  // either side of the bridge, whose road is the trail itself, humped a little.
  bridgeNear(s) {
    this.ensurePlan(s);
    const m = this.plan[this.specIndexAt(s)].mark;
    return m?.kind === 'bridge' && Math.abs(s - m.s) < 32 ? m : null;
  }
  // where along the trail the middle of its brook is, lat to the side, and the level of its bed
  brookS(m, lat) { return m.s + (0.5 * m.side * lat + 2.6 * noise2(lat / 9, 3.5, this.seed + 151)) * smoothstep(2.5, 9, Math.abs(lat)); }
  brookBed(m, lat) { return this.elevAt(m.s) + this.landH(this.brookS(m, lat), lat, this.styleAt(m.s)) - BRIDGE.depth; }
  // the lie of the land beside the trail, without the snow's own shapes
  landH(s, lat, st) {
    const a = Math.abs(lat), open = Math.max(st.trailHalf + 0.6, st.clearHalf);
    return smoothstep(open, open + 10, a) * fbm2(s / 24, lat / 24, 3, this.seed + 11) * 1.6   // rolling ground
      + lat * 0.07 * Math.sin(s / 150 + this.ph[5]) * smoothstep(st.trailHalf, st.trailHalf + 25, a)      // the valley side tilts
      + 7 * smoothstep(48, 90, a);                                                       // land rises at the edges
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

  // How exposed the trail is to the wind at s, from 0 (sheltered: snow lies where it fell, in
  // soft lumps) to 1 (scoured and drifted), and which way the wind blows there: `along` the
  // trail and to its `left`, as a unit vector.
  windAt(s) {
    const h = this.headingAt(s), dx = Math.sin(h), dz = -Math.cos(h);
    return {
      expo: smoothstep(-0.55, 0.5, noise2(s / 42, 1.5, this.seed + 101)),
      along: WIND[0] * dx + WIND[1] * dz, left: WIND[0] * dz - WIND[1] * dx,
    };
  }
  // Everything about the ground that depends on s alone. Neighbouring points along a row of the
  // strip share it, so the last one is kept.
  rowAt(s) {
    if (this.row?.s === s) return this.row;
    const sd = this.seed, st = this.styleAt(s), wind = this.windAt(s);
    const row = { s, st, wind, bridge: this.bridgeNear(s), elev: this.elevAt(s), mid: 0.28 * noise2(s / 12, 4.5, sd + 41), depth: 0.17 + 0.05 * noise2(s / 9, 2.5, sd + 59), sides: [], tongues: [] };
    for (const k of [17.5, 3.5]) {   // right, left
      const up = (k === 3.5 ? -1 : 1) * wind.left * wind.expo;   // 1: this bank is upwind of the trail, -1: downwind
      row.sides.push({
        up: Math.max(0, up), down: Math.max(0, -up),
        edge: st.trailHalf * (0.92 + 0.24 * noise2(s / 7.3, k, sd + 43)) + 0.24 * noise2(s / 2.1, k, sd + 47) + 0.13 * noise2(s / 0.8, k, sd + 53),
        wall: (0.16 + 0.34 * (0.5 + 0.5 * noise2(s / 3.1, k, sd + 61)) ** 2) * (1 - 0.45 * Math.max(0, up)) + 0.4 * Math.max(0, -up),
        heap: Math.max(0, 0.25 + noise2(s / 4.3, k, sd + 67)) * (1 - 0.6 * wind.expo),
        heapAt: 0.22 + 0.12 * noise2(s / 1.6, k, sd + 73),
        shoulder: 0.13 * (0.5 + 0.5 * noise2(s / 8, k, sd + 79)),
        lip: 0.6 + 0.5 * noise2(s / 2.6, k, sd + 109),
      });
    }
    const c = Math.floor(s / TONGUE);
    for (let i = c - 1; i <= c + 1; i++) {
      const h = (n) => hash2(i, n, sd + 107), at = (i + 0.15 + 0.7 * h(0)) * TONGUE;
      const wd = this.windAt(at), side = wd.left < 0 ? 1 : -1;   // the bank it grows from
      if (h(1) > 0.06 + 0.75 * wd.expo || Math.abs(wd.left) < 0.3) continue;
      const half = 0.8 + 1.9 * h(2), skew = clamp(wd.along / Math.abs(wd.left), -0.9, 0.9);
      if (Math.abs(s - at) > half + 5) continue;
      row.tongues.push({ at, side, half, skew, reach: lerp(0.9, 2 * st.trailHalf + 1.4, h(3) ** 1.2), H: 0.09 + 0.15 * h(4) });
    }
    return (this.row = row);
  }
  // How far a point is outside the edge of the trodden trail (m, negative on the trail). Real
  // trails are never even: the edge wanders, bulges where people stepped aside, and is broken
  // up at the scale of single steps. The two sides are unrelated.
  edgeDist(s, lat) {
    const row = this.rowAt(s), side = lat - row.mid;
    return Math.abs(side) - row.sides[side > 0 ? 1 : 0].edge;
  }
  // Drifts that have crept over the trail from the upwind bank: a long gentle back, rounded
  // horns, and a short steep face at the downwind end, where the snow slides off the brink.
  tongueH(s, lat, row = this.rowAt(s)) {
    let y = 0;
    for (const g of row.tongues) {
      const u = row.st.trailHalf + 0.9 - g.side * lat;       // how far downwind of its bank
      const t = (s - g.at - g.skew * u) / g.half;
      if (u < -3 || Math.abs(t) >= 1) continue;
      const round = 1 - t * t, tip = g.reach * Math.sqrt(round) * (1 + 0.1 * noise2(s / 0.7, g.at, 5));
      const body = u < 0 ? 0.6 * Math.exp(-u * u / 1.4) : 0.6 + 0.4 * Math.min(1, u / tip);
      y = Math.max(y, g.H * body * round ** 0.6 * (1 - smoothstep(-0.08, 0.5, u - tip)));
    }
    return y;
  }
  // The height of the snow. Wind and passing feet shape it; what gathers around trees, shrubs
  // and boulders is added by the section, which knows where they are (Section.driftAround).
  // ed is the point's edgeDist, if the caller already has it. Leaves in this.cover how far
  // drifted snow has buried the trail there, 0 to 1.
  groundH(s, lat, ed = this.edgeDist(s, lat)) {
    const row = this.rowAt(s), { st, wind } = row, a = Math.abs(lat), w = st.trailHalf, sd = this.seed;
    let y = row.elev;
    this.cover = 0;
    if (ed < 6) {
      const b = row.sides[lat - row.mid > 0 ? 1 : 0];
      const drift = this.tongueH(s, lat, row);
      this.cover = smoothstep(0.025, 0.08, drift);
      // the trodden floor sits lower than the snow either side; its wall is steep in places and
      // slumped in others, and on the side facing the wind it is packed into a ramp
      const floor = 1 - smoothstep(-b.wall, b.wall * 0.8, ed);
      y += drift - row.depth * floor;
      // snow kicked and pushed to the side: a broken line of heaps, missing altogether in places
      const off = ed - b.heapAt;
      if (b.heap > 0 && Math.abs(off) < 1) y += 0.15 * b.heap * Math.max(0, 0.55 + 0.75 * noise2(s / 0.75, lat / 0.5, sd + 71)) * Math.exp(-off * off / 0.07);
      // a broad, low shoulder left by older snowfalls
      const sh = ed - 0.9;
      y += b.shoulder * Math.exp(-(sh * sh) / 0.7);
      // the upwind bank grows a lip: a long back that ends in a sharp brink over the trail
      if (b.up > 0) y += 0.2 * b.up * b.lip * smoothstep(-0.06, 0.12, ed) * Math.exp(-Math.max(0, ed - 0.12) / 1.0);
      // the floor is packed into low humps and hollows; the shader wears the paths into it
      if (floor > 0) y += floor * (1 - this.cover) * (0.032 * noise2(s / 1.4, lat / 0.7, sd + 83) + 0.012 * noise2(s / 0.6, lat / 0.4, sd + 89));
    }
    y += this.landH(s, lat, st);
    const lie = smoothstep(0.1, 1.6, ed);
    if (lie > 0) {
      // sheltered snow lies in soft lumps and pillows
      y += (0.05 * noise2(s / 1.3, lat / 1.3, sd + 23) + 0.13 * noise2(s / 3.6, lat / 3.6, sd + 29)) * lie * (1.25 - 0.7 * wind.expo);
      // exposed snow is blown into waves a few metres apart, with crisp crests across the wind
      if (wind.expo > 0 && a < 20) {
        const u = s * 0.5 + lat * 0.866, v = lat * 0.5 - s * 0.866;
        const n = Math.abs(noise2(u / 3.1 + 0.6 * noise2(s / 5, lat / 5, sd + 113), v / 9, sd + 127));
        y += 0.26 * wind.expo * ((1 - n) ** 1.6 - 0.4) * lie * (1 - smoothstep(9, 20, a));
      }
    }
    if (row.bridge) {
      const m = row.bridge, ds = Math.abs(s - m.s);
      if (a < 2.4 && ds < BRIDGE.length) y += 0.24 * Math.cos(ds / BRIDGE.length * Math.PI / 2);
      const cut = (1 - smoothstep(0.75, 2.3, Math.abs(s - this.brookS(m, lat)))) * smoothstep(BRIDGE.half - 0.2, BRIDGE.half + 0.05, a);
      if (cut > 0) y = lerp(y, this.brookBed(m, lat), cut);
    }
    return y;
  }
  // the ground as someone walking feels it: evened out over a stride or two
  walkH(s, lat) {
    let y = 0, n = 0;
    for (let k = -4; k <= 4; k++) {
      const f = Math.exp(-k * k / 7);
      y += f * this.groundH(s + k * 0.45, lat);
      n += f;
    }
    return y / n;
  }
  // world position of a point on the ground
  worldAt(s, lat, out = {}) {
    const c = this.sample(s, out);
    out.x = c.x + lat * c.nx;
    out.z = c.z + lat * c.nz;
    out.y = this.groundH(s, lat);
    return out;
  }
  // the reverse: how far along the trail and to its left a place of the world is. s is a guess at it.
  locate(x, z, s) {
    let c;
    for (let k = 0; k < 4; k++) {
      c = this.sample(s, loc);
      const d = (x - c.x) * c.dx + (z - c.z) * c.dz;
      s += d;
      if (Math.abs(d) < 0.002) break;
    }
    c = this.sample(s, loc);
    return { s, lat: (x - c.x) * c.nx + (z - c.z) * c.nz };
  }
  // the turn that points x along the trail
  headingYaw(s) { const h = this.headingAt(s); return Math.atan2(Math.cos(h), Math.sin(h)); }
  // how far from the centreline trees may stand at s
  clearAt(s) {
    const st = this.styleAt(s);
    return Math.max(st.trailHalf + 1.7, st.clearHalf);
  }

  /* ---------------- sections ---------------- */

  // Builds the next section, in small steps so that it can be spread over many frames.
  *buildSteps() {
    const last = this.live[this.live.length - 1];
    const s0 = last ? last.s1 : this.first;
    this.ensurePlan(s0 + 1);
    const spec = this.plan[this.specIndexAt(s0 + 0.01)];
    this.ensureCL(spec.s0 + spec.length + BLEND + 10);
    const sec = new spec.def.cls(this, spec);
    yield* sec.build();
    yield;
    yield* sec.groundSteps();
    sec.place();
    this.root.add(sec.group);
    this.live.push(sec);
    this.onBuilt?.(sec);
  }
  needsBuild(camS) {
    const last = this.live[this.live.length - 1];
    return !last || last.s1 < camS + AHEAD || last.s0 < camS + LIT;
  }
  // build everything needed at once (at startup)
  fill(camS) {
    this.ensurePlan(camS + 1);
    this.first = this.plan[this.specIndexAt(Math.max(0, camS - BEHIND))].s0;
    while (this.building || this.needsBuild(camS)) {
      this.building ??= this.buildSteps();
      while (!this.building.next().done);
      this.building = null;
    }
  }
  update(camS) {
    if (!this.building && this.needsBuild(camS)) this.building = this.buildSteps();
    if (this.building) {
      const t0 = performance.now();
      while (this.building && performance.now() - t0 < BUILD_MS) if (this.building.next().done) this.building = null;
    }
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
  show(camS) { for (const sec of this.live) sec.group.visible = sec.gi.baked && sec.s0 < camS + SHOW; }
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
