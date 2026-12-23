import * as THREE from 'three';

// Colours are written as sRGB hex and converted to Three's linear working space.
const c = (hex) => new THREE.Color(hex);

export const COLORS = {
  snow: c('#e3e9f0'),
  trail: c('#b5c1cd'),
  needle: c('#1c392e'),
  needleRim: c('#2a4a3a'),
  under: c('#0b1814'),
  bark: c('#3a2e25'),
  pine: c('#6b4128'),        // the upper trunk of an old pine
  warm: c('#ffab46'),        // warm-white bulbs, around 2700 K
  fog: c('#0d2137'),
  horizon: c('#132e4d'),
  zenith: c('#030913'),
  mountain: c('#274261'),
  moon: c('#91bced'),
  hemiSky: c('#174d87'),
  hemiGround: c('#0a1428'),
};

// The colours of the lights. The first is warm white; the rest are the painted glass of the old
// C7 and C9 bulbs and the miniature lights that came after them.
export const HUES = [COLORS.warm, c('#ff2a16'), c('#1fd04a'), c('#2a62ff'), c('#ff8412'), c('#ffd890')];
// what a string of mixed colours adds up to from a distance
export const MIXED = HUES.length;
const sum = new THREE.Color(0, 0, 0);
for (const h of HUES.slice(1)) sum.add(h);
HUES.push(sum.multiplyScalar(1 / (HUES.length - 1)));

export const FOG_DENSITY = 0.0135;   // FogExp2: about 70% haze at 80 m
export const SPEED = 1.1;            // metres per second along the trail
export const EYE = 1.62;             // eye height above the trail (m)
export const MOON_DIR = new THREE.Vector3(0.36, 0.37, -0.86).normalize();   // toward the moon
export const BULB_INTENSITY = 15;    // HDR brightness of one bulb's core

// The lit mist (see post.js): how much light a metre of air scatters toward the eye, and how
// much denser the low mist over the snow is than the haze above it.
export const MIST = { density: 0.016, ground: 1.6 };
