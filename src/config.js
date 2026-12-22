import * as THREE from 'three';

// Colours are written as sRGB hex and converted to Three's linear working space.
const c = (hex) => new THREE.Color(hex);

export const COLORS = {
  snow: c('#e2e9f4'),
  trail: c('#b4c0d6'),
  needle: c('#0b1912'),
  needleRim: c('#182a20'),
  under: c('#050d09'),
  bark: c('#1a120c'),
  warm: c('#ffc27a'),        // warm-white bulbs, around 2700 K
  fog: c('#0a1838'),
  horizon: c('#0f2452'),
  zenith: c('#01030b'),
  mountain: c('#0a1736'),
  moon: c('#a6bcff'),
  hemiSky: c('#2a4a8c'),
  hemiGround: c('#0a1428'),
};

export const FOG_DENSITY = 0.0135;   // FogExp2: about 70% haze at 80 m
export const SPEED = 1.1;            // metres per second along the trail
export const EYE = 1.62;             // eye height above the trail (m)
export const MOON_DIR = new THREE.Vector3(0.42, 0.5, -0.76).normalize();   // toward the moon
export const BULB_INTENSITY = 9;     // HDR brightness of one bulb's core
