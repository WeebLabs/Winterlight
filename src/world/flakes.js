import * as THREE from 'three';
import { rng, TAU } from '../util.js';

/*
  Drawings of snowflakes, sixteen to a texture. What falls from the sky is mostly not the neat
  six-armed star but a clump: many small crystals that met on the way down and stuck together,
  ragged and see-through at the edges. The first CLUMPS cells are those, and the rest are single
  crystals, for the odd one that passes close by.

  Red holds the flake in focus and green the same flake out of focus.
*/
export const CELLS = 4, CLUMPS = 12;
const PX = 128;

// one arm-and-branch crystal of radius R about the origin
function crystal(g, r, R, w) {
  const at = [0.3, 0.45, 0.6, 0.74, 0.87].filter(() => r() < 0.8), len = 0.28 + 0.22 * r(), core = 0.1 + 0.16 * r();
  g.lineCap = 'round';
  for (let k = 0; k < 6; k++) {
    g.save();
    g.rotate((k / 6) * TAU);
    g.lineWidth = w;
    g.beginPath(); g.moveTo(0, 0); g.lineTo(R * (0.93 + 0.07 * r()), 0); g.stroke();
    g.lineWidth = w * 0.72;
    for (const t of at) for (const s of [-1, 1]) {
      if (r() < 0.08) continue;
      const l = R * len * (1.15 - t) * 1.25;
      g.beginPath(); g.moveTo(R * t, 0); g.lineTo(R * t + l * 0.5, s * l * 0.87); g.stroke();
    }
    g.restore();
  }
  g.beginPath();
  for (let k = 0; k < 6; k++) g.lineTo(R * core * Math.cos((k / 6) * TAU), R * core * Math.sin((k / 6) * TAU));
  g.closePath(); g.fill();
}

function clump(g, r) {
  // each crystal catches on one already there, which gives the straggling outline
  const n = 7 + Math.floor(r() * 9), c = [{ x: 0, y: 0, R: 12 + 7 * r() }];
  while (c.length < n) {
    const on = c[Math.floor(r() * c.length)], a = r() * TAU, R = 7 + 11 * r(), d = (on.R + R) * (0.4 + 0.25 * r());
    c.push({ x: on.x + Math.cos(a) * d, y: on.y + Math.sin(a) * d, R });
  }
  const lo = (k) => Math.min(...c.map((q) => q[k] - q.R)), hi = (k) => Math.max(...c.map((q) => q[k] + q.R));
  const cx = (lo('x') + hi('x')) / 2, cy = (lo('y') + hi('y')) / 2, fit = (PX * 0.45) / Math.max(...c.map((q) => Math.hypot(q.x - cx, q.y - cy) + q.R));
  g.scale(fit, fit);
  for (const q of c) {
    g.save();
    g.translate(q.x - cx, q.y - cy);
    g.rotate(r() * TAU);
    g.scale(1, 0.35 + 0.65 * r());
    g.globalAlpha = 0.3;   // fine rime that fills in between the arms
    g.beginPath();
    for (let k = 0; k < 9; k++) { const a = (k / 9) * TAU, d = q.R * (0.45 + 0.35 * r()); g.lineTo(Math.cos(a) * d, Math.sin(a) * d); }
    g.closePath(); g.fill();
    g.globalAlpha = 0.45 + 0.4 * r();
    crystal(g, r, q.R, 1.7 / fit);
    g.restore();
  }
}

// three box blurs of radius k along both axes, within one cell: close to a Gaussian
function blur(a, k) {
  let b = new Float32Array(a.length);
  for (let pass = 0; pass < 6; pass++) {
    const [dx, dy] = pass % 2 ? [PX, 1] : [1, PX];
    for (let j = 0; j < PX; j++) {
      let sum = 0;
      for (let i = -k; i < PX; i++) {
        if (i + k < PX) sum += a[j * dy + (i + k) * dx];
        if (i - k - 1 >= 0) sum -= a[j * dy + (i - k - 1) * dx];
        if (i >= 0) b[j * dy + i * dx] = sum / (2 * k + 1);
      }
    }
    [a, b] = [b, a];
  }
  return a;
}

export function makeFlakeTexture() {
  const W = PX * CELLS, out = new Uint8Array(W * W * 4), r = rng(2412);
  const cv = document.createElement('canvas');
  cv.width = cv.height = PX;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.fillStyle = g.strokeStyle = '#fff';
  for (let c = 0; c < CELLS * CELLS; c++) {
    g.clearRect(0, 0, PX, PX);
    g.save();
    g.translate(PX / 2, PX / 2);
    if (c < CLUMPS) clump(g, r); else { g.globalAlpha = 0.9; crystal(g, r, PX * 0.45, 3.4); }
    g.restore();
    const d = g.getImageData(0, 0, PX, PX).data, a = new Float32Array(PX * PX);
    for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
    // out of focus: shrunk to leave room for the blur inside the cell
    const s = new Float32Array(PX * PX);
    for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
      const u = Math.round((x - PX / 2) * 1.55 + PX / 2), v = Math.round((y - PX / 2) * 1.55 + PX / 2);
      if (u >= 0 && v >= 0 && u < PX && v < PX) s[y * PX + x] = a[v * PX + u];
    }
    const f = blur(s, 5), x0 = (c % CELLS) * PX, y0 = Math.floor(c / CELLS) * PX;
    for (let y = 0; y < PX; y++) for (let x = 0; x < PX; x++) {
      const o = ((y0 + y) * W + x0 + x) * 4, i = y * PX + x;
      out[o] = a[i]; out[o + 1] = f[i]; out[o + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(out, W, W);
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
