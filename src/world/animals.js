import * as THREE from 'three';
import { cone, tube, HARD } from './beast.js';
import { hash2, noise2, smoothstep, clamp, lerp } from '../util.js';

/*
  The animals: a fox, deer, a mountain hare in its white winter coat, and an owl. Each is a skeleton
  (bones), cones laid along it for its flesh (parts), and a coat painted on by place. See beast.js
  for how these become a body, and creature.js for how it moves.

  The bones are the same for all that walk: the pelvis, the spine and the chest, two for the neck, the
  head, the eyelids, the ears, four for the tail, and four to a leg. `legs` gives the joints of the
  right legs from the top down: shoulder, elbow, wrist, knuckle; or hip, stifle, hock, knuckle.
*/

const C = (h) => new THREE.Color(h);
const mix = (out, a, b, t) => out.copy(a).lerp(b, clamp(t, 0, 1));
const speck = (p, f, seed) => noise2(p[0] * f + p[2] * f * 0.7, p[1] * f - p[2] * f * 0.6, seed);

function skeleton({ hip, mid, chest, neck1, neck2, head, eye, ear, tail, legs }) {
  const b = [
    ['pelvis', hip], ['spine', mid, 'pelvis'], ['chest', chest, 'spine'], ['neck1', neck1, 'chest'], ['neck2', neck2, 'neck1'], ['head', head, 'neck2'],
    ['eyes', [eye[0], eye[1], 0], 'head'], ['earR', ear, 'head'], ['earL', [ear[0], ear[1], -ear[2]], 'head'],
    ...tail.map((p, i) => ['tail' + i, p, i ? 'tail' + (i - 1) : 'pelvis']),
  ];
  for (const [n, joints] of Object.entries(legs)) for (const s of ['R', 'L']) joints.slice(0, 4).forEach((p, i) => b.push([n + i + s, [p[0], p[1], s === 'R' ? p[2] : -p[2]], n === 'f' ? 'chest' : 'pelvis']));
  return b.map(([name, at, parent]) => ({ name, at, parent }));
}

/* ---- the deer: a doe, and with `stag` a stag, thicker in the neck and with antlers ---- */
export function deer(stag = false) {
  const F = [[0.265, 0.77, 0.085], [0.235, 0.525, 0.088], [0.272, 0.275, 0.078], [0.270, 0.075, 0.074]];
  const H = [[-0.355, 0.79, 0.075], [-0.235, 0.555, 0.098], [-0.440, 0.362, 0.082], [-0.405, 0.075, 0.078]];
  const bones = skeleton({
    hip: [-0.33, 0.78, 0], mid: [-0.02, 0.78, 0], chest: [0.17, 0.78, 0], neck1: [0.30, 0.84, 0], neck2: [0.44, 1.0, 0], head: [0.568, 1.175, 0],
    eye: [0.662, 1.172], ear: [0.565, 1.225, 0.045], tail: [[-0.50, 0.83, 0], [-0.55, 0.79, 0]], legs: { f: F, h: H },
  });
  const back = C('#a39a90'), flank = C('#c8bdb0'), pale = C('#e6decf'), white = C('#f6f2ea'), face = C('#b3a99e'), dark = C('#241c16'), black = C('#0d0a08'), leg = C('#c4b7a8'), g = stag ? 1.35 : 1;
  const coat = (p, n, o) => {
    const [x, y, z] = p;
    mix(o.col, flank, back, smoothstep(0.76, 0.9, y + 0.02 * speck(p, 9, 3)) * (x < 0.3 ? 1 : 0.4));
    o.col.multiplyScalar(0.94 + 0.10 * speck(p, 14, 5));
    // the belly, the insides of the legs, and the rump under the tail are pale
    o.col.lerp(pale, 0.8 * smoothstep(0.25, 0.85, -n[1]) * smoothstep(0.85, 0.7, y) * smoothstep(0.34, 0.1, x) + 0.55 * smoothstep(0.075, 0.04, Math.abs(z)) * smoothstep(0.66, 0.6, y));
    o.col.lerp(white, 0.92 * smoothstep(-0.455, -0.485, x - 0.35 * Math.max(0, 0.1 - Math.abs(z))) * smoothstep(0.58, 0.66, y) * smoothstep(0.0, -0.5, n[0]));
    // a bib of white high on the throat
    o.col.lerp(white, 0.75 * smoothstep(0.98, 1.03, y) * smoothstep(1.13, 1.08, y) * smoothstep(0.35, 0.75, n[0] - n[1] * 0.4));
    o.len = 0.017; o.comb = x > 0.28 ? [-0.6, -0.9, 0] : [-1, -0.45, 0];
  };
  const headCoat = (p, n, o) => {
    const [x, y, z] = p, m = x - 0.2 * (1.13 - y);   // m: how far along the muzzle
    mix(o.col, face, back, smoothstep(0.3, 0.9, n[1]) * smoothstep(0.76, 0.62, x));
    o.col.lerp(pale, 0.75 * smoothstep(0.1, 0.7, -n[1]) * smoothstep(0.56, 0.62, x));
    // rings of paler hair round the eyes, a white band behind a wet black nose, a white chin
    const e = Math.hypot(x - 0.662, y - 1.172);
    o.col.lerp(pale, 0.28 * smoothstep(0.034, 0.02, e) * smoothstep(0.02, 0.035, Math.abs(z)));
    o.col.lerp(black, 0.9 * smoothstep(0.0215, 0.014, e) * smoothstep(0.02, 0.035, Math.abs(z)));
    o.col.lerp(dark, 0.6 * smoothstep(0.735, 0.76, m) * smoothstep(-0.2, 0.5, n[1]));
    o.col.lerp(white, 0.9 * smoothstep(0.755, 0.768, m) * smoothstep(0.796, 0.788, m) * smoothstep(0.9, 0.2, n[1]));
    o.len = 0.007; o.comb = [-1, 0.25, 0];
    if (m > 0.792 && n[1] > -0.55) { o.kind = HARD; o.col.copy(black); o.len = 0; }
    if (x < 0.56) { o.len = 0.014; o.comb = [-0.6, -0.9, 0]; coat(p, n, o); o.len = 0.012; }
  };
  const legCoat = (p, n, o) => {
    const [x, y] = p;
    mix(o.col, leg, flank, smoothstep(0.45, 0.6, y));
    o.col.lerp(pale, 0.5 * smoothstep(0.1, 0.8, -n[2]) * smoothstep(0.2, 0.4, y));
    o.col.lerp(dark, 0.35 * smoothstep(0.14, 0.07, y));
    o.len = 0.004 + 0.011 * smoothstep(0.35, 0.6, y); o.comb = [-0.25, -1, 0];
    if (y < 0.043 + (x > 0 ? 0 : 0)) { o.kind = HARD; o.col.copy(black); o.len = 0; }
  };
  const k = (a, b, r0, r1, bone, o) => cone(a, b, r0, r1, bone, o);
  const limb = (J, fore) => {
    const [, b, c, d] = J, n = fore ? 'f' : 'h', w = (i, a) => n + i + 'R';
    const hoof = [[d[0] + 0.022, 0.026, d[2] + 0.009], [d[0] + 0.058, 0.012, d[2] + 0.009]], hoof2 = hoof.map((q) => [q[0], q[1], q[2] - 0.019]);
    return [
      ...(fore ? [
        k([0.262, 0.62, 0.09], b, 0.047, 0.040, w(0)), k(b, [0.268, 0.33, c[2] + 0.003], 0.038, 0.0205, w(1)), k([0.268, 0.33, c[2] + 0.003], c, 0.0205, 0.0215, [w(1), w(1)]),
        k([c[0] + 0.004, c[1] + 0.012, c[2]], [c[0] + 0.004, c[1] - 0.018, c[2]], 0.0225, 0.0205, [w(1), w(2)]),
      ] : [
        k([-0.285, 0.655, 0.094], b, 0.078, 0.056, w(0)), k(b, [-0.385, 0.42, 0.086], 0.054, 0.025, w(1)), k([-0.385, 0.42, 0.086], c, 0.025, 0.021, w(1)),
        k([-0.335, 0.53, 0.09], [-0.466, 0.392, 0.082], 0.016, 0.0125, w(1)), k([c[0] - 0.014, c[1] + 0.02, c[2]], [c[0], c[1] - 0.03, c[2]], 0.0215, 0.020, [w(1), w(2)]),
      ]),
      k(c, [d[0], d[1] + 0.012, d[2]], 0.0185, 0.0150, w(2)), k([d[0] - 0.003, d[1], d[2]], [d[0] - 0.003, d[1] - 0.008, d[2]], 0.0195, 0.0185, [w(2), w(3)]),
      k(d, [d[0] + 0.026, 0.036, d[2]], 0.0165, 0.0165, w(3)), k(hoof[0], hoof[1], 0.0165, 0.0085, w(3)), k(hoof2[0], hoof2[1], 0.0165, 0.0085, w(3)),
    ];
  };
  const parts = [
    { blend: 0.075, cell: 0.021, soft: 0.030, shells: 6, paint: coat, cones: [
      k([-0.41, 0.795, 0.045], [-0.33, 0.785, 0.055], 0.108, 0.112, 'pelvis'), k([-0.33, 0.80, 0], [-0.02, 0.775, 0], 0.118, 0.135, ['pelvis', 'spine'], { flat: 0.92 }),
      k([-0.20, 0.71, 0], [0.12, 0.675, 0], 0.095, 0.120, ['spine', 'chest'], { flat: 0.9 }), k([-0.02, 0.765, 0], [0.24, 0.745, 0], 0.142, 0.150, ['spine', 'chest'], { flat: 0.80 }),
      k([0.12, 0.865, 0], [0.28, 0.865, 0], 0.052, 0.052, 'chest'), k([0.29, 0.695, 0], [0.35, 0.775, 0], 0.095, 0.092, 'chest', { flat: 0.85 }),
      k([0.20, 0.82, 0.062], [0.315, 0.665, 0.082], 0.058, 0.060, ['chest', 'f0R']), k([0.315, 0.665, 0.085], [0.250, 0.565, 0.088], 0.058, 0.046, 'f0R'),
      k([-0.36, 0.78, 0.065], [-0.265, 0.60, 0.092], 0.108, 0.070, ['pelvis', 'h0R']), k([-0.42, 0.72, 0.055], [-0.32, 0.60, 0.085], 0.075, 0.058, ['pelvis', 'h0R']),
      k([0.27, 0.815, 0], [0.44, 1.0, 0], 0.098 * g, 0.066 * g, ['chest', 'neck1'], { flat: 0.85 }), k([0.44, 1.0, 0], [0.555, 1.155, 0], 0.066 * g, 0.050 * (1 + (g - 1) * 0.5), ['neck1', 'neck2'], { flat: 0.88 }),
      k([-0.485, 0.84, 0], [-0.555, 0.775, 0], 0.026, 0.022, ['pelvis', 'tail0']), k([-0.555, 0.775, 0], [-0.575, 0.70, 0], 0.024, 0.014, 'tail1'),
    ] },
    { blend: 0.022, cell: 0.0085, soft: 0.012, shells: 4, paint: headCoat, cones: [
      k([0.52, 1.105, 0], [0.565, 1.165, 0], 0.050, 0.050, 'neck2', { flat: 0.88 }),
      k([0.575, 1.185, 0], [0.655, 1.168, 0], 0.056, 0.046, 'head', { flat: 0.92 }), k([0.60, 1.140, 0.010], [0.69, 1.118, 0.008], 0.040, 0.026, 'head'),
      k([0.655, 1.158, 0], [0.785, 1.110, 0], 0.040, 0.025, 'head', { flat: 0.86 }), k([0.785, 1.110, 0], [0.803, 1.100, 0], 0.0265, 0.0225, 'head'),
      k([0.70, 1.108, 0], [0.785, 1.083, 0], 0.020, 0.0135, 'head'), k([0.648, 1.192, 0.030], [0.672, 1.186, 0.031], 0.0165, 0.0130, 'head'), k([0.80, 1.112, 0.012], [0.812, 1.106, 0.012], 0.010, 0.009, 'head'),
      ...(stag ? [k([0.585, 1.225, 0.030], [0.580, 1.262, 0.036], 0.016, 0.014, 'head')] : []),
    ] },
    { lone: true, blend: 0.018, cell: 0.0085, soft: 0.014, shells: 3, paint: legCoat, cones: limb(F, true) },
    { lone: true, blend: 0.018, cell: 0.0085, soft: 0.014, shells: 3, paint: legCoat, cones: limb(H, false) },
  ];
  if (stag) {
    // the beam sweeps back, out and forward again, with a tine at the brow and three above it
    const B = [[0.580, 1.255, 0.036], [0.545, 1.34, 0.085], [0.515, 1.45, 0.150], [0.535, 1.56, 0.195], [0.600, 1.655, 0.200]], bone = C('#8d7a5e'), tip = C('#cfc3a8');
    const tine = [[B[0], [0.655, 1.315, 0.060], [0.715, 1.385, 0.062]], [B[2], [0.590, 1.505, 0.150], [0.660, 1.590, 0.135]], [B[3], [0.470, 1.655, 0.215], [0.455, 1.735, 0.205]]];
    parts.push({ lone: true, blend: 0.012, cell: 0.0092, soft: 0.02, shells: 0, cones: [
      ...B.slice(1).map((q, i) => k(B[i], q, 0.0165 - 0.0022 * i, 0.0150 - 0.0022 * i, 'head')), ...tine.flatMap(([a, b, c]) => [k(a, b, 0.0115, 0.0095, 'head'), k(b, c, 0.0095, 0.0060, 'head')]),
    ], paint: (p, n, o) => { o.kind = HARD; o.len = 0; mix(o.col, bone, tip, smoothstep(1.5, 1.72, p[1]) + 0.5 * smoothstep(0.66, 0.72, p[0])); o.col.multiplyScalar(0.8 + 0.35 * speck(p, 60, 2)); } });
  }
  const earBack = C('#827c76'), earIn = C('#cfc4b4');
  return {
    bones, parts, hair: 190, size: 1, eyes: [{ at: [0.665, 1.172, 0.0385], r: 0.0135, bone: 'eyes' }],
    leaves: [{ base: [0.568, 1.215, 0.040], dir: [-0.22, 0.62, 0.76], face: [0.85, 0.15, 0.35], len: 0.165, wide: 0.078, cup: 0.55, thick: 0.006, bone: 'earR', fur: 0.009, shells: 3, paint: (u, x, f, c) => mix(c, f > 0 ? earIn : earBack, f > 0 ? earBack : dark, f > 0 ? smoothstep(0.65, 1, Math.abs(x)) * 0.7 + 0.3 * (1 - u) : smoothstep(0.8, 1, u)) }],
    legs: { f: F, h: H },
    graze: [-1.62, -0.28, 0.80], stoop: 0.23,   // how the neck bends down to the snow, and how far the shoulders drop
    // how it moves: strides in metres at a walk and a trot, how high the feet are lifted
    gait: { walk: 1.15, trot: 2.0, lift: 0.11, sink: 0.055, trotAt: 1.9 },
  };
}

/* ---- the fox ----
   Long and low: its body, with the fur, is about as deep as the legs show below it, and it is half
   as long again as it is high. */
export function fox() {
  const HX = -0.012, HY = -0.050;   // the head is shaped by itself, and set this much farther back and down
  const F = [[0.150, 0.262, 0.040], [0.136, 0.168, 0.043], [0.161, 0.077, 0.037], [0.161, 0.022, 0.036]];
  const H = [[-0.183, 0.258, 0.036], [-0.120, 0.172, 0.048], [-0.226, 0.098, 0.040], [-0.206, 0.022, 0.037]];
  const bones = skeleton({
    hip: [-0.17, 0.262, 0], mid: [-0.02, 0.270, 0], chest: [0.08, 0.264, 0], neck1: [0.165, 0.282, 0], neck2: [0.232, 0.335, 0], head: [0.300 + HX, 0.428 + HY, 0],
    eye: [0.371 + HX, 0.446 + HY], ear: [0.300 + HX, 0.476 + HY, 0.030], tail: [[-0.25, 0.276, 0], [-0.35, 0.252, 0], [-0.46, 0.228, 0], [-0.57, 0.214, 0]], legs: { f: F, h: H },
  });
  const orange = C('#c78a58'), rust = C('#a3683f'), grey = C('#a89482'), white = C('#efe8dc'), black = C('#120d0b'), cream = C('#dcc4a4');
  const coat = (p, n, o) => {
    const [x, y, z] = p;
    mix(o.col, orange, rust, 0.9 * smoothstep(0.35, 0.95, n[1]) * smoothstep(0.25, 0.31, y) + 0.12 * speck(p, 22, 4));
    o.col.lerp(grey, 0.38 * smoothstep(-0.02, -0.2, x) * smoothstep(0.9, 0.2, n[1]) * (0.6 + 0.5 * speck(p, 30, 8)));
    // white from the throat down the chest, fading along the belly
    o.col.lerp(white, 0.95 * smoothstep(0.35, 0.75, -n[1] * 0.75 + n[0] * 0.75 - 6 * Math.max(0, Math.abs(z) - 0.028)) * smoothstep(0.08, 0.17, x) + 0.6 * smoothstep(0.45, 0.9, -n[1]) * smoothstep(0.2, -0.1, x));
    o.len = 0.034 + 0.016 * smoothstep(0.08, 0.2, x) - 0.010 * smoothstep(0.2, 0.8, n[1]); o.comb = x > 0.17 ? [-0.8, -0.8, 0] : [-1, -0.35, 0];
  };
  const headCoat = (p, n, o) => {
    const x = p[0] - HX, y = p[1] - HY, z = p[2], side = Math.abs(z);
    mix(o.col, orange, rust, 0.45 * smoothstep(0.4, 1, n[1]) * smoothstep(0.40, 0.33, x));
    // white cheeks, lips and chin, a dark line from the eye down the muzzle, a black nose
    const low = 0.4335 - 0.17 * (x - 0.33);
    o.col.lerp(white, 0.95 * smoothstep(low + 0.004, low - 0.007, y) * smoothstep(0.285, 0.31, x));
    const e = Math.hypot(x - 0.371, y - 0.446);
    o.col.lerp(black, 0.85 * smoothstep(0.0115, 0.0075, e) * smoothstep(0.012, 0.02, side));
    o.col.lerp(black, 0.45 * smoothstep(0.008, 0.002, Math.abs(y - (0.438 - 0.22 * (x - 0.385)))) * smoothstep(0.378, 0.392, x) * smoothstep(0.425, 0.405, x));
    o.len = x > 0.36 ? 0.0045 : 0.006 + 0.026 * smoothstep(0.350, 0.30, x); o.comb = [-1, -0.25, z > 0 ? 0.4 : -0.4];
    if (x > 0.4365) { o.kind = HARD; o.col.copy(black); o.len = 0; }
    if (x < 0.285) { coat(p, n, o); o.len = 0.036; }
  };
  const legCoat = (fore) => (p, n, o) => {
    const y = p[1], top = fore ? 0.140 : 0.098;
    mix(o.col, orange, black, 0.94 * smoothstep(top + 0.03, top - 0.03, y + 0.015 * speck(p, 40, 6) + (fore ? 0 : 0.03 * n[0])));
    o.len = 0.0045 + 0.022 * smoothstep(0.09, 0.18, y); o.comb = [-0.35, -1, 0];
  };
  const k = cone, limb = (J, fore) => {
    const [, b, c, d] = J, n = (i) => (fore ? 'f' : 'h') + i + 'R';
    return [
      ...(fore ? [k([0.151, 0.212, 0.042], b, 0.0215, 0.0175, n(0)), k(b, [c[0], c[1] + 0.018, c[2]], 0.0168, 0.0108, n(1)), k([c[0], c[1] + 0.018, c[2]], c, 0.0105, 0.0108, [n(1), n(2)])]
        : [k([-0.146, 0.206, 0.043], b, 0.031, 0.0235, n(0)), k(b, [-0.202, 0.124, 0.042], 0.0215, 0.0118, n(1)), k([-0.202, 0.124, 0.042], c, 0.0118, 0.0105, n(1)), k([-0.176, 0.162, 0.045], [-0.237, 0.110, 0.040], 0.010, 0.0085, n(1)), k([c[0] - 0.006, c[1] + 0.008, c[2]], [c[0], c[1] - 0.012, c[2]], 0.0125, 0.012, [n(1), n(2)])]),
      k(c, d, 0.0098, 0.0095, n(2)), k(d, [d[0] + 0.007, 0.016, d[2]], 0.0105, 0.0118, [n(2), n(3)]), k([d[0] + 0.004, 0.0130, d[2] + 0.004], [d[0] + 0.025, 0.0105, d[2] + 0.004], 0.0125, 0.0095, n(3)), k([d[0] + 0.004, 0.0130, d[2] - 0.004], [d[0] + 0.024, 0.0105, d[2] - 0.004], 0.0125, 0.0095, n(3)),
    ];
  };
  const earIn = C('#d8c6ae'), earBack = C('#14100e');
  return {
    bones, hair: 230, size: 1.14,
    parts: [
      { blend: 0.050, cell: 0.0115, soft: 0.016, shells: 11, paint: coat, cones: [
        // one line from the rump to the nape
        ...tube([[-0.205, 0.264, 0, 0.043, 'pelvis'], [-0.15, 0.270, 0, 0.048, 'pelvis'], [-0.05, 0.272, 0, 0.046, 'spine'], [0.04, 0.264, 0, 0.049, 'spine'], [0.115, 0.258, 0, 0.054, 'chest'], [0.170, 0.279, 0, 0.047, 'chest'], [0.232, 0.334, 0, 0.036, 'neck1'], [0.283, 0.374, 0, 0.033, 'neck2']], { flat: 0.87 }),
        k([0.03, 0.238, 0], [0.125, 0.228, 0], 0.032, 0.037, ['spine', 'chest'], { flat: 0.85 }),
        k([0.125, 0.280, 0.028], [0.155, 0.216, 0.039], 0.026, 0.025, ['chest', 'f0R']), k([0.155, 0.214, 0.040], [0.140, 0.184, 0.043], 0.024, 0.019, 'f0R'), k([-0.188, 0.256, 0.029], [-0.133, 0.190, 0.044], 0.038, 0.028, ['pelvis', 'h0R']),
      ] },
      { blend: 0.013, cell: 0.0062, soft: 0.008, shells: 8, paint: headCoat, cones: [
        ...[k([0.275, 0.408, 0], [0.297, 0.427, 0], 0.043, 0.041, 'neck2'), k([0.308, 0.444, 0], [0.342, 0.441, 0], 0.041, 0.035, 'head'), k([0.314, 0.420, 0.024], [0.336, 0.418, 0.022], 0.027, 0.020, 'head'),
        k([0.352, 0.434, 0], [0.427, 0.4165, 0], 0.0235, 0.0112, 'head', { flat: 0.95 }), k([0.427, 0.4165, 0], [0.4405, 0.4155, 0], 0.0108, 0.0085, 'head'), k([0.352, 0.4165, 0], [0.418, 0.4045, 0], 0.0145, 0.0075, 'head'), k([0.360, 0.457, 0.018], [0.374, 0.453, 0.019], 0.0095, 0.0075, 'head')].map((q) => ({ ...q, a: [q.a[0] + HX, q.a[1] + HY, q.a[2]], b: [q.b[0] + HX, q.b[1] + HY, q.b[2]] })),
      ] },
      { lone: true, blend: 0.010, cell: 0.0062, soft: 0.008, shells: 4, paint: legCoat(true), cones: limb(F, true) },
      { lone: true, blend: 0.010, cell: 0.0062, soft: 0.008, shells: 4, paint: legCoat(false), cones: limb(H, false) },
      { blend: 0.03, cell: 0.0125, soft: 0.03, shells: 11, cones: [
...tube([[-0.225, 0.274, 0, 0.016, 'pelvis'], [-0.35, 0.252, 0, 0.025, 'tail0'], [-0.46, 0.228, 0, 0.034, 'tail1'], [-0.57, 0.214, 0, 0.033, 'tail2'], [-0.665, 0.208, 0, 0.009, 'tail3']]),
      ], paint: (p, n, o) => {
        const x = p[0] + 0.012 * speck(p, 30, 7);
        mix(o.col, orange, rust, 0.6 * smoothstep(0, 1, n[1])); o.col.lerp(black, 0.35 * smoothstep(0.1, 0.9, speck(p, 26, 9) + 0.3 * n[1])); o.col.lerp(cream, 0.3 * smoothstep(0.2, 0.9, -n[1]));
        o.col.lerp(white, 0.97 * smoothstep(-0.555, -0.585, x));
        o.len = (0.024 + 0.032 * smoothstep(-0.27, -0.42, p[0])) * (1 - 0.55 * smoothstep(-0.60, -0.67, p[0])); o.comb = [-1, -0.05, 0];
      } },
    ],
    eyes: [{ at: [0.3745 + HX, 0.4455 + HY, 0.0215], r: 0.0068, bone: 'eyes', col: '#5a3208' }],
    leaves: [{ base: [0.302 + HX, 0.470 + HY, 0.027], dir: [-0.10, 0.95, 0.30], face: [0.93, 0.10, 0.36], len: 0.088, wide: 0.060, cup: 0.65, thick: 0.005, bone: 'earR', fur: 0.006, shells: 4, shape: (u) => (1 - u) ** 0.72 * (0.85 + 0.35 * u), paint: (u, x, f, c) => { if (f > 0) mix(c, earIn, orange, 0.7 * smoothstep(0.7, 1, Math.abs(x)) + 0.2 * u); else mix(c, orange, earBack, smoothstep(0.12, 0.35, u)); } }],
    legs: { f: F, h: H },
    // It goes with its head low and the brush hanging, the tip turned up a little; the faster, the
    // straighter behind it. The strides are such that at a walk and at a trot each hind foot comes
    // down in the print of the forefoot, and the feet are set almost in one line.
    neckLow: 0.60, tail: (n, go, kind, sit) => (kind === 'run' ? [-0.10, -0.02, 0, 0] : kind === 'trot' ? [0.26, 0.04, -0.05, -0.07] : [0.34, 0.10, -0.12, -0.24])[n] - 0.3 * sit * (n === 0 ? 1 : 0),
    gait: { walk: 0.46, trot: 0.78, run: 1.34, lift: 0.042, sink: 0.022, trotAt: 1.1, runAt: 2.3, narrow: 0.6, slide: 0.24 },
  };
}

/* ---- a mountain hare, white for the winter but for the tips of its ears ----
   Lean and long in the leg, the hind ones half as long again as the fore. */
export function hare() {
  const F = [[0.085, 0.180, 0.026], [0.056, 0.116, 0.030], [0.090, 0.052, 0.027], [0.092, 0.014, 0.026]];
  const H = [[-0.085, 0.180, 0.034], [-0.004, 0.110, 0.050], [-0.136, 0.050, 0.043], [-0.036, 0.014, 0.045]];
  const bones = skeleton({
    hip: [-0.09, 0.186, 0], mid: [-0.02, 0.200, 0], chest: [0.05, 0.190, 0], neck1: [0.100, 0.202, 0], neck2: [0.128, 0.232, 0], head: [0.148, 0.258, 0],
    eye: [0.185, 0.269], ear: [0.148, 0.288, 0.016], tail: [[-0.160, 0.182, 0], [-0.180, 0.187, 0]], legs: { f: F, h: H },
  });
  const white = C('#fbfbfb'), warm = C('#d8d2ca'), black = C('#14110f'), k = cone;
  const coat = (len) => (p, n, o) => { mix(o.col, white, warm, 0.22 + 0.25 * speck(p, 26, 3) + 0.25 * smoothstep(0.3, 1, n[1])); o.len = len; o.comb = [-1, -0.4, 0]; };
  const limb = (J, fore) => {
    const [, b, c, d] = J, n = (i) => (fore ? 'f' : 'h') + i + 'R';
    return fore ? [k([0.077, 0.156, 0.029], b, 0.0200, 0.0155, n(0)), k(b, c, 0.0145, 0.0105, n(1)), k(c, d, 0.0100, 0.0105, n(2)), k(d, [d[0] + 0.018, 0.0105, d[2]], 0.0115, 0.0095, n(3))]
      : [k([-0.046, 0.150, 0.045], b, 0.036, 0.0245, n(0)), k(b, c, 0.0225, 0.0125, n(1)), k(c, d, 0.0130, 0.0135, n(2)), k(d, [d[0] + 0.034, 0.0115, d[2]], 0.0135, 0.0100, n(3))];
  };
  return {
    bones, hair: 280, size: 1.12,
    parts: [
      { blend: 0.034, cell: 0.0095, soft: 0.012, shells: 7, paint: coat(0.017), cones: [
        k([-0.112, 0.170, 0.014], [-0.075, 0.179, 0.018], 0.051, 0.053, 'pelvis'), k([-0.09, 0.188, 0], [-0.02, 0.197, 0], 0.051, 0.049, ['pelvis', 'spine']), k([-0.02, 0.195, 0], [0.065, 0.180, 0], 0.049, 0.042, ['spine', 'chest']), k([-0.06, 0.150, 0], [0.05, 0.150, 0], 0.030, 0.031, ['spine', 'chest']),
        k([0.085, 0.164, 0], [0.105, 0.184, 0], 0.033, 0.033, 'chest'), k([0.070, 0.180, 0.018], [0.072, 0.142, 0.028], 0.024, 0.019, ['chest', 'f0R']), k([-0.085, 0.174, 0.030], [-0.016, 0.122, 0.047], 0.047, 0.029, ['pelvis', 'h0R']),
        k([0.095, 0.192, 0], [0.128, 0.230, 0], 0.034, 0.029, ['chest', 'neck1']), k([0.128, 0.230, 0], [0.146, 0.250, 0], 0.028, 0.027, 'neck2'), k([-0.162, 0.180, 0], [-0.182, 0.191, 0], 0.020, 0.018, 'tail0'),
      ] },
      { blend: 0.012, cell: 0.0055, soft: 0.007, shells: 4, cones: [
        k([0.138, 0.244, 0], [0.146, 0.252, 0], 0.027, 0.026, 'neck2'), k([0.152, 0.262, 0], [0.182, 0.258, 0], 0.029, 0.0235, 'head', { flat: 0.88 }), k([0.182, 0.256, 0], [0.212, 0.245, 0], 0.0215, 0.0150, 'head', { flat: 0.9 }), k([0.196, 0.240, 0.006], [0.208, 0.238, 0.005], 0.011, 0.009, 'head'),
      ], paint: (p, n, o) => { coat(0.007)(p, n, o); const e = Math.hypot(p[0] - 0.185, p[1] - 0.269); o.col.lerp(black, 0.6 * smoothstep(0.0125, 0.009, e) * smoothstep(0.008, 0.014, Math.abs(p[2]))); if (p[0] > 0.224 && n[1] > -0.3) o.col.lerp(black, 0.7); if (p[0] < 0.15) o.len = 0.013; } },
      { lone: true, blend: 0.010, cell: 0.0060, soft: 0.007, shells: 4, paint: coat(0.007), cones: limb(F, true) }, { lone: true, blend: 0.010, cell: 0.0060, soft: 0.007, shells: 4, paint: coat(0.008), cones: limb(H, false) },
    ],
    eyes: [{ at: [0.186, 0.269, 0.0185], r: 0.0082, bone: 'eyes', col: '#150c06' }],
    leaves: [{ base: [0.146, 0.280, 0.013], dir: [-0.42, 0.88, 0.20], face: [0.55, 0.20, 0.80], len: 0.108, wide: 0.034, cup: 0.75, thick: 0.004, bone: 'earR', fur: 0.005, shells: 3, paint: (u, x, f, c) => { mix(c, white, warm, f > 0 ? 0.6 : 0.2); c.lerp(black, 0.96 * smoothstep(0.76, 0.84, u)); } }],
    legs: { f: F, h: H }, gait: { lift: 0.07, sink: 0.02, trotAt: 0, bound: true, narrow: 0.6, wide: 0.3, slide: 0.3 },
  };
}

/* ---- the owl: a snowy owl, round and downy, barred on its back. It stands on y = 0 ----
   From behind, a round head sits on broad shoulders, and the folded wings cover the back, meet
   along the middle and cross over a short, blunt tail. */
export function owl() {
  const EYE_AT = [0.0735, 0.374, 0.0425];
  const pairs = (n, [x, y, z], parent) => [[n + 'R', [x, y, z], parent[1] ? parent[0] + 'R' : parent[0]], [n + 'L', [x, y, -z], parent[1] ? parent[0] + 'L' : parent[0]]];
  const bones = [['body', [0, 0.05, 0]], ['head', [0.0, 0.300, 0], 'body'], ['eyes', [0.082, 0.374, 0], 'head'], ['tail', [-0.085, 0.07, 0], 'body'], ...pairs('foot', [0.018, 0.045, 0.040], ['body']), ...pairs('fold', [-0.005, 0.285, 0.080], ['body']),
    // the open wing: shoulder, elbow and wrist
    ...pairs('wing', [-0.005, 0.275, 0.045], ['body']), ...pairs('fore', [-0.020, 0.275, 0.170], ['wing', 1]), ...pairs('hand', [0.030, 0.275, 0.320], ['fore', 1]), ...pairs('lid', EYE_AT, ['head'])].map(([name, at, parent]) => ({ name, at, parent }));
  const ix = (n) => bones.findIndex((b) => b.name === n);
  const white = C('#f3f4f6'), grey = C('#c9ccd2'), cream = C('#e6dfd2'), dark = C('#3a3634'), black = C('#0d0b0a'), k = cone;
  // short bars in staggered rows, u and v metres across and up; `many` of the places for one have one
  const flecks = (u, v, many, seed, du = 0.030, dv = 0.026, w = 0.0068, h = 0.0085) => {
    const j = Math.floor(v / dv), x = u / du + (j & 1) * 0.5, i = Math.floor(x), r = (n) => hash2(i * 5 + n, j, seed);
    if (r(0) > many) return 0;
    return smoothstep(1, 0.55, Math.hypot((x - i - 0.5 - 0.3 * (r(1) - 0.5)) * du / w, (v / dv - j - 0.5 - 0.3 * (r(2) - 0.5)) * dv / h));
  };
  const bars = (u, v, many, seed) => flecks(u, v, many, seed, 0.0235, 0.0205, 0.0088, 0.0050);
  // the edges of the feathers, lying over each other in rows like tiles
  const tiles = (u, v) => { const j = Math.floor(v / 0.0205), x = u / 0.0235 + (j & 1) * 0.5, c = x - Math.floor(x) - 0.5, e = v / 0.0205 - j - 1.4 * c * c; return smoothstep(0.42, 0.0, Math.abs(e)); };
  const down = (p, o) => mix(o.col, white, grey, 0.22 + 0.30 * speck(p, 16, 5));
  return {
    bones, hair: 230, size: 1.14,
    parts: [
      { blend: 0.040, cell: 0.0088, soft: 0.02, shells: 9, cones: [
        ...tube([[0.014, 0.115, 0, 0.084, 'body'], [0.014, 0.165, 0, 0.100, 'body'], [0.008, 0.225, 0, 0.106, 'body'], [-0.004, 0.283, 0, 0.096, 'body'], [-0.008, 0.330, 0, 0.074, 'body']], { flat: 1.12 }), k([0.018, 0.085, 0.036], [0.020, 0.052, 0.040], 0.034, 0.022, 'body'),
        k([-0.040, 0.285, 0], [-0.094, 0.105, 0], 0.054, 0.040, 'body'), k([-0.030, 0.345, 0], [-0.042, 0.285, 0], 0.064, 0.060, 'body', { flat: 1.15 }),   // the mantle, between the wings
        k([-0.045, 0.12, 0], [-0.100, 0.015, 0], 0.052, 0.030, ['body', 'tail'], { flat: 1.3 }), k([-0.100, 0.015, 0], [-0.146, -0.082, 0], 0.017, 0.0125, 'tail', { flat: 3.3 }),
      ], paint: (p, n, o) => {
        const [x, y, z] = p, back = smoothstep(0.25, -0.35, n[0]);
        down(p, o);
        const u = Math.atan2(z, 0.02 - x) * 0.125, v = y + 0.25 * x, rows = back * smoothstep(0.315, 0.28, v + 0.02) * smoothstep(0.05, 0.10, y);
        o.col.lerp(grey, 0.75 * rows * tiles(u, v + 0.0085)); o.col.lerp(dark, 0.72 * bars(u, v, 0.78 * rows, 5));
        // the faintest bars low on the breast
        o.col.lerp(grey, 0.75 * (1 - back) * smoothstep(0.24, 0.16, y) * smoothstep(0.35, 0.8, Math.sin(y * 240 + 1.5 * speck(p, 20, 6)) * (0.5 + speck(p, 26, 7))));
        o.len = 0.024 - 0.010 * back; o.comb = [-0.12, -1, 0];
        // the tail: two broken bands across it
        if (y < 0.03 && x < -0.07) { o.len = 0.007; o.col.lerp(dark, 0.6 * smoothstep(0.0, -0.02, y) * smoothstep(0.3, 0.8, Math.sin((y - 0.35 * x) * 190 + 2)) * smoothstep(0.30, 0.55, speck(p, 34, 8) + 0.25)); }
      } },
      // The head: wider than it is high and long from front to back, low in the crown, its cheeks
      // full. It runs into the shoulders without a neck. In front the brow slopes down between the
      // eyes to a feathered muzzle, and the hooked beak comes out of that.
      { blend: 0.030, cell: 0.0070, soft: 0.01, shells: 7, cones: [
        k([-0.018, 0.364, 0], [0.014, 0.366, 0], 0.079, 0.073, 'head', { flat: 1.18 }), k([-0.016, 0.340, 0], [-0.014, 0.300, 0], 0.082, 0.084, 'head', { flat: 1.15 }),
        k([0.012, 0.340, 0.034], [0.022, 0.328, 0.028], 0.056, 0.048, 'head'),                 // the cheeks
        k([0.036, 0.374, 0.038], [0.038, 0.360, 0.036], 0.0400, 0.0400, 'head'),               // the flat of the face about each eye
        k([0.050, 0.390, 0.016], [0.044, 0.394, 0.046], 0.0230, 0.0170, 'head'),               // the brow
        k([0.052, 0.384, 0], [0.0965, 0.359, 0], 0.0270, 0.0165, 'head'), k([0.070, 0.352, 0.010], [0.088, 0.344, 0.009], 0.0190, 0.0130, 'head'),   // the muzzle
      ], paint: (p, n, o) => {
        const [x, y, z] = p, a = Math.abs(z), eye = Math.hypot((y - 0.374) * 1.05, a - 0.0425);
        down(p, o);
        // dark flecks over the crown and down the nape
        const top = smoothstep(0.385, 0.425, y) * smoothstep(0.075, 0.045, x);
        o.col.lerp(dark, 0.95 * top * flecks(z, x, 0.75, 9, 0.0200, 0.0220, 0.0066, 0.0092) + 0.9 * (1 - top) * smoothstep(0.02, -0.02, x) * smoothstep(0.31, 0.34, y) * flecks(Math.atan2(z, 0.01 - x) * 0.09, y, 0.6, 9, 0.0235, 0.0215, 0.0070, 0.0080));
        // round each eye the feathers lie short and fan outward, inside a soft grey rim
        const face = smoothstep(0.015, 0.045, x), nose = Math.hypot((y - 0.352) * 0.8, a * 1.3);
        o.col.lerp(grey, 0.5 * face * smoothstep(0.046, 0.054, eye) * smoothstep(0.066, 0.058, eye));
        o.col.lerp(dark, 0.8 * face * smoothstep(0.0188, 0.0162, eye));
        o.len = 0.013 - 0.007 * face * smoothstep(0.050, 0.020, eye) - 0.006 * smoothstep(0.38, 0.42, y) - 0.004 * smoothstep(0.02, -0.02, x); if (x > 0.075) o.len = lerp(o.len, 0.011, smoothstep(0.03, 0.02, nose));
        if (eye < 0.0178) o.len = 0;
        o.comb = [-0.8 + 0.5 * face, (y - 0.374) * 9 * face - 0.5, (z - Math.sign(z) * 0.0425) * 9 * face];
        if (face > 0 && nose < 0.035) { const q = smoothstep(0.035, 0.02, nose) * smoothstep(0.06, 0.075, x); o.comb = o.comb.map((c, i) => c * (1 - q) + [0.9, -0.55, Math.sign(z) * 0.5][i] * q); }   // the bristles lie forward, about the beak
      } },
      // the beak: black, hooked, with a ridge down it
      { blend: 0.005, cell: 0.0024, soft: 0.004, shells: 0, cones: [
        ...tube([[0.102, 0.363, 0, 0.0085, 'head'], [0.1160, 0.357, 0, 0.0080, 'head'], [0.1240, 0.347, 0, 0.0062, 'head'], [0.1250, 0.336, 0, 0.0040, 'head'], [0.1215, 0.327, 0, 0.0017, 'head']], { flat: 0.92 }),
        k([0.104, 0.348, 0], [0.1165, 0.339, 0], 0.0080, 0.0042, 'head', { flat: 1.0 }),
      ], paint: (p, n, o) => { o.kind = HARD; mix(o.col, black, dark, 0.35 * smoothstep(0.355, 0.366, p[1])); o.len = 0; } },
      // The folded wing: the shoulder and the long feathers down the side, and the ones that lie
      // over the back. Its tip crosses the root of the tail.
      { lone: true, blend: 0.034, cell: 0.0054, soft: 0.02, shells: 5, cones: [
        ...tube([[0.018, 0.268, 0.092, 0.040, 'foldR'], [-0.006, 0.215, 0.112, 0.055, 'foldR'], [-0.046, 0.130, 0.096, 0.052, 'foldR'], [-0.092, 0.040, 0.054, 0.034, 'foldR'], [-0.132, -0.044, 0.014, 0.012, 'foldR']], { flat: 0.6 }),
        ...tube([[-0.036, 0.282, 0.050, 0.046, 'foldR'], [-0.066, 0.215, 0.050, 0.056, 'foldR'], [-0.086, 0.130, 0.040, 0.052, 'foldR'], [-0.110, 0.045, 0.024, 0.034, 'foldR'], [-0.134, -0.030, 0.012, 0.013, 'foldR']], { flat: 1.0 }),
      ], paint: (p, n, o) => {
        down(p, o);
        const low = smoothstep(0.12, 0.03, p[1]);   // the long flight feathers, banded
        const u = Math.atan2(p[2], 0.02 - p[0]) * 0.125, v = p[1] + 0.25 * p[0], rows = smoothstep(0.315, 0.28, p[1]);
        o.col.lerp(grey, 0.75 * rows * (1 - low) * tiles(u, v + 0.0085));
        o.col.lerp(dark, 0.85 * (1 - low) * bars(u, v, 0.8 * rows, 5) + 0.5 * low * smoothstep(0.3, 0.8, Math.sin(v * 250)) * smoothstep(0.3, 0.6, speck(p, 34, 4) + 0.15));
        o.col.lerp(grey, 0.6 * low * smoothstep(0.4, 1, Math.sin(u * 620)));   // and lying side by side
        o.len = 0.008 - 0.004 * low; o.comb = [-0.4, -1, 0];
      } },
      // feet feathered to the claws
      { lone: true, blend: 0.010, cell: 0.0052, soft: 0.02, shells: 6, cones: [k([0.020, 0.050, 0.040], [0.022, 0.020, 0.040], 0.0190, 0.0165, 'footR'), ...[[0.060, 0.026], [0.064, 0.046], [-0.014, 0.040]].map(([x, z]) => k([0.022, 0.014, 0.040], [x, 0.006, z], 0.0120, 0.0062, 'footR'))], paint: (p, n, o) => { mix(o.col, white, cream, 0.35); o.len = 0.013; o.comb = [0.5, -0.6, 0]; if (p[0] > 0.061 || p[0] < -0.013) { o.kind = HARD; o.col.copy(black); o.len = 0; } } },
    ],
    // Its eyes are not large for its head, and seldom wide open: the upper lid lies almost straight
    // across them.
    eyes: [{ at: EYE_AT, r: 0.0168, bone: 'eyes', col: '#eba51b', look: [1, 0, 0.42], pupil: 0.84, lid: 'lidR', lidCol: '#dfe1e5' }],
    // The open wings, hidden inside the body until it flies: broad to the wrist, where the front edge
    // comes farthest forward, then narrowing to a blunt, fingered tip.
    leaves: [{ base: [-0.055, 0.275, 0.030], dir: [0, 0, 1], face: [0, 1, 0], len: 0.62, wide: 0.27, cup: -0.13, thick: 0.013, bow: 0, along: 38, across: 15, fur: 0.006, shells: 3,
      bones: (u) => { const e = smoothstep(0.15, 0.33, u), w = smoothstep(0.38, 0.60, u); return [[ix('wingR'), 1 - e], [ix('foreR'), e * (1 - w)], [ix('handR'), e * w]]; },
      skew: (u) => -0.045 * Math.sin(Math.PI * Math.min(1, u / 0.92)) + 0.055 * smoothstep(0.62, 1, u),
      shape: (u) => (0.52 + 0.48 * Math.sqrt(Math.min(1, u / 0.17))) * (0.80 + 0.20 * Math.sin(Math.PI * Math.min(1, u / 0.62)) - 0.16 * smoothstep(0.55, 0.8, u)) * (u < 0.74 ? 1 : (1 - 0.86 * ((u - 0.74) / 0.26) ** 2.4) * (0.87 + 0.13 * Math.cos((u - 0.74) * 110))),
      paint: (u, x, f, c) => {
        mix(c, white, grey, f > 0 ? 0.2 + 0.2 * Math.sin(u * 40 + x * 5) : 0.45);
        if (f > 0) c.lerp(dark, 0.75 * flecks(u * 0.62, x * 0.13 + 0.2, 0.55, 13, 0.040, 0.034, 0.0075, 0.0085));
        c.lerp(dark, (f > 0 ? 0.7 : 0.35) * smoothstep(0.80, 0.95, u) * smoothstep(0.2, 0.8, Math.sin(u * 95 + x)));   // barred at the tip
      } }],
  };
}
