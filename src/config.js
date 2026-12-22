import * as THREE from 'three';

// Colours are written as sRGB hex and converted to Three's linear working space.
const c = (hex) => new THREE.Color(hex);

export const COLORS = {
  snow: c('#e2e9f4'),
  trail: c('#b4c0d6'),
  needle: c('#1c392e'),
  needleRim: c('#2a4a3a'),
  under: c('#0b1814'),
  bark: c('#2c2119'),
  warm: c('#ffb765'),        // warm-white bulbs, around 2700 K
  fog: c('#15264a'),
  horizon: c('#1c3564'),
  zenith: c('#040a1c'),
  mountain: c('#2a3f6e'),
  moon: c('#a6bcff'),
  hemiSky: c('#2a4a8c'),
  hemiGround: c('#0a1428'),
};

export const FOG_DENSITY = 0.0135;   // FogExp2: about 70% haze at 80 m
export const SPEED = 1.1;            // metres per second along the trail
export const EYE = 1.62;             // eye height above the trail (m)
export const MOON_DIR = new THREE.Vector3(0.36, 0.37, -0.86).normalize();   // toward the moon
export const BULB_INTENSITY = 15;    // HDR brightness of one bulb's core

// The lit mist (see post.js): how much light a metre of air scatters toward the eye, and how
// much denser the low mist over the snow is than the haze above it.
export const MIST = { density: 0.026, ground: 1.6 };
