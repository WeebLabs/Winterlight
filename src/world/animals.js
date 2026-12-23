import * as THREE from 'three';
import { cone, tube, HARD } from './beast.js';
import { hash2, noise2, smoothstep, clamp } from '../util.js';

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

/* ---- the fox ---- */
export function fox() {
  const F = [[0.150, 0.315, 0.038], [0.143, 0.205, 0.042], [0.166, 0.088, 0.037], [0.166, 0.022, 0.036]];
  const H = [[-0.185, 0.310, 0.035], [-0.125, 0.212, 0.046], [-0.232, 0.120, 0.039], [-0.212, 0.022, 0.037]];
  const bones = skeleton({
    hip: [-0.17, 0.31, 0], mid: [-0.02, 0.31, 0], chest: [0.08, 0.31, 0], neck1: [0.17, 0.33, 0], neck2: [0.242, 0.385, 0], head: [0.300, 0.428, 0],
    eye: [0.371, 0.446], ear: [0.300, 0.476, 0.030], tail: [[-0.25, 0.325, 0], [-0.35, 0.300, 0], [-0.46, 0.275, 0], [-0.57, 0.262, 0]], legs: { f: F, h: H },
  });
  const orange = C('#c78a58'), rust = C('#a3683f'), grey = C('#a89482'), white = C('#efe8dc'), black = C('#120d0b'), cream = C('#dcc4a4');
  const coat = (p, n, o) => {
    const [x, y, z] = p;
    mix(o.col, orange, rust, 0.9 * smoothstep(0.35, 0.95, n[1]) * smoothstep(0.30, 0.36, y) + 0.12 * speck(p, 22, 4));
    o.col.lerp(grey, 0.38 * smoothstep(-0.02, -0.2, x) * smoothstep(0.9, 0.2, n[1]) * (0.6 + 0.5 * speck(p, 30, 8)));
    // white from the throat down the chest, fading along the belly
    o.col.lerp(white, 0.95 * smoothstep(0.35, 0.75, -n[1] * 0.75 + n[0] * 0.75 - 6 * Math.max(0, Math.abs(z) - 0.028)) * smoothstep(0.08, 0.17, x) + 0.6 * smoothstep(0.45, 0.9, -n[1]) * smoothstep(0.2, -0.1, x));
    o.len = 0.034 + 0.016 * smoothstep(0.08, 0.2, x) - 0.010 * smoothstep(0.2, 0.8, n[1]); o.comb = x > 0.17 ? [-0.8, -0.8, 0] : [-1, -0.35, 0];
  };
  const headCoat = (p, n, o) => {
    const [x, y, z] = p, side = Math.abs(z);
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
    const y = p[1], top = fore ? 0.175 : 0.125;
    mix(o.col, orange, black, 0.94 * smoothstep(top + 0.03, top - 0.03, y + 0.015 * speck(p, 40, 6) + (fore ? 0 : 0.03 * n[0])));
    o.len = 0.0045 + 0.020 * smoothstep(0.12, 0.23, y); o.comb = [-0.35, -1, 0];
  };
  const k = cone, limb = (J, fore) => {
    const [, b, c, d] = J, n = (i) => (fore ? 'f' : 'h') + i + 'R';
    return [
      ...(fore ? [k([0.158, 0.255, 0.041], b, 0.0205, 0.0165, n(0)), k(b, [c[0], c[1] + 0.02, c[2]], 0.0160, 0.0105, n(1)), k([c[0], c[1] + 0.02, c[2]], c, 0.0105, 0.0108, [n(1), n(2)])]
        : [k([-0.148, 0.250, 0.041], b, 0.029, 0.022, n(0)), k(b, [-0.205, 0.15, 0.041], 0.0205, 0.0115, n(1)), k([-0.205, 0.15, 0.041], c, 0.0115, 0.0105, n(1)), k([-0.180, 0.20, 0.043], [-0.243, 0.134, 0.039], 0.010, 0.0085, n(1)), k([c[0] - 0.006, c[1] + 0.008, c[2]], [c[0], c[1] - 0.012, c[2]], 0.0125, 0.012, [n(1), n(2)])]),
      k(c, d, 0.0098, 0.0095, n(2)), k(d, [d[0] + 0.008, 0.018, d[2]], 0.0125, 0.0145, [n(2), n(3)]), k([d[0] + 0.004, 0.0155, d[2] + 0.004], [d[0] + 0.028, 0.0125, d[2] + 0.004], 0.0155, 0.0115, n(3)), k([d[0] + 0.004, 0.0155, d[2] - 0.005], [d[0] + 0.027, 0.0125, d[2] - 0.005], 0.0155, 0.0115, n(3)),
    ];
  };
  const earIn = C('#d8c6ae'), earBack = C('#14100e');
  return {
    bones, hair: 230, size: 1.1,
    parts: [
      { blend: 0.050, cell: 0.0115, soft: 0.016, shells: 11, paint: coat, cones: [
        // one line from the rump to the nape
        ...tube([[-0.205, 0.314, 0, 0.040, 'pelvis'], [-0.15, 0.321, 0, 0.044, 'pelvis'], [-0.05, 0.322, 0, 0.041, 'spine'], [0.05, 0.315, 0, 0.044, 'spine'], [0.12, 0.312, 0, 0.049, 'chest'], [0.178, 0.332, 0, 0.044, 'chest'], [0.242, 0.387, 0, 0.034, 'neck1'], [0.295, 0.424, 0, 0.033, 'neck2']], { flat: 0.88 }),
        k([0.04, 0.292, 0], [0.13, 0.284, 0], 0.028, 0.036, ['spine', 'chest'], { flat: 0.85 }),
        k([0.125, 0.332, 0.026], [0.164, 0.268, 0.036], 0.024, 0.023, ['chest', 'f0R']), k([0.164, 0.265, 0.038], [0.150, 0.228, 0.041], 0.022, 0.018, 'f0R'), k([-0.19, 0.308, 0.027], [-0.138, 0.232, 0.042], 0.033, 0.025, ['pelvis', 'h0R']),
      ] },
      { blend: 0.013, cell: 0.0062, soft: 0.008, shells: 8, paint: headCoat, cones: [
        k([0.275, 0.408, 0], [0.297, 0.427, 0], 0.043, 0.041, 'neck2'), k([0.308, 0.444, 0], [0.342, 0.441, 0], 0.041, 0.035, 'head'), k([0.314, 0.420, 0.024], [0.336, 0.418, 0.022], 0.027, 0.020, 'head'),
        k([0.352, 0.434, 0], [0.427, 0.4165, 0], 0.0235, 0.0112, 'head', { flat: 0.95 }), k([0.427, 0.4165, 0], [0.4405, 0.4155, 0], 0.0108, 0.0085, 'head'), k([0.352, 0.4165, 0], [0.418, 0.4045, 0], 0.0145, 0.0075, 'head'), k([0.360, 0.457, 0.018], [0.374, 0.453, 0.019], 0.0095, 0.0075, 'head'),
      ] },
      { lone: true, blend: 0.010, cell: 0.0062, soft: 0.008, shells: 4, paint: legCoat(true), cones: limb(F, true) },
      { lone: true, blend: 0.010, cell: 0.0062, soft: 0.008, shells: 4, paint: legCoat(false), cones: limb(H, false) },
      { blend: 0.03, cell: 0.0125, soft: 0.03, shells: 11, cones: [
...tube([[-0.225, 0.325, 0, 0.014, 'pelvis'], [-0.35, 0.300, 0, 0.022, 'tail0'], [-0.46, 0.275, 0, 0.031, 'tail1'], [-0.57, 0.262, 0, 0.030, 'tail2'], [-0.665, 0.258, 0, 0.008, 'tail3']]),
      ], paint: (p, n, o) => {
        const x = p[0] + 0.012 * speck(p, 30, 7);
        mix(o.col, orange, rust, 0.6 * smoothstep(0, 1, n[1])); o.col.lerp(black, 0.35 * smoothstep(0.1, 0.9, speck(p, 26, 9) + 0.3 * n[1])); o.col.lerp(cream, 0.3 * smoothstep(0.2, 0.9, -n[1]));
        o.col.lerp(white, 0.97 * smoothstep(-0.555, -0.585, x));
        o.len = (0.024 + 0.032 * smoothstep(-0.27, -0.42, p[0])) * (1 - 0.55 * smoothstep(-0.60, -0.67, p[0])); o.comb = [-1, -0.05, 0];
      } },
    ],
    eyes: [{ at: [0.3745, 0.4455, 0.0215], r: 0.0068, bone: 'eyes', col: '#5a3208' }],
    leaves: [{ base: [0.302, 0.470, 0.027], dir: [-0.10, 0.95, 0.30], face: [0.93, 0.10, 0.36], len: 0.088, wide: 0.060, cup: 0.65, thick: 0.005, bone: 'earR', fur: 0.006, shells: 4, shape: (u) => (1 - u) ** 0.72 * (0.85 + 0.35 * u), paint: (u, x, f, c) => { if (f > 0) mix(c, earIn, orange, 0.7 * smoothstep(0.7, 1, Math.abs(x)) + 0.2 * u); else mix(c, orange, earBack, smoothstep(0.12, 0.35, u)); } }],
    legs: { f: F, h: H }, gait: { walk: 0.62, trot: 0.92, run: 1.55, lift: 0.05, sink: 0.024, trotAt: 1.1, runAt: 2.3 },
  };
}

/* ---- a mountain hare, white for the winter but for the tips of its ears ---- */
export function hare() {
  const F = [[0.085, 0.150, 0.026], [0.062, 0.100, 0.030], [0.092, 0.050, 0.027], [0.094, 0.014, 0.026]];
  const H = [[-0.085, 0.150, 0.034], [-0.010, 0.088, 0.054], [-0.130, 0.040, 0.044], [-0.030, 0.014, 0.046]];
  const bones = skeleton({
    hip: [-0.09, 0.155, 0], mid: [-0.02, 0.170, 0], chest: [0.05, 0.160, 0], neck1: [0.100, 0.170, 0], neck2: [0.128, 0.200, 0], head: [0.148, 0.226, 0],
    eye: [0.185, 0.237], ear: [0.148, 0.256, 0.016], tail: [[-0.165, 0.150, 0], [-0.185, 0.155, 0]], legs: { f: F, h: H },
  });
  const white = C('#fbfbfb'), warm = C('#d8d2ca'), black = C('#14110f'), k = cone;
  const coat = (len) => (p, n, o) => { mix(o.col, white, warm, 0.22 + 0.25 * speck(p, 26, 3) + 0.25 * smoothstep(0.3, 1, n[1])); o.len = len; o.comb = [-1, -0.4, 0]; };
  const limb = (J, fore) => {
    const [, b, c, d] = J, n = (i) => (fore ? 'f' : 'h') + i + 'R';
    return fore ? [k([0.080, 0.125, 0.029], b, 0.020, 0.016, n(0)), k(b, c, 0.0150, 0.0110, n(1)), k(c, d, 0.0105, 0.0110, n(2)), k(d, [d[0] + 0.018, 0.0105, d[2]], 0.0115, 0.0095, n(3))]
      : [k([-0.045, 0.118, 0.050], b, 0.036, 0.026, n(0)), k(b, c, 0.0235, 0.0130, n(1)), k(c, d, 0.0130, 0.0135, n(2)), k(d, [d[0] + 0.034, 0.0115, d[2]], 0.0135, 0.0100, n(3))];
  };
  return {
    bones, hair: 280, size: 1.12,
    parts: [
      { blend: 0.034, cell: 0.0095, soft: 0.012, shells: 7, paint: coat(0.017), cones: [
        k([-0.115, 0.140, 0.016], [-0.075, 0.148, 0.020], 0.058, 0.058, 'pelvis'), k([-0.09, 0.158, 0], [-0.02, 0.166, 0], 0.056, 0.056, ['pelvis', 'spine']), k([-0.02, 0.164, 0], [0.065, 0.146, 0], 0.056, 0.044, ['spine', 'chest']), k([-0.06, 0.108, 0], [0.05, 0.110, 0], 0.034, 0.030, ['spine', 'chest']),
        k([0.085, 0.130, 0], [0.105, 0.150, 0], 0.034, 0.034, 'chest'), k([0.070, 0.150, 0.018], [0.078, 0.115, 0.028], 0.024, 0.020, ['chest', 'f0R']), k([-0.085, 0.142, 0.032], [-0.022, 0.098, 0.052], 0.050, 0.032, ['pelvis', 'h0R']),
        k([0.095, 0.160, 0], [0.128, 0.198, 0], 0.036, 0.031, ['chest', 'neck1']), k([0.128, 0.198, 0], [0.146, 0.218, 0], 0.030, 0.028, 'neck2'), k([-0.170, 0.148, 0], [-0.188, 0.158, 0], 0.020, 0.018, 'tail0'),
      ] },
      { blend: 0.012, cell: 0.0055, soft: 0.007, shells: 4, cones: [
        k([0.138, 0.212, 0], [0.146, 0.220, 0], 0.027, 0.026, 'neck2'), k([0.152, 0.230, 0], [0.182, 0.226, 0], 0.029, 0.0235, 'head', { flat: 0.88 }), k([0.182, 0.224, 0], [0.212, 0.213, 0], 0.0215, 0.0150, 'head', { flat: 0.9 }), k([0.196, 0.208, 0.006], [0.208, 0.206, 0.005], 0.011, 0.009, 'head'),
      ], paint: (p, n, o) => { coat(0.007)(p, n, o); const e = Math.hypot(p[0] - 0.185, p[1] - 0.237); o.col.lerp(black, 0.8 * smoothstep(0.0125, 0.009, e) * smoothstep(0.008, 0.014, Math.abs(p[2]))); if (p[0] > 0.224 && n[1] > -0.3) o.col.lerp(black, 0.7); if (p[0] < 0.15) o.len = 0.013; } },
      { lone: true, blend: 0.010, cell: 0.0060, soft: 0.007, shells: 4, paint: coat(0.007), cones: limb(F, true) }, { lone: true, blend: 0.010, cell: 0.0060, soft: 0.007, shells: 4, paint: coat(0.008), cones: limb(H, false) },
    ],
    eyes: [{ at: [0.186, 0.237, 0.0185], r: 0.0082, bone: 'eyes', col: '#150c06' }],
    leaves: [{ base: [0.146, 0.248, 0.013], dir: [-0.42, 0.88, 0.20], face: [0.55, 0.20, 0.80], len: 0.108, wide: 0.034, cup: 0.75, thick: 0.004, bone: 'earR', fur: 0.005, shells: 3, paint: (u, x, f, c) => { mix(c, white, warm, f > 0 ? 0.6 : 0.2); c.lerp(black, 0.96 * smoothstep(0.76, 0.84, u)); } }],
    legs: { f: F, h: H }, gait: { walk: 0.7, trot: 1.25, lift: 0.06, sink: 0.02, trotAt: 0, bound: true },
  };
}

/* ---- the owl: a snowy owl, round and downy, with a few dark flecks on its back. It stands on y = 0 ---- */
export function owl() {
  const bones = [['body', [0, 0.05, 0]], ['head', [0.0, 0.300, 0], 'body'], ['eyes', [0.082, 0.376, 0], 'head'], ['tail', [-0.085, 0.09, 0], 'body'], ['footR', [0.018, 0.045, 0.040], 'body'], ['footL', [0.018, 0.045, -0.040], 'body'],
    ['foldR', [0.0, 0.27, 0.095], 'body'], ['foldL', [0.0, 0.27, -0.095], 'body'], ['wingR', [0.015, 0.275, 0.06], 'body'], ['wingL', [0.015, 0.275, -0.06], 'body'], ['handR', [0.015, 0.275, 0.30], 'wingR'], ['handL', [0.015, 0.275, -0.30], 'wingL']].map(([name, at, parent]) => ({ name, at, parent }));
  const white = C('#f3f4f6'), grey = C('#c9ccd2'), cream = C('#e6dfd2'), dark = C('#3a3634'), black = C('#0d0b0a'), k = cone;
  // flecks in staggered rows, u and v metres across and up; `many` of the places for one have one
  const flecks = (u, v, many, seed, du = 0.030, dv = 0.026) => {
    const j = Math.floor(v / dv), x = u / du + (j & 1) * 0.5, i = Math.floor(x), h = (n) => hash2(i * 5 + n, j, seed);
    if (h(0) > many) return 0;
    return smoothstep(1, 0.55, Math.hypot((x - i - 0.5 - 0.3 * (h(1) - 0.5)) * du / 0.0068, (v / dv - j - 0.5 - 0.3 * (h(2) - 0.5)) * dv / 0.0085));
  };
  const down = (p, o) => mix(o.col, white, grey, 0.22 + 0.30 * speck(p, 16, 5));
  return {
    bones, hair: 230, size: 1.14,
    parts: [
      { blend: 0.045, cell: 0.0088, soft: 0.02, shells: 9, cones: [
        ...tube([[0.002, 0.125, 0, 0.088, 'body'], [0.006, 0.175, 0, 0.106, 'body'], [0.006, 0.235, 0, 0.106, 'body'], [0.002, 0.300, 0, 0.092, 'body'], [0.000, 0.345, 0, 0.074, 'body']]), k([0.018, 0.085, 0.036], [0.020, 0.052, 0.040], 0.034, 0.022, 'body'), k([-0.05, 0.13, 0], [-0.095, 0.04, 0], 0.054, 0.032, ['body', 'tail'], { flat: 1.2 }), k([-0.095, 0.04, 0], [-0.128, -0.055, 0], 0.024, 0.010, 'tail', { flat: 2.4 }),
      ], paint: (p, n, o) => {
        const [x, y, z] = p, back = smoothstep(0.25, -0.35, n[0]);
        down(p, o);
        o.col.lerp(dark, 0.85 * back * flecks(Math.atan2(z, 0.02 - x) * 0.10, y, 0.42 * smoothstep(0.31, 0.24, y), 3));
        // the faintest bars low on the breast
        o.col.lerp(grey, 0.75 * (1 - back) * smoothstep(0.24, 0.16, y) * smoothstep(0.35, 0.8, Math.sin(y * 240 + 1.5 * speck(p, 20, 6)) * (0.5 + speck(p, 26, 7))));
        if (y < 0.05 && x < -0.06) o.col.lerp(cream, 0.6);
        o.len = 0.024 - 0.008 * back; o.comb = [-0.12, -1, 0];
      } },
      { blend: 0.030, cell: 0.0070, soft: 0.01, shells: 7, cones: [
        ...tube([[0.000, 0.305, 0, 0.082, 'head'], [-0.002, 0.345, 0, 0.086, 'head'], [0.000, 0.374, 0, 0.085, 'head']], { flat: 1.10 }), k([0.044, 0.370, 0.034], [0.046, 0.362, 0.034], 0.039, 0.038, 'head'), k([0.050, 0.338, 0], [0.052, 0.332, 0], 0.032, 0.030, 'head'),
        k([0.082, 0.358, 0], [0.095, 0.341, 0], 0.0085, 0.0034, 'head', { flat: 0.8 }),
      ], paint: (p, n, o) => {
        const [x, y, z] = p, a = Math.abs(z), eye = Math.hypot(y - 0.376, a - 0.038);
        down(p, o);
        o.col.lerp(dark, 0.55 * smoothstep(0.03, -0.01, x) * flecks(Math.atan2(z, 0.01 - x) * 0.08, y + x * 0.4, 0.22, 9));
        // round each eye the feathers lie short and fan outward, inside a soft grey rim
        const face = smoothstep(0.015, 0.045, x);
        o.col.lerp(grey, 0.5 * face * smoothstep(0.046, 0.054, eye) * smoothstep(0.066, 0.058, eye));
        o.col.lerp(dark, 0.8 * face * smoothstep(0.0215, 0.0185, eye));
        o.len = 0.015 - 0.010 * face * smoothstep(0.050, 0.022, eye); o.len *= smoothstep(0.004, 0.022, Math.hypot(y - 0.352, a * 1.2) * face + 0.022 * (1 - face)); if (eye < 0.0205) o.len = 0; o.comb = [-0.8 + 0.5 * face, (y - 0.376) * 9 * face - 0.5, (z - Math.sign(z) * 0.038) * 9 * face];
        if (a < 0.0075 && x > 0.0880 && y < 0.360) { o.kind = HARD; o.col.copy(black); o.len = 0; }
      } },
      { lone: true, blend: 0.02, cell: 0.0062, soft: 0.02, shells: 5, cones: [...tube([[0.012, 0.262, 0.090, 0.034, 'foldR'], [-0.012, 0.200, 0.104, 0.044, 'foldR'], [-0.045, 0.115, 0.090, 0.036, 'foldR'], [-0.092, 0.025, 0.045, 0.012, 'foldR']], { flat: 0.5 })], paint: (p, n, o) => {
        down(p, o); o.col.lerp(dark, 0.9 * flecks(p[0] - p[1] * 0.3, p[1], 0.62 * smoothstep(0.29, 0.25, p[1]), 5)); o.len = 0.010; o.comb = [-0.4, -1, 0];
      } },
      // feet feathered to the claws
      { lone: true, blend: 0.010, cell: 0.0052, soft: 0.02, shells: 6, cones: [k([0.020, 0.050, 0.040], [0.022, 0.020, 0.040], 0.0190, 0.0165, 'footR'), ...[[0.060, 0.026], [0.064, 0.046], [-0.014, 0.040]].map(([x, z]) => k([0.022, 0.014, 0.040], [x, 0.006, z], 0.0120, 0.0062, 'footR'))], paint: (p, n, o) => { mix(o.col, white, cream, 0.35); o.len = 0.013; o.comb = [0.5, -0.6, 0]; if (p[0] > 0.061 || p[0] < -0.013) { o.kind = HARD; o.col.copy(black); o.len = 0; } } },
    ],
    eyes: [{ at: [0.0745, 0.376, 0.0380], r: 0.0195, bone: 'eyes', col: '#ffc21c', look: [1, 0, 0.22], pupil: 0.87 }],
    // the wings, open: hidden inside the body until it flies
    leaves: [{ base: [0.015, 0.275, 0.05], dir: [0, 0, 1], face: [0, 1, 0], len: 0.66, wide: 0.27, cup: -0.10, thick: 0.010, bow: 0, along: 34, across: 15, fur: 0.006, shells: 3, bones: (u) => { const t = smoothstep(0.28, 0.48, u); return [[8, 1 - t], [10, t]]; },
      shape: (u) => (u < 0.7 ? 0.82 + 0.25 * Math.sin(u * 3.2) : (0.99 - ((u - 0.7) / 0.3) ** 2.2 * 0.9) * (0.86 + 0.14 * Math.cos((u - 0.7) * 105))), paint: (u, x, f, c) => { mix(c, white, grey, f > 0 ? 0.2 + 0.2 * Math.sin(u * 40 + x * 5) : 0.45); if (f > 0) c.lerp(dark, 0.8 * flecks(u * 0.66, x * 0.13 + 0.2, 0.5, 13, 0.045, 0.040)); } }],
  };
}
