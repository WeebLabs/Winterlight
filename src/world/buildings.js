import * as THREE from 'three';
import { Shape, V } from './shape.js';
import { TIMBER, STONE } from './trees.js';
import { twigCard, ribbon, IRON, FIR_V } from './flora.js';
import { rng, noise2, TAU } from '../util.js';

/*
  Houses, a church and the things that stand around them, each built once and instanced by the
  sections (Decor.prop in decor.js). Every one faces +z, stands on y = 0, and is in metres.

  A building is { geo, glass, lights, lines, smoke, solids, size }:
  - glass: its lit window panes, drawn by windowMat in kit.js, which looks into a room behind them;
  - lights: the light sources it gives the bake, { p, power, bulb }, a little way in front of its
    windows; bulb is the size of the lamp to draw there, if any;
  - lines: edges where strings of lights can be hung, as pairs of points;
  - smoke: the tops of its chimneys;
  - solids: the boxes that stand for it in the bake, { x, z, hx, hz, h, rise, along, y }, with a
    ridge `rise` above the walls that runs along x or z (gi.js);
  - size: its half-width and half-depth, for keeping other things clear of it.
*/

const c = (h) => new THREE.Color(h);
export const PAINT = {
  log: c('#7a5638'), dark: c('#46311f'), red: c('#8a2b1c'), ochre: c('#b5853a'), cream: c('#c9bda3'), white: c('#d9d6cc'), green: c('#2f4d3c'), blue: c('#40586e'),
  stone: c('#8d9298'), hole: c('#040507'), fir: c('#1f4230'), brass: c('#b08a3c'), wax: c('#efe4cc'), ice: c('#a9c2dc'), scarlet: c('#a8141c'), pale: c('#a98a62'), mat: c('#4a3a28'), tin: c('#6d747b'),
};
const C = PAINT, wood = new THREE.Color();

export class Build extends Shape {
  constructor(building = true) {
    super(building);
    this.pane = { p: [], n: [], a: [], b: [], i: [] };
    this.lights = []; this.lines = []; this.smoke = []; this.solids = [];
  }
  out(p) { return p.clone().applyMatrix4(this.m); }
  light(p, power, bulb = 0, hood = 0) { this.lights.push({ p: this.out(p), power, bulb, hood }); }
  line(a, b) { this.lines.push([this.out(a), this.out(b)]); }

  // A lit pane w by h with its foot at the origin, facing +z. what is put in the window: 0 nothing,
  // 1 an arch of candles, 2 a paper star, 3 a small tree. arch rounds off its top, and glow is how
  // bright the room is.
  glow(w, h, what, glow = 1, arch = 0) {
    const G = this.pane, s = G.p.length / 3, seed = (G.i.length * 0.137 + 0.31) % 1, n = V(0, 0, 1).transformDirection(this.m);
    for (const [x, y] of [[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]]) {
      const p = this.out(V(x, y, 0));
      G.p.push(p.x, p.y, p.z); G.n.push(n.x, n.y, n.z); G.a.push(x, y, w / 2, h); G.b.push(what, seed, glow, arch);
    }
    G.i.push(s, s + 1, s + 2, s, s + 2, s + 3);
  }
  // a window with its casing, standing a little proud of the wall
  window(x, y, z, w, h, { trim = C.white, shut = null, what = 0, glow = 1, bars = [1, 2], snow = 1 } = {}) {
    this.at(x, y, z, 0, () => {
      this.glow(w, h, what, glow);
      for (const s of [-1, 1]) this.box(s * (w / 2 + 0.045), h / 2, 0.0, 0.1, h + 0.1, 0.16, trim);
      this.box(0, h + 0.05, 0.02, w + 0.3, 0.12, 0.2, trim);
      this.box(0, -0.04, 0.05, w + 0.3, 0.07, 0.26, trim);
      for (let k = 1; k <= bars[0]; k++) this.box(-w / 2 + w * k / (bars[0] + 1), h / 2, 0.02, 0.035, h, 0.04, trim);
      for (let k = 1; k <= bars[1]; k++) this.box(0, h * k / (bars[1] + 1), 0.02, w, 0.03, 0.04, trim);
      if (shut) for (const s of [-1, 1]) {
        this.box(s * (w / 2 + 0.1 + w * 0.26), h / 2, 0.01, w * 0.5, h + 0.06, 0.05, shut);
        for (const f of [0.18, 0.82]) this.box(s * (w / 2 + 0.1 + w * 0.26), h * f, 0.045, w * 0.44, 0.07, 0.03, shut);
      }
      if (snow) {
        this.mound(0, 0.0, 0.10, w * 0.56, 0.085, 0.09, 3 + x * 7);
        this.mound(0, h + 0.115, 0.04, w * 0.6, 0.09, 0.08, 5 + x * 7);
      }
    });
  }
  door(x, z, { col = C.green, trim = C.white, w = 0.95, h = 2.05, lamp = true, wreath = true, seed = 1 } = {}) {
    this.at(x, 0.2, z, 0, () => {
      this.box(0, h / 2, 0, w, h, 0.1, col);
      for (let k = -2; k <= 2; k++) this.box(k * w / 5, h / 2, 0.055, w / 5 - 0.015, h - 0.06, 0.02, col);
      for (const s of [-1, 1]) this.box(s * (w / 2 + 0.06), h / 2, 0.02, 0.13, h + 0.12, 0.18, trim);
      this.box(0, h + 0.07, 0.03, w + 0.36, 0.15, 0.22, trim);
      this.mound(0, h + 0.15, 0.05, w * 0.62, 0.1, 0.09, seed);
      this.ball(V(w * 0.36, h * 0.48, 0.1), 0.028, C.brass);
      this.box(0, -0.12, 0.45, w + 0.7, 0.18, 0.9, C.stone, STONE);
      // strap hinges, a plate behind the knob, and a mat
      for (const f of [0.16, 0.84]) { this.box(-w * 0.27, h * f, 0.071, w * 0.42, 0.036, 0.012, IRON, 1); this.ball(V(-w * 0.27 + w * 0.21, h * f, 0.07), 0.024, IRON, 1, 1, 6); }
      this.box(w * 0.36, h * 0.47, 0.069, 0.05, 0.2, 0.01, IRON, 1);
      this.box(0, -0.018, 0.42, w * 0.74, 0.022, 0.42, C.mat, TIMBER);
      this.box(-w / 2 + 0.02, h * 0.02 + 0.04, 0.058, 0.02, 0.05, 0.02, IRON, 1);
      if (wreath) this.at(0, h * 0.72, 0.12, 0, () => this.wreath(0.21, seed));
      if (lamp) this.at(w / 2 + 0.42, h * 0.86, 0.02, 0, () => this.lamp());
    });
  }
  // a small lamp on a wall, or on a post of its own
  lamp(power = 4, wall = true) {
    if (wall) { this.box(0, 0.05, 0.03, 0.09, 0.2, 0.05, IRON, 1); this.box(0, 0.14, 0.12, 0.03, 0.03, 0.2, IRON, 1); }
    else { this.bar(V(0, -0.3, 0.2), V(0, -0.1, 0.2), 0.03, 0.022, IRON, 1, 8); this.ball(V(0, 0.17, 0.2), 0.02, IRON, 1, 1, 6); }
    this.geo(new THREE.ConeGeometry(0.1, 0.09, 6), IRON, 1, new THREE.Matrix4().makeTranslation(0, 0.11, 0.2));
    this.box(0, -0.1, 0.2, 0.11, 0.02, 0.11, IRON, 1);
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) this.box(a * 0.05, -0.015, 0.2 + b * 0.05, 0.012, 0.17, 0.012, IRON, 1);
    this.light(V(0, -0.02, 0.2), power, 0.075);
  }

  // Things left standing about a house, each against a wall that lies behind it along z.
  shovel(x, z, lean, col, seed = 1) {   // for the snow
    this.at(x, 0.2, z, 0, () => {
      const top = V(lean, 1.36, -0.24), foot = V(0, 0.34, 0.02), side = V(0.075, 0, 0);
      this.bar(foot, top, 0.016, 0.015, C.pale, TIMBER, 7);
      this.bar(top.clone().sub(side), top.clone().add(side), 0.016, 0.016, C.dark, TIMBER, 7);
      const s = Math.atan2(lean, 1.0);
      this.box(-lean * 0.16, 0.17, 0.06, 0.42, 0.36, 0.014, col, 1, [-0.22, 0, -s]);
      this.box(-lean * 0.31, 0.0, 0.10, 0.43, 0.03, 0.02, C.tin, 1, [-0.22, 0, -s]);
      this.mound(-lean * 0.3, -0.02, 0.12, 0.3, 0.16, 0.09, seed);
    });
  }
  barrel(x, z, seed = 1, k = 1) {
    this.at(x, 0.1, z, seed, () => {
      const R = [0.235, 0.268, 0.285, 0.268, 0.235].map((r) => r * k), H = 0.86 * k;
      for (let j = 0; j < 4; j++) this.bar(V(0, H * j / 4, 0), V(0, H * (j + 1) / 4, 0), R[j], R[j + 1], C.log, TIMBER, 14, false);
      for (const f of [0.1, 0.34, 0.66, 0.9]) { const r = R[2] - (R[2] - R[0]) * (2 * f - 1) ** 2 + 0.006; this.bar(V(0, H * f - 0.022, 0), V(0, H * f + 0.022, 0), r, r, IRON, 1, 14, false); }
      this.mound(0, H - 0.02, 0, R[4] * 1.05, R[4] * 1.05, 0.2 * k, seed);
    });
  }
  // split logs stacked between two stakes, under a board and its snow
  stack(x, z, w, h, seed = 1) {
    const r = rng(seed * 31 + 7), q = 0.068, len = 0.42;
    this.at(x, 0.12, z, 0, () => {
      for (const s of [-1, 1]) this.box(s * (w / 2 + 0.05), h / 2 + 0.06, 0, 0.06, h + 0.12, 0.07, C.dark);
      for (let j = 0, y = q; y < h; j++, y += q * 1.74) for (let u = -w / 2 + q + (j % 2) * q; u <= w / 2 - q * 0.9; u += q * 2) {
        const d = 0.03 * (r() - 0.5), k = q * (0.86 + 0.16 * r());
        this.bar(V(u, y, -len / 2 + d), V(u + 0.01 * (r() - 0.5), y, len / 2 + d), k, k, wood.copy(C.log).multiplyScalar(0.55 + 0.5 * r()), TIMBER, 6);
      }
      this.box(0, h + 0.07, 0.02, w + 0.3, 0.035, len + 0.16, C.dark, TIMBER, [0.06, 0, 0]);
      this.sheet((a, b, o) => o.set((a - 0.5) * (w + 0.34), h + 0.10 - (b - 0.5) * 0.035, 0.02 + (b - 0.5) * (len + 0.2)), [w + 0.34, len + 0.2], 0.17, 0.12, seed + 3, 12, 8);
    });
  }

  // sprigs of fir bound along a line through pts, with berries and, at `bows`, red bows
  swag(pts, seed, thick = 0.13, step = 0.05) {
    const r = rng(seed), curve = new THREE.CatmullRomCurve3(pts), n = Math.max(6, Math.round(curve.getLength() / step)), t = V(), d = V(), a = V(), col = new THREE.Color(), solid = this.building;
    this.building = false;
    const saved = new Shape();   // cards are drawn untransformed, then placed
    for (let i = 0; i < n; i++) {
      curve.getPointAt((i + 0.5) / n, a); curve.getTangentAt((i + 0.5) / n, t);
      for (let k = 0; k < 3; k++) {
        d.set(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(1.9).addScaledVector(t, r() < 0.5 ? 0.7 : -0.7).normalize();
        const l = thick * (0.9 + 0.7 * r());
        twigCard(saved, a, d, V(0, -0.3, 0), l * 1.25, l, r() * 3, 0.1 + 0.5 * r() ** 2, col.copy(C.fir).multiplyScalar(1.0 + 1.0 * r()), 2, FIR_V);
      }
      if (r() < 0.3) this.ball(a.clone().add(V((r() - 0.5) * thick, (r() - 0.3) * thick * 0.7, thick * 0.45)), 0.013, C.scarlet, 1, 1, 6);
    }
    this.merge(saved);
    this.building = solid;
  }
  merge(P) {
    const s = this.count, v = V(), n = V(), k = new THREE.Color();
    for (let i = 0; i < P.count; i++) this.vert(v.fromArray(P.p, i * 3), n.fromArray(P.n, i * 3), k.fromArray(P.c, i * 3), P.uv[i * 2], P.uv[i * 2 + 1], P.f[i * 2], P.f[i * 2 + 1]);
    for (const i of P.i) this.i.push(s + i);
  }
  wreath(R, seed) {
    const pts = Array.from({ length: 13 }, (_, i) => V(Math.sin(i / 12 * TAU) * R, Math.cos(i / 12 * TAU) * R, 0));
    this.swag(pts, seed, 0.085 * R / 0.2, 0.035);
    this.at(0, -R * 0.95, 0.05, 0, () => this.bow(R / 0.21));
  }
  bow(k = 1) {
    const P = new Shape();
    for (const s of [-1, 1]) {
      const loop = [V(0, 0, 0), V(s * 0.05, 0.045, 0.02), V(s * 0.105, 0.035, 0.014), V(s * 0.1, -0.01, 0.014), V(s * 0.045, -0.012, 0.022), V(0, 0, 0.005)].map((p) => p.multiplyScalar(k));
      ribbon(P, new THREE.CatmullRomCurve3(loop).getPoints(12), 0.017 * k, 1);
      ribbon(P, new THREE.CatmullRomCurve3([V(0, 0, 0), V(s * 0.03, -0.07, 0.016), V(s * 0.05, -0.15, 0.006), V(s * 0.075, -0.22, 0.014)].map((p) => p.multiplyScalar(k))).getPoints(6), 0.016 * k, 1, true);
    }
    P.ball(V(0, 0, 0.01 * k), 0.018 * k, C.scarlet, 1, 1, 8);
    this.merge(P);
  }

  // A roof with its ridge along x over walls 2l by 2w and h high: two slopes of boards, their
  // edges, rafters, a deep sheet of snow with icicles under it.
  roof(l, w, h, slope, { ox = 0.5, oz = 0.55, deep = 0.34, seed = 1, trim = C.dark, ice = 1 } = {}) {
    const ridge = h + w * slope, ang = Math.atan(slope), run = (w + oz) / Math.cos(ang), r = rng(seed), ye = h - oz * slope;
    for (const s of [-1, 1]) {
      this.box(0, ridge - (w + oz) / 2 * slope + 0.05, s * (w + oz) / 2, 2 * (l + ox), 0.08, run + 0.03, C.dark, TIMBER, [s * ang, 0, 0]);
      for (const e of [-1, 1]) this.box(e * (l + ox), ridge - (w + oz) / 2 * slope + 0.0, s * (w + oz) / 2, 0.06, 0.24, run + 0.06, trim, TIMBER, [s * ang, 0, 0]);
      for (let x = -l; x <= l + 0.01; x += (2 * l) / Math.round(2 * l / 0.8)) this.box(x, h - oz * 0.45 * slope - 0.03, s * (w + oz * 0.45), 0.09, 0.12, oz * 1.2, C.dark, TIMBER, [s * ang, 0, 0]);
      // the ends of the shingles, showing under the snow
      for (let x = -l - ox + 0.02; x < l + ox - 0.1;) { const k = 0.13 + 0.09 * r(); this.box(x + k / 2, ye + 0.075 + 0.008 * r(), s * (w + oz + 0.012 + 0.02 * r()), k - 0.008, 0.028, 0.12, C.dark, TIMBER, [s * ang, 0, 0]); x += k; }
      // icicles, in clusters
      for (let x = -l - ox + 0.1; x < l + ox - 0.1; x += 0.05 + 0.13 * r()) {
        const k = 0.5 + 0.5 * Math.sin(x * 1.9 + seed * 3 + s), len = ice * (0.05 + 0.34 * r() ** 2 * k);
        if (len < 0.06) continue;
        this.geo(new THREE.ConeGeometry(0.008 + len * 0.045, len, 5), C.ice, 1, new THREE.Matrix4().makeRotationX(Math.PI).setPosition(x, ye - len / 2 + 0.02, s * (w + oz + 0.02)));
      }
      this.line(V(-(l + ox), ye + 0.02, s * (w + oz + 0.05)), V(l + ox, ye + 0.02, s * (w + oz + 0.05)));
    }
    for (const e of [1, -1]) for (const s of [-1, 1]) this.line(V(e * (l + ox + 0.06), ye + 0.02, s * (w + oz)), V(e * (l + ox + 0.06), ridge + 0.02, 0));
    const Wd = 2 * (w + oz + 0.07), Ln = 2 * (l + ox + 0.09);
    this.sheet((a, b, o) => { const x = (a - 0.5) * Ln, k = 2 * Math.abs(b - 0.5), z = (b - 0.5) * (Wd + k ** 4 * (0.10 * noise2(x * 0.8, b > 0.5 ? 3 : 8, seed) + 0.06 * noise2(x * 2.7, b > 0.5 ? 5 : 11, seed))); return o.set((a - 0.5) * Ln, ridge + 0.20 - slope * Math.sqrt(z * z + 0.04), z); }, [Ln, Wd], deep, 0.2, seed, 44, 24);
    return ridge;
  }
  chimney(x, z, y0, y1, seed = 1, w = 0.62) {
    this.box(x, (y0 + y1) / 2, z, w, y1 - y0, w, C.stone, STONE);
    this.box(x, y1 - 0.1, z, w + 0.14, 0.12, w + 0.14, C.stone, STONE);
    this.box(x, y1 + 0.12, z, w * 0.5, 0.26, w * 0.5, C.dark, STONE);
    for (const [a, b] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) this.mound(x + a * w * 0.4, y1 - 0.02, z + b * w * 0.4, a ? 0.13 : w * 0.5, a ? w * 0.5 : 0.13, 0.12, seed + a + b * 3);
    this.smoke.push(this.out(V(x, y1 + 0.3, z)));
  }
  glassGeo() {
    const G = this.pane;
    if (!G.i.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(G.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(G.n, 3));
    g.setAttribute('aPane', new THREE.Float32BufferAttribute(G.a, 4));
    g.setAttribute('aRoom', new THREE.Float32BufferAttribute(G.b, 4));
    g.setIndex(G.i);
    g.computeBoundingSphere();
    g.userData.shared = true;
    return g;
  }
  result(hx, hz) { return { geo: this.done(), glass: this.glassGeo(), lights: this.lights, lines: this.lines, smoke: this.smoke, solids: this.solids, size: [hx, hz] }; }
}

/* ---- a house. L is its length along the ridge and W its depth; gable turns the end of the house to
   the front. style: log, planks or timber (plaster between beams). ---- */
export function house({ L = 7, W = 5.4, H = 2.7, slope = 0.95, style = 'log', col = C.red, trim = C.white, shut = C.green, gable = false, porch = false, seed = 1 }) {
  const S = new Build(), l = L / 2, w = W / 2, r = rng(seed), ridge = H + w * slope;
  const fill = style === 'timber' ? C.cream : style === 'log' ? C.dark : col, wood = style === 'log' ? C.log : C.dark;
  const tri = (y) => Math.max(0, (ridge - y) / slope);   // half-width of the gable at height y
  S.at(0, 0, 0, gable ? -Math.PI / 2 : 0, () => {
    S.box(0, -0.45, 0, L + 0.16, 1.3, W + 0.16, C.stone, STONE);
    S.box(0, (H + 0.2) / 2, 0, L, H - 0.2, W, fill, style === 'timber' ? 1 : TIMBER);
    for (const e of [-1, 1]) S.poly([V(e * l, H, -w), V(e * l, H, w), V(e * l, ridge, 0)], V(e, 0, 0), fill, style === 'timber' ? 1 : TIMBER);
    if (style === 'log') {
      const q = 0.125, step = 0.225;
      for (let y = 0.2 + q, k = 0; y < H + 0.05; y += step, k++) for (const s of [-1, 1]) {
        const o = 0.27 + 0.05 * r();
        S.bar(V(-l - o, y, s * w), V(l + o, y, s * w), q * (0.94 + 0.1 * r()), q * (0.94 + 0.1 * r()), wood.clone().multiplyScalar(0.8 + 0.35 * r()), TIMBER, 9);
        S.bar(V(s * l, y + step / 2, -w - o), V(s * l, y + step / 2, w + o), q, q * (0.92 + 0.12 * r()), wood.clone().multiplyScalar(0.8 + 0.35 * r()), TIMBER, 9);
      }
      for (let y = H + 0.2; y < ridge - 0.25; y += step) for (const s of [-1, 1]) S.bar(V(s * l, y, -tri(y) + 0.05), V(s * l, y, tri(y) - 0.05), q, q, wood.clone().multiplyScalar(0.8 + 0.35 * r()), TIMBER, 9);
    } else if (style === 'planks') {
      const bat = (x, z, y1, turn) => S.box(x, (0.2 + y1) / 2, z, turn ? 0.035 : 0.05, y1 - 0.2, turn ? 0.05 : 0.035, col);
      for (let x = -l + 0.14; x < l; x += 0.28) for (const s of [-1, 1]) bat(x, s * (w + 0.01), H, false);
      for (let z = -w + 0.14; z < w; z += 0.28) for (const s of [-1, 1]) bat(s * (l + 0.01), z, ridge - Math.abs(z) * slope, true);
      for (const a of [-1, 1]) for (const b of [-1, 1]) S.box(a * l, (H + 0.2) / 2, b * w, 0.2, H - 0.2, 0.2, trim);
    } else {
      const post = (x, z) => S.box(x, (H + 0.2) / 2, z, 0.17, H - 0.2, 0.17, wood);
      for (const s of [-1, 1]) {
        for (let k = 0, n = Math.round(L / 1.6); k <= n; k++) post(-l + L * k / n, s * w);
        for (let k = 0, n = Math.round(W / 1.6); k <= n; k++) post(s * l, -w + W * k / n);
        for (const y of [0.28, H * 0.52, H]) { S.box(0, y, s * w, L, 0.15, 0.16, wood); S.box(s * l, y, 0, 0.16, 0.15, W, wood); }
        for (const e of [-1, 1]) {
          S.bar(V(e * (l - 1.5), H, s * (w + 0.04)), V(e * l, H * 0.54, s * (w + 0.04)), 0.07, 0.07, wood, TIMBER, 4);
          S.bar(V(s * (l + 0.04), H, e * w * 0.15), V(s * (l + 0.04), H + (ridge - H) * 0.48, e * tri(H + (ridge - H) * 0.48)), 0.07, 0.07, wood, TIMBER, 4);
        }
        S.box(s * l, (H + ridge) / 2, 0, 0.15, ridge - H - 0.1, 0.15, wood);
        S.box(s * l, H + (ridge - H) * 0.48, 0, 0.15, 0.14, 2 * tri(H + (ridge - H) * 0.48), wood);
      }
    }
    S.roof(l, w, H, slope, { seed, trim: style === 'planks' ? trim : C.dark });
    S.chimney((r() < 0.5 ? -1 : 1) * l * 0.5, -w * 0.4, H, ridge + 0.75, seed);
  });
  S.solids.push(gable ? { x: 0, z: 0, hx: w, hz: l, h: H, rise: ridge - H, along: 'z' } : { x: 0, z: 0, hx: l, hz: w, h: H, rise: ridge - H, along: 'x' });

  // the four faces, each in turn brought to the front: windows, and on the first the door
  const hx = gable ? w : l, hz = gable ? l : w, proud = style === 'log' ? 0.16 : 0.09, opt = { trim: style === 'log' ? C.pale : trim, shut: style === 'log' ? null : shut };
  for (let f = 0; f < 4; f++) {
    const span = f % 2 ? hz : hx, deep = (f % 2 ? hx : hz) + proud, end = gable === (f % 2 === 0);
    S.at(0, 0, 0, f * Math.PI / 2, () => {
      const ww = 0.82, wh = 1.05, n = Math.max(1, Math.floor((2 * span - 0.8) / (shut && style !== 'log' ? 2.3 : 1.75)));
      let lit = 0;
      const doorAt = f ? -1 : n > 2 ? Math.floor(n / 2) : n - 1;
      for (let k = 0; k < n; k++) {
        const x = (k + 0.5 - n / 2) * (2 * span - 0.5) / n;
        if (k === doorAt) { S.door(x, deep - 0.02, { col: style === 'planks' ? C.green : style === 'log' ? C.red : C.blue, trim: opt.trim, seed, lamp: !porch }); continue; }
        if (f === 2 && r() < 0.4) continue;
        const q = r();
        S.window(x, 1.12, deep, ww, wh, { ...opt, what: q < 0.38 ? 1 : q < 0.6 ? 2 : q < 0.75 ? 3 : 0, glow: 0.75 + 0.5 * r() });
        lit++;
        if (f === 0 && r() < 0.8) S.swag([V(x - 0.52, 1.02, deep + 0.16), V(x, 0.93, deep + 0.2), V(x + 0.52, 1.02, deep + 0.16)], seed + k, 0.1);
      }
      if (end && ridge - H > 1.7) { S.window(0, H + 0.32, deep, 0.62, 0.78, { ...opt, shut: null, what: r() < 0.6 ? 2 : 1, glow: 0.8, bars: [1, 1] }); lit += 0.5; }
      if (lit) S.light(V(0, 1.7, deep + 1.0), 13 * lit, 0, 1);
      // what stands about: a stack of logs on one side, a barrel at a corner, a shovel by the door
      if (f === 1 + (seed % 2) * 2) { S.stack(-span * 0.32, deep + 0.27, Math.min(1.7, span * 0.6), 0.78, seed); S.barrel(span - 0.36, deep + 0.34, seed); }
      if (f === 0) {
        const xd = (doorAt + 0.5 - n / 2) * (2 * span - 0.5) / n;
        S.shovel(xd - 0.83, deep + 0.27, -0.08, seed % 3 ? C.tin : C.red, seed);
        if (!porch && seed % 2 === 0) S.barrel(-span + 0.4, deep + 0.36, seed + 2, 0.9);
      }
      if (f === 0 && porch) {
        const d = 1.7, W2 = Math.min(span, 1.9), x0 = (doorAt + 0.5 - n / 2) * (2 * span - 0.5) / n, yb = Math.min(H - 0.05, 2.75), ya = 2.28;
        for (const s of [-1, 1]) { S.box(x0 + s * W2, ya / 2, deep + d - 0.15, 0.13, ya, 0.13, wood); S.bar(V(x0 + s * W2, ya - 0.5, deep + d - 0.15), V(x0 + s * (W2 - 0.5), ya, deep + d - 0.15), 0.04, 0.04, wood); }
        S.box(x0, ya, deep + d - 0.15, 2 * W2 + 0.4, 0.14, 0.13, wood);
        S.box(x0, (ya + yb) / 2 + 0.08, deep + d / 2, 2 * W2 + 0.6, 0.07, Math.hypot(d + 0.3, yb - ya) + 0.05, C.dark, TIMBER, [Math.atan2(yb - ya, d + 0.3), 0, 0]);
        S.sheet((a, b, o) => o.set(x0 + (a - 0.5) * (2 * W2 + 0.7), yb + 0.13 - (yb - ya) * b * 1.05, deep - 0.05 + b * (d + 0.32)), [2 * W2 + 0.7, d + 0.3], 0.24, 0.2, seed + 5, 16, 10);
        S.box(x0, 0.08, deep + d / 2, 2 * W2 + 0.2, 0.14, d, C.pale);
        S.swag([V(x0 - W2, ya - 0.04, deep + d - 0.05), V(x0 - W2 / 2, ya - 0.24, deep + d - 0.03), V(x0, ya - 0.05, deep + d - 0.05), V(x0 + W2 / 2, ya - 0.24, deep + d - 0.03), V(x0 + W2, ya - 0.04, deep + d - 0.05)], seed + 9, 0.14);
        for (const s of [-1, 0, 1]) S.at(x0 + s * W2, ya - 0.08, deep + d + 0.05, 0, () => S.bow(1.3));
        S.at(x0 + W2 * 0.6, 1.95, deep - 0.05, 0, () => S.lamp());
      }
    });
  }
  return S.result(hx, hz);
}

/* ---- the church: a white nave with tall lit windows behind a tower with a spire ---- */
export function church() {
  const S = new Build(), W = C.white, l = 6.5, w = 3.5, H = 5, slope = 1.25, z0 = -5.2, T = 1.95, TH = 11.5;
  const arched = (x, y, z, ww, h, glow = 1.2) => S.at(x, y, z, 0, () => {
    S.glow(ww, h, 0, glow, 1);
    const pts = [V(-ww / 2 - 0.04, 0, 0.02)];
    for (let k = 0; k <= 10; k++) { const a = Math.PI * (1 - k / 10); pts.push(V(Math.cos(a) * (ww / 2 + 0.04), h - ww / 2 + Math.sin(a) * (ww / 2 + 0.04), 0.02)); }
    pts.push(V(ww / 2 + 0.04, 0, 0.02));
    S.tube(pts, 0.07, 0.07, 6, C.stone, 0, STONE);
    S.box(0, h / 2, 0.02, 0.04, h, 0.04, C.dark);
    for (let y = 0.45; y < h - 0.2; y += 0.45) S.box(0, y, 0.02, ww, 0.03, 0.04, C.dark);
    S.box(0, -0.06, 0.06, ww + 0.36, 0.12, 0.3, C.stone, STONE);
    S.mound(0, 0.0, 0.1, ww * 0.6, 0.12, 0.1, 3 + x + z);
  });
  S.at(0, 0, z0 - T, -Math.PI / 2, () => {
    S.box(0, -0.4, 0, 2 * l + 0.3, 1.5, 2 * w + 0.3, C.stone, STONE);
    S.box(0, H / 2, 0, 2 * l, H, 2 * w, W, 1);
    for (const e of [-1, 1]) S.poly([V(e * l, H, -w), V(e * l, H, w), V(e * l, H + w * slope, 0)], V(e, 0, 0), W, 1);
    S.roof(l, w, H, slope, { ox: 0.3, oz: 0.45, deep: 0.36, seed: 71 });
  });
  for (const s of [-1, 1]) S.at(0, 0, z0 - T, s * Math.PI / 2, () => {
    for (let k = -2; k <= 2; k++) { arched(k * 2.4, 1.5, w + 0.05, 0.95, 2.7); S.box(k * 2.4 + 1.2, 2.1, w + 0.12, 0.4, 4.4, 0.34, W, 1); S.mound(k * 2.4 + 1.2, 4.3, w + 0.14, 0.24, 0.2, 0.16, k + 9); }
    for (const x of [-3, 3]) S.light(V(x, 2.6, w + 0.9), 8);
  });
  // the tower
  S.box(0, TH / 2 - 0.3, 0, 2 * T, TH + 0.6, 2 * T, W, 1);
  S.box(0, 0.2, 0, 2 * T + 0.24, 1.1, 2 * T + 0.24, C.stone, STONE);
  for (const y of [5.2, 8.2, TH - 0.1]) S.box(0, y, 0, 2 * T + 0.22, 0.16, 2 * T + 0.22, C.stone, STONE);
  for (const a of [-1, 1]) for (const b of [-1, 1]) S.box(a * T, TH / 2, b * T, 0.35, TH, 0.35, C.stone, STONE);
  for (let f = 0; f < 4; f++) S.at(0, 0, 0, f * Math.PI / 2, () => {
    for (const x of [-0.62, 0.62]) arched(x, 8.75, T + 0.05, 0.72, 1.9, 0.85);
    S.light(V(0, 9.7, T + 0.9), 4.5);
    S.mound(0, 8.28, T + 0.08, T, 0.12, 0.1, f + 30);
    // the clock
    S.geo(new THREE.CylinderGeometry(0.62, 0.62, 0.08, 28).rotateX(Math.PI / 2), C.dark, 1, new THREE.Matrix4().makeTranslation(0, 6.7, T + 0.03));
    S.geo(new THREE.CylinderGeometry(0.55, 0.55, 0.1, 28).rotateX(Math.PI / 2), C.wax, 1, new THREE.Matrix4().makeTranslation(0, 6.7, T + 0.04));
    for (let k = 0; k < 12; k++) S.box(Math.sin(k / 12 * TAU) * 0.46, 6.7 + Math.cos(k / 12 * TAU) * 0.46, T + 0.1, 0.03, 0.09, 0.02, C.hole, 1, [0, 0, -k / 12 * TAU]);
    S.box(-0.1, 6.78, T + 0.105, 0.045, 0.3, 0.02, C.hole, 1, [0, 0, 0.9]); S.box(0.0, 6.9, T + 0.105, 0.03, 0.42, 0.02, C.hole, 1);
  });
  // the spire, its snow kept only in patches by the steepness
  const E = 2 * T * 0.5 + 0.35, top = TH + 8.6;
  for (let f = 0; f < 4; f++) S.at(0, 0, 0, f * Math.PI / 2, () => {
    const n = V(0, E, top - TH).normalize();
    S.poly([V(-E, TH, E), V(E, TH, E), V(0, top, 0)], n, C.blue, TIMBER);
    S.sheet((a, b, o) => { const k = b * 0.93, x = (a - 0.5) * 2 * E * (1 - k); return o.set(x, TH + 0.02 + (top - TH) * k, E * (1 - k) + 0.02); }, [2 * E, 7], 0.13, 0.35, 80 + f, 10, 26, V(0, 0.35, 0.94));
    S.poly([V(-E, TH, E), V(E, TH, E), V(0, TH, 0)], V(0, -1, 0), C.dark);
    S.line(V(-E, TH - 0.05, E + 0.05), V(E, TH - 0.05, E + 0.05));
  });
  S.bar(V(0, top - 0.3, 0), V(0, top + 1.1, 0), 0.05, 0.03, C.brass, 1); S.box(0, top + 0.72, 0, 0.5, 0.06, 0.06, C.brass, 1); S.ball(V(0, top - 0.02, 0), 0.13, C.brass);
  // the door
  S.at(0, 0.2, T + 0.06, 0, () => {
    for (const s of [-1, 1]) for (let k = 0; k < 3; k++) S.box(s * (0.14 + k * 0.24), 1.05 + (k === 2 ? -0.05 : 0.06), 0, 0.22, 2.3 - k * 0.12, 0.1, C.green);
    const pts = []; for (let k = 0; k <= 12; k++) { const a = Math.PI * (1 - k / 12); pts.push(V(Math.cos(a) * 0.86, 1.75 + Math.sin(a) * 0.8, 0.05)); }
    S.tube([V(-0.86, -0.2, 0.05), ...pts, V(0.86, -0.2, 0.05)], 0.12, 0.12, 7, C.stone, 0, STONE);
    for (const s of [-1, 1]) { S.at(s * 0.42, 1.45, 0.1, 0, () => S.wreath(0.2, 40 + s)); S.at(s * 1.35, 1.75, 0.02, 0, () => S.lamp(6)); }
    for (let k = 0; k < 3; k++) S.box(0, -0.12 - k * 0.14, 0.5 + k * 0.3, 2.6 + k * 0.4, 0.16, 0.9, C.stone, STONE);
    S.swag([...Array(9).keys()].map((k) => { const a = Math.PI * (1 - k / 8); return V(Math.cos(a) * 1.02, 1.7 + Math.sin(a) * 0.98, 0.12); }), 44, 0.17);
  });
  S.solids.push({ x: 0, z: z0 - T, hx: w, hz: l, h: H, rise: w * slope, along: 'z' }, { x: 0, z: 0, hx: T, hz: T, h: TH, rise: 7, along: 'x' });
  return { ...S.result(w + 0.4, l + 5), back: z0 - T };
}
