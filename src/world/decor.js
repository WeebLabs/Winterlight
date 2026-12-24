import * as THREE from 'three';
import { TAU, noise2 } from '../util.js';
import { COLORS, HUES, BULB_INTENSITY } from '../config.js';
import { WIND } from './wind.js';

/*
  Collects one section's decorations while it is built, then turns them into a handful of draw
  calls: one point cloud for every bulb, one batch of haze glows, one instanced mesh of
  ornaments, the wires, and the stars.

  Every bulb is also a light source for the section's baked lighting (see gi.js), so the bulbs
  light the snow and branches around them, with soft shadows and bounce light.

  There are three kinds of electric light: warm-white bulbs, big C9 bulbs of painted glass, each
  a small lamp one can see the shape of (`cones`), and strings of miniature lights in mixed colours. Then
  there are candles, in lanterns, in ice, on sills and in clips on a tree.

  What hangs from a tree, or between two, moves with them in the wind: each bulb
  and wire end carries what it is tied to (TIE_GLSL in wind.js). The baked light stays where the
  bulbs are in still air, as they never move far.
*/

const ORN_COLORS = ['#d4202c', '#d4202c', '#e0a540', '#b01830', '#e8e2d8'].map((h) => new THREE.Color(h));
const tmp = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
// Sets of lights, as numbers into HUES: all warm white, or the old mixed colours, which come in a
// fixed order along a string of big bulbs and anyhow on a tree full of little ones.
export const WARM = [0], CLASSIC = [1, 3, 2, 4, 5], FEAST = [1, 2];
const STILL = [0, 0, 0, 0], FIXED = [STILL, STILL, STILL, STILL], DOWN = new THREE.Vector3(0, -1, 0);

// The ties of a point on a tree, and of a point t of the way along a string from A on tree ta to
// B on tree tb, sagging `deep` metres.
const onTree = (p, it) => [[p.x, p.y, p.z, it.H], [it.pos.x, it.pos.y, it.pos.z, 0], STILL, STILL];
const between = (A, ta, B, tb, t, deep) => [[A.x, A.y, A.z, ta.H], [ta.pos.x, ta.pos.y, ta.pos.z, t], [B.x, B.y, B.z, tb.H], [tb.pos.x, tb.pos.y, tb.pos.z, deep]];
export const TIES = ['aTieA', 'aFootA', 'aTieB', 'aFootB'];
const setTies = (geo, ties) => TIES.forEach((k, i) => geo.setAttribute(k, new THREE.Float32BufferAttribute(ties[i], 4)));

const SOLID = new THREE.Color(1, 0, -1);   // the instance colour of something that does not bend (see treeShader in kit.js)
export const POST = { pos: new THREE.Vector3(), H: 0 };   // what a string is tied to if not to a tree

export class Decor {
  constructor(section, r) {
    this.sec = section;
    this.r = r;
    this.bp = []; this.bc = []; this.bs = []; this.bph = []; this.bk = []; this.bt = [[], [], [], []];
    this.ep = []; this.eh = []; this.ed = [];
    this.cone = [];
    this.props = new Map(); this.puffs = [];
    this.wt = [[], [], [], []];
    this.gc = []; this.gr = []; this.gcol = [];
    this.orn = []; this.candles = [];
    this.wire = [];
    this.stars = [];
  }

  // a bulb at p, tied as `ties` says; or drawn by a point cloud of its own (`apart`) if it hangs
  // from something that moves by itself. cast is how much more light it throws on its surroundings
  // than its looks suggest: single lights and strings need it to leave a pool on the snow, while
  // the hundreds on a decorated tree do not.
  bulb(p, k, size, ties, cast = 1, apart = null, hue = 0, hood = 0) {
    const r = this.r, w = HUES[hue], i = BULB_INTENSITY * k * (0.85 + 0.3 * r());
    const c = [w.r * i, w.g * i * (0.97 + 0.06 * r()), w.b * i], ph = r();
    this.light(p, k * cast, hue, hood);
    if (apart) return this.points(apart.toArray(), c, [size], [ph], [STILL, STILL, STILL, STILL]);
    this.bp.push(p.x, p.y, p.z);
    this.bc.push(...c);
    this.bs.push(size);
    this.bph.push(ph);
    ties.forEach((v, j) => this.bt[j].push(...v));
  }
  // a light source for the bake alone, with nothing to see. hood: it shines mostly downward (see gi.js)
  light(p, power, hue = 0, hood = 0) {
    this.ep.push(p.x, p.y, p.z);
    this.bk.push(power);
    this.eh.push(hue);
    this.ed.push(hood);
  }
  // one of the big old bulbs, standing along `up`: a lamp of painted glass with its glow around it
  c9(p, hue, ties, it = null, up = UP, size = 1, cast = 1.5) {
    this.bulb(p, 0.62, 0.052 * size, ties, cast, null, hue);
    this.cone.push({ p: p.clone(), hue, it, up, size: size * (0.95 + 0.1 * this.r()) });
  }
  // A string of lights run along an edge that does not move, from A to B: big bulbs a foot apart, or
  // miniature ones closer together. It sags a little between its clips.
  run(A, B, set, mini = false, from = 0) {
    const len = A.distanceTo(B), n = Math.max(2, Math.round(len / (mini ? 0.13 : 0.3))), p = new THREE.Vector3(), prev = new THREE.Vector3();
    for (let i = 0; i <= n; i++) {
      p.lerpVectors(A, B, i / n);
      p.y -= 0.03 * Math.abs(Math.sin(i * (mini ? 0.5 : 1.1) + from));
      const hue = set[(i + from) % set.length];
      if (i) this.line(prev, p, FIXED, FIXED);
      if (mini) this.bulb(p, 0.5, 0.026, FIXED, 0.3, null, hue); else this.c9(p, hue, FIXED, null, DOWN, 1, 0.3);
      prev.copy(p);
    }
    return from + n;
  }

  // Places one of the things in props.js at (s, lat), facing the trail and turned `turn` radians toward
  // someone coming up it. lights: the set its edges are strung with, if any; mini: with small bulbs.
  // Returns its matrix.
  prop(thing, s, lat, { turn = 0, lights = null, mini = false, edges = null, scale = 1, sink = 0, y = null, glow = 1, pile = null, flex = 0 } = {}) {
    const sec = this.sec, T = sec.track, w = T.worldAt(s, lat), c = T.sample(s), g = Math.sign(lat) || 1, ct = Math.cos(turn), st = Math.sin(turn);
    const th = Math.atan2(-g * ct * c.nx - st * c.dx, -g * ct * c.nz - st * c.dz);
    const pos = new THREE.Vector3(w.x - sec.ox, (y ?? w.y) - sink, w.z - sec.oz), m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(UP, th), new THREE.Vector3(scale, scale, scale));
    this.put(thing.geo, 'flora', m);
    if (thing.solids?.length) thing.geo.userData.house = true;   // the bake knows its shape already (see shade.js)
    if (thing.glass) this.put(thing.glass, 'window', m);
    for (const l of thing.lights ?? []) {
      const p = l.p.clone().applyMatrix4(m);
      if (l.bulb) { this.bulb(p, 1.2, l.bulb, FIXED, l.power / 1.2); this.glow(p, 0.5 + l.power * 0.05, 0.03 * glow); } else this.light(p, l.power, 0, l.hood);
    }
    if (lights) { let from = 0; for (const [i, [a, b]] of thing.lines.entries()) if (!edges || edges.includes(i)) from = this.run(a.clone().applyMatrix4(m), b.clone().applyMatrix4(m), lights, mini, from); }
    for (const p of thing.smoke ?? []) this.puffs.push(p.clone().applyMatrix4(m));
    for (const b of thing.solids ?? []) {
      const q = new THREE.Vector3(b.x, 0, b.z).applyMatrix4(m);
      sec.solids.push({ ...b, x: q.x, z: q.z, y: q.y, cos: Math.cos(th), sin: Math.sin(th) });
    }
    if (pile) sec.piles.push(pile === 'house' ? { kind: 'house', s, lat, y: pos.y, hw: thing.size[0], hd: thing.size[1], ct, st, g, size: 1 } : { kind: pile, s, lat, size: Math.max(...thing.size) });
    return m;
  }
  put(geo, kind, m) {
    if (!this.props.has(geo)) this.props.set(geo, { kind, list: [] });
    this.props.get(geo).list.push(m);
  }
  // a bare pole for the end of a string of lights
  pole(s, lat, H) {
    const w = this.sec.track.worldAt(s, lat);
    this.put(this.sec.kit.things.pole, 'flora', new THREE.Matrix4().makeScale(1, H, 1).setPosition(w.x - this.sec.ox, w.y, w.z - this.sec.oz));
    this.sec.piles.push({ kind: 'post', s, lat, size: 1, r: 0.055 });
  }
  // a candle in a lantern of ice, set down in the snow
  iceLantern(s, lat) {
    const sec = this.sec, kit = sec.kit, L = kit.things.ice[Math.floor(this.r() * 2)], w = sec.track.worldAt(s, lat), k = 0.95 + 0.45 * this.r();
    const m = new THREE.Matrix4().makeRotationY(this.r() * TAU).scale(tmp.setScalar(k)).setPosition(w.x - sec.ox, w.y - 0.035, w.z - sec.oz);
    this.put(L.geo, 'flora', m);
    this.put(L.glass, 'glass', new THREE.Matrix4().copy(m).multiply(new THREE.Matrix4().makeTranslation(0, L.lift, 0)));
    const p = new THREE.Vector3(0, 0.2, 0).applyMatrix4(m);
    this.light(p, 3.4);
    this.glow(p, 0.55, 0.035);
  }
  points(pos, col, size, phase, ties) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));
    geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phase, 1));
    setTies(geo, ties);
    geo.computeBoundingSphere();
    return new THREE.Points(geo, this.sec.kit.bulbMat);
  }
  line(p, q, tp, tq) {
    this.wire.push(p.x, p.y, p.z, q.x, q.y, q.z);
    for (const t of [tp, tq]) t.forEach((v, j) => this.wt[j].push(...v));
  }
  glow(p, radius, strength, hue = 0) {
    const w = HUES[hue];
    this.gc.push(p.x, p.y, p.z);
    this.gr.push(radius);
    this.gcol.push(w.r * strength, w.g * strength, w.b * strength);
  }
  // push a point on a tree out from its trunk, and up a little, so it sits on the snow
  nudge(p, item, out, up) {
    const dx = p.x - item.pos.x, dz = p.z - item.pos.z, l = Math.hypot(dx, dz) || 1;
    p.x += (dx / l) * out; p.z += (dz / l) * out; p.y += up;
    return p;
  }
  // a point on the tree's branches facing `toward` (section-local), at height h above its base
  anchor(item, toward, h) {
    tmp.copy(toward).applyMatrix4(item.inv);
    const th = Math.atan2(tmp.z, tmp.x);
    const y = Math.min(0.9, Math.max(0.12, h / item.H));
    for (let k = 0; k < 6; k++) {   // between tiers there is no branch: try a little lower
      const p = item.v.outerPoint(th, y - k * 0.02, new THREE.Vector3());
      if (p) return this.nudge(p.applyMatrix4(item.m), item, 0.02, 0.01);
    }
    // or tie it round the bare trunk
    const k = item.v.trunkR(y);
    return new THREE.Vector3(Math.cos(th) * k, y, Math.sin(th) * k).applyMatrix4(item.m);
  }

  // A string of lights hung from point A on tree ta to B on tb, sagging in the middle: warm bulbs, or
  // big coloured ones. Either end may be tied to something that does not move (POST). cast is how
  // much of its light it throws on the snow: over a village street it is little, or the strings, which
  // hang everywhere, would drown the pools under the lamps and windows in one even glow.
  span(A, ta, B, tb, sag, set = WARM, cast = 1) {
    const len = A.distanceTo(B), n = Math.max(3, Math.round(len / 0.3));
    let prev = null, tp = null;
    for (let i = 0; i <= n; i++) {
      const t = i / n, p = new THREE.Vector3().lerpVectors(A, B, t);
      p.y -= sag * len * 4 * t * (1 - t);
      const ties = between(A, ta, B, tb, t, sag * len);
      if (i > 0 && i < n) { if (set === WARM) this.bulb(p, 0.9, 0.05, ties, 1.9 * cast); else this.c9(p, set[i % set.length], ties, null, DOWN, 1, 2.2 * cast); }
      if (prev) this.line(prev, p, tp, ties);
      prev = p; tp = ties;
    }
    const mid = new THREE.Vector3().lerpVectors(A, B, 0.5);
    mid.y -= sag * len * 0.8;
    this.glow(mid, 1.2 + len * 0.15, 0.010 * (0.5 + len / 8) * (set === WARM ? 1 : 0.5));
    return mid;
  }

  // a lantern on a post at (s, lat), its arm reaching toward the trail and its head swinging free
  lantern(s, lat, street = false) {
    const sec = this.sec, T = sec.track, L = sec.kit.flora.lantern[street ? 2 : this.r() < 0.6 ? 0 : 1];
    const w = T.worldAt(s, lat), c = T.sample(s), g = Math.sign(lat);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(w.x - sec.ox, w.y, w.z - sec.oz),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(g * c.nz, -g * c.nx) + (this.r() - 0.5) * 0.3), new THREE.Vector3(1, 1, 1));
    const post = new THREE.InstancedMesh(L.post, sec.mats.flora, 1);
    post.setMatrixAt(0, m);
    post.setColorAt(0, new THREE.Color(1, 0, -1));   // see treeShader in kit.js
    const hang = new THREE.Group(), turn = new THREE.Group();
    hang.position.copy(L.hook).applyMatrix4(m);
    turn.quaternion.setFromRotationMatrix(m);
    const head = new THREE.InstancedMesh(L.head, sec.mats.flora, 1);
    head.setMatrixAt(0, new THREE.Matrix4());
    head.setColorAt(0, new THREE.Color(1, 0, -1));
    const f = L.flame.clone().multiplyScalar(L.scale).add(L.hook).applyMatrix4(m);
    turn.add(head, new THREE.Mesh(L.glass, sec.kit.glassMat), this.bulb(f, 2.6, 0.05, null, street ? 22 : 6.5, L.flame, 0, street ? 1 : 0));
    turn.scale.setScalar(L.scale);
    hang.add(turn);
    sec.group.add(post, hang);
    sec.piles.push({ kind: 'post', s, lat, size: 1, r: 0.055 });
    // the top of the post, or of the crook, where an owl might sit, facing the trail and who comes along it
    const top = new THREE.Vector3(...(street ? [0, 3.13, 0] : L === sec.kit.flora.lantern[1] ? [0.19, 2.25, 0] : [0, 2.2, 0])).applyMatrix4(m);
    sec.perches.push({ p: top, yaw: Math.atan2(g * c.nz + 0.8 * c.dz, -g * c.nx - 0.8 * c.dx), s, lat });
    this.glow(f, 1.1, 0.03);
    sec.halos.push({ kind: 0, p: f });
    this.swing(hang);
  }
  // A lantern is a real pendulum, pushed by the gusts and the eddies in them. x and z are how far
  // it leans each way (rad), and vx and vz how fast.
  swing(hang) {
    const sec = this.sec, id = this.sec.s0 * 0.37 + hang.position.x, W0 = 5.2;
    let x = 0, z = 0, vx = 0, vz = 0, last = null, was = 0;
    sec.updaters.push((t, cam) => {
      const dt = last === null ? 0 : Math.min(0.05, Math.max(0, t - last));
      last = t;
      if (!dt || !sec.group.visible) return;
      tmp.copy(hang.position).add(sec.group.position);
      if (tmp.distanceToSquared(cam.position) > 3600) return;
      const wind = sec.kit.wind, g = wind.gustAt(tmp.x, tmp.z);
      const a = g * (0.13 + 0.22 * noise2(t * 1.3, id, 31)) + 0.012 * noise2(t * 0.7, id, 33), b = g * 0.16 * noise2(t * 1.1, id, 32);
      vx += (W0 * W0 * (WIND[0] * a - WIND[1] * b - x) - 0.42 * vx) * dt; x += vx * dt;
      vz += (W0 * W0 * (WIND[1] * a + WIND[0] * b - z) - 0.42 * vz) * dt; z += vz * dt;
      hang.rotation.set(-z, 0, x);
      // the hook squeaks as it turns back at the end of a wide swing
      const v = vx * WIND[0] + vz * WIND[1];
      if (v * was < 0 && Math.hypot(x, z) > 0.13) sec.kit.cue?.('creak', tmp, Math.min(1, Math.hypot(x, z) / 0.25));
      was = v;
    });
  }

  // a loose spiral of lights wound up a tree
  garland(item, set = WARM) {
    const r = this.r, v = item.v;
    const turns = 1.6 + r() * 1.4, dir = r() < 0.5 ? -1 : 1, th0 = r() * TAU;
    const n = Math.round(item.H * 11);
    let prev = null;
    for (let i = 0; i < n; i++) {
      const u = 0.14 + (0.74 * i) / (n - 1);
      const p = v.outerPoint(th0 + dir * turns * TAU * u, u, new THREE.Vector3());
      if (!p) { prev = null; continue; }
      this.nudge(p.applyMatrix4(item.m), item, 0.03, 0.02);
      if (set === WARM) this.bulb(p, 0.85, 0.05, onTree(p, item), 1.3); else this.c9(p, set[i % set.length], onTree(p, item), item);
      if (prev && prev.distanceTo(p) < 1.2) this.line(prev, p, onTree(prev, item), onTree(p, item));
      prev = p;
    }
    this.glow(tmp.set(0, 0.45, 0).applyMatrix4(item.m), item.H * 0.55, set === WARM ? 0.012 : 0.006);
  }

  // a fully dressed tree: lights all over, ornaments, a star, and its glow on the snow
  // far: it stands deep in the woods, so it has only its lights and a small star
  // style: 'warm' bulbs all over; 'mini' lights in mixed colours; 'c9', fewer and bigger bulbs; or
  // 'candle', real candles clipped to the ends of the boughs, as it once was done
  christmasTree(item, far = false, style = 'warm') {
    const r = this.r, v = item.v, m = item.m, H = item.H;
    const p = new THREE.Vector3();
    for (const t of v.tiers) {
      const circ = TAU * t.R * H * item.wf;
      const nb = Math.round(circ * (far ? 1.7 : 2.1) * { warm: 1, mini: 1.5, c9: 0.85, candle: 0 }[style] * (style === 'warm' ? 1 : Math.min(1, 0.35 + H / 9)));
      const nc = style === 'candle' ? Math.round(circ * 0.55) : 0;
      for (let i = 0; i < nc; i++) {
        v.surface(t, (i + 0.2 + 0.6 * r()) / nc * TAU, 0.93, true, p).applyMatrix4(m);
        this.nudge(p, item, 0.02, 0.05);
        const h = 0.10 + 0.04 * r();
        this.candles.push({ it: item, p: p.clone(), s: h });
        p.y += h + 0.03;
        this.bulb(p, 1.25, 0.055, onTree(p, item), 2.1);
        this.glow(p, 0.22, 0.02);
      }
      for (let i = 0; i < nb; i++) {
        v.surface(t, r() * TAU, 0.55 + 0.45 * Math.sqrt(r()), true, p).applyMatrix4(m);
        this.nudge(p, item, 0.03, 0.03);
        const hue = CLASSIC[Math.floor(r() * CLASSIC.length)];
        if (style === 'c9') this.c9(p, hue, onTree(p, item), item, new THREE.Vector3(p.x - item.pos.x, 0.8, p.z - item.pos.z).normalize(), 1.15, 1.0);
        else if (style === 'mini') this.bulb(p, 0.85, 0.034, onTree(p, item), 0.75, null, hue);
        else this.bulb(p, 1.0, 0.05, onTree(p, item));
      }
      const no = far ? 0 : Math.round(circ * 0.6);
      for (let i = 0; i < no; i++) {
        v.surface(t, r() * TAU, 0.96, false, p);
        p.y -= t.thick * 0.8;
        p.applyMatrix4(m);
        this.nudge(p, item, 0.04, 0);
        if (this.orn.some((o) => o.p.distanceToSquared(p) < 0.09)) continue;   // no bunching
        this.orn.push({ it: item, p: p.clone(), s: 0.055 + r() * 0.035, c: ORN_COLORS[Math.floor(r() * ORN_COLORS.length)] });
      }
    }
    const top = new THREE.Vector3(0, 1.02, 0).applyMatrix4(m);
    top.y += 0.2;
    this.stars.push({ it: item, p: top, s: 0.3 + H * 0.01 });
    this.sec.halos.push({ kind: 1, p: new THREE.Vector3(0, 0.5, 0).applyMatrix4(m) });
    this.bulb(top, 3, 0.12, onTree(top, item));
    this.sec.voices.push({ kind: 'glass', p: new THREE.Vector3(0, 0.35, 0).applyMatrix4(m) });
    this.glow(top, 1.4, 0.06);
    this.glow(new THREE.Vector3(0, 0.42, 0).applyMatrix4(m), H * 0.85, style === 'warm' ? 0.045 : style === 'candle' ? 0.03 : 0.018);
    if (style === 'mini' || style === 'c9') item.mat = 'plain';   // no warm glow from within
  }

  finish() {
    const g = this.sec.group, kit = this.sec.kit;
    this.sec.emit = { n: this.bk.length, pos: new Float32Array(this.ep), power: new Float32Array(this.bk), hue: new Uint8Array(this.eh), hood: new Uint8Array(this.ed) };
    if (this.bs.length) g.add(this.points(this.bp, this.bc, this.bs, this.bph, this.bt));
    if (this.gr.length) {
      const geo = new THREE.InstancedBufferGeometry();
      geo.index = kit.quad.index;
      geo.setAttribute('position', kit.quad.attributes.position);
      geo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array(this.gc), 3));
      geo.setAttribute('aRadius', new THREE.InstancedBufferAttribute(new Float32Array(this.gr), 1));
      geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(new Float32Array(this.gcol), 3));
      geo.instanceCount = this.gr.length;
      const mesh = new THREE.Mesh(geo, kit.hazeMat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      g.add(mesh);
    }
    const mats = { flora: this.sec.mats.flora, window: kit.windowMat, glass: kit.glassMat };
    for (const [geo, { kind, list }] of this.props) {
      const mesh = new THREE.InstancedMesh(geo, mats[kind], list.length);
      list.forEach((m, i) => { mesh.setMatrixAt(i, m); if (kind === 'flora') mesh.setColorAt(i, SOLID); });
      mesh.computeBoundingSphere();
      g.add(mesh);
    }
    if (this.puffs.length) {
      const N = 28, geo = new THREE.InstancedBufferGeometry(), a = [];
      for (const p of this.puffs) for (let i = 0; i < N; i++) a.push(p.x, p.y, p.z, (i + 0.4 * this.r()) / N);
      geo.index = kit.quad.index;
      geo.setAttribute('position', kit.quad.attributes.position);
      geo.setAttribute('aPuff', new THREE.InstancedBufferAttribute(new Float32Array(a), 4));
      geo.instanceCount = a.length / 4;
      const mesh = new THREE.Mesh(geo, kit.smokeMat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      g.add(mesh);
    }
    const hang = (geo, list) => geo.setAttribute('aHang', new THREE.InstancedBufferAttribute(new Float32Array(list.flatMap(({ it }) => (it ? [it.pos.x, it.pos.y, it.pos.z, it.H] : STILL))), 4));
    if (this.cone.length) {
      const geo = kit.coneGeo.clone(), q = new THREE.Quaternion(), m = new THREE.Matrix4(), s = new THREE.Vector3(), c = new THREE.Color();
      geo.userData = {};
      hang(geo, this.cone);
      const mesh = new THREE.InstancedMesh(geo, kit.coneMat, this.cone.length);
      this.cone.forEach((o, i) => { mesh.setMatrixAt(i, m.compose(o.p, q.setFromUnitVectors(UP, o.up), s.setScalar(o.size))); mesh.setColorAt(i, c.copy(HUES[o.hue]).multiplyScalar(1.4)); });
      mesh.computeBoundingSphere();
      g.add(mesh);
    }
    if (this.candles.length) {
      const geo = kit.things.candle.clone(), m = new THREE.Matrix4(), c = new THREE.Color('#efe4cc');
      geo.userData = {};
      hang(geo, this.candles);
      const mesh = new THREE.InstancedMesh(geo, this.sec.mats.orn, this.candles.length);
      this.candles.forEach((o, i) => { mesh.setMatrixAt(i, m.makeScale(o.s, o.s, o.s).setPosition(o.p)); mesh.setColorAt(i, c); });
      mesh.computeBoundingSphere();
      g.add(mesh);
    }
    if (this.orn.length) {
      const geo = kit.ornGeo.clone();
      geo.userData = {};
      geo.setAttribute('aHang', new THREE.InstancedBufferAttribute(new Float32Array(this.orn.flatMap(({ it }) => [it.pos.x, it.pos.y, it.pos.z, it.H])), 4));
      const mesh = new THREE.InstancedMesh(geo, this.sec.mats.orn, this.orn.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      this.orn.forEach((o, i) => {
        mesh.setMatrixAt(i, m.compose(o.p, q, s.setScalar(o.s)));
        mesh.setColorAt(i, o.c);
      });
      mesh.computeBoundingSphere();
      g.add(mesh);
    }
    if (this.wire.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(this.wire, 3));
      setTies(geo, this.wt);
      g.add(new THREE.LineSegments(geo, kit.wireMat));
    }
    for (const st of this.stars) {
      const mesh = new THREE.Mesh(kit.starGeo, kit.starMat);
      mesh.position.copy(st.p);
      mesh.scale.setScalar(st.s);
      g.add(mesh);
      // the star rides on the tree's tip, and turns to face the walker
      const foot = new THREE.Vector3(), y = (st.p.y - st.it.pos.y) / st.it.H;
      this.sec.updaters.push((t, cam) => {
        const wp = mesh.position, gp = g.position;
        kit.wind.swayTop(foot.copy(st.it.pos).add(gp), st.it.pos, st.it.H, y, wp).add(st.p);
        mesh.rotation.y = Math.atan2(cam.position.x - (wp.x + gp.x), cam.position.z - (wp.z + gp.z));
      });
    }
  }
}
