import { noise2, smoothstep, clamp, TAU } from '../util.js';

/*
  One wind for everything. Gusts are waves that travel through the forest along WIND, so a gust
  reaches the trees upwind first, passes over the walker and moves on. The snowfall, the trees,
  the strings of lights, the lanterns and the sound all read the same gusts.

  The field exists twice, in WIND_GLSL for the shaders and in the Wind class for the CPU, and the
  two must match: a tree is swayed by the shader, and the star on top of it by swayAt.

  It is a function of true world position, like the ground. The phases are kept on the CPU in
  double precision and handed over wrapped to one turn, for the scene's current origin. The
  faster rocking is made of whole turns of one slow phase (uWindT, one turn in ROCK_T seconds).
  So nothing jumps when the origin moves, and it stays exact however long the walk lasts.
*/

export const WIND = [0.8, 0.6];   // the direction it blows, in world x and z (the ground shader's ripples use it too)
const SPEED = 6.5;                // how fast gusts travel (m/s)
const ROCK_T = 240;

// the waves: length (m), angle off the wind (rad), weight
const WAVES = [[83, 0.12, 0.5], [41, -0.35, 0.3], [23, 0.3, 0.2]].map(([len, off, a]) => {
  const k = TAU / len, h = Math.atan2(WIND[1], WIND[0]) + off;
  return { kx: k * Math.cos(h), kz: k * Math.sin(h), w: k * SPEED, a };
});
const LULL = -0.6, FULL = 0.9;    // the sum of the waves at which the air is still, and at which a gust is full

// Sway of a tree, in metres. rel is a point of it relative to its foot, in metres and scene
// directions; foot is the foot in the scene; own is the foot in its section's coordinates, which
// never change, and gives the tree its own timing; H is its height and flex how supple it is.
const LEAN = 0.021, ROCK = 0.008, BOB = 0.034, PUSH = 0.03, FLUTTER = 0.007;

const f = (x) => { const s = x.toFixed(6); return s; };
export const WIND_GLSL = /* glsl */ `
#define W_TAU 6.2831853
uniform vec4 uWind;     // the phases of the three waves, and how hard it blows
uniform float uWindT;
const vec2 W_DIR = vec2(${f(WIND[0])}, ${f(WIND[1])});
float gustAt(vec2 p) {
  vec3 s = sin(vec3(${WAVES.map((w) => `dot(p, vec2(${f(w.kx)}, ${f(w.kz)}))`).join(', ')}) + uWind.xyz);
  return uWind.w * smoothstep(${f(LULL)}, ${f(FULL)}, dot(s, vec3(${WAVES.map((w) => f(w.a)).join(', ')})));
}
float wTurn(float hz, float ph) { return sin(W_TAU * (uWindT * floor(hz * ${f(ROCK_T)} + 0.5) + ph)); }
vec3 treeSway(vec3 rel, vec3 foot, vec2 own, float H, float flex) {
  float g = gustAt(foot.xz), y = clamp(rel.y / H, 0.0, 1.1);
  float id = fract(dot(own, vec2(0.137, 0.291))), hz = 1.05 / sqrt(H);
  // the stem leans with the gust and rocks at its own pace, the small ones faster
  vec2 stem = W_DIR * (${f(LEAN)} * g + ${f(ROCK)} * (0.12 + g) * wTurn(hz, id))
            + vec2(-W_DIR.y, W_DIR.x) * ${f(ROCK * 0.6)} * (0.12 + g) * wTurn(hz * 0.83, id * 3.0);
  vec3 o = vec3(stem.x, 0.0, stem.y) * H * y * y;
  // the boughs ride up and down, each part of the crown in its own time, and are pushed along
  float r = length(rel.xz), q = min(r / (0.33 * H), 1.6), low = smoothstep(0.02, 0.16, y);
  float ph = dot(rel, vec3(0.23, 0.31, -0.19)) + id;
  float bob = 0.6 * wTurn(0.62, ph) + 0.4 * wTurn(1.07, ph * 1.7);
  float bough = r * min(q, 1.0) * low;
  o.y += bough * ${f(BOB)} * ((0.10 + 0.9 * g) * bob - 0.35 * g);
  o.xz += W_DIR * bough * ${f(PUSH)} * g * (0.6 + 0.4 * wTurn(0.81, ph * 1.3 + 0.4));
  // and the twigs shiver
  float fl = ${f(FLUTTER)} * g * q * low * min(H * 0.4, 1.0);
  float p2 = dot(rel, vec3(1.7, 1.1, -1.4)) + id;
  o += vec3(wTurn(2.3, p2), wTurn(2.9, p2 * 1.3), wTurn(2.6, p2 * 0.9 + 0.3)) * fl;
  return o * flex;
}`;

/*
  Things tied to trees: bulbs, wires. Each point carries what it hangs from:
    aTieA   the point on the first tree it is tied to, and that tree's height (0: nothing moves it)
    aFootA  that tree's foot, and how far along the string the point is, 0 to 1
    aTieB   the same for the tree at the other end (height 0: it is on the first tree itself)
    aFootB  its foot, and how deep the string sags
  A string moves with the trees at its ends, and its sagging part swings about the line between
  them like a hammock.
*/
export const TIE_GLSL = /* glsl */ `
attribute vec4 aTieA, aFootA, aTieB, aFootB;
vec3 tieSway(vec3 p) {
  if (aTieA.w <= 0.0) return vec3(0.0);
  vec3 o = treeSway(aTieA.xyz - aFootA.xyz, (modelMatrix * vec4(aFootA.xyz, 1.0)).xyz, aFootA.xz, aTieA.w, 1.0);
  if (aTieB.w > 0.0) {
    float t = aFootA.w;
    o = mix(o, treeSway(aTieB.xyz - aFootB.xyz, (modelMatrix * vec4(aFootB.xyz, 1.0)).xyz, aFootB.xz, aTieB.w, 1.0), t);
    float drop = mix(aTieA.y, aTieB.y, t) - p.y, id = fract(dot(aTieA.xz, vec2(0.173, 0.357)));
    vec2 n = normalize(vec2(aTieA.z - aTieB.z, aTieB.x - aTieA.x));
    float g = gustAt((modelMatrix * vec4(0.5 * (aTieA.xyz + aTieB.xyz), 1.0)).xz);
    float hz = 0.55 / sqrt(max(aFootB.w, 0.1));
    float th = 0.42 * g * dot(n, W_DIR) + (0.035 + 0.24 * g) * (0.7 * wTurn(hz, id) + 0.3 * wTurn(hz * 0.71, id * 5.0));
    o.xz += n * drop * sin(th);
    o.y += drop * (1.0 - cos(th));
    // a slack wave runs along it
    o.y += 0.022 * g * sin(3.14159 * t) * wTurn(1.3, id - t * 1.5);
  }
  return o;
}`;

const mod1 = (x) => x - Math.floor(x);

export class Wind {
  constructor(U, calm = 1) {
    this.U = U;                     // the kit's uniforms: uWind and uWindT
    this.calm = calm;               // scales it all down, for reduced motion
    this.shift = { x: 0, z: 0 };
    this.expo = 0.5;
    this.strength = 0;
  }
  // t is the walk's own time; shift is the scene's origin; expo is how open the trail is here
  update(t, shift, expo) {
    const u = this.U.uWind.value;
    this.t = t;
    this.shift = shift;
    this.expo = expo;
    // quiet minutes and blowy ones
    const spell = 0.62 + 0.55 * noise2(t / 38, 3.5, 71) + 0.12 * noise2(t / 9, 8.5, 72);
    this.strength = u.w = this.calm * clamp(spell, 0.12, 1) * (0.42 + 0.58 * expo);
    const ph = WAVES.map((w) => mod1((w.kx * shift.x + w.kz * shift.z - w.w * t) / TAU) * TAU);
    u.x = ph[0]; u.y = ph[1]; u.z = ph[2];
    this.U.uWindT.value = mod1(t / ROCK_T);
  }
  // the gust at a point of the scene, 0 to 1 (gustAt in the shaders)
  gustAt(x, z) {
    const u = this.U.uWind.value, p = [u.x, u.y, u.z];
    let s = 0;
    for (let i = 0; i < 3; i++) s += WAVES[i].a * Math.sin(WAVES[i].kx * x + WAVES[i].kz * z + p[i]);
    return u.w * smoothstep(LULL, FULL, s);
  }
  turn(hz, ph) { return Math.sin(TAU * (this.U.uWindT.value * Math.floor(hz * ROCK_T + 0.5) + ph)); }
  // how far the very top of a tree has moved (treeSway in the shaders, at its stem)
  swayTop(foot, own, H, y, out) {
    const g = this.gustAt(foot.x, foot.z), id = mod1(own.x * 0.137 + own.z * 0.291), hz = 1.05 / Math.sqrt(H);
    const a = LEAN * g + ROCK * (0.12 + g) * this.turn(hz, id), b = ROCK * 0.6 * (0.12 + g) * this.turn(hz * 0.83, id * 3), k = H * Math.min(y, 1.1) ** 2;
    return out.set((WIND[0] * a - WIND[1] * b) * k, 0, (WIND[1] * a + WIND[0] * b) * k);
  }
}
