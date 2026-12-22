import { rng, clamp, lerp, TAU } from './util.js';

/*
  The sounds of the walk, synthesised sample by sample into plain arrays, so there are no sound
  files. Nothing here knows about the page: sound.js plays them.

  Most natural sounds are noise with a shape. Snow underfoot is hundreds of crystals breaking,
  each a tiny click with a pitch; a branch letting go is a hiss of falling grains and a soft
  landing; an iron hook squeaks because it sticks and slips many times a second.
*/

// a band-pass filter (state variable) that can be swept: call it once per sample
function band() {
  let lo = 0, bd = 0;
  return (x, f, q, sr) => {
    const g = Math.tan(Math.PI * Math.min(f, sr * 0.45) / sr), k = 1 / q, a = 1 / (1 + g * (g + k));
    const v1 = a * (bd + g * (x - lo)), v2 = lo + g * v1;
    bd = 2 * v1 - bd; lo = 2 * v2 - lo;
    return v1 * k;
  };
}
// a one-pole low-pass
function low(f, sr) {
  const a = 1 - Math.exp(-TAU * f / sr);
  let y = 0;
  return (x) => (y += a * (x - y));
}
// Scales a sound so its loudest sample is `peak`, and fades its last few milliseconds.
function finish(a, sr, peak) {
  let m = 0;
  for (const v of a) m = Math.max(m, Math.abs(v));
  const n = Math.min(a.length, Math.round(sr * 0.012));
  for (let i = 0; i < a.length; i++) a[i] *= (peak / (m || 1)) * Math.min(1, (a.length - i) / n);
  return a;
}

// Pink noise (equal energy in every octave) that loops without a seam.
export function pink(sr, seconds, seed) {
  const r = rng(seed), n = Math.round(sr * seconds), x = Math.round(sr * 0.5), a = new Float32Array(n + x);
  const b = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n + x; i++) {
    const w = r() * 2 - 1;
    b[0] = 0.99886 * b[0] + w * 0.0555179; b[1] = 0.99332 * b[1] + w * 0.0750759; b[2] = 0.969 * b[2] + w * 0.153852;
    b[3] = 0.8665 * b[3] + w * 0.3104856; b[4] = 0.55 * b[4] + w * 0.5329522; b[5] = -0.7616 * b[5] - w * 0.016898;
    a[i] = (b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362) * 0.11;
    b[6] = w * 0.115926;
  }
  // the end crosses over into what came before the start, at constant power
  const out = a.slice(x);
  for (let i = 0; i < x; i++) {
    const f = i / x;
    out[n - x + i] = out[n - x + i] * Math.sqrt(1 - f) + a[i] * Math.sqrt(f);
  }
  return out;
}

// One footstep: the heel breaks the surface, the snow packs down under it, and the toe pushes off.
export function step(sr, seed) {
  const r = rng(seed), long = 0.46 + 0.08 * r(), n = Math.round(sr * long), a = new Float32Array(n);
  const press = (t) => {   // how fast the snow is breaking at time t
    const heel = Math.exp(-(((t - 0.055) / 0.03) ** 2)), pack = 0.55 * Math.exp(-(((t - 0.15) / 0.07) ** 2));
    const toe = 0.7 * Math.exp(-(((t - long * 0.68) / 0.045) ** 2));
    return heel + pack + toe;
  };
  // the crystals: each a click that rings for a moment at its own pitch, more of them small
  const grains = 520 + Math.floor(160 * r());
  for (let g = 0; g < grains; g++) {
    let t = 0;
    for (let k = 0; k < 8; k++) { t = r() * (long - 0.05); if (r() < press(t)) break; }
    const f = 520 * 2 ** (3.8 * r()), life = (0.0008 + 0.0035 * r() ** 2) * Math.sqrt(1500 / f + 0.3);
    const amp = (0.08 + r() ** 5) * press(t) * (700 / f + 0.6), ph = r() * TAU, i0 = Math.floor(t * sr), m = Math.min(n - i0, Math.floor(life * 6 * sr));
    for (let i = 0; i < m; i++) a[i0 + i] += amp * Math.exp(-i / (life * sr)) * Math.sin(ph + TAU * f * i / sr) * Math.min(1, i / 6);
  }
  // the creak of cold snow packing: a rough band of noise that climbs a little
  const b = band(), l1 = low(130, sr), l2 = low(130, sr), rough = low(70, sr), f0 = 950 + 600 * r();
  for (let i = 0; i < n; i++) {
    const t = i / sr, w = r() * 2 - 1, p = press(t);
    a[i] += b(w, f0 * (1 + 0.9 * t), 1.6, sr) * p * (0.5 + 5 * Math.abs(rough(r() * 2 - 1))) * 0.55;
    a[i] += l2(l1(w)) * 5 * Math.exp(-(((t - 0.07) / 0.045) ** 2));   // the weight of the walker
  }
  const top = low(9000, sr);
  for (let i = 0; i < n; i++) a[i] = top(a[i]);
  return finish(a, sr, 0.9);
}

// Snow sliding off a branch and landing: a hiss that falls in pitch, then a soft thud.
export function shed(sr, seed) {
  const r = rng(seed), n = Math.round(sr * 2.6), a = new Float32Array(n), b = band(), b2 = band();
  const l1 = low(105, sr), l2 = low(105, sr), flutter = low(14, sr), land = 0.62 + 0.2 * r();
  for (let i = 0; i < n; i++) {
    const t = i / sr, w = r() * 2 - 1;
    const slip = Math.min(1, t / 0.09) * Math.exp(-t / 0.34), fall = Math.min(1, t / 0.4) * Math.exp(-Math.max(0, t - 0.4) / 0.55);
    const f = 1 + 6 * flutter(r() * 2 - 1);
    a[i] += b(w, 1500 - 700 * Math.min(1, t), 0.7, sr) * slip * 0.9 * f + b2(w, 3400 - 1300 * Math.min(1, t), 0.6, sr) * fall * 0.32 * f;
    const u = t - land;
    if (u > 0) a[i] += l2(l1(w)) * 11 * Math.min(1, u / 0.012) * Math.exp(-u / 0.13);
  }
  // a few lumps after the rest
  for (let g = 0; g < 26; g++) {
    const i0 = Math.floor(sr * (land + 0.8 * r() ** 1.6)), life = 0.006 + 0.012 * r(), amp = 0.35 * r() ** 2, l = low(500 + 900 * r(), sr);
    for (let i = 0; i < life * 5 * sr && i0 + i < n; i++) a[i0 + i] += l(r() * 2 - 1) * amp * Math.exp(-i / (life * sr));
  }
  return finish(a, sr, 0.9);
}

// Two glass baubles touching: a few pitches that do not agree, thin and quickly gone.
export function glass(sr, seed) {
  const r = rng(seed), n = Math.round(sr * 0.9), a = new Float32Array(n), f0 = 2300 * 2 ** (0.9 * r());
  const hits = r() < 0.45 ? [0, 0.05 + 0.08 * r()] : [0];
  hits.forEach((at, h) => {
    [1, 1.52 + 0.1 * r(), 2.31 + 0.15 * r(), 3.07 + 0.2 * r()].forEach((m, k) => {
      const f = f0 * m * (h ? 1.06 : 1), life = 0.17 / (1 + k * 1.1), amp = [1, 0.5, 0.35, 0.2][k] * (h ? 0.45 : 1), i0 = Math.round(at * sr);
      if (f > sr * 0.45) return;
      for (let i = 0; i + i0 < n; i++) a[i0 + i] += amp * Math.min(1, i / (sr * 0.0012)) * Math.exp(-i / (life * sr)) * Math.sin(TAU * f * i / sr);
    });
  });
  return finish(a, sr, 0.9);
}

// An iron hook turning in its eye: it sticks and slips, and the lantern rings with each slip.
export function creak(sr, seed) {
  const r = rng(seed), long = 0.26 + 0.2 * r(), n = Math.round(sr * long), a = new Float32Array(n);
  const b = [band(), band(), band()], F = [640, 1180, 2050].map((f) => f * (0.85 + 0.3 * r())), r0 = 62 + 30 * r(), r1 = r0 * (1.3 + 0.7 * r());
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    ph += lerp(r0, r1, Math.sin(Math.PI * t)) * (0.9 + 0.2 * r()) / sr;
    let x = (r() - 0.5) * 0.04;
    if (ph > 1) { ph -= 1; x += 0.6 + 0.4 * r(); }
    a[i] = (b[0](x, F[0], 9, sr) + 0.8 * b[1](x, F[1], 11, sr) + 0.4 * b[2](x, F[2], 10, sr)) * Math.sin(Math.PI * t) ** 1.4;
  }
  return finish(a, sr, 0.9);
}

// A great horned owl, a long way off: five soft hoots.
export function owl(sr, seed) {
  const r = rng(seed), f0 = 292 + 40 * r(), n = Math.round(sr * 3.1), a = new Float32Array(n), breath = low(700, sr);
  const calls = [[0.05, 0.24, 0.75], [0.52, 0.13, 0.6], [0.74, 0.14, 0.65], [1.28, 0.42, 1], [2.05, 0.46, 0.9]];
  for (const [at, len, amp] of calls) {
    const i0 = Math.round((at + 0.03 * r()) * sr), m = Math.round(len * sr);
    let ph = 0;
    for (let i = 0; i < m && i0 + i < n; i++) {
      const t = i / m, e = Math.sin(Math.PI * Math.min(1, t / 0.35) / 2) ** 2 * Math.sin(Math.PI * Math.min(1, (1 - t) / 0.5) / 2) ** 2;
      ph += TAU * f0 * (0.97 + 0.05 * Math.sin(Math.PI * clamp(t * 1.2, 0, 1))) / sr;
      a[i0 + i] += amp * e * (Math.sin(ph) + 0.14 * Math.sin(2 * ph) + 0.05 * Math.sin(3 * ph) + 0.12 * breath(r() * 2 - 1));
    }
  }
  return finish(a, sr, 0.9);
}

// A church bell. Its partials are not in tune with each other: the hum an octave down, the minor third
// that makes a bell sound like a bell, and higher ones that die away sooner. The second bell is a
// major third lower.
export function bell(sr, seed) {
  const r = rng(seed), n = Math.round(sr * 5.5), a = new Float32Array(n), f0 = seed > 100 ? 277 : 349;
  [[0.5, 0.55, 2.3], [1, 0.8, 1.5], [1.19, 0.75, 1.25], [1.5, 0.3, 0.9], [2, 1, 0.95], [2.52, 0.28, 0.5], [3.01, 0.35, 0.42], [4.1, 0.22, 0.25], [5.4, 0.12, 0.14]].forEach(([m, amp, life]) => {
    // each partial is a pair a little apart, so the note slowly beats
    for (const d of [-1, 1]) {
      const f = f0 * m + d * (0.25 + 0.5 * r()), ph = r() * TAU;
      for (let i = 0; i < n; i++) a[i] += 0.5 * amp * Math.min(1, i / (sr * 0.004)) * Math.exp(-i / (life * sr)) * Math.sin(ph + TAU * f * i / sr);
    }
  });
  return finish(a, sr, 0.9);
}

// The echo of a snowy wood: short and dull, because fresh snow and needles soak sound up.
export function echo(sr, seed) {
  const r = rng(seed), n = Math.round(sr * 1.9), a = new Float32Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, k = 0.42 * Math.exp(-t * 2.2) + 0.05;   // it dulls as it dies
    y += k * ((r() * 2 - 1) - y);
    a[i] = y * Math.min(1, t / 0.03) * Math.exp(-t / 0.36);
  }
  let e = 0;
  for (const v of a) e += v * v;
  for (let i = 0; i < n; i++) a[i] /= Math.sqrt(e);
  return a;
}
