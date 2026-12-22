import * as THREE from 'three';
import { TAU } from '../util.js';
import { COLORS, BULB_INTENSITY } from '../config.js';

/*
  Collects one section's decorations while it is built, then turns them into a handful of draw
  calls: one point cloud for every bulb, one batch of haze glows, one instanced mesh of
  ornaments, the wires, and the stars.

  Every bulb is also a light source for the section's baked lighting (see gi.js), so the bulbs
  light the snow and branches around them, with soft shadows and bounce light.
*/

const ORN_COLORS = ['#d4202c', '#d4202c', '#e0a540', '#b01830', '#e8e2d8'].map((h) => new THREE.Color(h));
const tmp = new THREE.Vector3();

export class Decor {
  constructor(section, r) {
    this.sec = section;
    this.r = r;
    this.bp = []; this.bc = []; this.bs = []; this.bph = []; this.bk = [];
    this.gc = []; this.gr = []; this.gcol = [];
    this.orn = [];
    this.wire = [];
    this.stars = [];
  }

  bulb(p, k = 1, size = 0.05) {
    const r = this.r, w = COLORS.warm, i = BULB_INTENSITY * k * (0.85 + 0.3 * r());
    this.bp.push(p.x, p.y, p.z);
    this.bc.push(w.r * i, w.g * i * (0.97 + 0.06 * r()), w.b * i);
    this.bs.push(size);
    this.bph.push(r());
    this.bk.push(k);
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
    return new THREE.Vector3(0, y, 0).applyMatrix4(item.m);
  }

  // a string of lights hung between two points, sagging in the middle
  span(A, B, sag) {
    const len = A.distanceTo(B), n = Math.max(3, Math.round(len / 0.3));
    let prev = null;
    for (let i = 0; i <= n; i++) {
      const t = i / n, p = new THREE.Vector3().lerpVectors(A, B, t);
      p.y -= sag * len * 4 * t * (1 - t);
      if (i > 0 && i < n) this.bulb(p, 0.9);
      if (prev) this.wire.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
      prev = p;
    }
    const mid = new THREE.Vector3().lerpVectors(A, B, 0.5);
    mid.y -= sag * len * 0.8;
    this.glow(mid, 1.2 + len * 0.15, 0.010 * (0.5 + len / 8));
    return mid;
  }

  // a lantern on a post at (s, lat), its arm reaching toward the trail
  lantern(s, lat) {
    const sec = this.sec, T = sec.track, L = sec.kit.flora.lantern;
    const w = T.worldAt(s, lat), c = T.sample(s), g = Math.sign(lat);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(w.x - sec.ox, w.y, w.z - sec.oz),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.atan2(g * c.nz, -g * c.nx) + (this.r() - 0.5) * 0.3), new THREE.Vector3(1, 1, 1));
    const post = new THREE.InstancedMesh(L.post, sec.mats.flora, 1);
    post.setMatrixAt(0, m);
    post.setColorAt(0, new THREE.Color(1, 0, 0));
    const glass = new THREE.Mesh(L.glass, sec.kit.glassMat);
    glass.applyMatrix4(m);
    sec.group.add(post, glass);
    sec.piles.push({ kind: 'post', s, lat, size: 1 });
    const f = L.flame.clone().applyMatrix4(m);
    this.bulb(f, 7, 0.07);
    this.glow(f, 1.1, 0.03);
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
      this.bulb(p, 0.85);
      if (prev && prev.distanceTo(p) < 1.2) this.wire.push(prev.x, prev.y, prev.z, p.x, p.y, p.z);
      prev = p;
    }
    this.glow(tmp.set(0, 0.45, 0).applyMatrix4(item.m), item.H * 0.55, 0.012);
  }

  // a fully dressed tree: lights all over, ornaments, a star, and its glow on the snow
  christmasTree(item) {
    const r = this.r, v = item.v, m = item.m, H = item.H;
    const p = new THREE.Vector3();
    for (const t of v.tiers) {
      const circ = TAU * t.R * H * item.wf;
      const nb = Math.round(circ * 2.1);
      for (let i = 0; i < nb; i++) {
        v.surface(t, r() * TAU, 0.55 + 0.45 * Math.sqrt(r()), true, p).applyMatrix4(m);
        this.bulb(this.nudge(p, item, 0.03, 0.03), 1.0);
      }
      const no = Math.round(circ * 0.6);
      for (let i = 0; i < no; i++) {
        v.surface(t, r() * TAU, 0.96, false, p);
        p.y -= t.thick * 0.8;
        p.applyMatrix4(m);
        this.nudge(p, item, 0.04, 0);
        if (this.orn.some((o) => o.p.distanceToSquared(p) < 0.09)) continue;   // no bunching
        this.orn.push({ p: p.clone(), s: 0.055 + r() * 0.035, c: ORN_COLORS[Math.floor(r() * ORN_COLORS.length)] });
      }
    }
    const top = new THREE.Vector3(0, 1.02, 0).applyMatrix4(m);
    top.y += 0.2;
    this.stars.push({ p: top, s: 0.3 + H * 0.01 });
    this.bulb(top, 3, 0.12);
    this.glow(top, 1.4, 0.06);
    this.glow(new THREE.Vector3(0, 0.42, 0).applyMatrix4(m), H * 0.85, 0.045);
  }

  finish() {
    const g = this.sec.group, kit = this.sec.kit;
    this.sec.emit = { n: this.bk.length, pos: new Float32Array(this.bp), power: new Float32Array(this.bk) };
    if (this.bs.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(this.bp, 3));
      geo.setAttribute('aColor', new THREE.Float32BufferAttribute(this.bc, 3));
      geo.setAttribute('aSize', new THREE.Float32BufferAttribute(this.bs, 1));
      geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(this.bph, 1));
      geo.computeBoundingSphere();
      g.add(new THREE.Points(geo, kit.bulbMat));
    }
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
      const mesh = new THREE.InstancedMesh(kit.ornGeo, this.sec.mats.orn, this.orn.length);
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
      g.add(new THREE.LineSegments(geo, kit.wireMat));
    }
    for (const st of this.stars) {
      const mesh = new THREE.Mesh(kit.starGeo, kit.starMat);
      mesh.position.copy(st.p);
      mesh.scale.setScalar(st.s);
      g.add(mesh);
      // turn the star to face the walker
      this.sec.updaters.push((t, cam) => {
        const wp = mesh.position, gp = g.position;
        mesh.rotation.y = Math.atan2(cam.position.x - (wp.x + gp.x), cam.position.z - (wp.z + gp.z));
      });
    }
  }
}
