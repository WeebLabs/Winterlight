import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, clamp, TAU, noise2 } from '../util.js';
import { COLORS } from '../config.js';
import { Parts, BARK, STONE } from './trees.js';

/*
  The undergrowth, and what stands and lies between the trees:
  - shrubs: frosted twigs, bushes weighed down by snow, bushes with red berries, and tufts of dead
    grass, all fans of curved cards cut out by a twig texture;
  - birches: a pale, leaning stem with rising limbs that end in the same frosted twigs;
  - dead trees, stumps and fallen trunks;
  - boulders, split along flat faces, with a pillow of snow on top;
  - lanterns, on timber posts and iron crooks, for the side of the trail.
  They use the spruce shader (treeShader in kit.js) with the twig texture in place of the needles,
  so they carry the same attributes (see trees.js) and take the same baked light.
*/

/* ---- the twig texture: a branching spray growing along +u, its twigs coated in frost.
   R is shade, G is frost, A is coverage. The spray fills the first third, a tuft of grass blades the
   second, and a sprig of fir, for garlands and wreaths, the last. ---- */
const TWIG_V = [0, 1 / 3], GRASS_V = [1 / 3, 2 / 3];
export const FIR_V = [2 / 3, 1];
export function makeTwigTexture(W = 512, H = 768) {
  const HT = 256;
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
      if (y < 4 || y > HT - 4 || x > W - 4 || x < 0) return;
    }
  };
  grow(2, HT / 2, 0, W * 0.92, 6.5, 0);
  grow(2, HT / 2 - 4, -0.2, W * 0.62, 4.5, 1);
  grow(2, HT / 2 + 4, 0.22, W * 0.66, 4.5, 1);
  // grass: long blades that bow outward, some broken over, some with a seed head
  for (let k = 0; k < 26; k++) {
    let x = 2, y = HT * 1.5 + (r() - 0.5) * 60, a = (r() - 0.5) * 0.55;
    const len = W * (0.45 + 0.5 * r()), curl = (r() - 0.35) * Math.sign(a) * 0.9, snap = r() < 0.25 ? 0.5 + 0.3 * r() : 2, w = 2.2 + 1.8 * r(), sh = 0.45 + 0.5 * r(), seed = r() < 0.35;
    for (let d = 0; d < len; d += 1.2) {
      const f = d / len;
      a += curl / len * 1.2;
      if (f > snap && f < snap + 0.03) a += Math.sign(curl || 1) * 0.12;
      x += Math.cos(a) * 1.2; y += Math.sin(a) * 1.2;
      if (y < HT + 4 || y > HT * 2 - 4 || x > W - 4) break;
      const head = seed && f > 0.82;
      stamp(x + (head ? (r() - 0.5) * 5 : 0), y + (head ? (r() - 0.5) * 7 : 0), head ? 1.4 + r() : w * 0.5 * (1 - 0.7 * f), sh * (0.85 + 0.3 * r()), r() < 0.25 ? 0.8 : 0.1);
    }
  }
  // fir: shoots set thickly with needles, which lean toward the tip
  const shoot = (x, y, ang, len, needle) => {
    for (let d = 0; d < len; d += 1.3) {
      const f = d / len;
      ang += (r() - 0.5) * 0.02;
      x += Math.cos(ang) * 1.3; y += Math.sin(ang) * 1.3;
      if (x > W - 6) return;
      stamp(x, y, 2.2 * (1 - 0.6 * f), 0.25, 0.1);
      if (r() < 0.62) for (const s of [-1, 1]) {
        const l = needle * (0.75 + 0.4 * r()) * Math.min(1, (1 - f) * 5 + 0.35), a = ang + s * (0.6 + 0.4 * r()), sh = 0.15 + 0.85 * r(), white = r() < 0.1 ? 1 : 0.0;
        for (let q = 2; q < l; q += 1.1) { const nx = x + Math.cos(a) * q, ny = y + Math.sin(a) * q; if (ny > HT * 2 + 3 && ny < H - 3 && nx < W - 3) stamp(nx, ny, 1.15 * (1 - 0.4 * q / l), sh * (0.75 + 0.4 * q / l), white); }
      }
    }
  };
  for (const s of [-1, 1]) for (const [at, a, l] of [[0.12, 0.52, 0.44], [0.36, 0.46, 0.34], [0.58, 0.42, 0.24]]) shoot(W * at, HT * 2.5, s * a, W * l, 25);
  shoot(2, HT * 2.5, 0, W * 0.95, 30);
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
const TWIG = new THREE.Color('#5a4c46'), BIRCH = new THREE.Color('#a9a6a4'), ROCK = new THREE.Color('#4d525a');
export const STRAW = new THREE.Color('#8a7452'), BERRY = new THREE.Color('#b3121c'), DEAD = new THREE.Color('#6f675f'), HEART = new THREE.Color('#8a6a48');
export const RIBBON = new THREE.Color('#a80f1a'), OLDBARK = new THREE.Color('#54453a'), WOOD = new THREE.Color('#554639'), IRON = new THREE.Color('#0e1013');

// a curved card from `a`, setting off along `dir` and bending toward `bend`
export function twigCard(P, a, dir, bend, len, width, roll, dust, col, segs = 3, band = TWIG_V) {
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
      P.vert(v, n, col, f, band[k] + (k ? -0.004 : 0.004), dust, 0);
    }
    p.addScaledVector(d, len / segs);
    d.addScaledVector(bend, 1 / segs).normalize();
  }
  P.grid(start, segs + 1, 2);
}

// a tapering tube through `pts`, with snow lying along its upper side where it leans
export function tube(P, pts, r0, r1, sides, col, kind, snow) {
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

export function finish(P) {
  // Wind every solid triangle to face the way its normals do, as the shader turns the normals of
  // back faces round. Cards have no outside.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), I = P.i;
  for (let i = 0; i < I.length; i += 3) {
    if (P.f[I[i] * 2 + 1] < 0.5) continue;
    a.fromArray(P.p, I[i] * 3); b.fromArray(P.p, I[i + 1] * 3).sub(a); c.fromArray(P.p, I[i + 2] * 3).sub(a);
    n.set(0, 0, 0);
    for (let k = 0; k < 3; k++) { n.x += P.n[I[i + k] * 3]; n.y += P.n[I[i + k] * 3 + 1]; n.z += P.n[I[i + k] * 3 + 2]; }
    if (b.cross(c).dot(n) < 0) { const t = I[i + 1]; I[i + 1] = I[i + 2]; I[i + 2] = t; }
  }
  const g = P.geometry(false);
  g.computeBoundingSphere();
  g.userData.shared = true;
  return g;
}

// A mound of lying snow around c: rx by rz across and h high, turned by rot, following whatever is
// under it with drop(x, z) (0 at the middle). Its rim is ragged (see the snow in treeShader).
export function mound(P, c, rx, rz, h, rot, seed, drop = null, rings = 5, sides = 12) {
  const start = P.count, v = new THREE.Vector3(), n = new THREE.Vector3(), cr = Math.cos(rot), sr = Math.sin(rot);
  for (let i = 0; i <= rings; i++) {
    const q = Math.sin((i / rings) * Math.PI / 2);
    for (let k = 0; k <= sides; k++) {
      const a = (k % sides) / sides * TAU, w = 1 + 0.16 * noise2(Math.cos(a) * 1.3 + 5, Math.sin(a) * 1.3, seed);
      const x = Math.cos(a) * q * rx * w, z = Math.sin(a) * q * rz * w, up = Math.sqrt(Math.max(0, 1 - q * q));
      const X = x * cr - z * sr, Z = x * sr + z * cr;
      v.set(c.x + X, c.y + h * (up - 0.12) * (1 + 0.25 * noise2(x / rx * 1.4, z / rz * 1.4 + 3, seed + 1)) - (drop ? drop(X, Z) : 0), c.z + Z);
      n.set((x / rx * cr - z / rz * sr) / rx, up / h, (x / rx * sr + z / rz * cr) / rz);
      if (drop) { n.x += up / h * (drop(X + 0.01, Z) - drop(X - 0.01, Z)) / 0.02; n.z += up / h * (drop(X, Z + 0.01) - drop(X, Z - 0.01)) / 0.02; }
      n.normalize();
      P.vert(v, n, COLORS.snow, 0, 0, 1, 2 + up);
    }
  }
  // wound so that the outside faces up
  for (let i = 0; i < rings; i++) for (let k = 0; k < sides; k++) {
    const A = start + i * (sides + 1) + k, B = A + sides + 1;
    P.i.push(A, A + 1, B, A + 1, B + 1, B);
  }
}

// a fan of n twigs, up to `spread` from the vertical, each about `len` long; fn sees each tip
function fan(P, r, n, spread, len, dust, col, band = TWIG_V, narrow = 1, fn = null) {
  for (let i = 0; i < n; i++) {
    const th = (i / n) * TAU + r() * 0.8, tilt = 0.12 + spread * Math.sqrt(r());
    const dir = new THREE.Vector3(Math.cos(th) * Math.sin(tilt), Math.cos(tilt), Math.sin(th) * Math.sin(tilt));
    const bend = new THREE.Vector3(Math.cos(th) * 0.3, -0.35 * r(), Math.sin(th) * 0.3), l = len * (0.75 + 0.5 * r()), a = new THREE.Vector3(Math.cos(th) * 0.04, -0.03, Math.sin(th) * 0.04);
    twigCard(P, a, dir, bend, l, l * (0.55 + 0.2 * r()) * narrow, (r() - 0.5) * 2.4, dust, col, 3, band);
    fn?.(a, dir, bend, l);
  }
}
function shrub(seed) {
  const P = new Parts(), r = rng(seed);
  fan(P, r, 13 + Math.floor(r() * 5), 0.95, 0.92, 0.95, TWIG);
  return finish(P);
}
// a dense, low bush that has caught the snow, which lies along the twigs and weighs them down
function snowBush(seed) {
  const P = new Parts(), r = rng(seed);
  let k = 0;
  fan(P, r, 17, 1.15, 0.74, 0.8, TWIG, TWIG_V, 1, (a, dir, bend, l) => {
    const flat = Math.hypot(dir.x, dir.z), rot = Math.atan2(dir.z, dir.x);
    for (const f of k++ % 3 ? [0.55 + 0.3 * r()] : [0.45 + 0.1 * r(), 0.75 + 0.15 * r()]) {
      const c = a.clone().addScaledVector(dir, l * f).addScaledVector(bend, l * f * f * 0.5), slope0 = -(dir.y + bend.y * f) / Math.max(flat, 0.4), slope = clamp(slope0, -0.45, 0.6);
      const s = (0.045 + 0.05 * r()) * (1 - 0.45 * clamp(Math.abs(slope0) - 0.5, 0, 1));   // little stays where a twig is steep
      mound(P, c, s * (1.15 + 0.5 * r()), s, s * (0.7 + 0.35 * r()), rot, seed + k * 7 + Math.round(f * 9), (x, z) => (x * Math.cos(rot) + z * Math.sin(rot)) * slope + (x * x + z * z) * 2.5, 3, 9);
    }
  });
  mound(P, new THREE.Vector3(0, 0.05, 0), 0.34, 0.3, 0.15, r() * TAU, seed, (x, z) => (x * x + z * z) * 0.8, 5, 16);   // and heaped up inside
  return finish(P);
}
// a tall, open bush still carrying its berries
function berryBush(seed) {
  const P = new Parts(), r = rng(seed), ico = new THREE.IcosahedronGeometry(1, 0), gp = ico.attributes.position, v = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Vector3();
  fan(P, r, 12, 0.7, 0.95, 0.45, TWIG, TWIG_V, 0.85, (a, dir, bend, l) => {
    for (let c = 0; c < 4; c++) {   // clusters along the outer half of the twig
      const f = 0.42 + 0.55 * r();
      q.copy(a).addScaledVector(dir, l * f).addScaledVector(bend, l * f * f * 0.5);
      q.x += (r() - 0.5) * 0.16; q.z += (r() - 0.5) * 0.16; q.y += (r() - 0.5) * 0.1;
      for (let b = 0; b < 4; b++) {
        const cx = (r() - 0.5) * 0.045, cy = -0.035 * r(), cz = (r() - 0.5) * 0.045, s = 0.0095 + 0.004 * r();
        for (let k = 0; k < gp.count; k++) {
          n.fromBufferAttribute(gp, k);
          v.copy(n).multiplyScalar(s); v.x += q.x + cx; v.y += q.y + cy; v.z += q.z + cz;
          P.i.push(P.count);
          P.vert(v, n, n.y > 0.8 ? COLORS.snow : BERRY, 0, 0, 0, 1);
        }
      }
    }
  });
  return finish(P);
}
// dead grass standing out of the snow
function grass(seed) {
  const P = new Parts(), r = rng(seed);
  fan(P, r, 9, 0.55, 0.95, 0.5, STRAW, GRASS_V, 1.0);
  return finish(P);
}

// A dead tree, one unit tall: a bare, leaning trunk broken off at the top, with what is left of its limbs.
function snag(seed) {
  const P = new Parts(), r = rng(seed), pts = [], lx = (r() - 0.5) * 0.16, lz = (r() - 0.5) * 0.16, ph = r() * TAU, R = 0.021 + 0.007 * r();
  for (let i = 0; i <= 8; i++) { const f = i / 8; pts.push(new THREE.Vector3(lx * f * f + Math.sin(f * 4 + ph) * 0.008, f * 0.94 - 0.02, lz * f * f + Math.cos(f * 5 + ph) * 0.008)); }
  tube(P, pts, R, R * 0.42, 9, DEAD, BARK, 0.2);
  // splinters where it broke
  for (let k = 0; k < 4; k++) {
    const a = k * 1.7 + r(), top = pts[8], s = R * 0.3;
    tube(P, [new THREE.Vector3(top.x + Math.cos(a) * s, 0.91, top.z + Math.sin(a) * s), new THREE.Vector3(top.x + Math.cos(a) * s * 1.2, 0.93 + 0.055 * r(), top.z + Math.sin(a) * s * 1.2)], R * 0.2, R * 0.02, 3, DEAD, 1, 0);
  }
  for (let l = 0; l < 13; l++) {
    const f = 0.25 + 0.68 * ((l + r()) / 13), i = Math.min(7, Math.floor(f * 8)), a = pts[i].clone().lerp(pts[i + 1], f * 8 - i), th = l * 2.4 + r(), len = r() < 0.4 ? 0.03 + 0.03 * r() : 0.09 + 0.13 * r() * (1.2 - f);
    const d = new THREE.Vector3(Math.cos(th), 0.25 - 0.5 * r(), Math.sin(th)).normalize(), lp = [a.clone()], p = a.clone();
    for (let k = 0; k < 3; k++) { p.addScaledVector(d, len / 3); d.y += (r() - 0.55) * 0.5; d.x += (r() - 0.5) * 0.5; d.z += (r() - 0.5) * 0.5; d.normalize(); lp.push(p.clone()); }
    tube(P, lp, 0.0055 * (1.2 - f * 0.6), 0.0012, 4, DEAD, 1, 0.9);
    if (len > 0.1) for (let k = 1; k <= 2; k++) twigCard(P, lp[k + 1], d.clone().lerp(new THREE.Vector3(Math.cos(th + (k - 1.5) * 2), 0.1, Math.sin(th + (k - 1.5) * 2)), 0.5), new THREE.Vector3(0, -0.4, 0), len * 0.7, len * 0.4, r() * 2, 0.55, DEAD, 2);
  }
  return finish(P);
}

// A stump, one unit across: sawn flat or snapped off, with flaring roots and a cushion of snow.
function stump(seed, sawn) {
  const P = new Parts(), r = rng(seed), H = sawn ? 0.55 : 0.62, S = 24, v = new THREE.Vector3(), n = new THREE.Vector3(), c = new THREE.Color(), start = P.count;
  const lobes = 4 + Math.floor(r() * 3), ph = r() * TAU, jag = Array.from({ length: S }, (_, k) => (sawn ? 0.02 * r() : 0.04 * r() + 0.11 * Math.max(0, Math.sin(ph + r() * 0.5 + k * TAU / 24)) ** 2));
  const rad = (a, y) => 0.36 * (1 + 0.06 * Math.sin(a * 7 + ph)) + (0.13 + 0.17 * Math.max(0, Math.sin(a * lobes + ph)) ** 2) * Math.exp(-Math.max(0, y) * 7);
  for (let i = 0; i <= 5; i++) for (let k = 0; k <= S; k++) {
    const a = (k % S) / S * TAU, y = -0.18 + (H + 0.18) * (i / 5) ** 1.4 + (i === 5 ? jag[k % S] : 0), q = rad(a, y);
    v.set(Math.cos(a) * q, y, Math.sin(a) * q);
    P.vert(v, n.set(Math.cos(a), 0.15, Math.sin(a)).normalize(), OLDBARK, 0, 0, 0, BARK);
  }
  P.grid(start, 6, S + 1);
  // the cut face
  const mid = P.count;
  P.vert(v.set(0, H - (sawn ? 0 : 0.12), 0), UP, HEART, 0, 0, 0, 1);
  for (let k = 0; k <= S; k++) {
    const a = (k % S) / S * TAU, q = rad(a, H);
    P.vert(v.set(Math.cos(a) * q, H + jag[k % S], Math.sin(a) * q), n.set(-Math.cos(a) * 0.4, 1, -Math.sin(a) * 0.4).normalize(), c.copy(HEART).multiplyScalar(0.8), 0, 0, 0, 1);
    if (k) P.i.push(mid, mid + k + 1, mid + k);
  }
  // wide enough to cover the wood all round, and bending down over its edge
  mound(P, new THREE.Vector3(0.01, H + (sawn ? 0.02 : 0.09), 0), 0.49, 0.48, sawn ? 0.24 : 0.26, 0, seed, (x, z) => 5 * Math.max(0, Math.hypot(x, z) - 0.33) ** 2, 8, 24);
  return finish(P);
}

// A fallen trunk lying along x, one unit long, half sunk, with stubs of its limbs and a ridge of
// snow that breaks off in places.
function log(seed) {
  const P = new Parts(), r = rng(seed), R = 0.040 + 0.012 * r(), pts = [], ph = r() * TAU, at = (f) => new THREE.Vector3(f - 0.5, R * 0.55 + 0.006 * Math.sin(f * 6 + ph), 0.012 * Math.sin(f * 5 + ph)), rad = (f) => R * (1 - 0.45 * f);
  for (let i = 0; i <= 10; i++) pts.push(at(i / 10));
  tube(P, pts, R, R * 0.55, 14, OLDBARK, BARK, 0);
  for (const f of [0, 1]) {   // the broken ends
    const c = at(f), s0 = P.count, n = new THREE.Vector3(f ? 1 : -1, 0, 0);
    P.vert(c.clone().addScaledVector(n, -0.004), n, HEART, 0, 0, 0, 1);
    for (let k = 0; k <= 12; k++) { const a = (k / 12) * TAU, q = rad(f); P.vert(new THREE.Vector3(c.x + n.x * 0.012 * Math.sin(k * 2.3), c.y + Math.cos(a) * q, c.z + Math.sin(a) * q), n, DEAD, 0, 0, 0, 1); if (k) P.i.push(s0, s0 + k, s0 + k + 1); }
  }
  for (let k = 0; k < 7; k++) {
    const f = 0.25 + 0.7 * (k + r()) / 7, a = at(f), th = (r() - 0.5) * 2.4, l = 0.03 + 0.09 * r() ** 2, d = new THREE.Vector3(0.35, Math.cos(th), Math.sin(th)).normalize();
    tube(P, [a.clone(), a.clone().addScaledVector(d, rad(f) + l * 0.5), a.clone().addScaledVector(d, rad(f) + l).add(new THREE.Vector3(l * 0.2, 0, 0))], R * 0.17, R * 0.05, 5, OLDBARK, 1, 0.9);
  }
  for (let f = 0.02; f < 0.95;) {
    const l = 0.12 + 0.2 * r(), m = Math.min(0.97, f + l), c = at((f + m) / 2), q = rad((f + m) / 2);
    c.y += q * 0.66;
    mound(P, c, (m - f) * 0.58, q * 1.04, q * (0.75 + 0.3 * r()), 0, seed + Math.round(f * 100), (x, z) => (z * z) / q * 0.75, 6, 18);
    f = m + (r() < 0.35 ? 0.04 * r() : -0.03);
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

// A boulder about one unit across. Flat faces are cut from a rough ball, as frost splits rock, and
// a pillow of snow lies on whatever faces up.
function boulder(seed) {
  const g0 = mergeVertices(new THREE.IcosahedronGeometry(1, 7).deleteAttribute('normal').deleteAttribute('uv')), pos = g0.attributes.position, P = new Parts(), r = rng(seed);
  const v = new THREE.Vector3(), n = new THREE.Vector3(), c = new THREE.Color(), flat = 0.62 + 0.25 * r(), long = 0.85 + 0.35 * r();
  const cuts = Array.from({ length: 11 }, () => [new THREE.Vector3(r() - 0.5, (r() - 0.4) * 0.9, r() - 0.5).normalize(), 0.70 + 0.26 * r()]);
  const shape = (d, out) => {
    out.copy(d).multiplyScalar(1 + 0.16 * noise2(d.x * 1.5 + d.y, d.z * 1.5 - d.y * 0.7, seed));
    for (const [m, k] of cuts) { const o = out.dot(m) - k; if (o > 0) out.addScaledVector(m, -o * 0.84); }
    out.multiplyScalar(1 + 0.035 * noise2(d.x * 6 + d.y * 4, d.z * 6 + 7, seed + 5));
    out.x *= 0.56 * long; out.y *= 0.56 * flat; out.z *= 0.56;
    return out;
  };
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), nor = [], top = [];
  for (let i = 0; i < pos.count; i++) {
    d.fromBufferAttribute(pos, i).normalize();
    shape(d, v);
    e1.crossVectors(d, Math.abs(d.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : UP).normalize(); e2.crossVectors(d, e1);
    shape(b.copy(d).addScaledVector(e1, 0.05).normalize(), a).sub(v); const a1 = a.clone();
    shape(b.copy(d).addScaledVector(e2, 0.05).normalize(), a).sub(v);
    n.crossVectors(a1, a).normalize();
    if (n.dot(d) < 0) n.negate();
    P.vert(v, n, c.copy(ROCK).multiplyScalar(0.8 + 0.4 * r()), 0, 0, 0, STONE);
    nor.push(n.clone()); top.push(v.clone());
  }
  for (let i = 0; i < g0.index.count; i++) P.i.push(g0.index.getX(i));
  // the snow: the same surface again, lifted by the depth of the snow and thinning to nothing at a
  // wandering edge, steep faces left bare
  const start = P.count, crest = top.map((p, i) => {
    d.fromBufferAttribute(pos, i).normalize();
    return clamp((d.y * 0.75 + nor[i].y * 0.4 - 0.40 + 0.26 * noise2(d.x * 2.4 + 9, d.z * 2.4, seed + 9)) * 2.0, -0.4, 1);
  });
  top.forEach((p, i) => {
    const k = Math.max(0, crest[i]), h = Math.sqrt(k) * (0.13 + 0.03 * noise2(p.x * 4, p.z * 4, seed + 3));
    d.fromBufferAttribute(pos, i).normalize();
    // deep snow hides the corners of the rock under it
    v.set(d.x * 0.53 * long, d.y * 0.50 * flat, d.z * 0.53).lerp(p, 1 - 0.75 * k); v.y += h - 0.004;
    n.copy(d).lerp(UP, 0.45 * k).normalize();
    P.vert(v, n, COLORS.snow, 0, 0, 1, 2 + clamp(crest[i], 0, 1));
  });
  for (let i = 0; i < g0.index.count; i += 3) {
    const q = [0, 1, 2].map((k) => g0.index.getX(i + k));
    if (q.some((k) => crest[k] > 0)) P.i.push(...q.map((k) => start + k));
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

// A lantern on a post, on a timber one or an iron crook: returns the post, the head that hangs
// from its arm and the glass in it (both drawn about the hook they hang from), the hook, and the
// flame's place below it, all in metres.
function lantern(seed, iron, street = false) {
  let P = new Parts();
  const r = rng(seed), V = (x, y, z) => new THREE.Vector3(x, y, z), v = new THREE.Vector3(), n = new THREE.Vector3();
  // any geometry, in one colour
  const add = (g, col, x = 0, y = 0, z = 0, kind = 1) => {
    const p = g.attributes.position, q = g.attributes.normal, s = P.count;
    for (let i = 0; i < p.count; i++) P.vert(v.fromBufferAttribute(p, i).add(n.set(x, y, z)), n.fromBufferAttribute(q, i), col, 0, 0, 0, kind);
    for (let i = 0; i < (g.index ? g.index.count : p.count); i++) P.i.push(s + (g.index ? g.index.getX(i) : i));
  };
  // a squared, slightly crooked timber from a to b, its edges planed off
  const beam = (a, b, w0, w1) => {
    const d = b.clone().sub(a), len = d.length(), g = new THREE.CylinderGeometry(w1, w0, len, 8, Math.ceil(len / 0.25)), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i), th = Math.atan2(z, x), k = 0.86 + 0.14 * Math.abs(Math.cos(2 * th)), o = 0.006 * noise2(y * 4, th, seed);
      p.setXYZ(i, x * k + o + 0.012 * Math.sin(y * 1.7 + seed), y, z * k + o);
    }
    g.computeVertexNormals();
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()));
    add(g, WOOD, (a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2, BARK);
  };
  const curve = (pts, rad, col, sides = 6, snow = 0) => tube(P, new THREE.CatmullRomCurve3(pts).getPoints(pts.length * 5), rad, rad * 0.8, sides, col, 1, snow);
  const hook = street ? V(0.5, 3.02, 0) : iron ? V(0.36, 1.92, 0) : V(0.47, 1.93, 0);
  if (street) {
    // a street lamp: a fluted iron post on a stepped foot, with a scrolled arm
    for (const [r0, r1, y0, y1] of [[0.13, 0.12, -0.25, 0.12], [0.09, 0.075, 0.12, 0.32], [0.05, 0.036, 0.32, 3.0], [0.06, 0.06, 1.0, 1.05], [0.055, 0.055, 2.72, 2.77]]) add(new THREE.CylinderGeometry(r1, r0, y1 - y0, 10), IRON, 0, (y0 + y1) / 2, 0);
    add(new THREE.SphereGeometry(0.055, 10, 8), IRON, 0, 3.05, 0);
    curve([V(0, 2.74, 0), V(0.12, 2.98, 0), V(0.34, 3.16, 0), V(0.5, 3.12, 0), V(0.5, 3.04, 0)], 0.017, IRON, 7, 0.9);
    curve([V(0, 2.4, 0), V(0.13, 2.5, 0), V(0.22, 2.68, 0), V(0.16, 2.78, 0), V(0.1, 2.72, 0), V(0.14, 2.66, 0)], 0.011, IRON, 6);
    mound(P, V(0, 3.09, 0), 0.075, 0.075, 0.07, 0, seed, (x, z) => (x * x + z * z) * 3, 4, 10);
    mound(P, V(0, 0.14, 0), 0.16, 0.16, 0.05, 0, seed + 1, null, 4, 12);
  } else if (iron) {
    curve([V(0, -0.2, 0), V(0, 0.9, 0), V(0, 1.75, 0), V(0.03, 2.05, 0), V(0.16, 2.23, 0), V(0.31, 2.19, 0), V(0.38, 2.05, 0), V(0.36, 1.945, 0), V(0.31, 1.95, 0), V(0.30, 1.99, 0)], 0.016, IRON, 7, 0.9);
    curve([V(0, 1.45, 0), V(0.1, 1.55, 0), V(0.13, 1.68, 0), V(0.06, 1.73, 0), V(0.035, 1.66, 0), V(0.07, 1.64, 0)], 0.008, IRON, 5);
    for (const y of [0.62, 1.42]) add(new THREE.TorusGeometry(0.02, 0.009, 6, 12).rotateX(Math.PI / 2), IRON, 0, y, 0);
    mound(P, V(0.19, 2.235, 0), 0.13, 0.026, 0.045, 0, seed, (x) => x * x * 3.4, 4, 12);
  } else {
    beam(V(0, -0.2, 0), V(0, 2.12, 0), 0.075, 0.062);
    beam(V(-0.13, 2.0, 0), V(0.56, 2.0, 0), 0.042, 0.038);
    beam(V(0.03, 1.62, 0), V(0.33, 1.98, 0), 0.03, 0.03);
    for (const [x, y] of [[0, 2.0], [0.06, 1.68], [0.29, 1.93]]) for (const z of [-1, 1]) add(new THREE.SphereGeometry(0.011, 6, 5), IRON, x, y, z * (x ? 0.03 : 0.062));
    mound(P, V(0, 2.12, 0), 0.10, 0.10, 0.11, 0, seed, (x, z) => (x * x + z * z) * 1.5, 5, 14);
    mound(P, V(0.32, 2.035, 0), 0.25, 0.052, 0.05, 0, seed + 1, (x, z) => z * z * 6, 5, 16);
    mound(P, V(-0.095, 2.035, 0), 0.05, 0.045, 0.04, 0, seed + 2, (x, z) => z * z * 6, 4, 10);
    // the hook
    curve([V(0.47, 1.965, 0), V(0.47, 1.93, 0)], 0.006, IRON, 5);
  }
  // a red bow, tied where the arm meets the post
  const bx = 0, by = street ? 2.3 : iron ? 1.45 : 1.78, bz = street ? 0.05 : iron ? 0.022 : 0.075;
  for (const s of [-1, 1]) {
    for (const f of [1, -1]) {   // on both sides, so it shows going either way
      const z = bz * f, loop = [V(bx, by, z), V(bx + s * 0.05, by + 0.045, z + 0.018 * f), V(bx + s * 0.105, by + 0.035, z + 0.012 * f), V(bx + s * 0.1, by - 0.01, z + 0.012 * f), V(bx + s * 0.045, by - 0.012, z + 0.02 * f), V(bx, by, z + 0.005 * f)];
      ribbon(P, new THREE.CatmullRomCurve3(loop).getPoints(16), 0.017, f);
      ribbon(P, new THREE.CatmullRomCurve3([V(bx, by, z), V(bx + s * 0.03, by - 0.07, z + 0.014 * f), V(bx + s * 0.05, by - 0.14, z + 0.004 * f), V(bx + s * 0.075, by - 0.21, z + 0.012 * f)]).getPoints(8), 0.016, f, true);
    }
  }
  for (const f of [1, -1]) add(new THREE.SphereGeometry(0.017, 8, 6), RIBBON, bx, by, (bz + 0.008) * f);
  const post = finish(P);

  // the head, about its hook: a ring, a stepped roof under snow, six bars and a base
  P = new Parts();
  const S = 6, top = -0.16, bot = -0.42, w = 0.082, poly = (r0, r1, h, y) => add(new THREE.CylinderGeometry(r1, r0, h, S, 1).toNonIndexed(), IRON, 0, y, 0);
  add(new THREE.TorusGeometry(0.026, 0.005, 6, 14), IRON, 0, -0.026, 0);
  poly(0.014, 0.010, 0.03, -0.062);
  poly(0.05, 0.022, 0.035, -0.09);
  poly(0.118, 0.045, 0.055, -0.132);
  poly(0.105, 0.118, 0.012, top - 0.005);
  poly(0.088, 0.088, 0.012, top - 0.016);
  poly(0.098, 0.09, 0.018, bot);
  poly(0.075, 0.098, 0.022, bot - 0.02);
  add(new THREE.SphereGeometry(0.012, 8, 6), IRON, 0, bot - 0.038, 0);
  for (let k = 0; k < S; k++) {
    const a = (k / S) * TAU;
    tube(P, [V(Math.sin(a) * w, bot, Math.cos(a) * w), V(Math.sin(a) * w, top - 0.01, Math.cos(a) * w)], 0.0055, 0.0055, 5, IRON, 1, 0);
  }
  for (const y of [bot + 0.075, top - 0.06]) add(new THREE.TorusGeometry(w * 0.955, 0.003, 4, S).rotateX(Math.PI / 2).rotateY(Math.PI / 2), IRON, 0, y, 0);
  mound(P, V(0, -0.118, 0), 0.118, 0.118, 0.06, 0, seed + 4, (x, z) => (x * x + z * z) * 3.2, 6, 18);
  mound(P, V(0.055, bot + 0.012, 0.062), 0.04, 0.02, 0.02, 0.8, seed + 5, null, 3, 8);
  const head = finish(P);
  const glass = new THREE.CylinderGeometry(w * 0.93, w * 0.93, top - bot - 0.02, S, 1, true).translate(0, (top + bot) / 2, 0);
  glass.userData.shared = true;
  return { post, head, glass, hook, flame: V(0, (top + bot) / 2 - 0.02, 0), scale: street ? 1.55 : 1 };
}
// a strip of ribbon along pts, w to each side, facing f along z; swallow cuts its end to a notch
export function ribbon(P, pts, w, f, swallow = false) {
  const start = P.count, d = new THREE.Vector3(), n = new THREE.Vector3(), v = new THREE.Vector3(), c = new THREE.Color(), N = pts.length - 1;
  pts.forEach((p, i) => {
    d.subVectors(pts[Math.min(i + 1, N)], pts[Math.max(i - 1, 0)]).normalize();
    for (let k = -1; k <= 1; k++) {
      // it lies edge out, tipped so that both its face and its edge can be seen
      n.set(0, 0, 1).cross(d).normalize();
      v.copy(p).addScaledVector(n, k * w * (swallow ? 1 : 0.55 + 0.45 * Math.sin(Math.PI * i / N)));
      v.z += k * 0.006 * f;
      if (swallow && i === N) v.addScaledVector(d, k ? 0.014 : -0.012);
      n.set(d.y * k * 0.5, -d.x * k * 0.5 + 0.15, f).normalize();
      P.vert(v, n, c.copy(RIBBON).multiplyScalar(0.75 + 0.35 * Math.abs(Math.sin(i * 0.5))), 0, 0, 0, 1);
    }
  });
  P.grid(start, N + 1, 3);
}

export function makeFlora() {
  return {
    shrub: [1, 2, 3].map((k) => shrub(300 + k * 17)),
    snowBush: [1, 2, 3].map((k) => snowBush(340 + k * 17)),
    berry: [1, 2].map((k) => berryBush(380 + k * 17)),
    grass: [1, 2, 3].map((k) => grass(420 + k * 17)),
    birch: [1, 2, 3, 4].map((k) => birch(800 + k * 29)),
    snag: [1, 2, 3].map((k) => snag(860 + k * 23)),
    stump: [stump(900, true), stump(911, false), stump(923, false)],
    log: [1, 2, 3].map((k) => log(940 + k * 19)),
    boulder: [1, 2, 3, 4, 5].map((k) => boulder(60 + k * 7)),
    clod: [1, 2, 3].map((k) => clod(90 + k * 13)),
    lantern: [lantern(31, false), lantern(47, true), lantern(53, true, true)],
  };
}
