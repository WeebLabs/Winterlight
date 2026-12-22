import * as THREE from 'three';
import { TAU, noise2 } from '../util.js';
import { COLORS, BULB_INTENSITY } from '../config.js';
import { WIND } from './wind.js';

/*
  Collects one section's decorations while it is built, then turns them into a handful of draw
  calls: one point cloud for every bulb, one batch of haze glows, one instanced mesh of
  ornaments, the wires, and the stars.

  Every bulb is also a light source for the section's baked lighting (see gi.js), so the bulbs
  light the snow and branches around them, with soft shadows and bounce light.

  Everything here hangs from a tree, or between two, and moves with them in the wind: each bulb
  and wire end carries what it is tied to (TIE_GLSL in wind.js). The baked light stays where the
  bulbs are in still air, as they never move far.
*/

const ORN_COLORS = ['#d4202c', '#d4202c', '#e0a540', '#b01830', '#e8e2d8'].map((h) => new THREE.Color(h));
const tmp = new THREE.Vector3();
const STILL = [0, 0, 0, 0];

// The ties of a point on a tree, and of a point t of the way along a string from A on tree ta to
// B on tree tb, sagging `deep` metres.
const onTree = (p, it) => [[p.x, p.y, p.z, it.H], [it.pos.x, it.pos.y, it.pos.z, 0], STILL, STILL];
const between = (A, ta, B, tb, t, deep) => [[A.x, A.y, A.z, ta.H], [ta.pos.x, ta.pos.y, ta.pos.z, t], [B.x, B.y, B.z, tb.H], [tb.pos.x, tb.pos.y, tb.pos.z, deep]];
const TIES = ['aTieA', 'aFootA', 'aTieB', 'aFootB'];
const setTies = (geo, ties) => TIES.forEach((k, i) => geo.setAttribute(k, new THREE.Float32BufferAttribute(ties[i], 4)));

export class Decor {
  constructor(section, r) {
    this.sec = section;
    this.r = r;
    this.bp = []; this.bc = []; this.bs = []; this.bph = []; this.bk = []; this.bt = [[], [], [], []];
    this.ep = [];
    this.wt = [[], [], [], []];
    this.gc = []; this.gr = []; this.gcol = [];
    this.orn = [];
    this.wire = [];
    this.stars = [];
  }

  // a bulb at p, tied as `ties` says; or drawn by a point cloud of its own (`apart`) if it hangs
  // from something that moves by itself. cast is how much more light it throws on its surroundings
  // than its looks suggest: single lights and strings need it to leave a pool on the snow, while
  // the hundreds on a decorated tree do not.
  bulb(p, k, size, ties, cast = 1, apart = null) {
    const r = this.r, w = COLORS.warm, i = BULB_INTENSITY * k * (0.85 + 0.3 * r());
    const c = [w.r * i, w.g * i * (0.97 + 0.06 * r()), w.b * i], ph = r();
    this.ep.push(p.x, p.y, p.z);
    this.bk.push(k * cast);
    if (apart) return this.points(apart.toArray(), c, [size], [ph], [STILL, STILL, STILL, STILL]);
    this.bp.push(p.x, p.y, p.z);
    this.bc.push(...c);
    this.bs.push(size);
    this.bph.push(ph);
    ties.forEach((v, j) => this.bt[j].push(...v));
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
  glow(p, radius, strength) {
    const w = COLORS.warm;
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

  // a string of lights hung from point A on tree ta to B on tb, sagging in the middle
  span(A, ta, B, tb, sag) {
    const len = A.distanceTo(B), n = Math.max(3, Math.round(len / 0.3));
    let prev = null, tp = null;
    for (let i = 0; i <= n; i++) {
      const t = i / n, p = new THREE.Vector3().lerpVectors(A, B, t);
      p.y -= sag * len * 4 * t * (1 - t);
      const ties = between(A, ta, B, tb, t, sag * len);
      if (i > 0 && i < n) this.bulb(p, 0.9, 0.05, ties, 1.9);
      if (prev) this.line(prev, p, tp, ties);
      prev = p; tp = ties;
    }
    const mid = new THREE.Vector3().lerpVectors(A, B, 0.5);
    mid.y -= sag * len * 0.8;
    this.glow(mid, 1.2 + len * 0.15, 0.010 * (0.5 + len / 8));
    return mid;
  }

  // a lantern on a post at (s, lat), its arm reaching toward the trail and its head swinging free
  lantern(s, lat) {
    const sec = this.sec, T = sec.track, L = sec.kit.flora.lantern[this.r() < 0.6 ? 0 : 1];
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
    const f = L.flame.clone().add(L.hook).applyMatrix4(m);
    turn.add(head, new THREE.Mesh(L.glass, sec.kit.glassMat), this.bulb(f, 2.6, 0.05, null, 6.5, L.flame));
    hang.add(turn);
    sec.group.add(post, hang);
    sec.piles.push({ kind: 'post', s, lat, size: 1 });
    this.glow(f, 1.1, 0.03);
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
  garland(item) {
    const r = this.r, v = item.v;
    const turns = 1.6 + r() * 1.4, dir = r() < 0.5 ? -1 : 1, th0 = r() * TAU;
    const n = Math.round(item.H * 11);
    let prev = null;
    for (let i = 0; i < n; i++) {
      const u = 0.14 + (0.74 * i) / (n - 1);
      const p = v.outerPoint(th0 + dir * turns * TAU * u, u, new THREE.Vector3());
      if (!p) { prev = null; continue; }
      this.nudge(p.applyMatrix4(item.m), item, 0.03, 0.02);
      this.bulb(p, 0.85, 0.05, onTree(p, item), 1.3);
      if (prev && prev.distanceTo(p) < 1.2) this.line(prev, p, onTree(prev, item), onTree(p, item));
      prev = p;
    }
    this.glow(tmp.set(0, 0.45, 0).applyMatrix4(item.m), item.H * 0.55, 0.012);
  }

  // a fully dressed tree: lights all over, ornaments, a star, and its glow on the snow
  // far: it stands deep in the woods, so it has only its lights and a small star
  christmasTree(item, far = false) {
    const r = this.r, v = item.v, m = item.m, H = item.H;
    const p = new THREE.Vector3();
    for (const t of v.tiers) {
      const circ = TAU * t.R * H * item.wf;
      const nb = Math.round(circ * (far ? 1.7 : 2.1));
      for (let i = 0; i < nb; i++) {
        v.surface(t, r() * TAU, 0.55 + 0.45 * Math.sqrt(r()), true, p).applyMatrix4(m);
        this.nudge(p, item, 0.03, 0.03);
        this.bulb(p, 1.0, 0.05, onTree(p, item));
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
    this.bulb(top, 3, 0.12, onTree(top, item));
    this.sec.voices.push({ kind: 'glass', p: new THREE.Vector3(0, 0.35, 0).applyMatrix4(m) });
    this.glow(top, 1.4, 0.06);
    this.glow(new THREE.Vector3(0, 0.42, 0).applyMatrix4(m), H * 0.85, 0.045);
  }

  finish() {
    const g = this.sec.group, kit = this.sec.kit;
    this.sec.emit = { n: this.bk.length, pos: new Float32Array(this.ep), power: new Float32Array(this.bk) };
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
