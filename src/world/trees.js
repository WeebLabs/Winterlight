import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { rng, clamp, TAU } from '../util.js';
import { COLORS } from '../config.js';

/*
  A procedural snow-laden spruce, built once per variant in unit height (scaled per instance).

  The crown is a stack of whorls. Each whorl is a ring of separate drooping branches, and each
  branch is:
  - a spray of needles: a card cut out by a needle texture, so its edges are fine and ragged;
  - a couple of lumpy clumps of snow lying along its top, stopping short of the tip so the
    needles show;
  - in the high detail, a smaller spray tucked between it and the next branch.
  A dark core inside the crown stops the sky showing through near the trunk, while the gaps
  between branches toward the outside stay open, which gives the silhouette its texture.

  The whorl shape is analytic. The same functions that place the branches also give points on
  the crown, so bulbs, garlands and ornaments sit on the branches.

  Vertex attributes beyond position, normal and colour:
  - aTUv: texture coordinates on a needle card;
  - aFol: x is how much snow dusts a card; y is the kind of surface: 0 for a needle card, 0.25
    for a filler spray, 1 for plain (bark, core), and 2 to 3 for snow, where y − 2 is how near
    the crest it is.
*/

const JN = 24;   // rim jitter samples around each whorl
/*
  Levels of detail. Every level has the same branches in the same places, so a tree keeps its
  outline when it changes level, and the lower levels only draw each part with fewer vertices.
  Even so, a level change would show as a small jump in the tree's detail, so a tree dissolves
  from one level to the next over LOD_XF seconds (see cullTrees in sections/base.js). The small
  filler sprays of the full level draw in out of sight as the tree nears the middle level,
  which has none (see FILL_FADE).
  - along, across: vertices along and across a needle card;
  - joint: where the middle joint of a two-segment card goes, along it;
  - merge: one clump of snow per branch, covering the same stretch as the separate clumps;
  - pAlong, pAcross: vertices along and around a clump of snow;
  - endW: how wide a clump stays at its ends, so that clumps drawn with fewer vertices cover
    about the same area (two-thirds of their bounding box at every level);
  - core: sides of the dark core cone.
*/
const LODS = {
  hi: { along: 5, across: 3, fill: true, merge: false, pAlong: 4, pAcross: 4, endW: 0, core: 12 },
  mid: { along: 3, across: 3, fill: false, merge: false, pAlong: 3, pAcross: 3, endW: 0.15, core: 8 },
  lo: { along: 2, joint: 0.7, across: 3, fill: false, merge: false, pAlong: 2, pAcross: 3, endW: 0.34, core: 6 },
  far: { along: 2, joint: 0.7, across: 2, fill: false, merge: true, pAlong: 2, pAcross: 3, endW: 0.34, core: 6 },
};
export const LOD_XF = 0.6;   // seconds a tree takes to dissolve from one level to the next
const CLUMPS = 2;   // clumps of snow per branch
// distances (m from the crown centre) over which the filler sprays draw in, ending where the
// middle level takes over (LOD_NEAR in sections/base.js)
export const FILL_FADE = [17, 26];
// distances over which whole trees dissolve away, before they are left out (LOD_FAR)
export const FAR_FADE = [112, 130];

let nextId = 0;

/* ---- the needle texture ----
   One spruce spray, drawn once: a main twig along u, side twigs reaching toward both edges of
   v, and needles along all of them, with lumps of snow caught on the twigs.
   R is the needle shade, G is snow, A is coverage. */
export const NEEDLE_TEX = { w: 512, h: 256 };
export function makeNeedleTexture() {
  const W = NEEDLE_TEX.w, H = NEEDLE_TEX.h, N = W * H;
  const R = new Float32Array(N), G = new Float32Array(N), A = new Float32Array(N);
  const r = rng(7741);
  const stamp = (x, y, rad, shade, snow) => {
    const x0 = Math.max(0, Math.floor(x - rad - 1)), x1 = Math.min(W - 1, Math.ceil(x + rad + 1));
    const y0 = Math.max(0, Math.floor(y - rad - 1)), y1 = Math.min(H - 1, Math.ceil(y + rad + 1));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const a = clamp(rad + 0.5 - Math.hypot(px + 0.5 - x, py + 0.5 - y), 0, 1);
        if (a <= 0) continue;
        const i = py * W + px;
        R[i] += (shade - R[i]) * a; G[i] += (snow - G[i]) * a; A[i] += (1 - A[i]) * a;
      }
    }
  };
  const line = (x0, y0, x1, y1, w0, w1, shade, snow = 0) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.6));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      stamp(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, (w0 + (w1 - w0) * t) / 2, shade, snow);
    }
  };
  // needles along a twig from (x0,y0) to (x1,y1), slanting forward, on both sides
  const needles = (x0, y0, x1, y1, len, step) => {
    const L = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    for (let d = 0; d < L; d += step * (0.8 + 0.4 * r())) {
      const px = x0 + ux * d, py = y0 + uy * d;
      const k = 0.55 + 0.45 * Math.min(1, (L - d) / (L * 0.3) + 0.2);   // shorter at the very tip
      for (const side of [-1, 1]) {
        const a = (0.85 + 0.35 * r()) * side, l = len * k * (0.75 + 0.5 * r());
        const c = Math.cos(a), s = Math.sin(a);
        const nx = ux * c - uy * s, ny = ux * s + uy * c;
        line(px, py, px + nx * l, py + ny * l, 1.5, 0.9, 0.35 + 0.65 * r());
      }
    }
  };
  // the spray's outline: full width along most of it, rounding to a point at the tip
  const reach = (u) => {
    const t = u / W;
    const tip = t > 0.6 ? Math.sqrt(Math.max(0, 1 - ((t - 0.6) / 0.4) ** 2)) : 1;
    return (0.55 + 0.45 * Math.min(1, t / 0.25)) * tip;
  };
  const twigs = [];
  const cy = H / 2;
  // side twigs, alternating, each with a few short twiglets
  let side = 1;
  for (let u = 14; u < W - 30; u += 17 + r() * 9) {
    side = -side;
    const e = reach(u + 40);
    if (e < 0.08) continue;
    const ang = (0.62 + r() * 0.25);
    const len = Math.min((H / 2 - 8) * e * (0.85 + 0.2 * r()) / Math.sin(ang), (W - 6 - u) / Math.cos(ang));
    const x1 = u + Math.cos(ang) * len, y1 = cy + side * Math.sin(ang) * len;
    // bend forward toward the tip
    const xm = u + Math.cos(ang) * len * 0.5 - len * 0.04, ym = cy + side * Math.sin(ang) * len * 0.55;
    twigs.push([u, cy, xm, ym, 2.4, 1.6], [xm, ym, x1, y1, 1.6, 0.8]);
    for (let k = 0; k < 3; k++) {
      const f = 0.3 + 0.22 * k + r() * 0.08;
      const bx = u + (x1 - u) * f, by = cy + (y1 - cy) * f;
      const tl = len * (0.22 + 0.12 * r()) * (1 - f * 0.4);
      const ta = ang + side * 0 + (k % 2 ? 0.55 : -0.55) * side;
      twigs.push([bx, by, bx + Math.cos(ta) * tl, by + side * Math.sin(Math.abs(ta)) * tl * (k % 2 ? 1 : 0.35), 1.2, 0.7]);
    }
  }
  for (const [x0, y0, x1, y1] of twigs) needles(x0, y0, x1, y1, 9, 2.1);
  for (const [x0, y0, x1, y1, w0, w1] of twigs) line(x0, y0, x1, y1, w0, w1, 0.3);
  // the main twig, with longer needles
  needles(4, cy, W - 8, cy + 2, 12, 2.0);
  line(4, cy, W - 8, cy + 2, 4.5, 1.6, 0.25);
  // snow caught on the twigs, mostly toward the inside, in lumps
  for (const [x0, y0, x1, y1] of twigs) {
    const n = r() < 0.7 ? 1 + Math.floor(r() * 2) : 0;
    for (let k = 0; k < n; k++) {
      const t = 0.05 + r() * 0.6;
      const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t, rad = 2 + r() * 4;
      for (let j = 0; j < 4; j++) stamp(x + (r() - 0.5) * rad * 1.6, y + (r() - 0.5) * rad, rad * (0.35 + 0.35 * r()), 1, 1);
    }
  }
  for (let u = 20; u < W * 0.8; u += 12 + r() * 16) stamp(u, cy + (r() - 0.5) * 8, 3 + r() * 4, 1, 1);

  const data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    const a = A[i];
    // colour under the transparent parts is a neutral shade, so filtering doesn't darken edges
    data[i * 4] = Math.round((a > 0.01 ? R[i] : 0.55) * 255);
    data[i * 4 + 1] = Math.round((a > 0.01 ? G[i] : 0) * 255);
    data[i * 4 + 3] = Math.round(a * 255);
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

export class FirVariant {
  constructor(seed, o) {
    this.id = nextId++;
    this.o = o;
    const r = rng(seed);
    const T = o.tiers;
    this.tiers = [];
    for (let i = 0; i < T; i++) {
      const u = i / (T - 1);
      const ha = o.base + (0.93 - o.base) * Math.pow(u, 0.9) + (r() - 0.5) * 0.012;
      const R = o.width * (0.33 * Math.pow(1 - u, 0.95) + 0.03) * (1 + (r() - 0.5) * 0.14);
      const J = new Float32Array(JN);
      for (let j = 0; j < JN; j++) J[j] = (r() - 0.5) * o.ragged;
      const t = {
        ha, R,
        droop: R * (0.5 + r() * 0.22),
        cap: 0.006 + R * 0.04,
        thick: 0.012 + R * 0.075,
        K: Math.max(4, Math.round(o.lobes + (r() - 0.5) * 3 - u * 2)),
        ph: r() * TAU,
        amp: o.lobeAmp * (0.7 + r() * 0.6),
        J,
        snow: clamp(o.snow * (0.7 + r() * 0.4), 0, 1.15),
        nb: Math.max(4, Math.round(4.5 + R * 24 * o.branchy)),
      };
      this.tiers.push(t);
    }
    this.layout(seed);
    this.geoHi = this.build(LODS.hi);
    this.geoMid = this.build(LODS.mid);
    this.geoLo = this.build(LODS.lo);
    this.geoFar = this.build(LODS.far);
  }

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
  snowDepth(t) { return t.snow * (0.004 + t.R * 0.075); }
  // height of a branch above the whorl's top at radial fraction rf: arching down, with the tip
  // turning up a little
  branchY(t, dr, rf) {
    const rr = Math.min(rf, 1.1);
    return t.ha + t.cap - (dr + t.cap) * Math.pow(Math.min(rr, 1), 1.35)
      + dr * 0.18 * Math.max(0, rr - 0.8) / 0.3 * Math.max(0, rr - 0.8) / 0.3;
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

  // The branches of every whorl, drawn once so that every level of detail uses the same ones.
  layout(seed) {
    const r = rng(seed ^ 0x9e3779b9);
    this.branches = this.tiers.map((t) => {
      const nb = t.nb, spacing = TAU / nb;
      // card half-width at the tip, as a fraction of R: neighbours overlap at the outside
      const w = (spacing / 2) * 1.25;
      const list = [];
      for (let b = 0; b < nb; b++) {
        const th = t.ph + (b + (r() - 0.5) * 0.45) * spacing;
        const br = {
          th, w,
          reach: this.rimScale(t, th) * (0.9 + 0.2 * r()),
          dr: this.droopAt(t, th) * (0.9 + 0.2 * r()),
          tip: 1.0 + r() * 0.1,
          shade: 0.8 + 0.45 * r(),
          roll: (r() - 0.5) * 0.35,
          dust: 0.35 + 0.65 * t.snow * (0.55 + 0.45 * r()),
          clumps: [],
        };
        if (t.snow > 0.05) {
          const p0 = 0.08 + 0.1 * r(), p1 = br.tip * (0.62 + 0.25 * r());
          const depth = this.snowDepth(t) * (0.75 + 0.5 * r());
          const seg = (p1 - p0) / CLUMPS;
          for (let c = 0; c < CLUMPS; c++) {
            const mid = p0 + seg * (c + 0.5) + (r() - 0.5) * seg * 0.3;
            const half = seg * (0.65 + 0.3 * r());
            br.clumps.push({
              a0: Math.max(0.02, mid - half), a1: mid + half,
              hgt: depth * (0.65 + 0.6 * r()) * (c === CLUMPS - 1 ? 0.75 : 1),
              wid: w * (0.62 + 0.3 * r()),
              ph: r() * TAU,
            });
          }
        }
        // a smaller spray between this branch and the next, a little lower, with little snow
        br.fill = {
          th: th + spacing * (0.42 + 0.16 * r()),
          reach: br.reach * (0.7 + 0.15 * r()),
          roll: (r() - 0.5) * 0.5,
          dust: 0.15 + t.snow * 0.4 * r(),
        };
        list.push(br);
      }
      return list;
    });
  }

  build(L) {
    const cards = new Parts(), snow = new Parts(), plain = new Parts();
    const P = new THREE.Vector3(), v = new THREE.Vector3(), n = new THREE.Vector3();
    const side = new THREE.Vector3(), rad = new THREE.Vector3(), lift = new THREE.Vector3();
    const col = new THREE.Color();

    // A needle card along a branch at angle th, from rf0 to rf1, with half-width w at rf = 1.
    // kind is 0 for a branch and 0.25 for a filler spray (which the shader thins with distance).
    const card = (t, th, reach, dr, rf0, rf1, w, drop, roll, dust, shade, kind) => {
      const cs = Math.cos(th), sn = Math.sin(th);
      rad.set(cs, 0, sn);
      side.set(-sn * Math.cos(roll), Math.sin(roll), cs * Math.cos(roll));
      lift.copy(UP).addScaledVector(side, -Math.sin(roll)).normalize();
      col.copy(COLORS.needle).multiplyScalar(shade);
      const start = cards.count, S = L.along, A = L.across;
      for (let i = 0; i <= S; i++) {
        // with two segments, the joint goes where it best follows the droop and the tip's upturn
        const f = S === 2 && L.joint ? [0, L.joint, 1][i] : i / S, rf = rf0 + (rf1 - rf0) * f;
        const rr = t.R * reach * rf;
        P.set(cs * rr, this.branchY(t, dr, rf) - drop, sn * rr);
        const hw = Math.max(0.003, w * t.R * (0.22 + 0.78 * Math.min(rf, 1)));
        for (let k = 0; k < A; k++) {
          const x = (k / (A - 1)) * 2 - 1;
          // the card sags to the sides; a two-vertex card sits at its average height
          const sag = A > 2 ? -Math.abs(x) * hw * 0.42 + (x === 0 ? 0.002 : 0) : -hw * 0.28;
          v.copy(P).addScaledVector(side, x * hw).addScaledVector(lift, sag);
          n.copy(lift).addScaledVector(rad, 0.55).addScaledVector(side, x * 0.35).normalize();
          cards.vert(v, n, col, f, k / (A - 1), dust, kind);
        }
      }
      cards.grid(start, S + 1, A);
    };

    // A clump of snow lying along the top of a branch, narrower than the spray so its needles
    // show at the sides and the tip. Normals are those of the ellipsoid the clump approximates,
    // so it shades as a soft rounded shape however few vertices draw it.
    const clump = (t, th, reach, dr, c) => {
      const cs = Math.cos(th), sn = Math.sin(th);
      side.set(-sn, 0, cs);
      rad.set(cs, 0, sn);
      const S = L.pAlong, C = L.pAcross;
      const len = t.R * reach * (c.a1 - c.a0) * 0.5;
      const start = snow.count;
      for (let i = 0; i <= S; i++) {
        const f = i / S, rf = c.a0 + (c.a1 - c.a0) * f;
        const ang = Math.PI * (f - 0.5), pr = Math.cos(ang);
        const rr = t.R * reach * rf;
        P.set(cs * rr, this.branchY(t, dr, rf), sn * rr);
        const hw = Math.max(0.003, c.wid * t.R * (0.22 + 0.78 * Math.min(rf, 1)));
        const lump = 0.85 + 0.3 * (0.5 + 0.5 * Math.sin(f * 5.3 + c.ph));
        const rw = L.endW + (1 - L.endW) * Math.sqrt(pr);
        for (let k = 0; k < C; k++) {
          const phi = (k / (C - 1) - 0.5) * Math.PI;
          const sx = Math.sin(phi), cy = Math.cos(phi);
          const h = c.hgt * Math.sqrt(pr) * lump;
          v.copy(P).addScaledVector(side, sx * hw * rw);
          v.y += cy * h - Math.abs(sx) * hw * 0.42 - 0.003;
          n.copy(side).multiplyScalar(sx / Math.max(hw, 1e-4))
            .addScaledVector(UP, cy / Math.max(c.hgt, 1e-4))
            .addScaledVector(rad, Math.sin(ang) / Math.max(len, 1e-4)).normalize();
          n.y = Math.max(n.y, -0.2);
          snow.vert(v, n.normalize(), COLORS.snow, 0, 0, 0, 2 + cy * pr);
        }
      }
      snow.grid(start, S + 1, C);
    };

    this.tiers.forEach((t, ti) => {
      for (const br of this.branches[ti]) {
        card(t, br.th, br.reach, br.dr, 0.04, br.tip, br.w, 0, br.roll, br.dust, br.shade, 0);
        if (L.merge && br.clumps.length) {
          const c0 = br.clumps[0], c1 = br.clumps[br.clumps.length - 1];
          clump(t, br.th, br.reach, br.dr, {
            a0: c0.a0, a1: c1.a1, ph: c0.ph,
            hgt: Math.max(c0.hgt, c1.hgt) * 0.9, wid: Math.max(c0.wid, c1.wid),
          });
        } else {
          for (const c of br.clumps) clump(t, br.th, br.reach, br.dr, c);
        }
        if (L.fill) {
          const f = br.fill;
          card(t, f.th, f.reach, br.dr, 0.2, 0.95, br.w * 0.75, t.droop * 0.12, f.roll, f.dust, br.shade * 0.85, 0.25);
        }
      }
      // the dark core of the whorl: a drooping cone well inside the branch tips
      const C = L.core, start = plain.count;
      for (let k = 0; k <= 1; k++) {
        for (let j = 0; j < C; j++) {
          const th = (j / C) * TAU;
          if (k === 0) v.set(0, t.ha + t.cap * 0.5, 0);
          else {
            this.surface(t, th, 0.62, false, v);
            v.y -= t.thick * 0.6;
          }
          plain.vert(v, UP, COLORS.under, 0, 0, 0, 1);
        }
      }
      for (let j = 0; j < C; j++) {
        const j1 = (j + 1) % C;
        plain.i.push(start + j, start + C + j, start + j1, start + j1, start + C + j, start + C + j1);
      }
    });

    // the leader: a few short, upright sprays that close the crown to a point
    col.copy(COLORS.needle);
    for (let k = 0; k < 3; k++) {
      const th = (k / 3) * Math.PI + 0.4, cs = Math.cos(th), sn = Math.sin(th), start = cards.count;
      for (let i = 0; i <= 2; i++) {
        const f = i / 2, hw = 0.017 * (1 - f * 0.82);
        for (let j = 0; j < 2; j++) {
          const x = j * 2 - 1;
          v.set(cs * x * hw, 0.90 + 0.095 * f, sn * x * hw);
          cards.vert(v, n.set(cs * x * 0.5, 0.7, sn * x * 0.5).normalize(), col, f, j, 0.9, 0);
        }
      }
      cards.grid(start, 3, 2);
    }

    const parts = [cards.geometry(false), snow.geometry(false), plain.geometry(true)];
    // trunk and leader
    const trunk = new THREE.CylinderGeometry(0.004, 0.022, 0.92, 7, 1, true).translate(0, 0.46, 0);
    const spire = new THREE.ConeGeometry(0.004, 0.07, 6, 1, true).translate(0, 0.945, 0);
    for (const [g, c] of [[trunk, COLORS.bark], [spire, COLORS.needleRim]]) {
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
  const forest = [], sapling = [], showy = [];
  for (let i = 0; i < 6; i++) {
    const r = rng(1000 + i);
    forest.push(new FirVariant(5000 + i * 77, {
      tiers: 15 + Math.floor(r() * 6), width: 0.85 + r() * 0.3, lobes: 6 + r() * 3, lobeAmp: 0.12,
      ragged: 0.24, snow: 0.6 + r() * 0.5, base: 0.07 + r() * 0.06, branchy: 1,
    }));
  }
  for (let i = 0; i < 2; i++) {
    sapling.push(new FirVariant(7000 + i * 31, {
      tiers: 7 + i * 2, width: 1.2, lobes: 5, lobeAmp: 0.16, ragged: 0.25, snow: 1.0, base: 0.05, branchy: 1.3,
    }));
  }
  // fuller, more even trees for the decorated ones, with less snow so the needles show
  for (let i = 0; i < 2; i++) {
    showy.push(new FirVariant(9000 + i * 53, {
      tiers: 17 + i * 2, width: 1.05, lobes: 8, lobeAmp: 0.07, ragged: 0.12, snow: 0.5, base: 0.07, branchy: 1.25,
    }));
  }
  return { forest, sapling, showy };
}
