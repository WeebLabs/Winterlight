import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, clamp, TAU, noise2 } from '../util.js';
import { COLORS } from '../config.js';
import { Parts } from './trees.js';

/*
  The undergrowth and the bare trees between the spruces:
  - frosted shrubs: a fan of curved cards cut out by a twig texture;
  - birches: a pale, leaning stem with rising limbs that end in the same frosted twigs;
  - boulders with a pillow of snow on top;
  - lantern posts for the side of the trail.
  They use the spruce shader (treeShader in kit.js) with the twig texture in place of the needles,
  so they carry the same attributes (see trees.js) and take the same baked light.
*/

/* ---- the twig texture: a branching spray growing along +u, its twigs coated in frost.
   R is shade, G is frost, A is coverage. Same size and layout as the needle texture. ---- */
export function makeTwigTexture(W = 512, H = 256) {
  const N = W * H, R = new Float32Array(N), G = new Float32Array(N), A = new Float32Array(N);
  const r = rng(4242);
  const stamp = (x, y, rad, shade, snow) => {
    const x0 = Math.max(0, Math.floor(x - rad - 1)), x1 = Math.min(W - 1, Math.ceil(x + rad + 1));
    const y0 = Math.max(0, Math.floor(y - rad - 1)), y1 = Math.min(H - 1, Math.ceil(y + rad + 1));
    for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
      const a = clamp(rad + 0.5 - Math.hypot(px + 0.5 - x, py + 0.5 - y), 0, 1);
      if (a <= 0) continue;
      const i = py * W + px;
      R[i] += (shade - R[i]) * a; G[i] += (snow - G[i]) * a; A[i] += (1 - A[i]) * a;
    }
  };
  const grow = (x, y, ang, len, w, depth) => {
    const n = Math.ceil(len / 1.2), bend = (r() - 0.5) * 0.9 / n;
    let nextKid = len * (0.18 + r() * 0.12), side = r() < 0.5 ? -1 : 1;
    for (let i = 0; i <= n; i++) {
      const t = i / n, ww = w * (1 - 0.65 * t);
      stamp(x, y, ww * 0.5, 0.3 + 0.35 * r(), depth > 0 ? 0.45 : 0.15);
      // frost sits along one side of each twig, thicker toward the ends
      if (r() < 0.75) stamp(x + (r() - 0.5), y - ww * 0.42 - 0.2, Math.max(0.55, ww * 0.42) * (0.7 + 0.7 * r()), 0.9 + 0.1 * r(), 1);
      if (depth < 4 && t * len > nextKid && t < 0.95) {
        nextKid += len * (0.11 + 0.1 * r());
        side = -side;
        grow(x, y, ang + side * (0.42 + 0.4 * r()), len * (0.34 + 0.24 * r()) * (1.1 - 0.5 * t), Math.max(ww * 0.62, 0.8), depth + 1);
      }
      ang += bend + (r() - 0.5) * 0.05;
      x += Math.cos(ang) * 1.2; y += Math.sin(ang) * 1.2;
      if (y < 4 || y > H - 4 || x > W - 4 || x < 0) return;
    }
  };
  grow(2, H / 2, 0, W * 0.92, 6.5, 0);
  grow(2, H / 2 - 4, -0.2, W * 0.62, 4.5, 1);
  grow(2, H / 2 + 4, 0.22, W * 0.66, 4.5, 1);
  const data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const a = A[i];
    data[i * 4] = (a > 0.01 ? R[i] : 0.6) * 255;
    data[i * 4 + 1] = (a > 0.01 ? G[i] : 0.7) * 255;
    data[i * 4 + 3] = a * 255;
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

const UP = new THREE.Vector3(0, 1, 0);
const TWIG = new THREE.Color('#5a4c46'), BIRCH = new THREE.Color('#a9a6a4'), ROCK = new THREE.Color('#2b3038');
const WOOD = new THREE.Color('#33251b'), IRON = new THREE.Color('#0e1013');

// a curved card from `a`, setting off along `dir` and bending toward `bend`
function twigCard(P, a, dir, bend, len, width, roll, dust, col, segs = 3) {
  const d = dir.clone().normalize(), p = a.clone(), side = new THREE.Vector3(), n = new THREE.Vector3(), v = new THREE.Vector3();
  const start = P.count;
  for (let i = 0; i <= segs; i++) {
    const f = i / segs;
    side.crossVectors(d, UP);
    if (side.lengthSq() < 1e-4) side.set(1, 0, 0);
    side.normalize().applyAxisAngle(d, roll);
    n.crossVectors(side, d).normalize();
    if (n.y < 0) n.negate();
    n.lerp(UP, 0.45).addScaledVector(dir, 0.3).normalize();
    for (let k = 0; k < 2; k++) {
      v.copy(p).addScaledVector(side, (k - 0.5) * width);
      P.vert(v, n, col, f, k, dust, 0);
    }
    p.addScaledVector(d, len / segs);
    d.addScaledVector(bend, 1 / segs).normalize();
  }
  P.grid(start, segs + 1, 2);
}

// a tapering tube through `pts`, with snow lying along its upper side where it leans
function tube(P, pts, r0, r1, sides, col, kind, snow) {
  const start = P.count, d = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3(), v = new THREE.Vector3();
  const c = new THREE.Color();
  pts.forEach((p, i) => {
    d.subVectors(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]).normalize();
    a.crossVectors(d, Math.abs(d.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : UP).normalize();
    b.crossVectors(a, d).normalize();
    const rad = r0 + (r1 - r0) * (i / (pts.length - 1));
    for (let k = 0; k <= sides; k++) {
      const t = (k / sides) * TAU;
      n.copy(a).multiplyScalar(Math.cos(t)).addScaledVector(b, Math.sin(t));
      v.copy(p).addScaledVector(n, rad);
      const s = snow * clamp((n.y - 0.25) * 2.2, 0, 1);
      P.vert(v, n, c.copy(col).lerp(COLORS.snow, s), 0, 0, 0, s > 0.4 ? 1 : kind);
    }
  });
  P.grid(start, pts.length, sides + 1);
}

function finish(P) {
  const g = P.geometry(false);
  g.computeBoundingSphere();
  g.userData.shared = true;
  return g;
}

function shrub(seed) {
  const P = new Parts(), r = rng(seed), n = 13 + Math.floor(r() * 5);
  for (let i = 0; i < n; i++) {
    const th = (i / n) * TAU + r() * 0.8, tilt = 0.25 + 0.95 * Math.sqrt(r());
    const dir = new THREE.Vector3(Math.cos(th) * Math.sin(tilt), Math.cos(tilt), Math.sin(th) * Math.sin(tilt));
    const bend = new THREE.Vector3(Math.cos(th) * 0.3, -0.35 * r(), Math.sin(th) * 0.3);
    const len = 0.7 + 0.45 * r();
    twigCard(P, new THREE.Vector3(Math.cos(th) * 0.04, -0.03, Math.sin(th) * 0.04), dir, bend, len, len * (0.55 + 0.2 * r()), (r() - 0.5) * 2.4, 0.95, TWIG);
  }
  return finish(P);
}

function birch(seed) {
  const P = new Parts(), r = rng(seed);
  const stem = (base, lean, H, rad, limbs) => {
    const pts = [], ph = r() * TAU, wob = 0.012 + r() * 0.016;
    for (let i = 0; i <= 9; i++) {
      const f = i / 9;
      pts.push(new THREE.Vector3(base.x + lean.x * f * f + Math.sin(f * 5 + ph) * wob, base.y + H * f, base.z + lean.z * f * f + Math.cos(f * 4 + ph) * wob));
    }
    tube(P, pts, rad, rad * 0.16, 7, BIRCH, 1.3, 0.25);
    for (let l = 0; l < limbs; l++) {
      const f = 0.34 + 0.62 * ((l + r() * 0.6) / limbs), i = Math.min(8, Math.floor(f * 9));
      const a = pts[i].clone().lerp(pts[i + 1], f * 9 - i);
      const th = l * 2.4 + r() * 0.9, up = 0.5 + 0.5 * r(), len = H * (0.30 * (1 - f) + 0.09) * (0.8 + 0.5 * r());
      const d = new THREE.Vector3(Math.cos(th), up, Math.sin(th)).normalize();
      const lp = [a.clone()], p = a.clone();
      for (let k = 0; k < 4; k++) {
        p.addScaledVector(d, len / 4);
        d.y += 0.14 - 0.1 * k * (0.5 + r()); d.x += (r() - 0.5) * 0.3; d.z += (r() - 0.5) * 0.3; d.normalize();
        lp.push(p.clone());
      }
      tube(P, lp, rad * 0.34 * (1.15 - f * 0.7), rad * 0.07, 4, TWIG, 1, 0.9);
      for (let k = 1; k <= 4; k++) {
        for (let m = 0; m < (k === 4 ? 2 : 1); m++) {
          const s = k % 2 ? 1 : -1;
          const dir = d.clone().lerp(new THREE.Vector3(Math.cos(th + s * 1.1), 0.25 + r() * 0.5, Math.sin(th + s * 1.1)), m ? 0.5 : k === 4 ? 0.1 : 0.7);
          const tl = len * (0.5 + 0.25 * r()) + 0.03;
          twigCard(P, lp[k], dir, new THREE.Vector3(0, -0.5 * r(), 0), tl, tl * 0.62, (r() - 0.5) * 2.2, 0.8, TWIG, 2);
        }
      }
    }
  };
  const two = r() < 0.6;
  stem(new THREE.Vector3(0, 0, 0), new THREE.Vector3((r() - 0.5) * 0.16, 0, (r() - 0.5) * 0.16), 0.97, 0.0125, 17);
  if (two) stem(new THREE.Vector3(0.02, 0, 0.012), new THREE.Vector3(0.1 + r() * 0.08, 0, (r() - 0.5) * 0.2), 0.76, 0.009, 11);
  return finish(P);
}

function boulder(seed) {
  const g0 = new THREE.IcosahedronGeometry(1, 5), pos = g0.attributes.position, P = new Parts();
  const v = new THREE.Vector3(), n = new THREE.Vector3(), c = new THREE.Color();
  const shape = (d, out) => {
    const l = 1 + 0.20 * noise2(d.x * 1.6 + d.y * 1.1, d.z * 1.6 - d.y * 0.7, seed) + 0.09 * noise2(d.x * 4 + d.y * 3, d.z * 4 + 7, seed + 5);
    out.copy(d).multiplyScalar(l * 0.5);
    out.y *= 0.72;
    // snow lies on everything that faces up, as one smooth pillow
    const cap = clamp((d.y + 0.05 + 0.16 * noise2(d.x * 3 + 9, d.z * 3, seed + 9)) * 3.2, 0, 1);
    const k = cap * cap * (3 - 2 * cap);
    out.x *= 1 + 0.07 * k; out.z *= 1 + 0.07 * k;
    out.y = out.y * (1 - 0.25 * k) + 0.20 * k;
    return k;
  };
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    d.fromBufferAttribute(pos, i).normalize();
    const k = shape(d, v);
    e1.crossVectors(d, Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize(); e2.crossVectors(d, e1);
    shape(a.copy(d).addScaledVector(e1, 0.04).normalize(), a); shape(b.copy(d).addScaledVector(e2, 0.04).normalize(), b);
    n.crossVectors(a.sub(v), b.sub(v)).normalize();
    if (n.dot(d) < 0) n.negate();
    P.vert(v, n, c.copy(ROCK).lerp(COLORS.snow, clamp(k * 1.6 - 0.2, 0, 1)), 0, 0, 0, 1);
    P.i.push(i);
  }
  return finish(P);
}

// a broken lump of snow: rounded, but with a few flat, sheared faces
function clod(seed) {
  const g = mergeVertices(new THREE.IcosahedronGeometry(1, 1).deleteAttribute('normal').deleteAttribute('uv')), pos = g.attributes.position;
  const r = rng(seed), v = new THREE.Vector3();
  const cuts = Array.from({ length: 5 }, () => [new THREE.Vector3(r() - 0.5, r() * 0.9 - 0.2, r() - 0.5).normalize(), 0.6 + 0.25 * r()]);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    v.multiplyScalar(1 + 0.3 * noise2(v.x * 1.9 + v.y, v.z * 1.9 - v.y, seed));
    for (const [n, d] of cuts) { const o = v.dot(n) - d; if (o > 0) v.addScaledVector(n, -o * 0.85); }
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  g.userData.shared = true;
  return g;
}

// A lantern on a post: returns the post, the head that hangs from its arm and the glass in it (both
// drawn about the hook they hang from), the hook, and the flame's place below it, all in metres.
function lantern() {
  let parts = [];
  const add = (g, col, x, y, z, rz = 0) => {
    if (rz) g.rotateZ(rz);
    g.translate(x, y, z);
    const gg = g.index ? g.toNonIndexed() : g;
    gg.deleteAttribute('uv');
    const m = gg.attributes.position.count, c = new Float32Array(m * 3), f = new Float32Array(m * 2), uv = new Float32Array(m * 2);
    for (let i = 0; i < m; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; f[i * 2 + 1] = 1; }
    gg.setAttribute('color', new THREE.BufferAttribute(c, 3));
    gg.setAttribute('aTUv', new THREE.BufferAttribute(uv, 2));
    gg.setAttribute('aFol', new THREE.BufferAttribute(f, 2));
    parts.push(gg);
  };
  const B = (x, y, z) => new THREE.BoxGeometry(x, y, z);
  add(new THREE.CylinderGeometry(0.045, 0.06, 2.3, 8), WOOD, 0, 1.0, 0);
  add(new THREE.SphereGeometry(0.085, 14, 8, 0, TAU, 0, Math.PI / 2).scale(1, 0.95, 1), COLORS.snow, 0, 2.14, 0);
  add(B(0.52, 0.045, 0.045), WOOD, 0.22, 1.98, 0);
  add(new THREE.SphereGeometry(0.5, 14, 6, 0, TAU, 0, Math.PI / 2).scale(0.5, 0.07, 0.075), COLORS.snow, 0.26, 2.0, 0);
  add(B(0.36, 0.03, 0.03), WOOD, 0.13, 1.84, 0, 0.8);
  const merge = () => {
    const g = mergeGeometries(parts, false);
    g.computeBoundingSphere();
    g.userData.shared = true;
    parts = [];
    return g;
  };
  const post = merge(), hook = new THREE.Vector3(0.43, 1.97, 0);
  add(new THREE.CylinderGeometry(0.006, 0.006, 0.12, 5), IRON, 0.43, 1.91, 0);
  add(new THREE.ConeGeometry(0.125, 0.09, 4, 1).rotateY(Math.PI / 4), IRON, 0.43, 1.815, 0);
  add(new THREE.SphereGeometry(0.095, 12, 6, 0, TAU, 0, Math.PI / 2).scale(1, 0.62, 1), COLORS.snow, 0.43, 1.822, 0);
  add(B(0.16, 0.025, 0.16), IRON, 0.43, 1.535, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) add(B(0.014, 0.23, 0.014), IRON, 0.43 + sx * 0.066, 1.655, sz * 0.066);
  const head = merge().translate(-hook.x, -hook.y, 0);
  const glass = new THREE.BoxGeometry(0.115, 0.2, 0.115).translate(0, 1.655 - hook.y, 0);
  glass.userData.shared = true;
  return { post, head, glass, hook, flame: new THREE.Vector3(0, 1.65 - hook.y, 0) };
}

export function makeFlora() {
  return {
    shrub: [1, 2, 3, 4].map((k) => shrub(300 + k * 17)),
    birch: [1, 2, 3, 4].map((k) => birch(800 + k * 29)),
    boulder: [1, 2, 3].map((k) => boulder(60 + k * 7)),
    clod: [1, 2, 3].map((k) => clod(90 + k * 13)),
    lantern: lantern(),
  };
}
