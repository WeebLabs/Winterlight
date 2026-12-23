import * as THREE from 'three';
import { V } from './shape.js';
import { TIMBER, STONE } from './trees.js';
import { IRON, STRAW } from './flora.js';
import { Build, PAINT as C, house, church } from './buildings.js';
import { rng, noise2, TAU } from '../util.js';
import { COLORS } from '../config.js';

/*
  What stands around the houses and here and there beside the trail. Like the buildings, each
  faces +z, stands on y = 0 and carries its own lights (see buildings.js). `flame` lights are bare
  candle flames.
*/

export const ICE = 1.4;   // a kind of surface, beside those in trees.js: the ice on a brook
const M = () => new THREE.Matrix4();
const SNOW_BALL = new THREE.Color('#dfe7f3');

// a wax candle with its foot at (x, y, z)
function candle(S, x, y, z, h, r = 0.028, power = 1.1) {
  S.bar(V(x, y, z), V(x, y + h, z), r * 1.06, r, C.wax, 1, 9);
  S.bar(V(x, y + h, z), V(x, y + h + 0.018, z), 0.003, 0.002, C.hole, 1, 4);
  S.light(V(x, y + h + 0.045, z), power, 0.05);
}
function parcel(S, x, y, z, w, h, d, col, rib, turn, snow = true) {
  S.at(x, y, z, turn, () => {
    S.box(0, h / 2, 0, w, h, d, col, 1);
    S.box(0, h / 2, 0, w * 0.14, h + 0.012, d + 0.012, rib, 1); S.box(0, h / 2, 0, w + 0.012, h + 0.012, d * 0.14, rib, 1);
    if (snow) S.mound(w * 0.16, h, -d * 0.12, w * 0.42, d * 0.40, 0.05, w * 90);
    S.at(-w * 0.1, h + 0.03, d * 0.2, 0, () => { S.place(M().makeRotationX(-1.1), () => S.bow(w * 1.6)); });
  });
}
const parcels = (seed) => {
  const S = new Build(false), r = rng(seed), P = [[C.red, C.wax], [C.green, C.scarlet], [C.cream, C.scarlet], [C.blue, C.wax], [C.scarlet, C.brass]];
  for (let k = 0; k < 5; k++) { const [a, b] = P[(k + seed) % 5], w = 0.26 + 0.22 * r(); parcel(S, (k - 2) * 0.36 + 0.1 * r(), -0.03, 0.25 * (r() - 0.5), w, 0.16 + 0.22 * r(), 0.24 + 0.16 * r(), a, b, r() * 2); }
  return S.result(1, 0.5);
};

/* ---- a market stall: a counter under a snowy roof, hung with fir and lit from within ---- */
function stall(seed, col) {
  const S = new Build(), r = rng(seed), w = 1.45, d = 0.95, front = 2.35, back = 1.95;
  for (const a of [-1, 1]) { S.box(a * w, front / 2, d, 0.1, front, 0.1, C.log); S.box(a * w, back / 2, -d, 0.1, back, 0.1, C.log); }
  for (let k = 0; k < 11; k++) S.box(-w + (k + 0.5) * 2 * w / 11, back / 2, -d - 0.04 - 0.006 * (k % 2), 2 * w / 11 - 0.014, back, 0.03, C.pale);
  for (const a of [-1, 1]) {
    for (let k = 0; k < 9; k++) S.box(a * (w + 0.04 + 0.006 * (k % 2)), 1.0, -d + (k + 0.5) * 2 * d / 9, 0.03, 2.0 + 0.05 * r(), 2 * d / 9 - 0.016, C.pale);
    S.box(a * (w + 0.016), 1.0, 0, 0.01, 1.96, 2 * d - 0.06, C.dark);   // so that no light shows between the boards
    for (const y of [0.34, 1.62]) S.box(a * (w + 0.068), y, 0, 0.026, 0.11, 2 * d - 0.04, C.log);
    S.bar(V(a * (w + 0.068), 0.4, -d + 0.1), V(a * (w + 0.068), 1.56, d - 0.1), 0.03, 0.03, C.log, TIMBER, 4);
    S.mound(a * (w + 0.16), 0.0, 0, 0.22, d * 0.95, 0.2, seed + a);
  }
  for (let k = 0; k < 10; k++) S.box(-w + (k + 0.5) * 2 * w / 10, 0.46, d + 0.02, 2 * w / 10 - 0.012, 0.92, 0.035, k % 2 ? C.log : C.pale);
  S.box(0, 0.95, d - 0.08, 2 * w + 0.24, 0.06, 0.62, C.pale);
  S.box(0, 1.45, -d + 0.15, 2 * w - 0.1, 0.04, 0.3, C.log);
  const ang = Math.atan2(front - back, 2 * d);
  S.box(0, (front + back) / 2 + 0.1, 0.1, 2 * w + 0.7, 0.06, 2 * d + 0.95, C.dark, TIMBER, [-ang, 0, 0]);
  S.sheet((a, b, o) => o.set((a - 0.5) * (2 * w + 0.76), front + 0.29 - (front - back) / (2 * d) * b * (2 * d + 1.0), d + 0.62 - b * (2 * d + 1.0)), [2 * w + 0.76, 2 * d + 1], 0.26, 0.22, seed, 16, 14);
  // a scalloped valance in two colours
  for (let k = 0; k < 12; k++) {
    const x = -w - 0.33 + (k + 0.5) * (2 * w + 0.66) / 12, h = (2 * w + 0.66) / 24;
    S.poly([V(x - h, front + 0.2, d + 0.58), V(x + h, front + 0.2, d + 0.58), V(x + h, front + 0.0, d + 0.6), V(x + h * 0.5, front - 0.07, d + 0.6), V(x - h * 0.5, front - 0.07, d + 0.6), V(x - h, front, d + 0.6)], V(0, 0, 1), k % 2 ? C.wax : col, 1);
  }
  S.swag([-1, -0.5, 0, 0.5, 1].map((k) => V(k * (w + 0.1), k % 1 ? front - 0.24 : front - 0.02, d + 0.12)), seed, 0.12);
  // goods: baubles, gingerbread hearts, jars, small parcels, candles
  for (let k = 0; k < 16; k++) S.ball(V(-w + 0.25 + 0.1 * (k % 8) + 0.02 * r(), 1.02 + 0.075 * (k >> 3), d + 0.02 - 0.09 * (k >> 3)), 0.047, [C.scarlet, C.brass, C.wax][k % 3], 1, 1, 8);
  for (let k = 0; k < 5; k++) S.box(0.05 + k * 0.17, 1.08, d - 0.1 + 0.06 * r(), 0.12, 0.2, 0.12, [C.green, C.red, C.blue, C.ochre][k % 4], 1);
  for (let k = 0; k < 9; k++) S.ball(V(-w + 0.3 + k * 0.29, front - 0.36 - 0.1 * r(), d - 0.12), 0.05, [C.scarlet, C.brass][k % 2], 1, 1.1, 8);
  for (let k = 0; k < 8; k++) S.box(-w + 0.25 + k * 0.33, 1.56 + 0.04 * r(), -d + 0.15, 0.16 + 0.08 * r(), 0.18 + 0.12 * r(), 0.16, [C.scarlet, C.green, C.wax, C.ochre, C.blue][Math.floor(r() * 5)], 1);
  candle(S, w - 0.22, 0.98, d - 0.02, 0.14); candle(S, w - 0.36, 0.98, d - 0.1, 0.2);
  S.light(V(0, front - 0.32, 0.2), 5, 0.09);
  S.line(V(-w - 0.35, front + 0.16, d + 0.64), V(w + 0.35, front + 0.16, d + 0.64));
  S.solids.push({ x: 0, z: -0.75, hx: w, hz: 0.3, h: 1.9, rise: 0, along: 'x' });
  return S.result(1.9, 1.5);
}

/* ---- a covered well ---- */
function well() {
  const S = new Build(), n = 13;
  for (let y = 0; y < 4; y++) for (let k = 0; k < n; k++) { const a = (k + (y % 2) / 2) / n * TAU; S.box(Math.sin(a) * 0.78, 0.02 + y * 0.21, Math.cos(a) * 0.78, 0.37, 0.2, 0.26, C.stone, STONE, [0, a, 0]); }
  S.geo(new THREE.CylinderGeometry(0.66, 0.66, 0.02, 20), C.hole, 1, M().makeTranslation(0, 0.5, 0));
  for (let k = 0; k < n; k += 1) { const a = k / n * TAU; S.mound(Math.sin(a) * 0.79, 0.74, Math.cos(a) * 0.79, 0.24, 0.17, 0.12, k, null, a); }
  for (const s of [-1, 1]) S.box(s * 0.86, 1.15, 0, 0.13, 2.3, 0.13, C.log);
  S.bar(V(-1.0, 1.55, 0), V(1.0, 1.55, 0), 0.06, 0.06, C.log);
  S.bar(V(0.05, 0.95, 0), V(0.05, 1.5, 0), 0.012, 0.012, STRAW, 1, 5);
  S.bar(V(0.05, 0.72, 0), V(0.05, 0.96, 0), 0.11, 0.14, C.pale, TIMBER, 10);
  S.roof(1.0, 0.55, 2.15, 0.8, { ox: 0.25, oz: 0.35, deep: 0.24, seed: 5, ice: 0.6 });
  S.at(0, 1.98, 0.62, 0, () => S.lamp(4));
  return S.result(1.4, 1.2);
}

/* ---- split-rail fence: three metres of rails, along x, and the posts that stand at both ends ---- */
function fencePost(seed) {
  const S = new Build(false), r = rng(seed);
  S.bar(V(0, -0.4, 0), V(0.03 * r(), 1.02, 0.02), 0.07, 0.062, C.log, TIMBER, 7);
  S.mound(0.02, 1.03, 0.02, 0.09, 0.09, 0.12, seed);
  return S.result(0.1, 0.1);
}
function fence(seed) {
  const S = new Build(false), r = rng(seed);
  r();
  for (const y of [0.38, 0.8]) {
    const a = V(-1.62, y + 0.05 * (r() - 0.5), 0.05), b = V(1.62, y + 0.05 * (r() - 0.5), 0.05);
    S.bar(a, b, 0.05, 0.042, C.log.clone().multiplyScalar(0.85 + 0.3 * r()), TIMBER, 6);
    for (let x = -1.45; x < 1.3;) { const l = 0.35 + 0.5 * r(); S.mound(x + l / 2, y + 0.035, 0.05, l * 0.58, 0.055, 0.055, seed + x * 5, (px, pz) => pz * pz * 7); x += l + (r() < 0.3 ? 0.2 * r() : -0.04); }
  }
  return S.result(1.5, 0.1);
}

/* ---- an arch over the road, dressed with fir: half is the clear half-width ---- */
function gate(half) {
  const S = new Build(false), h = 3.5;
  for (const s of [-1, 1]) {
    for (const z of [-0.32, 0.32]) S.box(s * (half + 0.2), h / 2 - 0.2, z, 0.19, h + 0.4, 0.19, C.log);
    for (const y of [0.7, 1.9]) S.box(s * (half + 0.2), y, 0, 0.1, 0.12, 0.8, C.log);
    S.bar(V(s * (half + 0.2), 2.55, 0.32), V(s * (half - 0.8), h, 0.32), 0.07, 0.07, C.log); S.bar(V(s * (half + 0.2), 2.55, -0.32), V(s * (half - 0.8), h, -0.32), 0.07, 0.07, C.log);
    S.mound(s * (half + 0.2), 0.0, 0, 0.5, 0.65, 0.22, s + 4);
    for (const z of [0.44, -0.44]) S.at(s * (half + 0.2), 2.42, z, z > 0 ? 0 : Math.PI, () => S.bow(1.9));
    S.at(s * (half - 0.35), 2.85, 0.32, 0, () => S.lamp(5));
  }
  for (const z of [-0.32, 0.32]) S.box(0, h + 0.09, z, 2 * half + 1.0, 0.19, 0.17, C.log);
  S.at(0, 0, 0, 0, () => S.roof(half + 0.3, 0.42, h + 0.25, 0.75, { ox: 0.25, oz: 0.35, deep: 0.26, seed: 12 }));
  const n = 6, pts = [];
  for (let k = 0; k <= n * 2; k++) pts.push(V(-half + k * half / n, h - 0.02 - (k % 2 ? 0.34 : 0), 0.44));
  S.swag(pts, 21, 0.2, 0.045); S.swag(pts.map((p) => V(-p.x, p.y, -0.44)), 22, 0.2, 0.06);
  for (let k = 1; k < n; k++) S.at(-half + k * 2 * half / n, h - 0.06, 0.52, 0, () => S.bow(1.5));
  S.at(0, h + 0.62, 0.8, 0, () => { S.wreath(0.36, 9); S.light(V(0, 0, 0.12), 3, 0.09); });
  S.line(V(-half, h + 0.05, 0.6), V(half, h + 0.05, 0.6));
  return S.result(half + 0.6, 0.6);
}

/* ---- a wooden sleigh with parcels in it ---- */
function sleigh() {
  const S = new Build(false);
  for (const s of [-1, 1]) {
    S.curve([V(-1.35, 0.32, s * 0.42), V(-1.1, 0.04, s * 0.42), V(-0.5, 0.0, s * 0.42), V(0.8, 0.0, s * 0.42), V(1.35, 0.1, s * 0.42), V(1.62, 0.42, s * 0.42), V(1.5, 0.72, s * 0.42), V(1.32, 0.62, s * 0.42)], 0.03, IRON, 7, 0.7);
    for (const x of [-0.8, 0.1, 0.9]) S.bar(V(x, 0.02, s * 0.42), V(x * 0.94, 0.44, s * 0.40), 0.028, 0.028, C.dark, TIMBER, 6);
    // the sides, a curved board from the high back to the dashboard
    const top = [[-1.15, 1.18], [-0.9, 1.06], [-0.55, 0.86], [0.1, 0.78], [0.7, 0.8], [1.1, 1.0], [1.28, 1.2]];
    for (let k = 0; k + 1 < top.length; k++) { const [x0, y0] = top[k], [x1, y1] = top[k + 1]; S.poly([V(x0, 0.44, s * 0.5), V(x1, 0.44, s * 0.5), V(x1, y1, s * 0.52), V(x0, y0, s * 0.52)], V(0, 0, s), C.scarlet, TIMBER); S.poly([V(x0, 0.44, s * 0.46), V(x1, 0.44, s * 0.46), V(x1, y1, s * 0.48), V(x0, y0, s * 0.48)], V(0, 0, -s), C.dark, TIMBER); }
    S.curve(top.map(([x, y]) => V(x, y + 0.01, s * 0.5)), 0.026, C.brass, 6, 0.75);
    S.curve([V(-0.7, 0.62, s * 0.535), V(-0.3, 0.72, s * 0.535), V(0.05, 0.6, s * 0.535), V(0.4, 0.55, s * 0.535), V(0.75, 0.68, s * 0.535)], 0.012, C.brass, 5);
  }
  S.box(0.05, 0.44, 0, 2.4, 0.06, 1.0, C.dark); S.box(-1.12, 0.82, 0, 0.06, 0.78, 1.0, C.scarlet); S.box(1.18, 0.78, 0, 0.06, 0.7, 0.98, C.scarlet, TIMBER, [0, 0, -0.25]);
  S.box(-0.72, 0.68, 0, 0.62, 0.12, 0.92, C.green, 1);
  parcel(S, 0.0, 0.47, 0.1, 0.5, 0.42, 0.42, C.green, C.scarlet, 0.3); parcel(S, 0.55, 0.47, -0.14, 0.42, 0.56, 0.4, C.wax, C.scarlet, -0.2); parcel(S, 0.62, 0.47, 0.27, 0.32, 0.26, 0.3, C.blue, C.wax, 0.5); parcel(S, -0.05, 0.89, 0.02, 0.3, 0.22, 0.28, C.scarlet, C.brass, 0.9);
  S.mound(-0.75, 0.74, 0, 0.3, 0.42, 0.13, 7); S.mound(0.2, 0.47, -0.3, 0.5, 0.16, 0.12, 8);
  S.swag([V(-1.1, 1.12, 0.56), V(-0.6, 0.78, 0.57), V(0.1, 0.70, 0.57), V(0.8, 0.76, 0.57), V(1.26, 1.14, 0.56)], 31, 0.09);
  S.bar(V(1.36, 0.5, 0), V(1.36, 1.36, 0), 0.016, 0.016, IRON, 1, 6);
  S.at(1.36, 1.46, -0.2, 0, () => S.lamp(5, false));
  return S.result(1.6, 0.6);
}

function snowman(seed) {
  const S = new Build(false), r = rng(seed), col = seed % 2 ? C.scarlet : C.green, N = SNOW_BALL;
  S.ball(V(0, 0.38, 0), 0.52, N, 1, 0.92, 20); S.ball(V(0.01, 1.05, 0), 0.37, N, 1, 0.95, 18); S.ball(V(0, 1.56, 0.01), 0.255, N, 1, 1, 16);
  S.bar(V(0, 1.56, 0.22), V(0.02, 1.52, 0.47), 0.03, 0.004, new THREE.Color('#d06a1c'), 1, 7);
  for (const s of [-1, 1]) { S.ball(V(s * 0.085, 1.63, 0.232), 0.024, C.hole, 1, 1, 7); S.tube([V(s * 0.33, 1.14, 0), V(s * 0.62, 1.3 + 0.1 * r(), 0.08), V(s * 0.86, 1.38 + 0.25 * r(), 0.12)], 0.017, 0.009, 5, C.dark, 0.8); S.tube([V(s * 0.68, 1.33, 0.09), V(s * 0.8, 1.55, 0.05)], 0.009, 0.005, 4, C.dark, 0.6); }
  for (let k = -2; k <= 2; k++) S.ball(V(k * 0.045, 1.455 + 0.012 * k * k, 0.236), 0.013, C.hole, 1, 1, 6);
  for (const y of [0.9, 1.05, 1.2]) S.ball(V(0, y, 0.365 - Math.abs(y - 1.05) * 0.25), 0.024, C.hole, 1, 1, 7);
  S.geo(new THREE.TorusGeometry(0.235, 0.055, 8, 22).rotateX(Math.PI / 2), col, 1, M().makeTranslation(0, 1.345, 0));
  S.box(0.13, 1.14, 0.35, 0.11, 0.42, 0.035, col, 1, [-0.12, 0, 0.12]);
  S.bar(V(0, 1.74, -0.01), V(0.01, 1.775, -0.01), 0.27, 0.27, C.hole, 1, 18); S.bar(V(0.01, 1.77, -0.01), V(0.03, 2.05, -0.02), 0.175, 0.185, C.hole, 1, 18); S.bar(V(0.012, 1.78, -0.01), V(0.016, 1.835, -0.01), 0.181, 0.181, col, 1, 18, false);
  S.mound(0.03, 2.05, -0.02, 0.17, 0.17, 0.07, seed + 2);
  return S.result(0.6, 0.6);
}

function woodpile(seed) {
  const S = new Build(), r = rng(seed), n = 11;
  for (let y = 0; y < 6; y++) for (let k = 0; k < n - (y % 2); k++) { const q = 0.082 + 0.016 * r(), x = (k - (n - 1 - y % 2) / 2) * 0.185, h = 0.09 + y * 0.158; S.bar(V(x, h, -0.24 - 0.04 * r()), V(x, h, 0.24 + 0.05 * r()), q, q, C.log.clone().multiplyScalar(0.7 + 0.5 * r()), TIMBER, 7); }
  for (const s of [-1, 1]) S.bar(V(s * 1.08, -0.3, 0), V(s * 1.1, 1.25, 0), 0.045, 0.04, C.dark, TIMBER, 6);
  S.sheet((a, b, o) => o.set((a - 0.5) * 2.15, 0.97, (b - 0.5) * 0.62), [2.15, 0.62], 0.24, 0.16, seed, 16, 10);
  return S.result(1.1, 0.35);
}

/* ---- a signpost with three boards, lettered with nothing one could read by night ---- */
function signpost() {
  const S = new Build(false);
  S.bar(V(0, -0.3, 0), V(0.03, 2.55, 0), 0.075, 0.062, C.log, TIMBER, 8); S.mound(0.03, 2.55, 0, 0.11, 0.11, 0.13, 3);
  for (const [y, s, l, t] of [[2.2, 1, 1.05, 0.12], [1.86, -1, 0.9, -0.1], [1.54, 1, 0.75, -0.25]]) S.at(0.02, y, 0.09, t, () => {
    S.box(s * l * 0.42, 0, 0, l, 0.22, 0.045, C.pale);
    S.poly([V(s * l * 0.92, -0.11, 0.0225), V(s * (l * 0.92 + 0.15), 0, 0.0225), V(s * l * 0.92, 0.11, 0.0225)], V(0, 0, 1), C.pale); S.poly([V(s * l * 0.92, -0.11, -0.0225), V(s * (l * 0.92 + 0.15), 0, -0.0225), V(s * l * 0.92, 0.11, -0.0225)], V(0, 0, -1), C.pale);
    for (let k = 0; k < 6; k++) S.box(s * (l * (0.1 + k * 0.125)), 0.0, 0.025, 0.07, 0.03 + 0.07 * ((k * 7 + Math.round(y * 10)) % 3) / 2, 0.006, C.dark, 1);
    S.mound(s * l * 0.42, 0.115, 0, l * 0.5, 0.05, 0.075, y * 9);
  });
  S.at(0.03, 2.3, 0.1, 0, () => S.bow(1.2));
  S.at(0.03, 1.22, 0.03, 0, () => S.lamp(5.5));
  return S.result(0.5, 0.3);
}

/* ---- a wayside shrine: a little roofed niche on a stone plinth, full of candles ---- */
function shrine() {
  const S = new Build();
  S.box(0, 0.35, 0, 1.0, 1.3, 0.8, C.stone, STONE); S.box(0, 1.03, 0.04, 1.2, 0.12, 1.0, C.stone, STONE);
  S.box(0, 1.65, -0.27, 0.95, 1.15, 0.08, C.pale); for (const s of [-1, 1]) S.box(s * 0.46, 1.65, 0, 0.07, 1.15, 0.62, C.log);
  S.at(0, 0, 0, Math.PI / 2, () => S.roof(0.42, 0.52, 2.18, 1.05, { ox: 0.16, oz: 0.2, deep: 0.24, seed: 17, ice: 0.5 }));
  S.poly([V(-0.5, 2.18, 0.3), V(0.5, 2.18, 0.3), V(0, 2.72, 0.3)], V(0, 0, 1), C.pale);
  S.at(0, 2.37, 0.36, 0, () => { for (let k = 0; k < 4; k++) S.box(0, 0, 0, 0.026, 0.24, 0.02, C.brass, 1, [0, 0, k * Math.PI / 4]); });
  // an evergreen bough, a carved figure and rows of candles, some burnt low
  S.geo(new THREE.ConeGeometry(0.13, 0.5, 9), C.blue, 1, M().makeTranslation(0, 1.42, -0.1)); S.ball(V(0, 1.72, -0.09), 0.068, C.pale, 1, 1.15, 10); S.geo(new THREE.TorusGeometry(0.11, 0.01, 6, 18), C.brass, 1, M().makeTranslation(0, 1.74, -0.16));
  for (const [x, z, h] of [[-0.34, 0.1, 0.24], [-0.23, 0.24, 0.12], [-0.31, 0.38, 0.07], [0.33, 0.08, 0.19], [0.24, 0.26, 0.15], [0.36, 0.36, 0.05], [0.0, 0.3, 0.09], [-0.11, 0.4, 0.05], [0.12, 0.42, 0.11]]) candle(S, x, 1.09, z, h, 0.027, 1.5);
  S.swag([V(-0.56, 2.12, 0.42), V(-0.26, 1.98, 0.44), V(0, 2.06, 0.46), V(0.26, 1.98, 0.44), V(0.56, 2.12, 0.42)], 61, 0.1);
  for (const s of [-1, 1]) S.mound(s * 0.4, 1.09, 0.42, 0.2, 0.13, 0.06, s + 5);
  S.light(V(0, 1.45, 0.72), 7);
  return S.result(0.7, 0.6);
}

/* ---- a bandstand: eight posts under a bell of snow ---- */
function bandstand() {
  const S = new Build(false), n = 8, R = 2.5, h = 2.7, at = (k, q = R) => V(Math.sin((k + 0.5) / n * TAU) * q, 0, Math.cos((k + 0.5) / n * TAU) * q);
  S.geo(new THREE.CylinderGeometry(R + 0.35, R + 0.35, 1.2, n).rotateY(TAU / 16), C.stone, STONE, M().makeTranslation(0, -0.2, 0));
  S.geo(new THREE.CylinderGeometry(R + 0.2, R + 0.2, 0.06, n).rotateY(TAU / 16), C.pale, 1, M().makeTranslation(0, 0.43, 0));
  for (let k = 0; k < n; k++) {
    const p = at(k), q = at(k + 1), mid = p.clone().add(q).multiplyScalar(0.5), turn = Math.atan2(mid.x, mid.z), half = p.distanceTo(q) / 2;
    S.box(p.x, 0.4 + h / 2, p.z, 0.13, h, 0.13, C.white, TIMBER, [0, turn, 0]);
    S.at(mid.x, 0.4, mid.z, turn, () => {
      S.box(0, h - 0.08, 0, 2 * half, 0.18, 0.12, C.white);
      if (k !== n - 1) { S.box(0, 0.92, 0, 2 * half, 0.07, 0.1, C.white); S.box(0, 0.2, 0, 2 * half, 0.06, 0.06, C.white); for (let j = -4; j <= 4; j++) S.box(j * half / 5, 0.56, 0, 0.045, 0.7, 0.045, C.white); S.mound(0, 0.96, 0, half * 0.95, 0.07, 0.08, k); }
      else for (let j = 0; j < 2; j++) S.box(0, -0.1 - j * 0.17, 0.5 + j * 0.3, 1.5, 0.17, 0.5, C.stone, STONE);
      S.swag([V(-half, h - 0.12, 0.08), V(-half * 0.5, h - 0.4, 0.1), V(0, h - 0.48, 0.1), V(half * 0.5, h - 0.4, 0.1), V(half, h - 0.12, 0.08)], 70 + k, 0.13);
      S.at(half, h - 0.16, 0.1, 0, () => S.bow(1.3));
      S.line(V(-half, h + 0.06, 0.45), V(half, h + 0.06, 0.45));
    });
  }
  const top = 1.75, Q = R + 0.62;
  S.geo(new THREE.ConeGeometry(Q, top, n).rotateY(TAU / 16), C.dark, 1, M().makeTranslation(0, 0.4 + h + top / 2 - 0.02, 0));
// the snow on it, a hand deep, rounded over at the eaves and a little ragged there
  const deep = 0.23, line = [[0.0, 0.015], [0.035, 0.05], [0.055, 0.11], [0.03, 0.18], [-0.04, 0.225], [-0.16, 0.25]].map(([x, y]) => new THREE.Vector2(Q + x, y * deep / 0.23));
  for (let k = 1; k <= 7; k++) { const q = (Q - 0.16) * (1 - k / 7); line.push(new THREE.Vector2(q, top * (1 - Math.sqrt(q * q + 0.06) / Q) + deep + 0.04)); }
  const cap = new THREE.LatheGeometry(line, 48), P = cap.attributes.position;
  for (let i = 0; i < P.count; i++) {
    const x = P.getX(i), z = P.getZ(i), d = Math.hypot(x, z), a = Math.atan2(x, z), e = (d / Q) ** 6, w = noise2(Math.cos(a) * 3.1, Math.sin(a) * 3.1, 78), k = 1 + 0.028 * w * e;
    // the roof under it has flat sides, so the snow follows them at the eaves
    const f = 1 - (1 - Math.cos(TAU / 16) / Math.cos((((a / TAU * n) % 1) + 1) % 1 * TAU / n - TAU / 16)) * e;
    P.setXYZ(i, x * k * f, P.getY(i) + 0.05 * noise2(x * 0.9, z * 0.9, 79) * Math.min(1, (P.getY(i) + 0.02) * 5), z * k * f);
  }
  cap.computeVertexNormals();
  S.building = true;   // so its light is read from above the roof
  S.geo(cap, COLORS.snow, 3, M().makeTranslation(0, 0.4 + h, 0));
  S.building = false;
  S.ball(V(0, 0.4 + h + top + 0.42, 0), 0.13, C.brass); S.bar(V(0, 0.4 + h + top, 0), V(0, 0.4 + h + top + 0.8, 0), 0.03, 0.01, C.brass, 1, 6);
  S.light(V(0, h - 0.05, 0), 16, 0.13);
  return S.result(R + 0.4, R + 0.4);
}

/* ---- a stone bridge over a brook, its road along x. The road itself is the trail's own ground
   (Track.groundH): this is the parapets and the arches under them. ---- */
export const BRIDGE = { half: 2.27, depth: 1.35, length: 3.7 };
function bridge() {
  const S = new Build(false), r = rng(88), L = BRIDGE.length, D = BRIDGE.depth + 0.5, rise = (x) => 0.24 * Math.cos(Math.min(1, Math.abs(x) / L) * Math.PI / 2);
  const arch = (x) => { const q = 1 - (x / 1.45) ** 2; return q > 0 ? -BRIDGE.depth + 1.12 * Math.sqrt(q) : -9; };
  for (const s of [-1, 1]) S.at(0, 0, 0, s > 0 ? 0 : Math.PI, () => {
    const z = BRIDGE.half;
    for (let row = 0, y = -D; y < 0.56; y += 0.23, row++) for (let x = -L; x < L;) {
      const w = Math.min(0.32 + 0.3 * r(), L - x), xm = x + w / 2, yy = y + 0.115 + rise(xm);
      if (yy > arch(xm) + 0.08) S.box(xm, yy, z + 0.02 * r(), w - 0.012, 0.225, 0.4 + 0.03 * r(), C.stone.clone().multiplyScalar(0.7 + 0.55 * r()), STONE);
      x += w;
    }
    // the ring of the arch, and the dark under it, just in front of where the ground under the road ends
    for (let k = 0; k <= 12; k++) { const a = Math.PI * k / 12; S.box(Math.cos(a) * 1.55, -BRIDGE.depth + rise(0) + Math.sin(a) * 1.2, z + 0.06, 0.24, 0.36, 0.42, C.stone.clone().multiplyScalar(0.9 + 0.4 * r()), STONE, [0, 0, a - Math.PI / 2]); }
    const hole = [V(-1.5, -D - 0.5, z + 0.17), V(1.5, -D - 0.5, z + 0.17)]; for (let k = 0; k <= 10; k++) { const a = Math.PI * k / 10; hole.push(V(Math.cos(a) * 1.5, -BRIDGE.depth + rise(0) + Math.sin(a) * 1.16, z + 0.17)); }
    S.poly(hole, V(0, 0, 1), C.hole, 1);
    // coping under snow
    for (let x = -L; x < L - 0.1; x += L / 5) S.box(x + L / 10, 0.62 + rise(x + L / 10), z, L / 5 - 0.02, 0.12, 0.52, C.stone, STONE, [0, 0, (rise(x + L / 5) - rise(x)) / (L / 5)]);
    S.sheet((a, b, o) => { const x = (a - 0.5) * 2 * (L + 0.05); return o.set(x, 0.67 + rise(x), z + (b - 0.5) * 0.58); }, [2 * L, 0.58], 0.2, 0.16, 90 + s, 30, 9);
    for (const e of [-1, 1]) {
      S.box(e * (L + 0.18), 0.1, z, 0.56, 2.1, 0.58, C.stone, STONE); S.box(e * (L + 0.18), 1.18, z, 0.68, 0.12, 0.7, C.stone, STONE);
      S.mound(e * (L + 0.18), 1.24, z, 0.33, 0.34, 0.16, e + s + 50);
      S.at(e * (L + 0.18), 0.98, z - 0.3, Math.PI, () => S.bow(1.6));
      S.at(e * (L + 0.18), 1.42, z, 0, () => S.at(0, 0.22, -0.2 * 1.5, 0, () => S.place(M().makeScale(1.5, 1.5, 1.5), () => S.lamp(6, false))));
    }
    S.swag([-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1].map((k, i) => V(k * L, 0.56 + rise(k * L) - (i % 2 ? 0.2 : 0), z - 0.27)), 95 + s, 0.13);
    S.line(V(-L, 0.72, z - 0.28), V(0, 0.95, z - 0.28)); S.line(V(0, 0.95, z - 0.28), V(L, 0.72, z - 0.28));
  });
  return S.result(L, 2.6);
}

function bench() {
  const S = new Build(false);
  for (const s of [-1, 1]) { S.bar(V(s * 0.7, -0.1, 0), V(s * 0.7, 0.4, 0), 0.14, 0.13, C.log, TIMBER, 9); S.bar(V(s * 0.72, 0.4, -0.2), V(s * 0.74, 0.95, -0.32), 0.04, 0.035, C.log, TIMBER, 6); }
  S.box(0, 0.44, 0, 1.9, 0.08, 0.42, C.pale); S.box(0, 0.84, -0.3, 1.9, 0.18, 0.05, C.pale, TIMBER, [-0.2, 0, 0]);
  S.sheet((a, b, o) => o.set((a - 0.5) * 1.92, 0.48, (b - 0.5) * 0.44), [1.92, 0.44], 0.17, 0.13, 6, 14, 8); S.mound(0, 0.93, -0.32, 0.94, 0.05, 0.07, 7);
  return S.result(1, 0.4);
}

/* ---- small lights ---- */
// A lantern of ice, frozen in a bucket, with a candle in it, about the flame's place in the glass
// material (glassMat in kit.js); body is the snow it stands in.
function iceLantern(flame, seed) {
  const r = rng(seed), g = new THREE.CylinderGeometry(0.098, 0.082, 0.2, 18, 5, true), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)), k = 1 + 0.05 * Math.sin(a * 3 + seed) + 0.03 * Math.sin(a * 7 + p.getY(i) * 30); p.setXYZ(i, p.getX(i) * k, p.getY(i) + flame + 0.03 + (p.getY(i) > 0.09 ? 0.012 * Math.sin(a * 4 + r()) : 0), p.getZ(i) * k); }
  g.computeVertexNormals(); g.userData.shared = true;
  const S = new Build(false);
  S.geo(new THREE.TorusGeometry(0.1, 0.014, 7, 20).rotateX(Math.PI / 2), C.ice, 1, M().makeTranslation(0, 0.23, 0));
  return { geo: S.done(), glass: g, lift: 0.1 - flame };
}
// one metre high, to be stretched to about four and a half: so what is on it is drawn squashed
function pole() {
  const S = new Build(false), k = 1 / 4.5;
  S.bar(V(0, -0.1, 0), V(0, 1, 0), 0.066, 0.05, C.dark, TIMBER, 10);
  for (const y of [0.955, 0.3]) S.bar(V(0, y, 0), V(0, y + 0.035 * k, 0), 0.062 - 0.008 * (y > 0.5) + 0.004, 0.062 - 0.008 * (y > 0.5) + 0.004, IRON, 1, 10, false);
  S.bar(V(0, 0.985, -0.09), V(0, 0.985, 0.09), 0.011, 0.011, IRON, 1, 6);
  S.mound(0, 1 - 0.01 * k, 0, 0.062, 0.062, 0.085 * k, 4);
  return S.done();
}
// a candle in a clip, one unit tall, for a tree
function treeCandle() {
  const S = new Build(false);
  S.bar(V(0, 0, 0), V(0, 1, 0), 0.105, 0.095, C.wax, 1, 8); S.geo(new THREE.CylinderGeometry(0.32, 0.2, 0.09, 12), C.brass, 1, M().makeTranslation(0, 0, 0));
  const g = S.done(), o = new THREE.BufferGeometry();
  for (const k of ['position', 'normal']) o.setAttribute(k, g.attributes[k]);
  o.setIndex(g.index); o.userData.shared = true;
  return o;
}

export function makeThings(flame) {
  return {
    cabin: house({ L: 6.4, W: 4.8, H: 2.5, style: 'log', porch: true, seed: 3 }),
    house: [
      house({ L: 7.6, W: 5.6, H: 2.75, style: 'log', seed: 5, porch: true }),
      house({ L: 8.0, W: 5.6, H: 2.8, slope: 1.1, style: 'planks', col: C.red, seed: 8, porch: true }),
      house({ L: 7.2, W: 5.8, H: 2.9, slope: 1.25, style: 'timber', gable: true, seed: 11, trim: C.dark, shut: C.green }),
      house({ L: 7.4, W: 5.4, H: 2.8, slope: 1.15, style: 'planks', col: C.ochre, gable: true, seed: 14, shut: C.blue }),
      house({ L: 9.0, W: 5.8, H: 3.0, slope: 1.2, style: 'timber', seed: 19, trim: C.dark, shut: C.red }),
    ],
    church: church(),
    stall: [stall(3, C.scarlet), stall(4, C.green), stall(6, C.blue)],
    well: well(), fence: [fence(2), fence(5), fence(9)], fencePost: [fencePost(2), fencePost(5), fencePost(9)], gate: gate(4.7), sleigh: sleigh(), parcels: [parcels(1), parcels(3), parcels(7)],
    snowman: [snowman(3), snowman(4)], woodpile: woodpile(4), signpost: signpost(), shrine: shrine(), bandstand: bandstand(), bridge: bridge(), bench: bench(),
    pole: pole(),
    ice: [iceLantern(flame, 3), iceLantern(flame, 8)], candle: treeCandle(),
  };
}
