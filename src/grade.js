import * as THREE from 'three';
import { COLORS } from './config.js';

/*
  The finish of the picture: how bright and how contrasty it is, and what its colours lean to.

  Nearly everything in the scene is lit by a mixture of two lights, the blue of the moon and the
  sky and the gold of the bulbs. So a grade says what colour each of the two should look: a hue in
  degrees and a chroma, in OKLCH at full lightness. gradeMatrix makes the matrix that takes the
  scene's own two lights there and leaves green alone, and every mixture of them follows, as it
  would if the lamps and the moon themselves had been of those colours.

  Each preset was fitted to one or two of the reference pictures: its numbers are those that bring
  a set of views of the walk closest to the picture's spread from dark to light, and to the
  average colour of its blues and its golds at each brightness. Winterlight was fitted to the four
  that look most like photographs.
*/

export const MIDDLE = 0.12;      // the scene brightness that contrast turns about
export const PRESETS = [     // the first is the default
  ['slate', 'Slate evening', 0.462, 1.15, [238, 0.109], [57, 0.221]],
  ['winterlight', 'Winterlight', 0.561, 1.39, [246, 0.094], [65, 0.166]],
  ['golden', 'Golden trail', 0.644, 1.66, [249, 0.110], [66, 0.206]],
  ['rose', 'Rose frost', 0.398, 1.69, [253, 0.119], [51, 0.179]],
  ['violet', 'Violet dusk', 0.502, 1.52, [263, 0.142], [51, 0.235]],
  ['teal', 'Teal moon', 0.331, 1.69, [222, 0.177], [66, 0.235]],
  ['forest', 'Blue forest', 0.389, 1.69, [243, 0.240], [72, 0.173]],
  ['postcard', 'Old postcard', 0.794, 1.28, [213, 0.045], [62, 0.163]],
  ['deep', 'Deep night', 0.125, 1.15, [251, 0.220], [68, 0.227]],
].map(([id, name, exposure, contrast, moon, lamp]) => ({ id, name, exposure, contrast, moon, lamp, colour: 1.45 }));
export const presetById = (id) => PRESETS.find((p) => p.id === id) || PRESETS[0];

const LUM = [0.2126, 0.7152, 0.0722];
// a colour of a given hue and chroma at luminance 1, in linear light
export function lightColour(hue, chroma) {
  const a = chroma * Math.cos(hue * Math.PI / 180), b = chroma * Math.sin(hue * Math.PI / 180);
  const l = (1 + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (1 - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (1 - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const c = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const y = c[0] * LUM[0] + c[1] * LUM[1] + c[2] * LUM[2];
  return c.map((v) => v / y);
}
const own = (c) => { const y = c.r * LUM[0] + c.g * LUM[1] + c.b * LUM[2]; return [c.r / y, c.g / y, c.b / y]; };
const MOON = own(COLORS.moon), LAMP = own(COLORS.warm), GREEN = [0.35, 1.2, 0.35];
const columns = (a, b, c) => new THREE.Matrix3().set(a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]);
const FROM = columns(MOON, LAMP, GREEN).invert();

// warmth, from -1 to 1, tips the whole picture toward gold or blue, like a camera's white balance
export function gradeMatrix(p, warmth = 0, out = new THREE.Matrix3()) {
  out.copy(columns(lightColour(...p.moon), lightColour(...p.lamp), GREEN)).multiply(FROM);
  const g = [1 + 0.22 * warmth, 1, 1 - 0.28 * warmth], e = out.elements;
  const y = 1 / (g[0] * LUM[0] + g[1] * LUM[1] + g[2] * LUM[2]);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) e[c * 3 + r] *= g[r] * y;
  return out;
}
