import * as THREE from 'three';
import { Parts, TIMBER } from './trees.js';
import { COLORS } from '../config.js';
import { noise2, clamp, hash2 } from '../util.js';
import { finish, mound, tube } from './flora.js';

/*
  A small workshop for building things out of simple solids: houses, stalls, sleighs. It is a
  Parts (see trees.js), so tube() and mound() in flora.js can draw into it too, with two
  additions: everything is placed through the matrix m, and dust marks whether it belongs to a
  building (2), whose walls read the baked light a little way in front of themselves.
  Timber carries its grain in its texture coordinates, in metres, along then across.
*/

export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const tv = V(), tn = V(), n3 = new THREE.Matrix3(), tint = new THREE.Color();

export class Shape extends Parts {
  constructor(building = false) {
    super();
    this.m = new THREE.Matrix4();
    this.building = building;
  }
  vert(v, n, c, u, w, dust, kind) {
    tv.copy(v).applyMatrix4(this.m);
    tn.copy(n).applyNormalMatrix(n3.getNormalMatrix(this.m));
    super.vert(tv, tn, c, u, w, this.building && kind > 0.5 ? 2 : dust, kind);
  }
  // runs fn with everything it draws placed by a further matrix
  place(m, fn) {
    const old = this.m.clone();
    this.m.multiply(m);
    fn();
    this.m.copy(old);
  }
  at(x, y, z, turn, fn) { this.place(new THREE.Matrix4().makeRotationY(turn).setPosition(x, y, z), fn); }

  // A box about (x, y, z), sx by sy by sz, turned by the angles in rot (x, y, z). Its edges are
  // rounded off a little, as nothing made of wood or stone has a perfectly sharp one: they catch the
  // light. No two pieces of timber are quite the same colour.
  box(x, y, z, sx, sy, sz, col, kind = TIMBER, rot = null) {
    const h = [sx / 2, sy / 2, sz / 2], long = sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2, off = x * 3.1 + y * 1.7 + z * 2.3;
    const least = Math.min(sx, sy, sz), e = least < 0.028 ? 0 : Math.min(0.014, least * 0.2), M = new THREE.Matrix4();
    if (kind === TIMBER) col = tint.copy(col).multiplyScalar(0.86 + 0.28 * hash2(Math.round(x * 97 + z * 31), Math.round(y * 89 + sx * 13), 5));
    if (rot) M.makeRotationFromEuler(new THREE.Euler(...rot));
    M.setPosition(x, y, z);
    this.place(M, () => {
      const v = V(), n = V(), at = {};
      for (let a = 0; a < 3; a++) {
        const b = (a + 1) % 3, c = (a + 2) % 3, along = a === long ? (h[b] > h[c] ? b : c) : long, across = 3 - a - along;
        for (const s of [-1, 1]) {
          const i0 = this.count;
          n.set(0, 0, 0).setComponent(a, s);
          for (const [p, q] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            v.setComponent(a, s * h[a]).setComponent(b, p * (h[b] - e)).setComponent(c, q * (h[c] - e));
            const k = [0, 0, 0]; k[a] = s; k[b] = p; k[c] = q;
            at[a + ':' + k] = this.count;
            this.vert(v, n, col, v.getComponent(along) + off, v.getComponent(across) + off * 0.37, 0, kind);
          }
          this.i.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
        }
      }
      if (!e) return;
      // the rounding: strips between the faces, sharing their corners, and so shaded smoothly from one to the next
      for (let c = 0; c < 3; c++) for (const s of [-1, 1]) for (const t of [-1, 1]) {
        const a = (c + 1) % 3, b = (c + 2) % 3, id = (f, r) => { const k = [0, 0, 0]; k[a] = s; k[b] = t; k[c] = r; return at[f + ':' + k]; };
        const q = [id(a, -1), id(b, -1), id(b, 1), id(a, 1)];
        if (s * t < 0) q.reverse();
        this.i.push(q[0], q[1], q[2], q[0], q[2], q[3]);
      }
      for (const p of [-1, 1]) for (const q of [-1, 1]) for (const r of [-1, 1]) {
        const k = [p, q, r], t = [at['0:' + k], at['1:' + k], at['2:' + k]];
        if (p * q * r < 0) t.reverse();
        this.i.push(...t);
      }
    });
  }
  // a round bar from a to b
  bar(a, b, r0, r1, col, kind = TIMBER, sides = 8, caps = true) {
    const d = b.clone().sub(a), len = d.length(), e1 = V(), e2 = V(), n = V(), v = V(), s = this.count;
    d.normalize();
    e1.crossVectors(d, Math.abs(d.y) > 0.9 ? V(1) : V(0, 1)).normalize(); e2.crossVectors(d, e1);
    for (let i = 0; i <= 1; i++) for (let k = 0; k <= sides; k++) {
      const t = (k / sides) * Math.PI * 2, r = i ? r1 : r0;
      n.copy(e1).multiplyScalar(Math.cos(t)).addScaledVector(e2, Math.sin(t));
      this.vert(v.copy(i ? b : a).addScaledVector(n, r), n, col, i * len + a.y * 3.3, t * Math.max(r0, r1) + a.x, 0, kind);
    }
    this.grid(s, 2, sides + 1);
    if (!caps) return;
    for (const [c, r, g] of [[a, r0, -1], [b, r1, 1]]) {
      const i0 = this.count;
      n.copy(d).multiplyScalar(g);
      const pale = col.clone().lerp(new THREE.Color('#9a7a55'), 0.35);
      this.vert(c, n, pale, 0, 0, 0, 1);
      for (let k = 0; k <= sides; k++) { const t = (k / sides) * Math.PI * 2; this.vert(v.copy(c).addScaledVector(e1, Math.cos(t) * r).addScaledVector(e2, Math.sin(t) * r), n, pale, 0, 0, 0, 1); if (k) this.i.push(i0, i0 + k, i0 + k + 1); }
    }
  }
  // any three.js geometry in one colour
  geo(g, col, kind = 1, m = null) {
    const p = g.attributes.position, q = g.attributes.normal, s = this.count, v = V(), n = V();
    const put = () => { for (let i = 0; i < p.count; i++) this.vert(v.fromBufferAttribute(p, i), n.fromBufferAttribute(q, i), col, v.y, v.x + v.z, 0, kind); };
    if (m) this.place(m, put); else put();
    for (let i = 0; i < (g.index ? g.index.count : p.count); i++) this.i.push(s + (g.index ? g.index.getX(i) : i));
  }
  ball(c, r, col, kind = 1, sy = 1, detail = 10) { this.geo(new THREE.SphereGeometry(r, detail, Math.ceil(detail * 0.7)), col, kind, new THREE.Matrix4().makeScale(1, sy, 1).setPosition(c)); }
  poly(pts, n, col, kind = TIMBER) {   // a flat, convex polygon
    const s = this.count;
    for (const p of pts) this.vert(p, n, col, p.y, p.x + p.z, 0, kind);
    for (let i = 1; i + 1 < pts.length; i++) this.i.push(s, s + i, s + i + 1);
  }
  tube(pts, r0, r1, sides, col, snow = 0, kind = 1) { tube(this, pts, r0, r1, sides, col, kind, snow); }
  curve(pts, r, col, sides = 6, snow = 0) { this.tube(new THREE.CatmullRomCurve3(pts).getPoints(pts.length * 4), r, r, sides, col, snow); }
  mound(x, y, z, rx, rz, h, seed = 1, drop = null, rot = 0) { mound(this, V(x, y, z), rx, rz, h, rot, seed, drop, 5, 14); }

  // A sheet of snow lying over a surface: at(a, b, out) for a and b from 0 to 1 is the surface, and
  // deep the depth of the snow, which rounds off within `round` metres of the sheet's edges.
  // size is its extent in metres.
  sheet(at, size, deep, round, seed, na = 16, nb = 12, up = V(0, 1, 0)) {
    const pt = (a, b, out) => {
      const e = Math.min(Math.min(a, 1 - a) * size[0], Math.min(b, 1 - b) * size[1]), k = clamp(e / round, 0, 1);
      at(a, b, out);
      const h = deep * Math.sqrt(1 - (1 - k) ** 2) * (1 + 0.28 * noise2(a * size[0] * 0.8, b * size[1] * 0.8, seed) + 0.10 * noise2(a * size[0] * 2.6, b * size[1] * 2.6, seed + 1));
      return out.addScaledVector(up, h - 0.01);
    };
    // rows closer together near the edges, where the snow curves
    const ease = (i, n, s) => { const f = i / n, q = Math.min(0.3, round / s); return f < 0.25 ? q * Math.sin(f * 2 * Math.PI) : f > 0.75 ? 1 - q * Math.sin((1 - f) * 2 * Math.PI) : q + (1 - 2 * q) * (f - 0.25) * 2; };
    const s = this.count, p = V(), a1 = V(), b1 = V(), n = V(), h = 0.012;
    for (let i = 0; i <= na; i++) for (let j = 0; j <= nb; j++) {
      const a = ease(i, na, size[0]), b = ease(j, nb, size[1]);
      pt(a, b, p);
      const sa = a > 0.5 ? -1 : 1, sb = b > 0.5 ? -1 : 1;
      pt(a + sa * h, b, a1).sub(p).multiplyScalar(sa); pt(a, b + sb * h, b1).sub(p).multiplyScalar(sb);
      n.crossVectors(b1, a1).normalize();
      if (n.dot(up) < 0) n.negate();
      const edge = Math.min(i, na - i, j, nb - j);
      this.vert(p, n, COLORS.snow, 0, 0, 1, edge ? 3 : 2.45);
    }
    this.grid(s, na + 1, nb + 1);
  }
  done() { return finish(this); }
}
