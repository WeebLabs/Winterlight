import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, clamp, smoothstep, TAU } from '../util.js';
import { COLORS } from '../config.js';

/*
  Procedural snow-laden conifers, built once per variant in unit height (scaled per instance).

  The crown is a stack of loose whorls of drooping boughs. A bough is a limb that arches out and
  down, with sprigs growing forward from both sides of it and a few hanging below. Up close
  (BOUGH and Bough below) every sprig is its own small curved card, turned a little differently
  from its neighbours, so a bough has depth and no straight edges, and snow lies along the limb
  and out along its sprigs like fingers. Farther off, a bough is one card that carries a drawing
  of the same limb with the same sprigs in the same places.
  A dark core inside the crown stops the sky showing through near the trunk, while the gaps
  between boughs toward the outside stay open, which gives the silhouette its texture.

  The whorl shape is analytic. The same functions that place the boughs also give points on
  the crown, so bulbs, garlands and ornaments sit on them.

  Vertex attributes beyond position, normal and colour:
  - aTUv: texture coordinates on a needle card; on a lump of snow, where a point of it is, from -1
    to 1 across and along it, from which the shader draws its outline;
  - aFol: x is how much snow dusts a card, or how near the rim a point of the core is; y is the
    kind of surface: 0 for a needle card, 0.25 for a filler (small sprays between and under the
    boughs), 0.75 for the core, 1 for plain (bark), and 2 to 3 for snow, where y − 2 is how near
    the crest it is.
*/

const JN = 24;   // rim jitter samples around each whorl
/*
  Levels of detail. Every level has the same boughs in the same places, so a tree keeps its
  outline when it changes level. Even so, a level change would show as a small jump in the
  tree's detail, so a tree dissolves from one level to the next over LOD_XF seconds (see
  cullTrees in sections/base.js). The fillers draw in out of sight as the tree nears the middle
  level, which has none (see FILL_FADE).
  - sprigs: segments along each separate sprig, or 0 to draw each bough as one card;
  - limb: draw the wood of the boughs;
  - along, across: vertices along and across a bough's card;
  - joint: where the middle joint of a two-segment card goes, along it;
  - merge: one clump of snow per bough, covering the same stretch as the separate clumps;
  - pAlong, pAcross: vertices along and around a clump of snow;
  - fAlong, fAcross: the same for the fingers of snow on the sprigs;
  - wide: how much wider the clumps are where there are no fingers;
  - endW: how wide a clump stays at its ends, so that clumps drawn with fewer vertices cover
    about the same area (two-thirds of their bounding box at every level);
  - core: sides of the dark core cone.
*/
const LODS = [
  { sprigs: 2, limb: true, merge: false, pAlong: 8, pAcross: 7, fAlong: 4, fAcross: 4, wide: 1, endW: 0, core: 14 },
  { sprigs: 1, limb: false, merge: false, pAlong: 4, pAcross: 4, fAlong: 2, fAcross: 3, wide: 1, endW: 0.1, core: 10 },
  { sprigs: 0, along: 4, across: 3, merge: false, pAlong: 3, pAcross: 3, wide: 1.35, endW: 0.15, core: 8 },
  { sprigs: 0, along: 2, joint: 0.7, across: 3, merge: false, pAlong: 2, pAcross: 3, wide: 1.35, endW: 0.34, core: 6 },
  { sprigs: 0, along: 2, joint: 0.7, across: 2, merge: true, pAlong: 2, pAcross: 3, wide: 1.35, endW: 0.34, core: 6 },
];
export const LOD_XF = 0.6;   // seconds a tree takes to dissolve from one level to the next
const CLUMPS = 2;   // clumps of snow along each limb
// distances (m from the crown centre) over which the fillers draw in, ending where the middle
// level takes over (LOD_NEAR in sections/base.js)
export const FILL_FADE = [18, 28];
// distances over which whole trees dissolve away, before they are left out (LOD_FAR)
export const FAR_FADE = [112, 130];

/*
  The plan of a bough, shared by the separate sprigs and the drawing. u runs along the limb from
  0 at the trunk to 1 at the tip, and v across it, from -1 to 1 at the bough's edges. Each sprig
  leaves the limb at (u0, v0) and ends at (u1, v1).
*/
const BOUGH = (() => {
  const r = rng(311), list = [];
  const env = (u) => (u < 0.5 ? 0.55 + 0.45 * Math.sin(Math.PI * u) : Math.max(0.1, Math.cos((u - 0.5) * Math.PI) ** 0.75 || 0.1));
  for (let k = 0; k < 16; k++) {
    const side = k % 2 ? 1 : -1, u0 = 0.07 + k * 0.055 + (r() - 0.5) * 0.02;
    const e = env(Math.min(1, u0 + 0.13)) * (0.78 + 0.3 * r());
    list.push({ u0, v0: 0, u1: Math.min(0.99, u0 + 0.09 + 0.2 * e), v1: side * Math.min(0.97, e) });
  }
  list.push({ u0: 0.62, v0: 0, u1: 1, v1: 0.02, axis: true }, { u0: 0.28, v0: 0, u1: 0.72, v1: -0.03, axis: true });
  return list;
})();

let nextId = 0;

/* ---- the needle texture ----
   Drawn once. From the top down: a whole bough, for distant spruces; two sprigs, for near ones;
   and two shoots of pine, whose long needles stand in tufts. Snow lies on them in soft pads that
   bridge from twig to twig, with needles sticking out through it.
   R is the needle shade, G is snow, A is coverage. */
const TEX = { w: 1024, h: 1024, scale: 2 };   // its layout, and how many texels to each unit of it
const boughUV = (u, v) => [(8 + u * 1008) / TEX.w, (256 + v * 246) / TEX.h];
const sprigUV = (k, u, v) => [((k & 1) * 512 + 6 + u * 500) / TEX.w, (640 + (k & 2) * 128 + v * 120) / TEX.h];   // 2 and 3 are the pine shoots
export function makeNeedleTexture() {
  const W = TEX.w * TEX.scale, H = TEX.h * TEX.scale;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.scale(TEX.scale, TEX.scale);
  g.lineCap = 'round';
  let r = rng(7741);
  const ink = (shade, snow) => `rgb(${Math.round(255 * clamp(shade, 0, 1))},${Math.round(255 * snow)},0)`;
  const area = (x, y, w, h, f) => { g.save(); g.beginPath(); g.rect(x + 1, y + 1, w - 2, h - 2); g.clip(); f(); g.restore(); };
  const line = (x0, y0, x1, y1, w0, w1, shade, snow = 0) => {
    // tapered strokes are drawn as a few pieces
    const n = w0 > 2.2 ? 4 : 1;
    g.strokeStyle = ink(shade, snow);
    for (let i = 0; i < n; i++) {
      g.lineWidth = w0 + (w1 - w0) * (i + 0.5) / n;
      g.beginPath(); g.moveTo(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n); g.lineTo(x0 + (x1 - x0) * (i + 1) / n, y0 + (y1 - y0) * (i + 1) / n); g.stroke();
    }
  };
  const dab = (x, y, rad, shade) => { g.fillStyle = ink(shade, 1); g.beginPath(); g.ellipse(x, y, rad, rad * (0.7 + 0.3 * r()), r() * 3, 0, TAU); g.fill(); };
  // Needles along a twig from (x0,y0) to (x1,y1), slanting forward, on both sides. The ones near
  // its end, this year's, are paler. part is the share of them to draw.
  const needles = (x0, y0, x1, y1, len, step, w, tone = 0, part = 1) => {
    const L = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    for (let d = 0; d < L; d += step * (0.7 + 0.6 * r())) {
      const px = x0 + ux * d, py = y0 + uy * d;
      const k = 0.6 + 0.4 * Math.min(1, (L - d) / (L * 0.3) + 0.2);   // shorter at the very tip
      for (const side of [-1, 1]) {
        const a = (0.45 + 0.75 * r()) * side, l = len * k * (0.7 + 0.6 * r()), c = Math.cos(a), s = Math.sin(a), sh = 0.2 + 0.6 * r() + tone + 0.2 * d / L;
        if (r() > part) continue;
        line(px, py, px + (ux * c - uy * s) * l, py + (ux * s + uy * c) * l, w, w, sh);
      }
    }
  };
  // a pad of snow about (x, y), stretched along (dx, dy): many soft dabs that run together, with
  // crumbs around them
  const pad = (x, y, dx, dy, long, wide) => {
    const n = Math.round(12 + long * wide / 14);
    for (let i = 0; i < n; i++) {
      const a = (r() + r() - 1) * long, b = (r() + r() - 1) * wide, e = 1 - 0.75 * Math.min(1, Math.hypot(a / long, b / wide));
      dab(x + dx * a - dy * b, y + dy * a + dx * b, (0.25 + 0.3 * r()) * wide * e + 0.5, 0.84 + 0.16 * r());
    }
    for (let i = 0; i < n * 0.7; i++) {
      const a = (r() * 2 - 1) * long * 1.25, b = (r() * 2 - 1) * wide * 1.5;
      dab(x + dx * a - dy * b, y + dy * a + dx * b, 0.4 + 0.9 * r(), 0.8 + 0.2 * r());
    }
  };
  // A spray from (x0,y0) to (x1,y1): a twig that bows a little, with side twigs that grow
  // forward from it, longest a third of the way along. reach is their length. The twigs come in
  // two layers, the lower one darker, so that the spray has some depth.
  const spray = (x0, y0, x1, y1, reach, gap, nl, step, w, bow, snow) => {
    const L = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    const at = (t) => { const b = 4 * t * (1 - t) * bow * L; return [x0 + ux * L * t - uy * b, y0 + uy * L * t + ux * b]; };
    const lay = (tone, gap, reach) => {
      const twigs = [];
      let side = r() < 0.5 ? 1 : -1;
      for (let d = gap * 0.6; d < L * 0.94; d += gap * (0.6 + 0.8 * r())) {
        side = -side;
        const t = d / L, [bx, by] = at(t);
        const e = (t < 0.35 ? 0.6 + 0.4 * t / 0.35 : Math.sqrt(Math.max(0.03, 1 - ((t - 0.35) / 0.66) ** 2))) * (0.7 + 0.45 * r());
        const ang = (0.6 + 0.35 * r()) * side, c = Math.cos(ang), s = Math.sin(ang), l = reach * e;
        const dx = ux * c - uy * s, dy = ux * s + uy * c;
        // it bends forward along the main twig
        const mx = bx + dx * l * 0.55, my = by + dy * l * 0.55;
        const ex = mx + (dx * 0.8 + ux * 0.35) * l * 0.45, ey = my + (dy * 0.8 + uy * 0.35) * l * 0.45;
        twigs.push([bx, by, mx, my], [mx, my, ex, ey]);
        if (l > nl * 3.5) {
          for (const f of [0.35, 0.65]) {
            const a2 = ang + side * (f < 0.5 ? -0.7 : 0.55), l2 = l * (0.3 + 0.12 * r());
            const qx = bx + (ex - bx) * f, qy = by + (ey - by) * f;
            twigs.push([qx, qy, qx + (ux * Math.cos(a2) - uy * Math.sin(a2)) * l2, qy + (ux * Math.sin(a2) + uy * Math.cos(a2)) * l2]);
          }
        }
      }
      for (const q of twigs) line(...q, w * 1.3, w * 0.8, 0.12 + tone);
      for (const q of twigs) needles(...q, nl, step, w, tone);
      return twigs;
    };
    lay(-0.2, gap * 2.6, reach * 0.8);
    const twigs = lay(0.04, gap * 1.35, reach), M = 8;
    for (let i = 0; i < M; i++) {
      const a = at(i / M), b = at((i + 1) / M);
      needles(...a, ...b, nl * 1.15, step, w, 0.04);
      line(...a, ...b, w * 2.4 * (1 - 0.6 * i / M), w * 2.4 * (1 - 0.6 * (i + 1) / M), 0.14);
    }
    // snow: on the stem most of the way, and on the inner part of some of the side twigs
    for (let i = 0; i < M; i++) if (r() < 0.92 * snow) { const [x, y] = at((i + 0.2 + 0.6 * r()) / M); pad(x, y, ux, uy, L / M * (0.45 + 0.4 * r()), nl * (0.6 + 0.6 * r())); }
    for (const [ax, ay, bx, by] of twigs) {
      const l = Math.hypot(bx - ax, by - ay);
      if (l < nl || r() > 0.72 * snow) continue;
      const f = 0.3 + 0.5 * r();
      pad(ax + (bx - ax) * f, ay + (by - ay) * f, (bx - ax) / l, (by - ay) / l, l * (0.36 + 0.3 * r()), nl * (0.36 + 0.36 * r()));
    }
    // needles that stick out through it
    for (const q of twigs) needles(...q, nl, step * 1.8, w, 0, 0.4);
  };
  // the whole bough
  const px = (u, v) => { const [a, b] = boughUV(u, v); return [a * TEX.w, b * TEX.h]; };
  area(0, 0, TEX.w, 512, () => {
    for (const pass of [true, false]) {
      for (const b of BOUGH) {
        if (!!b.axis !== pass) continue;
        const a = px(b.u0, b.v0), e = px(b.u1, b.v1), L = Math.hypot(e[0] - a[0], e[1] - a[1]);
        spray(...a, ...e, L * 0.3, 12, 8, 1.9, 1.1, b.v1 * 0.05, 1);
        const dx = (e[0] - a[0]) / L, dy = (e[1] - a[1]) / L;
        for (let f = 0.18; f < 0.8; f += 0.2) if (r() < 0.75) pad(a[0] + (e[0] - a[0]) * f, a[1] + (e[1] - a[1]) * f, dx, dy, L * 0.13, 6 + 7 * r());
      }
    }
    line(...px(0, 0), ...px(0.9, 0), 8, 2.5, 0.1);
    for (let u = 0.1; u < 0.85; u += 0.07) if (r() < 0.8) pad(...px(u, (r() - 0.5) * 0.06), 1, 0, 44, 10 + 9 * r());
  });
  // two sprigs
  for (let k = 0; k < 2; k++) {
    r = rng(7741 + k * 97);
    const y = 640, x0 = sprigUV(k, 0, 0)[0] * TEX.w, x1 = sprigUV(k, 0.985, 0)[0] * TEX.w;
    area(k * 512, 512, 512, 256, () => spray(x0, y, x1, y + (k ? 6 : -5), 128, 19, 14, 1.9, 1.15, k ? -0.03 : 0.035, 0.85));
  }
  // Two shoots of pine: a forked twig with a tuft of long needles at every end
  for (let k = 0; k < 2; k++) {
    r = rng(8841 + k * 61);
    const y = 896, x0 = sprigUV(k + 2, 0, 0)[0] * TEX.w;
    area(k * 512, 768, 512, 256, () => {
      const ends = [], stem = [[x0, y]];
      for (let i = 1; i <= 8; i++) stem.push([x0 + i * 55, y + Math.sin(i * 0.9 + k * 2) * 9]);
      for (let i = 1; i < 8; i++) {
        for (const side of [-1, 1]) {
          const [ax, ay] = stem[i], l = (44 + 52 * r()) * (i < 3 ? 0.75 : 1) * (i > 6 ? 0.7 : 1), a = (0.5 + 0.55 * r()) * side;
          const ex = ax + Math.cos(a) * l, ey = ay + Math.sin(a) * l;
          ends.push([ex, ey, a, ax, ay]);
          if (r() < 0.6) ends.push([ax + Math.cos(a) * l * 0.5 + 16, ay + Math.sin(a) * l * 0.5 - side * 8, a * 0.3, ax, ay]);
        }
      }
      ends.push([...stem[8], 0, ...stem[7]]);
      for (let i = 0; i < 8; i++) line(...stem[i], ...stem[i + 1], 5 - i * 0.4, 4.6 - i * 0.4, 0.16);
      for (const [ex, ey, , ax, ay] of ends) line(ax, ay, ex, ey, 2.6, 1.8, 0.16);
      const tuft = (ex, ey, a, n, tone) => {
        for (let j = 0; j < n; j++) {
          const b = a + (r() + r() - 1) * 2.0, l = (26 + 17 * r()) * (1 - 0.18 * Math.abs(b - a)), back = r() * 15;
          const qx = ex - Math.cos(a) * back, qy = ey - Math.sin(a) * back;
          line(qx, qy, qx + Math.cos(b) * l, qy + Math.sin(b) * l, 1.25, 1.0, 0.25 + 0.5 * r() + tone);
        }
      };
      for (const [ex, ey, a] of ends) tuft(ex, ey, a, 44, -0.16);
      for (const [ex, ey, a] of ends) {
        tuft(ex, ey, a, 40, 0.06);
        if (r() < 0.85) pad(ex + Math.cos(a) * 3, ey + Math.sin(a) * 3, Math.cos(a), Math.sin(a), 13 + 8 * r(), 8 + 7 * r());
        tuft(ex, ey, a, 12, 0.04);
      }
    });
  }

  const px8 = g.getImageData(0, 0, W, H).data, data = new Uint8Array(W * H * 4);
  for (let i = 0; i < data.length; i += 4) {
    const a = px8[i + 3];
    // colour under the transparent parts is a neutral shade, so filtering doesn't darken edges
    data[i] = a > 3 ? px8[i] : 128;
    data[i + 1] = a > 3 ? px8[i + 1] : 0;
    data[i + 3] = a;
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/* ---- geometry accumulation ---- */
export class Parts {
  constructor() { this.p = []; this.n = []; this.c = []; this.uv = []; this.f = []; this.i = []; }
  get count() { return this.p.length / 3; }
  vert(v, n, c, u, w, dust, kind) {
    this.p.push(v.x, v.y, v.z); this.n.push(n.x, n.y, n.z); this.c.push(c.r, c.g, c.b);
    this.uv.push(u, w); this.f.push(dust, kind);
  }
  grid(start, rows, cols) {
    for (let a = 0; a < rows - 1; a++) {
      for (let b = 0; b < cols - 1; b++) {
        const i0 = start + a * cols + b, i1 = i0 + 1, i2 = i0 + cols, i3 = i2 + 1;
        this.i.push(i0, i1, i2, i1, i3, i2);
      }
    }
  }
  geometry(normals) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aTUv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aFol', new THREE.Float32BufferAttribute(this.f, 2));
    g.setIndex(this.i);
    if (normals) g.computeVertexNormals();
    return g;
  }
}

const UP = new THREE.Vector3(0, 1, 0);
export const TIMBER = 0.95, BARK = 1.06, STONE = 1.12;   // kinds of plain surface the shader gives a texture (see treeShader in kit.js)

/*
  One tree, one unit tall, at every level of detail. Beside the shape of a healthy spruce, the
  options can make other trees:
  - round: 0 for a spruce's cone, 1 for the short, rounded crown of an old pine;
  - rise: how far the boughs climb, as a fraction of their length, and droop: how much they arch;
  - bare: the part of each bough next to the trunk that has no needles;
  - miss: how many of the boughs have been lost;
  - snap: the height at which the trunk has broken off (1: it is whole);
  - stubs: dead twigs left on the bare trunk under the crown;
  - trunk: its radius at the foot;
  - core: whether the whorls have the dark inside that hides the trunk;
  - dens: how much light the crown stops, for the bake.
*/
const DEFAULTS = { round: 0, rise: 0, droop: 1, bare: 0, miss: 0, snap: 1, stubs: 0, trunk: 0.022, core: true, dens: 1 };
export class FirVariant {
  constructor(seed, o) {
    this.id = nextId++;
    this.o = o = { ...DEFAULTS, ...o };
    const r = rng(seed);
    const T = o.tiers;
    this.tiers = [];
    for (let i = 0; i < T; i++) {
      const u = i / (T - 1);
      const ha = o.base + (0.93 - o.base) * Math.pow(u, 0.9) + (r() - 0.5) * 0.012;
      const R = this.crownR(u) * (1 + (r() - 0.5) * 0.14);
      const J = new Float32Array(JN);
      for (let j = 0; j < JN; j++) J[j] = (r() - 0.5) * o.ragged;
      const t = {
        ha, R,
        droop: R * (0.42 + r() * 0.2) * o.droop,
        cap: 0.006 + R * 0.04,
        thick: 0.012 + R * 0.075,
        K: Math.max(4, Math.round(o.lobes + (r() - 0.5) * 3 - u * 2)),
        ph: r() * TAU,
        amp: o.lobeAmp * (0.7 + r() * 0.6),
        J,
        snow: clamp(o.snow * (0.7 + r() * 0.4), 0, 1.15),
        nb: Math.max(4, Math.round(4.5 + R * 24 * o.branchy)),
      };
      if (ha < o.snap - 0.02) this.tiers.push(t);
    }
    // dead twigs on the trunk below the crown
    const rs = rng(seed + 11);
    this.stubs = Array.from({ length: o.stubs }, () => ({
      y: 0.07 + (o.base + 0.12 - 0.07) * Math.sqrt(rs()), th: rs() * TAU, len: 0.018 + 0.06 * rs() ** 1.5, tilt: 0.25 - 0.75 * rs(), k: rs(),
    }));
    this.layout(seed);
    this.geos = LODS.map((L) => this.build(L));   // from the fullest to the lightest
  }

  // the crown's reach at u, from 0 at its lowest whorl to 1 at its tip (gi.js has the same)
  crownR(u) {
    const o = this.o, k = clamp(u, 0, 1);
    return o.width * ((0.33 * Math.pow(1 - k, 0.95) + 0.03) * (1 - o.round) + (0.05 + 0.15 * Math.pow(Math.sin(Math.PI * (0.12 + 0.78 * k)), 0.8)) * o.round);
  }
  trunkR(y) { return this.o.trunk * (1 - 0.8 * Math.min(1, y)) + 0.012 * Math.exp(-y * 45) * (this.o.trunk / 0.022); }
  // multiplier on a whorl's reach around its rim: broad lobes plus ragged jitter
  rimScale(t, th) {
    const a = (((th / TAU) % 1) + 1) % 1 * JN;
    const i = Math.floor(a), f = a - i, s = f * f * (3 - 2 * f);
    const j0 = t.J[i % JN], j1 = t.J[(i + 1) % JN];
    return 1 + t.amp * Math.sin(t.K * th + t.ph) + j0 + (j1 - j0) * s;
  }
  droopAt(t, th) {
    return t.droop * (1 + 0.2 * Math.sin(t.K * th + t.ph + 1.3));
  }
  snowDepth(t) { return t.snow * (0.005 + t.R * 0.09); }
  // height of a branch above the whorl's top at radial fraction rf: arching down, with the tip
  // turning up a little
  branchY(t, dr, rf) {
    const rr = Math.min(rf, 1.1);
    return t.ha + t.cap - (dr + t.cap) * Math.pow(Math.min(rr, 1), 1.35)
      + dr * 0.18 * Math.max(0, rr - 0.8) / 0.3 * Math.max(0, rr - 0.8) / 0.3 + t.R * this.o.rise * rr;
  }
  // point on the upper surface of whorl t, at angle th and radial fraction rf
  surface(t, th, rf, snowy, out) {
    const rr = Math.min(rf, 1);
    let y = this.branchY(t, this.droopAt(t, th), rf);
    if (snowy) y += this.snowDepth(t) * 0.8 * Math.sin(Math.PI * Math.min(rr * 0.95, 1));
    const r = t.R * this.rimScale(t, th) * rf;
    return out.set(Math.cos(th) * r, y, Math.sin(th) * r);
  }
  // The outermost branch surface at angle th and height y (unit tree), or null between whorls.
  outerPoint(th, y, out) {
    let best = 0, bt = null, brf = 0;
    for (const t of this.tiers) {
      const yc = t.ha + t.cap, dr = this.droopAt(t, th);
      if (y > yc || y < yc - dr - t.cap) continue;
      const rf = Math.pow((yc - y) / (dr + t.cap), 1 / 1.35);
      const rad = t.R * this.rimScale(t, th) * rf;
      if (rad > best) { best = rad; bt = t; brf = rf; }
    }
    if (!bt || brf < 0.35) return null;
    return this.surface(bt, th, brf, true, out);
  }

  // The boughs of every whorl, decided once so that every level of detail uses the same ones.
  layout(seed) {
    const r = rng(seed ^ 0x9e3779b9);
    this.branches = this.tiers.map((t) => {
      const nb = t.nb, spacing = TAU / nb;
      // card half-width at the tip, as a fraction of R: neighbours overlap at the outside
      const w = Math.min(0.6, (spacing / 2) * 1.3);
      const o = this.o, gap = Math.min(0.9, 1.08 * (0.93 - o.base)) / o.tiers;   // height between whorls
      const ns = Math.min(16, Math.round(5 + t.R * 38));   // side sprigs per bough
      const list = [];
      for (let b = 0; b < nb; b++) {
        if (o.miss && r() < o.miss) continue;
        const th = t.ph + (b + (r() - 0.5) * 0.45) * spacing;
        const br = {
          th, w,
          reach: this.rimScale(t, th) * (0.9 + 0.2 * r()),
          dr: this.droopAt(t, th) * (0.9 + 0.2 * r()),
          tip: 1.0 + r() * 0.1,
          shade: 0.8 + 0.45 * r(),
          roll: (r() - 0.5) * 0.5,
          sweep: (r() - 0.5) * 0.3,                       // it curves to one side
          dy: (r() - 0.5) * gap * this.o.loose,           // whorls are loose, not tidy rings
          sprigs: [],
          dust: 0.35 + 0.65 * t.snow * (0.55 + 0.45 * r()),
          clumps: [],
        };
        if (t.snow > 0.05) {
          const p0 = Math.max(0.08, o.bare) + 0.1 * r(), p1 = br.tip * (0.62 + 0.25 * r());
          const depth = this.snowDepth(t) * (0.75 + 0.5 * r());
          const seg = (p1 - p0) / CLUMPS;
          for (let c = 0; c < CLUMPS; c++) {
            const mid = p0 + seg * (c + 0.5) + (r() - 0.5) * seg * 0.3;
            const half = seg * (0.65 + 0.3 * r());
            br.clumps.push({
              a0: Math.max(0.02, mid - half), a1: mid + half,
              hgt: depth * (0.65 + 0.6 * r()) * (c === CLUMPS - 1 ? 0.75 : 1),
              wid: w * (0.42 + 0.2 * r()),
              ph: r() * TAU,
            });
          }
        }
        const o0 = o, sprig = (b, k, o) => ({
          ...b, tex: (r() < 0.5 ? 0 : 1) + (o0.round ? 2 : 0), flip: r() < 0.5 ? -1 : 1,
          // a pine's shoots turn every way, some of them upward, so its boughs are clouds and not plates
          roll: (r() - 0.5) * (o0.round ? 2.6 : 0.8), sag: o0.round ? 0.5 * (r() - 0.62) : 0.03 + 0.14 * r(), wide: 0.25 * k, shade: 0.75 + 0.5 * r(), snow: 0, ...o,
        });
        // the sprigs: all of BOUGH's on a big bough, and fewer, wider ones on a small one
        for (let i = 0; i < ns; i++) {
          const b = BOUGH[Math.floor(((i + 0.5) / ns) * 16)];
          if (b.u0 < o.bare) continue;
          const q = sprig(b, Math.min(1.5, Math.sqrt(16 / ns)), {});
          if (b.u0 < 0.9 && r() < 0.5 + 0.55 * t.snow) q.snow = this.snowDepth(t) * (0.55 + 0.45 * r());
          br.sprigs.push(q);
        }
        br.sprigs.push(sprig(BOUGH[16], 1, { roll: (r() - 0.5) * 0.5 }));
        if (ns > 7) br.sprigs.push(sprig(BOUGH[17], 1, { roll: (r() - 0.5) * 0.5 }));
        // sprays hanging under the limb like a fringe, and a smaller bough between this one and the
        // next, a little lower: the fillers
        for (let i = 0; i < Math.round(ns / (o.round ? 5 : 2.6)); i++) {
          const u = Math.max(0.3, o.bare) + (0.9 - Math.max(0.3, o.bare)) * r();
          br.sprigs.push(sprig({ u0: u, v0: (r() - 0.5) * 0.5, u1: u + 0.1, v1: (r() - 0.5) * 0.9 }, 1.2, { hang: 0.45 + 0.4 * r(), roll: (r() - 0.5) * 3 }));
        }
        br.fill = {
          th: th + spacing * (0.42 + 0.16 * r()), reach: br.reach * (0.68 + 0.2 * r()), dr: br.dr, tip: 0.95, w: w * 0.8,
          roll: (r() - 0.5) * 0.7, sweep: (r() - 0.5) * 0.4, dy: br.dy - t.droop * 0.14, dust: 0.15 + t.snow * 0.4 * r(), shade: br.shade * 0.6,
          sprigs: [], clumps: [],
        };
        const nf = Math.max(3, Math.round(ns * 0.45));
        for (let i = 0; i < nf; i++) {
          const b = BOUGH[Math.floor(((i + 0.5) / nf) * 16)];
          if (b.u0 >= o.bare) br.fill.sprigs.push(sprig(b, Math.min(1.7, Math.sqrt(16 / nf)), { fill: true }));
        }
        br.fill.sprigs.push(sprig(BOUGH[16], 1.2, { fill: true }));
        list.push(br);
      }
      return list;
    });
  }

  build(L) {
    const o = this.o, level = LODS.indexOf(L);
    const cards = new Parts(), snow = new Parts(), plain = new Parts();
    const P = new THREE.Vector3(), v = new THREE.Vector3(), n = new THREE.Vector3();
    const side = new THREE.Vector3(), rad = new THREE.Vector3(), lift = new THREE.Vector3();
    const col = new THREE.Color();

    const A = new THREE.Vector3(), B = new THREE.Vector3(), dir = new THREE.Vector3(), nn = new THREE.Vector3(), across = new THREE.Vector3();

    // the frame of a bough, for the functions below
    const aim = (br) => {
      rad.set(Math.cos(br.th), 0, Math.sin(br.th));
      side.set(-rad.z, 0, rad.x);
      lift.copy(UP).addScaledVector(side, -Math.sin(br.roll)).normalize();
    };
    const halfW = (t, br, rf) => Math.max(0.003, br.w * t.R * (0.42 + 0.58 * Math.min(rf, 1)));
    // the point (u, v) of a bough: it arches along u, and sags and tilts across v
    const at = (t, br, u, v, out) => {
      const rf = 0.04 + (br.tip - 0.04) * u, hw = halfW(t, br, rf);
      out.copy(rad).multiplyScalar(t.R * br.reach * rf).addScaledVector(side, v * hw + br.sweep * rf * rf * t.R);
      out.y = this.branchY(t, br.dr, rf) + br.dy - v * v * hw * (o.round ? -0.3 : 0.42) + v * hw * Math.sin(br.roll);
      return out;
    };
    // it is darker toward the trunk, where the boughs above shade it
    const depth = (u) => 0.42 + 0.72 * Math.min(1, u * 1.2) ** 1.2;

    // A whole bough as one card. tilt turns it about its limb, and u0 is where its drawing begins:
    // a pine's bough is three such cards of shoots, tilted apart, so it has some height from every
    // side. A spruce's has a second card below, for the sprays that hang from its limb.
    const card = (t, br, tilt = 0, tex = 0) => {
      const start = cards.count, S = L.along, C = L.across;
      for (let i = 0; i <= S; i++) {
        // with two segments, the joint goes where it best follows the droop and the tip's upturn
        const u = o.bare + (1 - o.bare) * (S === 2 && L.joint ? [0, L.joint, 1][i] : i / S);
        col.copy(COLORS.needle).multiplyScalar(br.shade * depth(u));
        for (let k = 0; k < C; k++) {
          const x = (k / (C - 1)) * 2 - 1;
          at(t, br, u, x, v);
          if (C === 2) v.y += 0.18 * halfW(t, br, u);   // flat across, at its average height
          if (tilt) {
            const q = x * halfW(t, br, 0.04 + (br.tip - 0.04) * u);
            v.addScaledVector(side, q * (Math.cos(tilt) - 1));
            v.y += q * Math.sin(tilt);
          }
          n.copy(lift).addScaledVector(rad, 0.55).addScaledVector(side, x * 0.35).normalize();
          cards.vert(v, n, col, ...(o.round ? sprigUV(2 + tex, (u - o.bare) / (1 - o.bare), x) : boughUV(u, x)), br.dust, 0);
        }
      }
      cards.grid(start, S + 1, C);
    };
    const fringe = (t, br) => {
      const start = cards.count, flip = br.sweep > 0 ? 1 : -1;
      for (const u of [0.12, 0.6, 0.97]) {
        for (let k = 0; k < 2; k++) {
          at(t, br, u, 0, v);
          v.y -= k * 0.8 * halfW(t, br, u) * (u > 0.9 ? 0.5 : 1);
          v.addScaledVector(rad, k * 0.05 * t.R);
          col.copy(COLORS.needle).multiplyScalar(br.shade * depth(u) * (0.8 - 0.3 * k));
          n.copy(lift).multiplyScalar(0.35).addScaledVector(rad, 0.7).addScaledVector(side, flip * 0.5).normalize();
          cards.vert(v, n, col, ...boughUV(u, flip * k * 0.95), br.dust * 0.45, 0);
        }
      }
      cards.grid(start, 3, 2);
    };

    // One sprig as a card of its own, bowed and drooping toward its end. Its normals lean out
    // to the sides, so it shades as something round rather than as a flat sheet.
    const sprig = (t, br, q) => {
      at(t, br, q.u0, q.v0, A);
      at(t, br, q.u1, q.v1, B);
      const reachOut = A.distanceTo(B);
      if (q.hang) B.y = A.y - q.hang * halfW(t, br, q.u0);
      B.y -= reachOut * q.sag;
      dir.subVectors(B, A);
      const len = dir.length(), hw = len * q.wide;
      dir.divideScalar(len);
      across.crossVectors(dir, UP);
      if (across.lengthSq() < 1e-3) across.copy(side);
      across.normalize();
      nn.crossVectors(across, dir).normalize();
      const cr = Math.cos(q.roll), sr = Math.sin(q.roll);
      P.copy(across).multiplyScalar(cr).addScaledVector(nn, sr);
      nn.multiplyScalar(cr).addScaledVector(across, -sr);
      across.copy(P);
      if (nn.y < 0) nn.negate();
      const start = cards.count, S = L.sprigs;
      for (let i = 0; i <= S; i++) {
        const f = i / S, bow = 4 * f * (1 - f) * len * 0.09;
        col.copy(COLORS.needle).multiplyScalar(br.shade * q.shade * depth(q.u0 + (q.u1 - q.u0) * f) * (q.hang ? 0.55 : 1));
        for (let k = -1; k <= 1; k += 2) {
          v.copy(A).addScaledVector(dir, len * (f * 1.06 - 0.03)).addScaledVector(across, k * hw);
          v.y += bow;
          n.copy(nn).multiplyScalar(0.7).addScaledVector(UP, 0.55).addScaledVector(rad, 0.4).addScaledVector(across, k * 0.45).normalize();
          cards.vert(v, n, col, ...sprigUV(q.tex, f, k * q.flip), br.dust * (q.hang ? 0.35 : 1), q.fill ? 0.25 : 0);
        }
      }
      cards.grid(start, S + 1, 2);
      // the finger of snow along it
      if (q.snow > 0 && L.fAlong) {
        const h = Math.min(q.snow * 1.2, len * 0.19), w = len * 0.17;
        across.crossVectors(dir, UP).normalize();
        lump(L.fAlong, L.fAcross, w, h, len * 0.39, q.roll * 7, L.endW, (f, out) => {
          const g = -0.04 + 0.82 * f;
          out.copy(A).addScaledVector(dir, len * g);
          out.y += 4 * Math.max(0, g) * (1 - g) * len * 0.09 + h * 0.3;
          return 1.15 - 0.5 * f;
        }, across, dir);
      }
    };

    // A lump of snow. place(f, P) gives its centre line and a factor on its width there. Normals
    // are those of the ellipsoid it approximates, so it shades as a soft rounded shape however
    // few vertices draw it.
    const lump = (S, C, hw, hgt, half, ph, endW, place, sd, fw) => {
      // none on the tips of the lowest boughs, which are buried in the snow on the ground
      if ((place(0, P), P.y) < 0.04 || (place(1, P), P.y) < 0.07) return;
      const start = snow.count, sx3 = sd.clone(), fw3 = fw.clone();
      for (let i = 0; i <= S; i++) {
        const f = 0.5 - 0.5 * Math.cos(Math.PI * i / S);   // closer together at the ends, to round them
        const ang = Math.PI * (f - 0.5), pr = Math.max(0, Math.cos(ang));
        const wf = place(f, P) * (0.88 + 0.24 * Math.sin(f * 8.1 + ph * 1.7));
        const swell = 0.85 + 0.3 * (0.5 + 0.5 * Math.sin(f * 5.3 + ph));
        const rw = (endW + (1 - endW) * Math.pow(pr, 0.36)) * wf;
        for (let k = 0; k < C; k++) {
          const phi = (k / (C - 1) - 0.5) * Math.PI, sx = Math.sin(phi), cy = Math.cos(phi);
          v.copy(P).addScaledVector(sx3, sx * hw * rw * (1 + 0.28 * Math.sin(f * 6.3 + ph + (sx > 0 ? 0 : 2.4))));
          v.y += cy * hgt * Math.sqrt(pr) * swell - sx * sx * hw * 0.3 - 0.002;
          n.copy(sx3).multiplyScalar(sx / Math.max(hw, 1e-4)).addScaledVector(UP, cy / Math.max(hgt, 1e-4))
            .addScaledVector(fw3, Math.sin(ang) / Math.max(half, 1e-4)).normalize();
          n.y = Math.max(n.y, -0.2);
          snow.vert(v, n.normalize(), COLORS.snow, sx, f * 2 - 1, 0, 2 + cy * pr);
        }
      }
      snow.grid(start, S + 1, C);
    };

    // a clump of snow lying along the limb, from a0 to a1
    const clump = (t, br, c) => {
      const half = t.R * br.reach * (c.a1 - c.a0) * 0.5;
      lump(L.pAlong, L.pAcross, c.wid * t.R * L.wide, c.hgt, half, c.ph, L.endW, (f, out) => {
        const u = c.a0 + (c.a1 - c.a0) * f;
        at(t, br, u, 0, out);
        out.y += c.hgt * 0.3;
        return 0.42 + 0.58 * Math.min(u, 1);
      }, side, rad);
    };

    // the wood of a limb: a thin three-sided taper under the needles
    const limb = (t, br) => {
      const start = plain.count, S = 4;
      for (let i = 0; i <= S; i++) {
        at(t, br, (i / S) * 0.92, 0, P);
        const rr = 0.0015 + t.R * 0.016 * (1 - 0.8 * i / S);
        for (let k = 0; k <= 3; k++) {
          const a = (k / 3) * TAU + 0.5;
          n.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(UP, Math.sin(a));
          v.copy(P).addScaledVector(n, rr);
          v.y -= rr;
          plain.vert(v, n, COLORS.bark, 0, 0, 0, 1);
        }
      }
      plain.grid(start, S + 1, 4);
    };

    this.tiers.forEach((t, ti) => {
      for (const br of this.branches[ti]) {
        aim(br);
        if (L.sprigs) for (const q of br.sprigs) sprig(t, br, q);
        else if (o.round) { card(t, br, 0.12); card(t, br, 0.75, 1); if (level < 4) card(t, br, -0.6, 1); }
        else { card(t, br); if (t.R > 0.06) fringe(t, br); }
        if (L.limb || (o.bare && level < 3)) limb(t, br);
        if (L.merge && br.clumps.length) {
          const c0 = br.clumps[0], c1 = br.clumps[br.clumps.length - 1];
          clump(t, br, {
            a0: c0.a0, a1: c1.a1, ph: c0.ph,
            hgt: Math.max(c0.hgt, c1.hgt) * 0.9, wid: Math.max(c0.wid, c1.wid),
          });
        } else {
          for (const c of br.clumps) clump(t, br, c);
        }
        if (L.sprigs) {
          aim(br.fill);
          for (const q of br.fill.sprigs) sprig(t, br.fill, q);
        }
      }
      // the dark core of the whorl: a drooping cone well inside the tips, with a ragged rim
      if (!o.core) return;
      const C = L.core, start = plain.count;
      for (let k = 0; k <= 1; k++) {
        for (let j = 0; j < C; j++) {
          const th = (j / C) * TAU;
          if (k === 0) v.set(0, t.ha + t.cap * 0.5, 0);
          else {
            this.surface(t, th, 0.62, false, v);
            v.y -= t.thick * 0.6;
          }
          plain.vert(v, UP, COLORS.under, 0, 0, k, 0.75);
        }
      }
      for (let j = 0; j < C; j++) {
        const j1 = (j + 1) % C;
        plain.i.push(start + j, start + C + j, start + j1, start + j1, start + C + j, start + C + j1);
      }
    });

    // the leader: a few short, upright sprays that close the crown to a point
    col.copy(COLORS.needle);
    const tip = o.snap === 1 && o.round < 0.5;
    for (let k = 0; k < 3 && tip; k++) {
      const th = (k / 3) * Math.PI + 0.4, cs = Math.cos(th), sn = Math.sin(th), start = cards.count;
      for (let i = 0; i <= 2; i++) {
        const f = i / 2, hw = 0.017 * (1 - f * 0.82);
        for (let j = 0; j < 2; j++) {
          const x = j * 2 - 1;
          v.set(cs * x * hw, 0.90 + 0.095 * f, sn * x * hw);
          cards.vert(v, n.set(cs * x * 0.5, 0.7, sn * x * 0.5).normalize(), col, ...sprigUV(0, f, x), 0.9, 0);
        }
      }
      cards.grid(start, 3, 2);
    }

    // The trunk, flared at the foot. An old pine's bark turns from grey to a flaking orange brown
    // up the stem. A broken one ends in splinters.
    {
      const seen = o.base > 0.14, rings = seen ? [0, 0.02, 0.06, 0.2, 0.45, 0.7, 0.92] : [0, 0.05, 0.92], sides = seen ? [12, 9, 6, 5, 4][level] : 6, start = plain.count;
      for (const y0 of rings) {
        const y = Math.min(y0, o.snap), tr = this.trunkR(y);
        col.copy(COLORS.bark).lerp(COLORS.pine, o.round * smoothstep(0.12, 0.5, y));
        for (let k = 0; k <= sides; k++) {
          const a = (k / sides) * TAU, jag = y0 >= o.snap && level < 3 ? 0.05 * Math.abs(Math.sin(k * 2.7 + 1)) : 0;
          v.set(Math.cos(a) * tr, y - 0.01 + jag, Math.sin(a) * tr);
          plain.vert(v, n.set(Math.cos(a), 0, Math.sin(a)), col, 0, 0, 0, BARK);
        }
      }
      plain.grid(start, rings.length, sides + 1);
      // snow banked against the foot of a bare trunk, a little higher on some sides
      if (o.base > 0.25 && level < 3) {
        const s0 = snow.count, S = level ? 9 : 14, foot = [[0.9, 0.026, 1], [1.25, 0.0225, 0.9], [1.8, 0.0165, 0.75], [3.1, 0.0, 0.4]];
        for (const [f, y, crest] of foot) {
          for (let k = 0; k <= S; k++) {
            const a = (k % S) / S * TAU, up = 0.0032 * Math.sin(a + o.trunk * 900) + 0.0013 * Math.sin(a * 3 + 1), tr = this.trunkR(0.02) * f * (1 + 0.12 * Math.sin(a * 2 + 2));
            v.set(Math.cos(a) * tr, y + up * (1.2 - f / 2.9), Math.sin(a) * tr);
            snow.vert(v, n.set(Math.cos(a) * 0.6, 1, Math.sin(a) * 0.6).normalize(), COLORS.snow, 0, 0, 1, 2 + crest);
          }
        }
        for (let i = 0; i < foot.length - 1; i++) for (let k = 0; k < S; k++) {
          const A = s0 + i * (S + 1) + k, B = A + S + 1;
          snow.i.push(A, A + 1, B, A + 1, B + 1, B);
        }
      }
      for (const st of this.stubs) {
        if (level > 2 || (level === 2 && st.k > 0.35) || st.y > o.snap) continue;
        const s0 = plain.count, tr = this.trunkR(st.y) * 0.8, r0 = 0.0011 + st.len * 0.012;
        rad.set(Math.cos(st.th), 0, Math.sin(st.th)); side.set(-rad.z, 0, rad.x);
        for (let i = 0; i <= 2; i++) {
          const f = i / 2;
          P.copy(rad).multiplyScalar(tr + st.len * f);
          P.y = st.y + st.len * st.tilt * f - st.len * 0.25 * f * f;
          for (let k = 0; k <= 3; k++) {
            const a = (k / 3) * TAU + 0.5;
            n.copy(side).multiplyScalar(Math.cos(a)).addScaledVector(UP, Math.sin(a));
            v.copy(P).addScaledVector(n, r0 * (1 - 0.75 * f));
            plain.vert(v, n, n.y > 0.5 ? COLORS.snow : COLORS.bark, 0, 0, 0, 1);
          }
        }
        plain.grid(s0, 3, 4);
      }
    }
    const parts = [cards.geometry(false), snow.geometry(false), plain.geometry(false)];
    const spire = new THREE.ConeGeometry(0.004, 0.07, 6, 1, true).translate(0, 0.945, 0);
    for (const [g, c] of tip ? [[spire, COLORS.needleRim]] : []) {
      g.deleteAttribute('uv');
      const cnt = g.attributes.position.count;
      const a = new Float32Array(cnt * 3), uv = new Float32Array(cnt * 2), f = new Float32Array(cnt * 2);
      for (let i = 0; i < cnt; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; f[i * 2 + 1] = 1; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.setAttribute('aTUv', new THREE.BufferAttribute(uv, 2));
      g.setAttribute('aFol', new THREE.BufferAttribute(f, 2));
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    geo.computeBoundingSphere();
    geo.userData.shared = true;
    return geo;
  }
}

export function makeTreeVariants() {
  const grow = (n, seed, f) => Array.from({ length: n }, (_, i) => new FirVariant(seed + i * 77, f(rng(seed - 4000 + i), i)));
  // full, healthy spruces
  const forest = grow(4, 5000, (r) => ({
    tiers: 15 + Math.floor(r() * 6), width: 0.85 + r() * 0.3, lobes: 6 + r() * 3, lobeAmp: 0.12,
    ragged: 0.24, snow: 0.6 + r() * 0.5, base: 0.07 + r() * 0.06, branchy: 1, loose: 0.8,
  }));
  // narrow spires, their short boughs weighed down by the snow
  const slim = grow(2, 5600, (r, i) => ({
    tiers: 19 + i * 3, width: 0.5 + 0.12 * i, lobes: 5, lobeAmp: 0.14, ragged: 0.34, snow: 1.0 - 0.25 * i, base: 0.06, branchy: 1.5, loose: 0.9, droop: 1.5,
  }));
  // old, thin ones: boughs lost, the trunk showing between those left
  const thin = grow(2, 6000, (r, i) => ({
    tiers: 12 + i * 2, width: 0.72 + 0.12 * i, lobes: 5, lobeAmp: 0.22, ragged: 0.55, snow: 0.5, base: 0.17, branchy: 0.85, loose: 1.5, droop: 1.35,
    miss: 0.34, core: false, stubs: 16, trunk: 0.017, dens: 0.4,
  }));
  // spruces that grew up in the shade of others: a crown high on a bare trunk
  const high = grow(2, 6300, (r, i) => ({
    tiers: 12 + i, width: 0.68, lobes: 5, lobeAmp: 0.16, ragged: 0.35, snow: 0.75, base: 0.36 + 0.1 * i, branchy: 1, loose: 1, droop: 1.1,
    miss: 0.08, stubs: 34, trunk: 0.0155, dens: 0.7,
  }));
  // tall pines
  const pine = grow(3, 6600, (r, i) => ({
    tiers: 8 + i, width: 0.95 + 0.12 * i, lobes: 4, lobeAmp: 0.24, ragged: 0.5, snow: 0.85, base: 0.6 - 0.07 * i, branchy: 1.0, loose: 1.6, droop: 0.35,
    round: 1, rise: 0.32, bare: 0.36, miss: 0.18, core: false, stubs: 14, trunk: 0.0165, dens: 0.4,
  }));
  // one whose top came down in a storm
  const broken = grow(1, 6900, () => ({
    tiers: 17, width: 0.8, lobes: 5, lobeAmp: 0.2, ragged: 0.45, snow: 0.7, base: 0.14, branchy: 0.9, loose: 1.3, droop: 1.3,
    miss: 0.22, snap: 0.56, core: false, stubs: 12, trunk: 0.021, dens: 0.6,
  }));
  const sapling = [0, 1].map((i) => new FirVariant(7000 + i * 31, {
    tiers: 7 + i * 2, width: 1.2, lobes: 5, lobeAmp: 0.16, ragged: 0.25, snow: 1.0, base: 0.05, branchy: 1.3, loose: 0.5,
  }));
  // fuller, more even trees for the decorated ones, with less snow so the needles show
  const showy = [0, 1].map((i) => new FirVariant(9000 + i * 53, {
    tiers: 17 + i * 2, width: 1.05, lobes: 8, lobeAmp: 0.07, ragged: 0.12, snow: 0.3, base: 0.07, branchy: 1.25, loose: 0.35,
  }));
  return { forest, slim, thin, high, pine, broken, sapling, showy };
}
