import * as THREE from 'three';
import { COLORS, MOON_DIR } from '../config.js';

/*
  The sky: a deep blue gradient that meets the fog colour at the horizon, two layers of
  procedural stars that twinkle gently and fade toward the horizon, a faint Milky Way, the
  moon's glow, and a distant snowy ridge. It follows the camera, so it is always infinitely far.
*/
export function makeSky() {
  const uniforms = {
    uZenith: { value: COLORS.zenith },
    uHorizon: { value: COLORS.horizon },
    uFog: { value: COLORS.fog },
    uMount: { value: COLORS.mountain },
    uMoonDir: { value: MOON_DIR },
    uTime: { value: 0 },
    uPix: { value: 0.001 },   // angular size of one pixel (rad)
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith, uHorizon, uFog, uMount, uMoonDir;
      uniform float uTime, uPix;
      varying vec3 vDir;
      vec3 h33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
      float n3(vec3 p) {
        vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        float a = h33(i).x, b = h33(i + vec3(1,0,0)).x, c = h33(i + vec3(0,1,0)).x, d = h33(i + vec3(1,1,0)).x;
        float e = h33(i + vec3(0,0,1)).x, g = h33(i + vec3(1,0,1)).x, h = h33(i + vec3(0,1,1)).x, k = h33(i + vec3(1,1,1)).x;
        return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
      }
      float stars(vec3 d, float scale, float density, float bright) {
        vec3 c = floor(d * scale);
        vec3 h = h33(c);
        if (h.z > density) return 0.0;
        vec3 sd = normalize(c + 0.2 + 0.6 * h33(c + 17.0));
        float a = length(d - sd);
        float w = uPix * 0.8;
        float tw = 0.78 + 0.22 * sin(uTime * (1.1 + 2.2 * h.x) + h.y * 60.0);
        return exp(-a * a / (w * w)) * (0.12 + bright * pow(h.x, 6.0)) * tw;
      }
      float ridge(float az) {
        return 0.03 + 0.04 * (0.5 + 0.5 * sin(az * 2.0 + 1.0)) * (0.6 + 0.4 * sin(az * 5.0 + 2.0))
             + 0.012 * sin(az * 13.0 + 0.4) + 0.005 * sin(az * 37.0 + 1.0);
      }
      void main() {
        vec3 d = normalize(vDir);
        float e = d.y;
        vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.6, e), 0.55));
        // Milky Way: a faint, mottled band
        vec3 mwN = normalize(vec3(0.35, 0.55, 0.76));
        float band = exp(-pow(dot(d, mwN) / 0.16, 2.0));
        float mott = n3(d * 9.0) * 0.6 + n3(d * 23.0) * 0.4;
        col += vec3(0.010, 0.014, 0.026) * band * mott * 1.6 * smoothstep(0.05, 0.35, e);
        // stars, dimmed by the thick air low down and hidden by the moon's glare
        float md = max(dot(d, uMoonDir), 0.0);
        float s = stars(d, 300.0, 0.10, 3.0) + stars(d, 120.0, 0.05, 10.0) * (1.0 + band);
        col += vec3(0.85, 0.9, 1.0) * s * smoothstep(0.0, 0.25, e) * (1.0 - smoothstep(0.96, 0.995, md));
        // moon glow
        col += uHorizon * 0.35 * pow(md, 5.0);
        // distant ridge, fading into haze at its foot
        float az = atan(d.x, -d.z), rh = ridge(az);
        float m = smoothstep(rh + uPix, rh - uPix, e);
        vec3 mc = mix(uFog, uMount, smoothstep(-0.01, rh, e)) + vec3(0.004, 0.006, 0.012) * n3(vec3(az * 40.0, e * 300.0, 1.0)) * smoothstep(rh * 0.3, rh, e);
        col = mix(col, mc, m);
        col = mix(col, uFog, smoothstep(0.02, -0.02, e));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(450, 48, 24), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  mesh.userData.uniforms = uniforms;
  return mesh;
}
