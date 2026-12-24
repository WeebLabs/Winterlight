import * as THREE from 'three';

/*
  The bodies of the animals. An animal is described by its skeleton and by a few dozen rounded
  cones laid along it (animals.js). Here they are run together into one smooth skin:

  - The cones make a distance field, blended where they meet, and the skin is laid over its zero
    level as a net of quads (surface nets). Fine parts, the head and the legs, get a finer net of
    their own, sunk a little into the body.
  - Every point of the skin follows the bones of the cones nearest to it, so joints bend softly.
  - Fur is the skin drawn again a few times, each layer a little farther out and combed back, with
    fewer hairs left in it (shells). Only the outline and the way light catches it matter at the
    distances these are seen from.

  Building one takes some tens of milliseconds, so it is a generator that rests often. Nothing is
  built until the walk has begun.

  Animals are drawn in scene coordinates. Rest poses have x forward, y up and z to the right, in
  metres, with the ground at 0. Shapes are given for the right side only and mirrored.
*/

const COMB = 0.06;             // the longest fur there is (m); lengths are stored as a part of it
export const FUR = 0, HARD = 1, EYE = 2;   // kinds of surface: hair or feathers, horn and wet noses, eyes

/* ---- the distance field ---- */
// a cone from a to b, r0 thick at one end and r1 at the other; bone is one bone, or the two its
// ends belong to; flat squeezes it from side to side
export const cone = (a, b, r0, r1, bone, o = {}) => ({ a, b, r0, r1, bone, flat: 1, ...o });
// A smooth tube through points [x, y, z, radius, bone], for backs, necks and tails. It counts as one
// piece in the field, so it does not swell where its cones meet.
let tubes = 0;
export function tube(pts, o = {}, fine = 3) {
  const out = [], chain = ++tubes, P = (i) => pts[Math.min(pts.length - 1, Math.max(0, i))];
  const at = (i, t) => [0, 1, 2, 3].map((c) => { const a = P(i - 1)[c], b = P(i)[c], d = P(i + 1)[c], e = P(i + 2)[c]; return 0.5 * (2 * b + (d - a) * t + (2 * a - 5 * b + 4 * d - e) * t * t + (3 * b - a - 3 * d + e) * t * t * t); });
  for (let i = 0; i + 1 < pts.length; i++) for (let j = 0; j < fine; j++) {
    const a = at(i, j / fine), b = at(i, (j + 1) / fine);
    out.push(cone(a.slice(0, 3), b.slice(0, 3), a[3], b[3], [pts[i][4], pts[i + 1][4]], { chain, part: [j / fine, (j + 1) / fine], ...o }));
  }
  return out;
}
const T = { t: 0 };
function dist(q, x, y, z) {
  const a = q.a, b = q.b, dx = b[0] - a[0], dy = b[1] - a[1], dz = (b[2] - a[2]) / q.flat;
  const px = x - a[0], py = y - a[1], pz = z / q.flat - a[2] / q.flat, l = dx * dx + dy * dy + dz * dz;
  const t = l > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / l)) : 0;
  T.t = t;
  return Math.hypot(px - dx * t, py - dy * t, pz - dz * t) - (q.r0 + (q.r1 - q.r0) * t);
}
function field(list, k, x, y, z) {
  let d = 1e3;
  for (let i = 0; i < list.length;) {
    const c = list[i].chain;
    let e = dist(list[i++], x, y, z);
    while (c && i < list.length && list[i].chain === c) e = Math.min(e, dist(list[i++], x, y, z));
    const h = Math.max(k - Math.abs(d - e), 0) / k;
    d = Math.min(d, e) - h * h * k * 0.25;
  }
  return d;
}
const flip = (q, other) => ({ ...q, a: [q.a[0], q.a[1], -q.a[2]], b: [q.b[0], q.b[1], -q.b[2]], bone: Array.isArray(q.bone) ? q.bone.map(other) : other(q.bone) });

/* ---- the skin ---- */
class Skin {
  constructor() { this.p = []; this.n = []; this.c = []; this.si = []; this.sw = []; this.comb = []; this.kind = []; this.layers = []; }
  get count() { return this.p.length / 3; }
  vert(x, y, z, nx, ny, nz, col, bones, comb, len, kind) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz);
    this.c.push(Math.min(255, col.r * 255), Math.min(255, col.g * 255), Math.min(255, col.b * 255), 255);
    const at = this.si.length, top = bones.slice().sort((a, b) => b[1] - a[1]).slice(0, 4), sum = top.reduce((s, b) => s + b[1], 0) || 1;
    // the weights must come to exactly one, or the skin is torn: bones are placed in the scene, metres away
    let left = 255;
    for (let i = 3; i >= 0; i--) { const k = i ? Math.round(255 * (top[i]?.[1] ?? 0) / sum) : left; left -= k; this.si[at + i] = top[i]?.[0] ?? 0; this.sw[at + i] = k; }
    // the hair lies along the skin
    const d = comb[0] * nx + comb[1] * ny + comb[2] * nz, cx = comb[0] - nx * d, cy = comb[1] - ny * d, cz = comb[2] - nz * d, m = Math.hypot(cx, cy, cz) || 1;
    this.comb.push(127 * cx / m, 127 * cy / m, 127 * cz / m, 127 * Math.min(1, len / COMB));
    this.kind.push(kind);
  }
}

// One part of an animal: { cones, blend, cell, soft, shells, paint }. paint(p, n, out) gives the
// colour, the length of the hair, the way it lies and the kind of surface at a point.
function* net(skin, part, other) {
  const h = part.cell, k = part.blend, all = [];
  for (const q of part.cones) { all.push(q); if (q.a[2] || q.b[2]) all.push(flip(q, other)); }
  // a one-sided part, such as a leg, is netted once and the skin of the other side mirrored
  const lone = part.lone, list = lone ? part.cones : all;
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const q of list) for (const e of [q.a, q.b]) for (let i = 0; i < 3; i++) {
    const r = (Math.max(q.r0, q.r1) + k * 0.3) * (i === 2 ? q.flat : 1);
    lo[i] = Math.min(lo[i], e[i] - r); hi[i] = Math.max(hi[i], e[i] + r);
  }
  const org = lo.map((v, i) => (i === 2 && !lone ? -Math.ceil(hi[2] / h + 1.5) * h : Math.floor(v / h - 1.5) * h));
  const N = lo.map((v, i) => (i === 2 && !lone ? Math.round(-2 * org[2] / h) + 1 : Math.ceil((hi[i] - org[i]) / h + 1.5) + 1));
  const [nx, ny, nz] = N, F = new Float32Array(nx * ny * nz), at = (i, j, m) => (i * ny + j) * nz + m;
  const half = lone ? nz : (nz + 1) >> 1;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) for (let m = 0; m < half; m++) {
      const v = field(list, k, org[0] + i * h, org[1] + j * h, org[2] + m * h);
      F[at(i, j, m)] = v;
      if (!lone) F[at(i, j, nz - 1 - m)] = v;
    }
    if (i % 3 === 0) yield;
  }
  // a point in every cell the surface passes through, in the middle of where it crosses the edges
  const id = new Int32Array(nx * ny * nz).fill(-1), start = skin.count, idx = [], out = { col: new THREE.Color(), len: 0, comb: [-1, -0.3, 0], kind: 0 }, pts = [];
  const P = [0, 0, 0], n = [0, 0, 0], f = new Float32Array(8);
  for (let i = 0; i < nx - 1; i++) {
    for (let j = 0; j < ny - 1; j++) for (let m = 0; m < nz - 1; m++) {
      let mask = 0;
      for (let c = 0; c < 8; c++) { f[c] = F[at(i + (c & 1), j + ((c >> 1) & 1), m + (c >> 2))]; if (f[c] < 0) mask |= 1 << c; }
      if (mask === 0 || mask === 255) continue;
      let cnt = 0; P[0] = P[1] = P[2] = 0;
      for (let c = 0; c < 8; c++) for (let b = 1; b < 8; b <<= 1) {
        if (c & b) continue;
        const d = c | b;
        if ((f[c] < 0) === (f[d] < 0)) continue;
        const t = f[c] / (f[c] - f[d]);
        P[0] += (c & 1) + (b === 1 ? t : 0); P[1] += ((c >> 1) & 1) + (b === 2 ? t : 0); P[2] += (c >> 2) + (b === 4 ? t : 0);
        cnt++;
      }
      id[at(i, j, m)] = pts.length;
      pts.push([org[0] + (i + P[0] / cnt) * h, org[1] + (j + P[1] / cnt) * h, org[2] + (m + P[2] / cnt) * h]);
    }
    if (i % 12 === 0) yield;
  }
  const e = h * 0.5;
  for (let v = 0; v < pts.length; v++) {
    const [x, y, z] = pts[v];
    n[0] = field(list, k, x + e, y, z) - field(list, k, x - e, y, z);
    n[1] = field(list, k, x, y + e, z) - field(list, k, x, y - e, z);
    n[2] = field(list, k, x, y, z + e) - field(list, k, x, y, z - e);
    const m = Math.hypot(...n) || 1; n[0] /= m; n[1] /= m; n[2] /= m;
    // the bones nearest to it
    const near = [], w = new Map();
    let dm = 1e9;
    for (const q of list) { const d = dist(q, x, y, z); near.push([q, d, q.part ? q.part[0] + (q.part[1] - q.part[0]) * T.t : T.t]); dm = Math.min(dm, d); }
    for (const [q, d, t] of near) {
      const g = Math.exp(-(d - dm) / part.soft);
      if (g < 0.02) continue;
      if (Array.isArray(q.bone)) { w.set(q.bone[0], (w.get(q.bone[0]) ?? 0) + g * (1 - t)); w.set(q.bone[1], (w.get(q.bone[1]) ?? 0) + g * t); } else w.set(q.bone, (w.get(q.bone) ?? 0) + g);
    }
    // folds of the body hide each other from the light
    let open = 1;
    for (const a of [2.5, 6]) open -= 0.55 * Math.max(0, 1 - field(list, k, x + n[0] * h * a, y + n[1] * h * a, z + n[2] * h * a) / (h * a)) * (a < 3 ? 0.6 : 0.4);
    out.comb = [-1, -0.3, 0]; out.kind = FUR; out.len = 0.01;
    part.paint([x, y, z], n, out);
    out.col.multiplyScalar(Math.max(0.35, open));
    skin.vert(x, y, z, n[0], n[1], n[2], out.col, [...w], out.comb, out.len, out.kind);
    if (v % 120 === 0) yield;
  }
  // a quad across every edge of the grid the surface crosses
  const quad = (a, b, c, d, turn) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (turn) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
  for (let i = 1; i < nx - 1; i++) {
    for (let j = 1; j < ny - 1; j++) for (let m = 1; m < nz - 1; m++) {
      const s = F[at(i, j, m)] < 0;
      if (s !== F[at(i + 1, j, m)] < 0) quad(id[at(i, j - 1, m - 1)], id[at(i, j, m - 1)], id[at(i, j, m)], id[at(i, j - 1, m)], !s);
      if (s !== F[at(i, j + 1, m)] < 0) quad(id[at(i - 1, j, m - 1)], id[at(i - 1, j, m)], id[at(i, j, m)], id[at(i, j, m - 1)], !s);
      if (s !== F[at(i, j, m + 1)] < 0) quad(id[at(i - 1, j - 1, m)], id[at(i, j - 1, m)], id[at(i, j, m)], id[at(i - 1, j, m)], !s);
    }
    if (i % 12 === 0) yield;
  }
  layer(skin, start, pts.length, idx, part.shells ?? 0);
  if (lone) mirror(skin, start, pts.length, idx, part.shells ?? 0, other);
  yield;
}
function layer(skin, start, n, idx, shells) { skin.layers.push({ start, n, idx, shells }); }
function mirror(skin, start, n, idx, shells, other) {
  const to = skin.count;
  for (let v = start; v < start + n; v++) {
    skin.p.push(skin.p[v * 3], skin.p[v * 3 + 1], -skin.p[v * 3 + 2]);
    skin.n.push(skin.n[v * 3], skin.n[v * 3 + 1], -skin.n[v * 3 + 2]);
    for (let c = 0; c < 4; c++) { skin.c.push(skin.c[v * 4 + c]); skin.si.push(other(skin.si[v * 4 + c])); skin.sw.push(skin.sw[v * 4 + c]); skin.comb.push(skin.comb[v * 4 + c] * (c === 2 ? -1 : 1)); }
    skin.kind.push(skin.kind[v]);
  }
  const back = [];
  for (let i = 0; i < idx.length; i += 3) back.push(idx[i], idx[i + 2], idx[i + 1]);
  layer(skin, to, n, back, shells);
}

const V = (a) => new THREE.Vector3(...a);
/* A leaf, for ears, feather tufts and wings: from base along dir, `len` long and `wide` across,
   hollow side toward face, thick in the middle. shape(u) is its half-width along it, and skew(u) how
   far its middle line lies to the side (m). */
function leaf(skin, o, other) {
  const U = o.along ?? 9, W = o.across ?? 7, dir = V(o.dir).normalize(), face = V(o.face), side = new THREE.Vector3().crossVectors(dir, face).normalize();
  face.crossVectors(side, dir).normalize();
  const shape = o.shape ?? ((u) => Math.sin(Math.PI * Math.min(1, 0.16 + 0.84 * u) ** 0.8) ** 0.75), P = new THREE.Vector3(), n = new THREE.Vector3(), start = skin.count, idx = [], c = new THREE.Color(), base = V(o.base);
  for (const f of [1, -1]) for (let i = 0; i <= U; i++) for (let j = 0; j <= W; j++) {
    const u = i / U, x = (j / W) * 2 - 1, w = Math.max(0, shape(u)) * o.wide * 0.5, thick = o.thick * (1 - x * x) * (1 - 0.7 * u);
    P.copy(base).addScaledVector(dir, u * o.len).addScaledVector(side, x * w + (o.skew?.(u) ?? 0)).addScaledVector(face, o.cup * w * x * x * (1 - 0.35 * u) + (o.bow ?? 0) * u * u * o.len + f * thick);
    n.copy(face).addScaledVector(side, -x * o.cup * 1.2 + f * x * 0.35).multiplyScalar(f).normalize();
    o.paint(u, x, f, c);
    const bones = o.bones ? o.bones(u) : [[o.bone, 1]];
    skin.vert(P.x, P.y, P.z, n.x, n.y, n.z, c, bones, dir.toArray(), o.fur ?? 0.004, FUR);
  }
  const R = W + 1, S = (U + 1) * R;
  for (let i = 0; i < U; i++) for (let j = 0; j < W; j++) {
    const a = i * R + j, b = a + R;
    idx.push(a, a + 1, b, a + 1, b + 1, b, S + a, S + b, S + a + 1, S + a + 1, S + b, S + b + 1);
  }
  // which way round it came out depends on the frame: make the faces agree with the normals
  const tri = (k) => V(skin.p.slice((start + idx[k]) * 3, (start + idx[k]) * 3 + 3));
  let mid = 6 * Math.floor(U / 2) * W * 2 + 6 * Math.floor(W / 2) * 2; mid -= mid % 12;
  const a = tri(mid), g = tri(mid + 1).sub(a).cross(tri(mid + 2).sub(a));
  if (g.dot(face) < 0) for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  layer(skin, start, 2 * S, idx, o.shells ?? 0);
  mirror(skin, start, 2 * S, idx, o.shells ?? 0, other);
}
function eye(skin, o, other) {
  // a pupil, where there is a coloured iris to see it in, looks along o.look and is o.pupil wide (the cosine of its edge)
  const g = o.pupil ? new THREE.SphereGeometry(o.r, 28, 26).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), V(o.look).normalize())) : new THREE.SphereGeometry(o.r, 12, 9), p = g.attributes.position, start = skin.count, iris = new THREE.Color(o.col ?? '#0a0705'), black = new THREE.Color(o.pupil ? '#0c0c2c' : '#050403'), look = o.pupil && V(o.look).normalize();
  for (let i = 0; i < p.count; i++) {
    const c = look && look.dot(new THREE.Vector3().fromBufferAttribute(p, i)) / o.r > o.pupil ? black : iris;
    skin.vert(p.getX(i) + o.at[0], p.getY(i) + o.at[1], p.getZ(i) + o.at[2], p.getX(i) / o.r, p.getY(i) / o.r, p.getZ(i) / o.r, c, [[o.bone, 1]], [1, 0, 0], 0, EYE);
  }
  const idx = [...g.index.array];
  layer(skin, start, p.count, idx, 0);
  mirror(skin, start, p.count, idx, 0, other);
  g.dispose();
  if (o.lid) lid(skin, o, other);
}
// An upper eyelid: half a shell over the eye, on a bone of its own at the middle of it. As built its
// edge runs straight across the pupil; turned back, the eye is open, and turned forward, shut.
function lid(skin, o, other) {
  const g = new THREE.SphereGeometry(o.r * 1.07, 22, 9, 0, 2 * Math.PI, 0, Math.PI / 2), p = g.attributes.position, uv = g.attributes.uv, start = skin.count, R = o.r * 1.07, rim = new THREE.Color('#1a1614'), skinCol = new THREE.Color(o.lidCol), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    c.copy(skinCol).lerp(rim, uv.getY(i) < 0.12 ? 1 : 0);
    skin.vert(p.getX(i) + o.at[0], p.getY(i) + o.at[1], p.getZ(i) + o.at[2], p.getX(i) / R, p.getY(i) / R, p.getZ(i) / R, c, [[o.lid, 1]], [0, -1, 0], 0, FUR);
  }
  const idx = [...g.index.array];
  layer(skin, start, p.count, idx, 0);
  mirror(skin, start, p.count, idx, 0, other);
  g.dispose();
}

/*
  Builds an animal from its description: { bones, parts, leaves, eyes }. Yields often. Returns
  { full, plain, ranges }: the skin with its fur, and the bare skin, for shadows. ranges[k] is how
  much of the index draws k layers of fur.
*/
export function* buildBody(def) {
  const skin = new Skin(), names = def.bones.map((b) => b.name);
  // the bone on the other side: names end in R or L
  const other = (i) => { const n = names[i]; const k = n.endsWith('R') ? names.indexOf(n.slice(0, -1) + 'L') : n.endsWith('L') ? names.indexOf(n.slice(0, -1) + 'R') : i; return k < 0 ? i : k; };
  const bone = (b) => (Array.isArray(b) ? b.map(bone) : typeof b === 'string' ? names.indexOf(b) : b);
  for (const part of def.parts) {
    part.cones = part.cones.map((q) => ({ ...q, bone: bone(q.bone) }));
    yield* net(skin, part, other);
  }
  for (const l of def.leaves ?? []) { leaf(skin, { ...l, bone: bone(l.bone) }, other); yield; }
  for (const e of def.eyes ?? []) eye(skin, { ...e, bone: bone(e.bone), lid: e.lid && bone(e.lid) }, other);
  // the skin, then the layers of fur from the innermost out
  const most = Math.max(...skin.layers.map((l) => l.shells)), idx = [], ranges = [], from = [], shell = [];
  for (let v = 0; v < skin.count; v++) { from.push(v); shell.push(0); }
  for (const l of skin.layers) for (const i of l.idx) idx.push(i + l.start);
  ranges.push(idx.length);
  for (let s = 1; s <= most; s++) {
    for (const l of skin.layers) {
      if (s > l.shells) continue;
      const base = from.length;
      for (let v = 0; v < l.n; v++) { from.push(l.start + v); shell.push(s / l.shells); }
      for (const i of l.idx) idx.push(base + i);
    }
    ranges.push(idx.length);
    yield;
  }
  const n = from.length, geo = new THREE.BufferGeometry();
  const attr = (name, src, size, Type, norm, scale = 1) => {
    const a = new Type(n * size);
    for (let v = 0; v < n; v++) for (let k = 0; k < size; k++) a[v * size + k] = src[from[v] * size + k] * scale;
    geo.setAttribute(name, new THREE.BufferAttribute(a, size, norm));
  };
  attr('position', skin.p, 3, Float32Array, false); yield;
  attr('normal', skin.n, 3, Float32Array, false); yield;
  attr('color', skin.c, 4, Uint8Array, true);
  attr('skinIndex', skin.si, 4, Uint8Array, false); yield;
  attr('skinWeight', skin.sw, 4, Uint8Array, true);
  attr('aComb', skin.comb, 4, Int8Array, true); yield;
  const kind = new Float32Array(n * 2);
  for (let v = 0; v < n; v++) { kind[v * 2] = shell[v]; kind[v * 2 + 1] = skin.kind[from[v]]; }
  geo.setAttribute('aCoat', new THREE.BufferAttribute(kind, 2));
  geo.setIndex(new THREE.BufferAttribute(n > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  geo.userData.shared = true;
  const plain = new THREE.BufferGeometry();
  for (const k of ['position', 'skinIndex', 'skinWeight']) plain.setAttribute(k, geo.attributes[k]);
  plain.setIndex(new THREE.BufferAttribute(geo.index.array.slice(0, ranges[0]), 1));
  plain.boundingSphere = geo.boundingSphere;
  plain.userData.shared = true;
  return { full: geo, plain, ranges };
}

/* ---- the coat ----
   The hairs of a layer are where a noise fixed to the skin is above a level that rises from layer
   to layer. From far off, where hairs are finer than a pixel, a layer is simply part covered. */
export function coatShader(sh, { NOISE, DECL, SKY_LEAK }) {
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>
attribute vec4 aComb;
attribute vec2 aCoat;
varying vec3 vRest, vGIW, vComb;
varying vec2 vCoat;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
  vRest = position; vComb = aComb.xyz;
  vCoat = aCoat;
  float bLen = aComb.w * ${COMB.toFixed(3)} * aCoat.x;
  transformed += normal * bLen * (1.0 - 0.35 * aCoat.x) + aComb.xyz * bLen * aCoat.x * 1.1;`)
    .replace('#include <project_vertex>', '#include <project_vertex>\n  vGIW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>
varying vec3 vRest, vComb;
varying vec2 vCoat;
uniform float uFade, uHair, uShine;
${NOISE}
${DECL}
float gHair = 0.5;`)
    .replace('#include <color_fragment>', `#include <color_fragment>
  {
    float tDz = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (tDz > uFade) discard;
  }
  float bH = 0.0;
  if (vCoat.y < 0.5) {
    float fw = length(fwidth(vRest)) * uHair, far = smoothstep(0.35, 1.1, fw), h = vCoat.x;
    // hairs lie together in locks, long the way they are combed
    vec3 cb = normalize(vComb + 1e-5), pr = vRest - cb * dot(vRest, cb) * 0.74;
    float n1 = tnNoise(pr * uHair), n2 = tnNoise((vRest - cb * dot(vRest, cb) * 0.4) * uHair * 0.4 + 9.0);
    gHair = mix(n1 * 0.65 + n2 * 0.35, 0.5, far);
    if (h > 0.0) {
      float cut = mix(0.24, 0.74, h), a = clamp((gHair - cut) / max(fwidth(gHair), 0.05) + 0.5, 0.0, 1.0);
      diffuseColor.a = mix(a, 0.95 - 0.75 * h, far);
    }
    // roots are in the shade of the tips, and no two locks are quite one colour
    diffuseColor.rgb *= mix(0.62, 1.12, h) * (0.84 + 0.32 * mix(gHair, n2, 0.35)) * (0.88 + 0.24 * tnNoise(vRest * 23.0));
    bH = (gHair * 0.0030 + n2 * 0.0030) * (1.0 - far);
  }`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  {
    vec2 dH = vec2(dFdx(bH), dFdy(bH));
    vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx);
    float det = dot(sx, r1) * faceDirection;
    normal = normalize(abs(det) * normal - sign(det) * (dH.x * r1 + dH.y * r2));
  }`)
    .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  {
    vec3 nW = inverseTransformDirection(normal, viewMatrix), Vw = normalize(cameraPosition - vGIW);
    vec4 v0; vec3 v1;
    giProbe(vGIW + vec3(0.0, 0.25, 0.0), v0, v1);
    vec3 E = giFacing(v0, v1, nW) + vec3(${SKY_LEAK.join(', ')}) * (0.45 + 0.55 * nW.y);
    float mv = giMoon(vGIW, nW, 0.05, v0.a) * beastMoon(vGIW + (nW * 0.6 + uMoonDirW) * 0.035);
    float nv = max(dot(nW, Vw), 0.0), rim = pow(1.0 - nv, 3.0), cm = max(-dot(Vw, uMoonDirW), 0.0);
    if (vCoat.y < 0.5) {
      // hair is lit a little round to its shaded side, and glows along the edge when the light is behind it
      float wr = max((dot(nW, uMoonDirW) + 0.35) / 1.35, 0.0);
      reflectedLight.indirectDiffuse += E * (1.0 + 0.9 * rim) * BRDF_Lambert(material.diffuseColor);
      reflectedLight.directDiffuse += mv * uMoonE * (wr * wr + 1.7 * rim * pow(cm, 2.0) + 0.05) * BRDF_Lambert(material.diffuseColor);
    } else {
      float r = vCoat.y > 1.5 ? 0.12 : 0.4;
      reflectedLight.indirectDiffuse += E * BRDF_Lambert(material.diffuseColor);
      reflectedLight.directDiffuse += mv * uMoonE * max(dot(nW, uMoonDirW), 0.0) * BRDF_Lambert(material.diffuseColor);
      float one = clamp(length(v1) / (3.0 * giLum(v0.rgb)), 0.0, 1.0);
      reflectedLight.directSpecular += mv * uMoonE * giShine(nW, Vw, uMoonDirW, r, 0.05) + 4.0 * PI * v0.rgb * one * giShine(nW, Vw, normalize(v1 + 1e-6), mix(0.6, r, one), 0.05)
        + giFacing(v0, v1, reflect(-Vw, nW)) / PI * (0.04 + 0.6 * pow(1.0 - nv, 5.0));
      // An animal's eye sends light straight back where it came from: from the walker's side, when it
      // looks this way.
      if (vCoat.y > 1.5) reflectedLight.directSpecular += (0.35 * PI * v0.rgb + 0.10 * uMoonE + vec3(0.004)) * uShine * 0.22 * pow(nv, 14.0) * (vColor.r > 0.2 ? vColor.rgb * 2.2 : vColor.b > 2.0 * vColor.r + 0.005 ? vec3(0.10, 0.05, 0.03) : vec3(0.75, 1.0, 0.45));   // an owl's hardly at all
    }
  }`);
}
