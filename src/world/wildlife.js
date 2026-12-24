import * as THREE from 'three';
import { MOON_DIR } from '../config.js';
import { depthTarget } from '../shade.js';
import { rng, hash2, clamp, lerp, damp, smoothstep, TAU } from '../util.js';
import { buildBody } from './beast.js';
import * as KINDS from './animals.js';
import { Walker, Owl, turnTo } from './creature.js';

/*
  Who is met along the way. Every so often, by the distance walked:
  - a fox comes out of the trees ahead, looks, and darts across the trail;
  - deer graze near the trail, one or a few together. They raise their heads as the walker comes
    up, and walk off among the trees; startled close by, they trot, tails up;
  - a hare sits up, and bounds away.
  And an owl sits on some of the lamps, on the arches of villages and on the lanterns in the woods.
  It follows the walker with its head and hoots softly now and then; now and again one leaves its perch.

  They keep to the snow between the trees: a path is chosen by trying a few dozen curves and taking
  the one that is clearest. They throw a shadow in the moonlight, from a small shadow map that
  follows them, darken the snow under them, and leave their tracks in it.

  The bodies are built in slices while the walk goes on, so starting up takes no longer.
*/

const SLICE = 2;               // ms a frame for building bodies
const GAP = [55, 130];         // metres between encounters
const SHADOW = 1024;           // texels across the shadow map
const STEPS = 640;             // footprints kept
const LINE = 2.2;   // how far beyond the verge deer keep (m)
const BAG = ['deer', 'fox', 'deer', 'hare', 'fox'];
const AT_ONCE = { deer: 3 };   // how many of a kind are ever met together, if more than one
const HOOTS = [[0.05, 0.24], [0.52, 0.13], [0.74, 0.14], [1.28, 0.42], [2.05, 0.46]];   // when in the call, and for how long (see owl in voices.js)
const REACH = { deer: 1.25, stag: 1.5, fox: 0.75, hare: 0.4, owl: 0.8 };
const PRINT = { deer: [0, 0.17], stag: [0, 0.20], fox: [1, 0.13], hare: [2, 0.15] };   // shape and size (m) of a footprint
const v = new THREE.Vector3(), w = new THREE.Vector3(), n = new THREE.Vector3(), m4 = new THREE.Matrix4();

export class Wildlife {
  constructor(kit, track, scene) {
    this.kit = kit; this.track = track;
    this.amount = 1;
    this.r = rng(track.seed + 4242);
    this.group = new THREE.Group();
    scene.add(this.group);
    this.casters = new THREE.Scene();
    this.casters.matrixWorldAutoUpdate = false;
    this.shadeMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
    this.rt = depthTarget(SHADOW, SHADOW, true);
    kit.U.tBeast.value = this.rt.depthTexture;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 60);
    this.kinds = {};               // name -> { def, body, idle: puppets not in use }
    this.building = this.buildAll();
    this.met = null;               // the encounter going on
    this.out = [];                 // every animal to be seen now
    this.next = null; this.wait = 0;
    this.bag = [];
    this.prints();
    this.owl = null;
    this.t = 0;
  }
  // everything that needs its shader compiled at start-up
  warm() {
    // the same kinds of numbers as in a real body (see beast.js): the graphics card's own form of a
    // shader depends on them too
    const g = new THREE.BufferGeometry(), a = (name, size, T = Float32Array, norm = false) => g.setAttribute(name, new THREE.BufferAttribute(new T(size * 3), size, norm));
    a('position', 3); a('normal', 3); a('color', 4, Uint8Array, true); a('skinIndex', 4, Uint8Array); a('skinWeight', 4, Uint8Array, true); a('aComb', 4, Int8Array, true); a('aCoat', 2);
    const sk = new THREE.Skeleton([new THREE.Bone()]);
    const mk = (mat) => { const m = new THREE.SkinnedMesh(g, mat); m.bind(sk, new THREE.Matrix4()); m.frustumCulled = false; return m; };
    this.casters.add(this.warmCaster = mk(this.shadeMat));
    return [mk(this.kit.animalMaterial(100))];
  }
  async compile(renderer) {
    renderer.setRenderTarget(this.rt);
    await renderer.compileAsync(this.casters, this.cam);
    renderer.setRenderTarget(null);
    this.toMap(renderer);
    this.casters.remove(this.warmCaster);
  }

  /* ---- the bodies ---- */
  *buildAll() {
    for (const [name, def] of [['fox', KINDS.fox()], ['deer', KINDS.deer()], ['owl', KINDS.owl()], ['hare', KINDS.hare()], ['stag', KINDS.deer(true)]]) {
      const body = yield* buildBody(def);
      this.kinds[name] = { name, def, body, idle: [] };
      // Each is drawn once, out of sight, and so is its shadow, or the graphics card would first
      // have to get ready for them in the very frame in which one is met.
      const all = [];
      for (let i = 0; i < (AT_ONCE[name] ?? 1); i++) {
        const p = this.take(name);
        all.push(p);
        yield;
        p.commit();
        p.mat.userData.own.uFade.value = 0;   // every pixel of it is dropped
        p.mesh.geometry.setDrawRange(0, 3);
        p.mesh.visible = true;
        this.fresh = p;
        yield 'draw';
      }
      for (const p of all) this.give(p);
    }
  }
  finish() { while (this.building && !this.building.next().done) this.unfresh(); this.unfresh(); this.building = null; }
  unfresh() { if (this.fresh) { this.fresh.mesh.visible = this.fresh.shade.visible = false; this.fresh = null; } }
  take(name, size = 1) {
    const k = this.kinds[name];
    let p = k.idle.pop();
    if (!p) {
      const mat = this.kit.animalMaterial(k.def.hair), C = name === 'owl' ? Owl : Walker;
      p = new C(k.def, k.body, mat, this.shadeMat, { r: this.r, ground: (x, z) => this.ground(p, x, z) });
      p.kind = name; p.mat = mat;
      p.onStep = (l) => this.step(p, l);
      this.group.add(p.mesh); this.casters.add(p.shade);
    }
    p.setSize(k.def.size * size);
    p.s = 0; p.fade = 0; p.goal = 1; p.mesh.visible = p.shade.visible = false;
    return p;
  }
  give(p) { p.mesh.visible = p.shade.visible = false; this.kinds[p.kind].idle.push(p); }

  // the height of the snow at a place of the world; p remembers how far along the trail it is
  ground(p, x, z) {
    const at = this.track.locate(x, z, p.s), sec = this.track.live.find((c) => at.s >= c.s0 && at.s < c.s1);
    return sec?.snowAt(at.s, at.lat) ?? this.track.groundH(at.s, at.lat);
  }

  /* ---- finding a way between the trees ---- */
  // what stands in the way between s0 and s1: { s, lat, hard, soft }, trunks and boughs
  obstacles(s0, s1) {
    const out = [];
    for (const sec of this.track.live) {
      if (sec.s1 < s0 || sec.s0 > s1) continue;
      for (const it of sec.items) if (!it.dead && it.s > s0 && it.s < s1 && Math.abs(it.lat) < 32) out.push({ s: it.s, lat: it.lat, hard: 0.12 + 0.02 * it.H, soft: Math.max(0.35, it.low * 0.95), tree: it.H > 4 });
      for (const o of sec.piles) if (o.kind !== 'path' && o.kind !== 'house' && o.kind !== 'tree' && o.s > s0 && o.s < s1) out.push({ s: o.s, lat: o.lat, hard: o.r ?? 0.42 * o.size, soft: (o.r ?? 0.6 * o.size) + 0.25 });
      for (const [s, lat, q] of sec.zones) if (s > s0 - q && s < s1 + q) out.push({ s, lat, hard: q * 0.8, soft: q + 0.3 });
    }
    return out;
  }
  // how bad it is to be at (s, lat), for something `wide` across; brush is how much it minds boughs
  cost(obs, s, lat, wide, brush = 1) {
    let c = 0;
    for (const o of obs) {
      const ds = o.s - s, dl = o.lat - lat;
      if (Math.abs(ds) > o.soft + wide || Math.abs(dl) > o.soft + wide) continue;
      const d = Math.hypot(ds, dl) - wide * 0.5;
      if (d < o.hard) c += 40; else if (d < o.soft) c += brush * (o.soft - d) / o.soft;
    }
    return c;
  }
  // the clearest of many curves from a to somewhere near b, both { s, lat }: world points half a metre
  // apart, or null if there is none
  way(a, b, { wide = 0.4, brush = 1, tries = 46, spread = 7 } = {}) {
    const r = this.r, obs = this.obstacles(Math.min(a.s, b.s) - spread - 8, Math.max(a.s, b.s) + spread + 8);
    let best = null, low = 1e9;
    for (let k = 0; k < tries; k++) {
      const s1 = b.s + (r() * 2 - 1) * spread * Math.min(1, k / 10), bow = (r() * 2 - 1) * 3.2 * Math.min(1, k / 6), wob = (r() * 2 - 1) * 1.8 * Math.min(1, k / 6);
      const L = Math.hypot(s1 - a.s, b.lat - a.lat), N = Math.max(4, Math.round(L / 0.5)), at = (t) => [lerp(a.s, s1, t) + bow * Math.sin(Math.PI * t) + wob * Math.sin(TAU * t), lerp(a.lat, b.lat, t)];
      let c = 0.03 * (bow * bow + wob * wob);
      for (let i = 1; i <= N && c < low; i++) c += this.cost(obs, ...at(i / N), wide, brush);
      if (c < low) { low = c; best = { at, N }; }
    }
    if (!best || low > 38) return null;
    const pts = [];
    for (let i = 0; i <= best.N; i++) { const [s, lat] = best.at(i / best.N), c = this.track.sample(s); pts.push({ x: c.x + lat * c.nx, z: c.z + lat * c.nz, s, lat }); }
    return pts;
  }
  // a place to stand beside the trail about s metres along: clear, in sight of the walker, and by a light if there is one
  // line: only at the edge of the trees
  spot(s, { near = 0.6, far = 5, wide = 1.5, ahead = 9, line = false } = {}) {
    const r = this.r, T = this.track, obs = this.obstacles(s - 40, s + ahead + 4), halos = [];
    for (const sec of T.live) for (const h of sec.halos) { const at = T.locate(h.p.x + sec.ox, h.p.z + sec.oz, (sec.s0 + sec.s1) / 2); if (Math.abs(at.s - s) < 22) halos.push(at); }
    let best = null, low = 1e9;
    for (let k = 0; k < (line ? 150 : 70); k++) {
      const at = s + (r() * 2 - 1) * ahead, side = r() < 0.5 ? -1 : 1, lat = side * (T.clearAt(at) + near + (far - near) * r());
      let c = 1.6 * this.cost(obs, at, lat, wide, 2.5) + 0.12 * Math.abs(lat);
      if (c > 30 || c - (line ? 10 : 3.5) >= low) continue;   // it cannot come out the best
      if (line) {
        const trees = obs.filter((o) => o.tree && (o.lat - lat) * side > -1.5 && Math.hypot(o.s - at, o.lat - lat) < 6).length;
        if (!trees) continue;
        c -= 0.8 * Math.min(trees, 5);
        // not with its head in the boughs
        for (const o of obs) if (o.tree && Math.hypot(o.s - at, o.lat - lat) < o.soft + 1.3) c += 5;
      }
      if (c - (line ? 6 : 3.5) >= low) continue;
      // what hides it from a walker this far back
      for (const back of line ? [27, 23, 19, 16] : [28, 20, 14, 9]) for (const o of obs) {
        const f = (o.s - at) / back + 1;
        if (f > 0.05 && f < 0.98 && Math.abs(o.lat - lat * f) < o.soft * 0.9 + (o.tree ? 0.7 * f : 0)) c += o.tree ? 3 : 0.6;
      }
      let glow = 0;
      for (const h of halos) glow = Math.max(glow, 1 - Math.abs(Math.hypot(h.s - at, h.lat - lat) - 3.5) / 8);
      c -= (line ? 6 : 3.5) * glow;
      if (c < low) { low = c; best = { s: at, lat }; }
    }
    return low < (line ? 18 : 14) ? best : null;
  }

  /* ---- meetings ---- */
  // sets one up; returns false if there is no room for it here. near: do it now, close ahead
  call(kind, near = false) {
    if (!this.kinds.fox || !this.kinds.deer || (kind === 'hare' && !this.kinds.hare)) return false;
    const T = this.track, r = this.r, s = this.camS, village = T.live.some((c) => c.spec.type === 'village' && c.s1 > s && c.s0 < s + 75);
    if (kind === 'fox') return this.cross();
    if (village) return kind === 'hare' ? false : this.cross();
    if (kind === 'hare') {
      const at = this.spot(s + (near ? 14 : 36), { near: 0.2, far: 2.6, wide: 0.7, ahead: 6 });
      if (!at) return false;
      const p = this.take('hare', 0.95 + 0.12 * r());
      this.put(p, at, r() * TAU);
      this.met = { kind, all: [p] };
      p.script = this.sitting(p, at);
      return true;
    }
    // deer keep to the edge of the trees, well off the trail
    const at = this.spot(s + (near ? 27 : 52), { near: LINE, far: LINE + 3.5, ahead: near ? 9 : 14, line: true });
    if (!at) return false;
    // one alone, a pair, a doe with last summer's fawn, or a stag
    const roll = r(), stag = roll > 0.72 && this.kinds.stag, herd = stag ? ['stag', ...(r() < 0.5 ? ['deer'] : [])] : roll < 0.3 ? ['deer'] : roll < 0.52 ? ['deer', 'deer'] : ['deer', 'fawn', ...(r() < 0.35 ? ['deer'] : [])];
    const obs = this.obstacles(at.s - 10, at.s + 10), all = [], side = Math.sign(at.lat);
    herd.forEach((name, k) => {
      let q = at;
      if (k) {
        let low = 1e9;
        for (let j = 0; j < 24; j++) {
          const o = { s: at.s + (r() * 2 - 1) * 3.6, lat: at.lat + side * r() * 3.6 }, d = Math.min(...all.map((p) => Math.hypot(p.s0 - o.s, p.lat0 - o.lat)));
          const c = this.cost(obs, o.s, o.lat, 1.1, 2) + 6 * Math.max(0, 1.7 - d);
          if (c < low) { low = c; q = o; }
        }
        if (low > 12) return;
      }
      const p = name === 'fawn' ? this.take('deer', 0.70) : this.take(name, name === 'stag' ? 1.13 : 0.95 + 0.1 * r());
      p.s0 = q.s; p.lat0 = q.lat;
      this.put(p, q, T.headingYaw(q.s) + (r() < 0.5 ? 1 : -1) * (0.6 + 1.6 * r()));
      all.push(p);
      p.script = this.grazing(p, side, k);
    });
    this.met = { kind: 'deer', all };
    this.trodden(all[0], side);
    return true;
  }
  put(p, at, yaw) {
    const c = this.track.sample(at.s);
    p.s = at.s;
    p.place(c.x + at.lat * c.nx, c.z + at.lat * c.nz, yaw);
    Object.assign(p.want, { speed: 0, look: null, graze: 0, alert: 0, sit: 0, flag: 0, tilt: 0, paw: 0, crouch: 0, dash: false });
    this.out.push(p);
  }
  // a fox crosses the trail about ten metres ahead of the walker
  cross() {
    const r = this.r, T = this.track, side = r() < 0.5 ? 1 : -1, pace = 1.7;
    for (let k = 0; k < 4; k++) {
      const g = k % 2 ? -side : side, a = 11 + 3 * r(), sc = this.camS + this.pace * (a / pace + 1) + 6.5 + 3 * r() + k * 2, slant = (r() * 2 - 1) * 4;
      const path = this.way({ s: sc + slant, lat: g * a }, { s: sc - slant * 0.6 + 2, lat: -g * 21 }, { wide: 0.35, brush: 0.7, spread: 6 });
      if (!path) continue;
      const p = this.take('fox', 0.95 + 0.1 * r()), q = path[0];
      this.put(p, q, Math.atan2(-(path[2].z - q.z), path[2].x - q.x));
      p.v = pace;
      this.met = { kind: 'fox', all: [p] };
      p.script = this.crossing(p, path, pace, T.styleAt(sc).trailHalf);
      return true;
    }
    return false;
  }

  /* ---- what each of them does: a script yields once a frame ---- */
  // walks a path; stop(p) ends it early
  *along(p, pts, speed, stop = null) {
    let i = Math.min(1, pts.length - 1);
    const look = 0.35 + 0.35 * p.size;
    for (;;) {
      while (i < pts.length - 1 && Math.hypot(pts[i].x - p.x, pts[i].z - p.z) < look) i++;
      const q = pts[i], d = Math.hypot(q.x - p.x, q.z - p.z);
      if (i === pts.length - 1 && d < look) return;
      p.want.yaw = Math.atan2(-(q.z - p.z), q.x - p.x);
      const off = Math.abs(turnTo(p.yaw, p.want.yaw));
      p.want.speed = (typeof speed === 'function' ? speed() : speed) * clamp(1.25 - off * 0.8, 0.18, 1);
      if (stop?.(q)) return;
      yield;
    }
  }
  *rest(p, secs, stop = null) {
    p.want.speed = 0; p.want.yaw = p.yaw;
    for (let t = 0; t < secs; t += this.dt) { if (stop?.()) return; yield; }
  }
  // the rest of a path, from where p is on it
  // throws a path from side to side, where there is room
  jink(path) {
    const at = path.map((q) => ({ ...q })), every = 1.6 + this.r(), obs = this.obstacles(Math.min(...at.map((q) => q.s)) - 3, Math.max(...at.map((q) => q.s)) + 3);
    let run = 0, way = this.r() < 0.5 ? 1 : -1;
    for (let i = 1; i < path.length - 1; i++) {
      const a = at[i - 1], b = at[i + 1], l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      run += Math.hypot(at[i].x - a.x, at[i].z - a.z);
      const o = 0.55 * way * Math.sin(Math.PI * run / every) * Math.min(1, run), x = at[i].x - (b.z - a.z) / l * o, z = at[i].z + (b.x - a.x) / l * o, q = this.track.locate(x, z, at[i].s);
      if (this.cost(obs, q.s, q.lat, 0.25, 0.5) <= this.cost(obs, at[i].s, at[i].lat, 0.25, 0.5) + 0.2) Object.assign(path[i], { x, z, s: q.s, lat: q.lat });
    }
  }
  onward(p, path) { return path.slice(path.reduce((b, q, j) => (Math.hypot(q.x - p.x, q.z - p.z) < Math.hypot(path[b].x - p.x, path[b].z - p.z) ? j : b), 0)); }
  // It comes trotting out of the trees with its head low, stops short of the trail with its eyes on
  // the walker and often one forefoot in the air, sinks down, and darts over, low and quick. Once
  // among the trees on the other side it drops to a trot, and may look back.
  *crossing(p, path, pace, half) {
    const r = this.r, W = p.want, near = () => p.far < 6, side = Math.sign(path[0].lat);
    let there = false;
    yield* this.along(p, path, pace, (q) => (there = q.lat * side < half + 1.7) || near());
    if (there && r() < 0.85) {
      W.look = this.eye; W.alert = 1;
      const wait = 0.9 + 1.2 * r(), paw = r() < 0.7;
      yield* this.rest(p, 0.35, near);
      W.paw = paw ? 1 : 0;
      yield* this.rest(p, wait, near);
      W.look = null; W.paw = 0; W.crouch = 1;
      yield* this.rest(p, 0.22);
    }
    W.alert = W.crouch = 0; W.dash = true;
    const safe = half + 5 + 3 * r(), rest = this.onward(p, path);
    yield* this.along(p, rest, 4.6 + 0.7 * r(), (q) => q.lat * side < -safe);
    W.dash = false;
    if (r() < 0.6 && p.far > 7) {
      yield* this.along(p, this.onward(p, path), 1.8, (q) => q.lat * side < -safe - 1.5);
      W.look = this.eye; W.alert = 1;
      yield* this.rest(p, 1 + 1.4 * r(), () => p.far < 6);
      W.look = null; W.alert = 0;
    }
    yield* this.along(p, this.onward(p, path), 2.1);
    p.goal = 0;
  }
  straight(from, side) {
    const pts = [];
    for (let a = 0; a <= 20; a += 0.5) { const s = from.s + a * 0.2, lat = from.lat + side * a, c = this.track.sample(s); pts.push({ x: c.x + lat * c.nx, z: c.z + lat * c.nz, s, lat }); }
    return pts;
  }
  *grazing(p, side, k) {
    const W = p.want, r = this.r, shy = Math.max(10, 1.75 * Math.abs(p.lat0)) + 2.5 * r(), wary = shy + 6 + 3 * r();   // they go while the walker can still see them
    const gone = () => p.far < shy || this.met?.flee;
    let heard = false;
    while (!gone()) {
      if (p.far < wary || this.met?.wary) {
        // heads go up, first one and then the rest
        if (!heard) { yield* this.rest(p, k * (0.4 + 0.5 * r()), gone); if (this.met) this.met.wary = true; heard = true; }
        W.graze = 0; W.alert = 1; W.look = this.eye;
        yield* this.rest(p, 2.5 + 3 * r(), gone);
        if (r() < 0.35 && p.far > shy + 3) { W.look = null; W.graze = 1; yield* this.rest(p, 1.5 + 2 * r(), gone); }
        continue;
      }
      const roll = r();
      W.graze = roll < 0.72 ? 1 : 0; W.alert = 0;
      if (roll > 0.72 && roll < 0.86) { const a = p.yaw + (r() - 0.5) * 2; W.look = { x: p.x + 12 * Math.cos(a), y: p.y + 1.2, z: p.z - 12 * Math.sin(a) }; } else W.look = null;
      yield* this.rest(p, 2.5 + 5 * r(), gone);
      W.look = null;
      // a step or two to the next mouthful
      if (r() < 0.55 && !gone()) {
        const at = this.track.locate(p.x, p.z, p.s), yaw = p.yaw + (r() - 0.5) * 0.9, c = this.track.sample(at.s), dl = Math.cos(yaw) * c.nx - Math.sin(yaw) * c.nz;
        const obs = this.obstacles(at.s - 4, at.s + 4), ds = Math.cos(yaw) * c.dx - Math.sin(yaw) * c.dz;
        if (Math.abs(at.lat + 2 * dl) > Math.max(this.track.clearAt(at.s) + LINE - 0.5, Math.abs(at.lat) - 0.2) && this.cost(obs, at.s + 1.3 * ds, at.lat + 1.3 * dl, 1, 1) < 1.5) {
          W.graze = 0.75; W.yaw = yaw; W.speed = 0.36;
          for (let t = 0; t < 1.6 + r() && !gone(); t += this.dt) yield;
          W.speed = 0;
        }
      }
    }
    if (this.met) this.met.flee = this.met.wary = true;
    W.graze = 0; W.alert = 1; W.look = this.eye;
    yield* this.rest(p, 0.3 + 0.9 * k + 0.5 * r());
    // they do not run: they walk off among the trees, unless someone is right upon them
    const from = this.track.locate(p.x, p.z, p.s), path = this.way(from, { s: from.s + 5 + 5 * r(), lat: side * (Math.abs(from.lat) + 21) }, { wide: 0.7, brush: 1.6, spread: 9, tries: 60 }) ?? this.straight(from, side);
    W.look = null; W.alert = 0.5;
    const hurry = () => (p.far < 5.5 ? 3.1 : p.far < 7.5 ? 1.55 : 1.05 + 0.1 * k), stop = 6 + 5 * r();
    let looked = false;
    const flags = () => { W.flag = p.v > 2 ? 1 : 0.15; return hurry(); };
    yield* this.along(p, path, flags, (q) => !looked && Math.abs(q.lat) > Math.abs(from.lat) + stop && p.far > 11 && (looked = true));
    if (looked) {
      W.look = this.eye; W.alert = 1;
      yield* this.rest(p, 2 + 2.5 * r(), () => p.far < 9);
      W.look = null; W.alert = 0.2;
      yield* this.along(p, this.onward(p, path), flags);
    }
    p.goal = 0;
  }
  *sitting(p, at) {
    const W = p.want, r = this.r, side = Math.sign(at.lat), shy = 7 + 2.5 * r(), gone = () => p.far < shy;
    while (!gone()) {
      const near = p.far < 20;
      W.sit = r() < (near ? 0.75 : 0.4) ? 1 : 0; W.look = near ? this.eye : null; W.graze = !W.sit && !near && r() < 0.6 ? 1 : 0; W.alert = near ? 1 : 0;
      yield* this.rest(p, 1.6 + 3 * r(), gone);
      if (!near && r() < 0.4) { W.sit = 0; W.yaw = p.yaw + (r() - 0.5); W.speed = 0.5; for (let t = 0; t < 0.9; t += this.dt) yield; W.speed = 0; }
    }
    // it presses itself flat, ears down, and then is off, turning this way and that
    W.sit = W.graze = W.alert = 0; W.look = null; W.crouch = 1;
    yield* this.rest(p, 0.35 + 0.35 * r());
    W.crouch = 0; W.dash = true;
    const from = this.track.locate(p.x, p.z, p.s), path = this.way(from, { s: from.s + 9, lat: side * 24 }, { wide: 0.25, brush: 0.5, spread: 8 }) ?? this.straight(from, side);
    this.jink(path);
    const stop = 9 + 4 * r();
    let looked = false;
    yield* this.along(p, path, 5.2 + 0.8 * r(), (q) => !looked && Math.abs(q.lat) > stop && (looked = true));
    if (looked) {
      W.dash = false; yield* this.rest(p, 0.5); W.sit = 1; W.alert = 1; W.look = this.eye;
      yield* this.rest(p, 2 + 2 * r(), () => p.far < 8);
      W.sit = W.alert = 0; W.look = null; yield* this.rest(p, 0.35);
      yield* this.along(p, this.onward(p, path), 2.4);
    }
    p.goal = 0;
  }

  /* ---- the owl ---- */
  // Which perches of a section have an owl on them, settled once. One in most villages, or two far
  // apart; one in about every third stretch of forest.
  perched(sec) {
    if (sec.owls) return sec.owls;
    const h = (k) => hash2(Math.round(sec.s0), k, this.track.seed + 611), town = sec.spec.type === 'village', list = sec.perches.map((p, k) => [h(10 + k) - (p.arch ? 0.25 : 0), p]).sort((a, b) => a[0] - b[0]).map((a) => a[1]), out = [];
    for (const p of list) {
      if (out.length >= (town ? 2 : 1) || (!out.length && h(1) > (town ? 1 : 0.36)) || (out.length && h(2) > 0.6)) break;
      if (!out.some((q) => Math.abs(q.s - p.s) < 60)) out.push(p);
    }
    return (sec.owls = out.sort((a, b) => a.s - b.s).map((p, k) => ({ ...p, sec, left: false, flies: h(4 + k) < (p.arch ? 0.25 : 0.5), rank: h(7 + k) })));
  }
  perch(near = false) {
    let best = null;
    for (const sec of this.track.live) {
      if (!sec.gi.baked || sec.s0 > this.camS + 80) continue;
      for (const o of near ? sec.perches.map((p) => ({ ...p, sec, flies: true, rank: 0 })) : this.perched(sec)) if (!o.left && o.s > this.camS + (near ? 6 : 3) && o.s < this.camS + 75 && o.rank < this.amount && (!best || o.s < best.s)) best = o;
    }
    if (!best) return false;
    const p = this.owl = this.take('owl', 0.95 + 0.12 * this.r()), c = best.sec;
    p.s = best.s; p.at0 = best;
    p.place(best.p.x + c.ox, best.p.y - 0.012, best.p.z + c.oz, best.yaw);
    p.want.look = null; p.want.hoot = p.want.tilt = p.want.crouch = 0;
    this.out.push(p);
    p.script = this.perching(p, best);
    return true;
  }
  *perching(p, at) {
    const W = p.want, r = this.r;
    let hoot = 3 + 6 * r(), tilt = 4 + 6 * r();
    const fly = at.flies ? 9 + 4 * r() : -1;
    while (this.camS < at.s + 9) {
      W.look = p.far < 24 ? this.eye : null;
      if (p.far < 45) hoot -= this.dt;
      if ((tilt -= this.dt) < 0) { W.tilt = W.tilt ? 0 : (r() < 0.5 ? -1 : 1) * (0.2 + 0.3 * r()); tilt = W.tilt ? 1.2 + r() : 5 + 9 * r(); }
      if (hoot < 0 && p.far > fly + 3) {
        const rate = 0.97 + 0.06 * r();
        hoot = 20 + 26 * r();
        this.kit.cue?.('owl', this.scene(p, 0.3), rate);
        W.tilt = 0;
        for (let t = 0; t < 2.7; t += this.dt) { const u = t * rate; W.hoot = HOOTS.some(([a, len]) => u > a - 0.06 && u < a + len) ? 1 : 0.15; yield; }
        W.hoot = 0;
      }
      if (p.far < fly) { yield* this.flight(p); break; }
      yield;
    }
    at.left = true;
    p.goal = 0;
  }
  // It crouches, springs off with a few deep beats, dips, and goes off low along the trail, then up and
  // in among the trees, by turns beating and gliding. It flies on for as long as there is anything of
  // it to be seen. Owls make no sound at this.
  *flight(p) {
    const T = this.track, r = this.r, W = p.want, at = T.locate(p.x, p.z, p.s), obs = this.obstacles(at.s + 20, at.s + 80);
    const route = (side) => [[9, 0.8, 1.1], [22, -1.2, 2.8], [36, -4, 6], [52, -9, 10.5], [80, -17, 16]].map(([s, lat, up]) => [at.s + s, side * lat, up]);
    const bad = (side) => { const w = route(side); let c = 0; for (let i = 2; i < w.length; i++) for (let u = 0; u < 1; u += 0.2) c += Math.min(this.cost(obs, lerp(w[i - 1][0], w[i][0], u), lerp(w[i - 1][1], w[i][1], u), 1.2), 6); return c + 4 * r(); };
    const to = route(bad(1) < bad(-1) ? 1 : -1).map(([s, lat, up]) => { const c = T.sample(s); return { x: c.x + lat * c.nx, y: c.y + 2.6 + up, z: c.z + lat * c.nz }; });
    const aim = (q) => Math.atan2(-(q.z - p.z), q.x - p.x);
    W.look = null; W.tilt = W.hoot = 0; W.crouch = 1;
    for (let t = 0; t < 0.34; t += this.dt) { p.yaw += turnTo(p.yaw, aim(to[0])) * Math.min(1, this.dt * 9); yield; }
    W.crouch = 0;
    p.beat = 0.93; p.flap = 1; p.rate = 3.3;       // the wings open upward, into the first stroke
    let i = 0, sp = 1.0, climb = 1.0;
    for (let t = 0; ; t += this.dt) {
      const dt = this.dt;
      while (i < to.length - 1 && (Math.hypot(to[i].x - p.x, to[i].z - p.z) < 5 || Math.abs(turnTo(p.yaw, aim(to[i]))) > 1.7)) i++;
      const q = to[i], flat = Math.max(4, Math.hypot(q.x - p.x, q.z - p.z)), past = i === to.length - 1 && (flat < 8 || Math.abs(turnTo(p.yaw, aim(q))) > 1.2);
      p.open = Math.min(1, t / 0.30);
      const bend = past ? 0 : clamp(turnTo(p.yaw, aim(q)) * 1.8, -1.1, 1.1);
      p.bend = damp(p.bend ?? 0, bend, 5, dt);
      p.yaw += p.bend * dt;
      p.roll = damp(p.roll, -p.bend * 0.5, 4, dt);
      sp = damp(sp, 6.2, 1.2, dt);
      climb = damp(climb, past ? 0.8 : clamp((q.y - p.y) / flat * sp, -1.2, 2.0) - 2.6 * Math.exp(-((t - 0.45) ** 2) / 0.10), 3.2, dt);
      p.pitch = damp(p.pitch, climb / Math.max(sp, 2.5) * 0.7 + 0.35 * Math.exp(-t * 2.2), 5, dt);
      // some beats, a glide, some beats; it does not glide while it climbs hard
      const beats = t < 2.2 || climb > 1.5 || (t % 3.4) < 1.9;
      p.flap = damp(p.flap, beats ? (t < 1.4 ? 1 : 0.82) : 0.03, beats ? 6 : 4, dt);
      p.rate = damp(p.rate, 2.5, 1.0, dt);
      p.x += Math.cos(p.yaw) * sp * dt; p.z -= Math.sin(p.yaw) * sp * dt; p.y += climb * dt;
      if (p.far > 46 || t > 20) p.goal = 0;
      yield;
    }
  }

  /* ---- footprints ----
     Decals that darken and lighten the snow under them, the oldest used again. */
  prints() {
    const g = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.info = new THREE.InstancedBufferAttribute(new Float32Array(STEPS * 4), 4);
    g.setAttribute('aInfo', this.info);
    const mat = this.printMat = new THREE.ShaderMaterial({
      uniforms: { uFogDensity: this.kit.U.uFogDensity },
      vertexShader: /* glsl */ `
        uniform float uFogDensity;
        attribute vec4 aInfo;
        varying vec2 vP, vL;
        varying float vKind, vOn, vSeed;
        void main() {
          vP = position.xz * 2.0; vKind = aInfo.x; vSeed = aInfo.z;
          vec4 wp = instanceMatrix * vec4(position, 1.0);
          vec4 mv = viewMatrix * wp;
          vOn = aInfo.y * exp(-pow(uFogDensity * length(mv.xyz), 2.0)) * (1.0 - smoothstep(18.0, 34.0, -mv.z));
          vec3 m = vec3(${MOON_DIR.toArray().map((x) => x.toFixed(4)).join(', ')});
          vL = normalize(vec2(dot(m, normalize(instanceMatrix[0].xyz)), dot(m, normalize(instanceMatrix[2].xyz))));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP, vL;
        varying float vKind, vOn, vSeed;
        float blob(vec2 p, vec2 c, vec2 r) { return length((p - c) / r) - 1.0; }
        // how deep the print is: x is toward the toe
        float pit(vec2 p) {
          p += 0.05 * vec2(sin(p.y * 9.0 + vSeed * 40.0), sin(p.x * 8.0 + vSeed * 23.0));
          float d;
          if (vKind < 0.5) d = min(blob(p, vec2(0.02, 0.17 - 0.06 * p.x), vec2(0.46, 0.17)), blob(p, vec2(0.02, -0.17 + 0.06 * p.x), vec2(0.46, 0.17)));
          else if (vKind < 1.5) {
            d = blob(p, vec2(-0.16, 0.0), vec2(0.23, 0.26));
            d = min(d, min(blob(p, vec2(0.32, 0.12), vec2(0.18, 0.11)), blob(p, vec2(0.32, -0.12), vec2(0.18, 0.11))));
            d = min(d, min(blob(p, vec2(0.10, 0.34), vec2(0.17, 0.11)), blob(p, vec2(0.10, -0.34), vec2(0.17, 0.11)))) - 0.12;
          } else d = blob(p, vec2(0.0), vec2(0.62, 0.26));
          // the snow has broken in around it, and it dragged a little on its way in
          float hole = 1.0 - smoothstep(-0.35, 0.55, d), drag = (1.0 - smoothstep(0.06, 0.22, abs(p.y))) * smoothstep(-0.95, -0.4, p.x) * step(p.x, -0.2) * 0.35;
          return max(hole, drag);
        }
        void main() {
          float h = pit(vP), e = 0.06, r = length(vP);
          vec2 s = vec2(pit(vP + vec2(e, 0.0)) - h, pit(vP + vec2(0.0, e)) - h) / e;
          float k = 1.0 - 0.40 * h + clamp(dot(s, vL) * 0.16, -0.30, 0.26);
          gl_FragColor = vec4(vec3(mix(1.0, k, vOn * (1.0 - smoothstep(0.75, 1.0, r)))), 1.0);
        }`,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -60,
      blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    });
    const mesh = this.steps = new THREE.InstancedMesh(g, mat, STEPS);
    mesh.count = 0; mesh.frustumCulled = false; mesh.renderOrder = -1;
    this.stepAt = new Float64Array(STEPS * 3); this.nStep = 0;
    this.origin = { x: this.track.shift.x, z: this.track.shift.z };
    this.group.add(mesh);
  }
  step(p, l) {
    const [kind, size] = PRINT[p.kind];
    this.print(p, l.p.x, l.p.z, l.yaw || p.yaw, kind, size * p.size / this.kinds[p.kind].def.size * (kind === 2 && l.fore ? 0.6 : 1));
    if (p.v > 1.9) this.kit.cue?.('pad', this.scene(p), kind === 0 ? 0.5 : 0.14);
  }
  print(p, x, z, yaw, kind, size, old = 1) {
    const i = this.nStep++ % STEPS, e = 0.06, y = this.ground(p, x, z), sh = this.track.shift;
    n.set(y - this.ground(p, x + e, z), e, y - this.ground(p, x, z + e)).normalize();
    v.set(Math.cos(yaw), 0, -Math.sin(yaw)).addScaledVector(n, -(Math.cos(yaw) * n.x - Math.sin(yaw) * n.z)).normalize(); w.crossVectors(v, n);
    m4.makeBasis(v.multiplyScalar(size), n, w.multiplyScalar(size)).setPosition(x - sh.x, y + 0.004, z - sh.z);
    this.steps.setMatrixAt(i, m4);
    this.info.setXYZW(i, kind, old, this.r(), 0);
    this.stepAt[i * 3] = x; this.stepAt[i * 3 + 1] = y + 0.004; this.stepAt[i * 3 + 2] = z;
    this.steps.count = Math.min(STEPS, this.nStep);
    this.steps.instanceMatrix.needsUpdate = this.info.needsUpdate = true;
  }
  // the way it came: a line of older prints out of the trees to where it stands
  trodden(p, side) {
    const from = { s: p.s0 - 3 + 6 * this.r(), lat: p.lat0 + side * 15 }, path = this.way(from, { s: p.s0, lat: p.lat0 }, { wide: 0.6, brush: 1, spread: 0 });
    if (!path) return;
    const [kind, size] = PRINT.deer;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i], b = path[i + 1], yaw = Math.atan2(-(b.z - a.z), b.x - a.x), g = i % 2 ? 0.075 : -0.075;
      p.s = a.s;
      this.print(p, a.x + g * Math.sin(yaw), a.z + g * Math.cos(yaw), yaw, kind, size * 0.95, 0.8);
    }
    p.s = p.s0;
  }

  // where it is in the scene, up metres above its feet
  scene(p, up = 0) { return new THREE.Vector3(p.x - this.track.shift.x, p.y + up, p.z - this.track.shift.z); }

  /* ---- once a frame. pace is how fast the walker goes (m/s) ---- */
  update(dt, camS, camera, pace) {
    this.unfresh();
    if (this.building) {
      const t0 = performance.now();
      while (this.building && performance.now() - t0 < SLICE) {
        const k = this.building.next();
        if (k.done) this.building = null;
        if (k.value === 'draw') break;
      }
    }
    const T = this.track, sh = T.shift, U = this.kit.U;
    this.camS = camS; this.dt = Math.min(dt, 0.05); this.pace = pace;
    this.eye = this.eye ?? { x: 0, y: 0, z: 0 };
    this.eye.x = camera.position.x + sh.x; this.eye.y = camera.position.y; this.eye.z = camera.position.z + sh.z;

    // the next meeting comes after some distance, or, for someone standing still, after some time
    this.next ??= camS + 18 + 22 * this.r();
    if (this.met && !this.met.all.length) { this.met = null; this.plan(); }
    if (!this.met && this.amount > 0) {
      this.wait += this.dt;
      const still = this.wait > 150 / this.amount;
      if ((camS >= this.next || still) && (this.tryAt ?? 0) < this.t) {
        if (!this.bag.length) this.bag = BAG.map((k) => [this.r(), k]).sort((a, b) => a[0] - b[0]).map((a) => a[1]);
        const kind = still && pace < 0.1 ? 'fox' : this.bag.at(-1);
        if (this.call(kind)) { this.bag.pop(); this.wait = 0; } else this.tryAt = this.t + 4;
      }
    }
    if (!this.owl && this.kinds.owl && this.amount > 0 && (this.owlTry ?? 0) < this.t) { this.owlTry = this.t + 0.7; this.perch(); }
    this.t += this.dt;

    for (const p of [...this.out]) {
      p.far = Math.hypot(p.x - this.eye.x, p.z - this.eye.z);
      if (this.dt > 0 && p.script && p.script.next().done) { p.script = null; p.goal = 0; if (p.want.speed) p.want.speed *= 0.999; }
      // done with once it is out of sight, or well behind
      const back = p.kind === 'owl' ? 12 : 9;
      const beyond = T.locate(p.x, p.z, p.s);
      p.s = beyond.s;
      if (beyond.s < camS - back || (p.far > 52 && p.fade > 0.5 && p.v > 0.2)) p.goal = 0;
      p.fade = clamp(p.fade + (p.goal ? this.dt / 1.6 : -this.dt / 1.4), 0, 1);
      const sec = T.live.find((c) => p.s >= c.s0 && p.s < c.s1);
      if ((!p.goal && p.fade <= 0) || !sec) { this.drop(p); continue; }
      p.update(this.dt, sh);
      p.mesh.visible = p.shade.visible = sec.gi.baked && p.fade > 0;
      const own = p.mat.userData.own;
      for (const k in p.mat.userData.gi.uniforms) p.mat.userData.gi.uniforms[k].value = sec.gi.uniforms[k].value;
      own.uFade.value = p.fade; own.uShine.value = 1;
      const most = p.body.ranges.length - 1;
      p.layers(p.far < 9 * p.size ? most : p.far < 17 ? Math.ceil(most * 0.66) : p.far < 30 ? Math.ceil(most * 0.45) : 2);
    }
    this.under();
    if (sh.x !== this.origin.x || sh.z !== this.origin.z) {
      this.origin.x = sh.x; this.origin.z = sh.z;
      for (let i = 0; i < this.steps.count; i++) { const a = this.steps.instanceMatrix.array; a[i * 16 + 12] = this.stepAt[i * 3] - sh.x; a[i * 16 + 14] = this.stepAt[i * 3 + 2] - sh.z; }
      this.steps.instanceMatrix.needsUpdate = true;
    }
  }
  plan() { this.next = this.camS + lerp(GAP[0], GAP[1], this.r()) / Math.max(this.amount, 0.05); this.wait = 0; }
  drop(p) {
    this.out.splice(this.out.indexOf(p), 1);
    if (p === this.owl) this.owl = null;
    if (this.met) this.met.all = this.met.all.filter((q) => q !== p);
    this.give(p);
  }
  // sends everything away at once
  clear() { for (const p of [...this.out]) this.drop(p); this.met = null; }

  // the darkness on the snow right under each of them
  under() {
    const U = this.kit.U, sh = this.track.shift;
    let k = 0;
    for (const p of this.out) {
      if (p.kind === 'owl' || k >= 4 || !p.mesh.visible) continue;
      const L = p.kind === 'deer' || p.kind === 'stag' ? [0.52, 0.24, 0.50] : p.kind === 'fox' ? [0.30, 0.11, 0.55] : [0.15, 0.09, 0.6], S = p.size / this.kinds[p.kind].def.size * (p.kind === 'fox' ? 1.1 : 1);
      U.uBeastA.value[k].set(p.x - sh.x, p.z - sh.z, Math.cos(p.yaw), Math.sin(p.yaw));
      U.uBeastB.value[k].set(L[0] * S, L[1] * S, L[2] * p.fade, 0);
      k++;
    }
    U.uBeastN.value = k;
  }

  /* ---- their shadows in the moonlight: call before the scene is drawn ---- */
  shadow(renderer) {
    const U = this.kit.U;
    let list = this.out.filter((p) => p.kind !== 'owl' && p.mesh.visible && p.far < 45);
    if (!list.length) list = this.out.filter((p) => p.mesh.visible && p.far < 30);
    if (!list.length) {
      U.uBeastOn.value = 0;
      if (this.fresh) {
        this.fresh.shade.visible = true;
        this.toMap(renderer);
        this.fresh.shade.visible = false;
      }
      return;
    }
    for (const p of this.out) p.shade.visible = list.includes(p);
    const c = this.cam, sh = this.track.shift;
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9;
    c.position.set(0, 0, 0); c.up.set(0, 1, 0); c.lookAt(w.copy(MOON_DIR).negate()); c.updateMatrixWorld();
    m4.copy(c.matrixWorld).invert();
    for (const p of list) {
      const R = REACH[p.kind] * p.size;
      v.set(p.x - sh.x, p.y + 0.55 * R, p.z - sh.z).applyMatrix4(m4);
      x0 = Math.min(x0, v.x - R); x1 = Math.max(x1, v.x + R); y0 = Math.min(y0, v.y - R); y1 = Math.max(y1, v.y + R); z0 = Math.min(z0, v.z - R); z1 = Math.max(z1, v.z + R);
    }
    c.left = x0; c.right = x1; c.bottom = y0; c.top = y1; c.near = -z1 - 0.5; c.far = -z0 + 0.5;
    c.updateProjectionMatrix();
    U.uBeastM.value.multiplyMatrices(c.projectionMatrix, m4);
    U.uBeastOn.value = Math.min(1, ...list.map((p) => p.fade));
    this.toMap(renderer);
  }
  toMap(renderer) {
    const was = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.clear();
    renderer.render(this.casters, this.cam);
    renderer.setRenderTarget(was);
  }

  // Someone clicked: an animal under the pointer takes fright, and an owl hoots or flies. ray is in the scene.
  pick(ray) {
    for (const p of this.out) {
      if (!p.mesh.visible || p.fade < 0.5) continue;
      const R = REACH[p.kind] * p.size * 0.6;
      if (ray.distanceToPoint(this.scene(p, R)) > R * 1.1) continue;
      if (p.kind === 'owl') { if (p.open === 0) { p.at0.left = true; p.script = this.flight(p); } } else if (this.met) { this.met.flee = this.met.wary = true; p.want.look = this.eye; }
      return true;
    }
    return false;
  }
}
