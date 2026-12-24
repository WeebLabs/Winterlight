import * as THREE from 'three';
import { COLORS, MOON_DIR } from '../config.js';
import { hash2 } from '../util.js';
import { RANGE_H } from './range.js';

/*
  The sky: a deep blue gradient that meets the fog colour at the horizon, fine stars of many
  sizes and a few colours that twinkle gently, a faint Milky Way, banks of drifting cloud lit by the
  moon, and the moon itself. The mountains and forest on the horizon are a picture drawn once at the
  start (range.js) and laid over it.
  It follows the camera, so it is always infinitely far.

  The clouds and the mottling of the Milky Way and the moon all read one small texture of repeating
  noise, which keeps the sky cheap.
*/

// Repeating fractal noise. R: soft billows. G: the same with more fine detail.
function noiseTexture(n = 512) {
  const val = (x, y, P, seed) => {
    const X = Math.floor(x), Y = Math.floor(y), fx = x - X, fy = y - Y;
    const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const h = (a, b) => hash2(((a % P) + P) % P, ((b % P) + P) % P, seed);
    const a = h(X, Y), b = h(X + 1, Y), c = h(X, Y + 1), d = h(X + 1, Y + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const data = new Uint8Array(n * n * 4);
  for (let y = 0, i = 0; y < n; y++) {
    for (let x = 0; x < n; x++, i += 4) {
      let soft = 0, fine = 0, as = 0, af = 0;
      for (let o = 0, P = 4; o < 7; o++, P *= 2) {
        const v = val((x / n) * P, (y / n) * P, P, 31 + o), ws = Math.pow(0.5, o), wf = Math.pow(0.68, o);
        soft += v * ws; as += ws; fine += v * wf; af += wf;
      }
      data[i] = (soft / as) * 255; data[i + 1] = (fine / af) * 255; data[i + 3] = 255;
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

export function makeSky() {
  const uniforms = {
    uZenith: { value: COLORS.zenith },
    uHorizon: { value: COLORS.horizon },
    uFog: { value: COLORS.fog },
    tRange: { value: null },   // the mountains (range.js)
    uMoonDir: { value: MOON_DIR },
    uTime: { value: 0 },
    uPix: { value: 0.001 },   // angular size of one pixel (rad)
    tNoise: { value: noiseTexture() },
    uMeteor: { value: new THREE.Vector4(0, 1, 0, -1) },   // where a shooting star started, and how far through it is
    uMeteorDir: { value: new THREE.Vector3(1, 0, 0) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith, uHorizon, uFog, uMoonDir, uMeteorDir;
      uniform vec4 uMeteor;
      uniform float uTime, uPix;
      uniform sampler2D tNoise, tRange;
      varying vec3 vDir;
      vec3 h33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
      vec4 nz(vec2 uv, float lod) { return textureLod(tNoise, uv, lod); }
      // Most stars are faint and only a few are bright. No star is drawn smaller than a pixel:
      // it dims instead, so none flicker as the view turns.
      vec3 stars(vec3 d, float scale, float density, float base, float bright) {
        vec3 c = floor(d * scale);
        vec3 h = h33(c);
        if (h.z > density) return vec3(0.0);
        vec3 h2 = h33(c + 17.0);
        vec3 sd = normalize(c + 0.2 + 0.6 * h2);
        float a = length(d - sd);
        float w = max(uPix * 0.75, 0.00055);
        float m = h.x * h.x; m *= m; m *= m * m;
        float tw = 0.8 + 0.2 * sin(uTime * (1.1 + 2.6 * h.x) + h.y * 60.0);
        vec3 tint = mix(vec3(1.0, 0.82, 0.62), vec3(0.72, 0.84, 1.0), smoothstep(0.05, 0.45, h2.y));
        return tint * exp(-a * a / (w * w)) * (base * (0.3 + h2.z) + bright * m) * tw;
      }
      // How thick the cloud is at a place on its flat layer. Broad banks, torn at their edges into
      // small rolls and wisps, which the wind draws out.
      float cloud(vec2 p, float lod) {
        vec2 w = uTime * vec2(0.00045, 0.0003);
        float a = nz(p * 0.060 - w, 0.0).r;
        vec2 q = p + (vec2(nz(p * 0.11 + 0.3 - w, 0.0).r, a) - 0.5) * 1.6;
        float b = nz(q * vec2(0.150, 0.205) - w * 2.0, lod * 0.5).g, c = nz(q * vec2(0.43, 0.62) - w * 3.0, lod).g;
        float bank = smoothstep(0.36, 0.60, a);
        return clamp((a * 0.55 + b * 0.55 + (c - 0.5) * (0.30 - 0.14 * bank) - 0.475) * 4.2, 0.0, 1.0);
      }
      void main() {
        vec3 d = normalize(vDir);
        float e = d.y;
        float md = max(dot(d, uMoonDir), 0.0);
        if (e < -0.03) { gl_FragColor = vec4(uFog, 1.0); return; }
        vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.75, e), 0.62));
        col += vec3(0.020, 0.032, 0.062) * pow(md, 4.0) + vec3(0.05, 0.065, 0.095) * pow(md, 40.0);

        /* stars and the Milky Way */
        vec3 mwN = normalize(vec3(0.35, 0.55, 0.76)), mwT = normalize(cross(mwN, vec3(0.0, 1.0, 0.0)));
        float mwb = dot(d, mwN) / 0.17;
        vec2 mwUv = vec2(atan(dot(d, cross(mwN, mwT)), dot(d, mwT)) * 0.32, mwb * 0.12);
        float band = exp(-mwb * mwb);
        float mott = nz(mwUv, 1.0).g, dust = nz(mwUv * 1.7 + 0.4, 1.0).g;
        band *= smoothstep(0.25, 0.7, mott) * (1.0 - 0.75 * smoothstep(0.48, 0.66, dust) * exp(-mwb * mwb * 5.0));
        vec3 st = stars(d, 260.0, 0.018 + 0.03 * band, 0.06, 1.2) + stars(d, 95.0, 0.010, 0.10, 4.0);
        st += vec3(0.018, 0.024, 0.036) * band;

        /* Cloud on a flat layer overhead, so it stretches toward the horizon. The moon shines into it
           from one side: a second look a little way toward the moon tells how much cloud its light has
           already come through. So banks have a bright side and a dark one, and where the cloud is thin
           in front of the moon it lights up. */
        float ce = 1.0 / (max(e, 0.0) + 0.16);
        vec2 cp = d.xz * ce, toMoon = uMoonDir.xz / (uMoonDir.y + 0.16) - cp;
        float cLod = clamp(log2(uPix * ce * ce * 250.0), 0.0, 5.0);
        float c0 = cloud(cp, cLod), c1 = cloud(cp + toMoon * min(0.42 / (length(toMoon) + 0.05), 0.6), cLod + 1.0);
        // it is snowing, so there is a thin veil nearly everywhere as well
        float low = smoothstep(0.0, 0.12, e), thick = c0 * low, cl = (1.0 - 0.72 * exp(-2.6 * c0)) * low;
        float through = exp(-1.9 * c1 - 0.9 * c0), rim = exp(-3.0 * c0) * smoothstep(0.02, 0.22, c0);
        vec3 clCol = uHorizon * (0.95 - 0.38 * thick) + vec3(0.020, 0.030, 0.050)
          + vec3(0.13, 0.16, 0.22) * (0.10 + pow(md, 5.0) * 0.62 + pow(md, 60.0) * 2.6) * (0.16 + 1.15 * through + 0.55 * rim);
        float air = smoothstep(0.02, 0.32, e);   // the thick air low down hides the stars
        col += st * air * pow(1.0 - cl, 2.0) * (1.0 - smoothstep(0.985, 0.9985, md));

        /* the moon: a day or two short of full, with its seas where they are, seen through the thin
           cloud, which spreads its light into a glow with the faint brown rim of a corona */
        float ma = length(cross(d, uMoonDir)) + (dot(d, uMoonDir) < 0.0 ? 9.0 : 0.0), mr = 0.0095;
        float disc = 1.0 - smoothstep(mr - max(uPix, 0.0005), mr + max(uPix, 0.0005), ma);
        if (disc > 0.0) {
          vec3 mx = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir)), my = cross(uMoonDir, mx);
          vec2 mp = vec2(dot(d, mx), dot(d, my)) / mr;
          vec2 mq = mp + (vec2(nz(mp * 0.13, 0.0).g, nz(mp * 0.13 + 0.5, 0.0).g) - 0.5) * 0.5;
          float sea = 0.0;
          ${[[-0.30, 0.48, 0.30], [0.24, 0.42, 0.19], [0.42, 0.16, 0.22], [-0.62, 0.12, 0.30], [-0.42, -0.20, 0.24], [-0.16, -0.34, 0.20], [0.60, -0.08, 0.15], [0.76, 0.28, 0.10], [0.44, -0.24, 0.11]]
            .map(([x, y, r]) => `sea = max(sea, smoothstep(${(r * 1.5).toFixed(3)}, ${(r * 0.3).toFixed(3)}, length(mq - vec2(${x.toFixed(2)}, ${y.toFixed(2)}))));`).join('\n          ')}
          // young craters, and the bright rays thrown out from the freshest of them
          float ray = 0.0;
          ${[[-0.14, -0.72, 0.075, 1.0], [-0.34, 0.14, 0.05, 0.7], [-0.63, 0.13, 0.03, 0.5], [0.30, -0.50, 0.05, 0.25], [-0.02, -0.12, 0.05, 0.15]]
            .map(([x, y, r, k]) => `{ vec2 o = mp - vec2(${x.toFixed(2)}, ${y.toFixed(2)}); float l = length(o) / ${r.toFixed(3)}, an = atan(o.y, o.x); ray += ${k.toFixed(2)} * (exp(-l * l) * 0.5 + exp(-l * 0.32) * (0.25 + 0.75 * smoothstep(0.42, 0.75, nz(vec2(an * 0.6366, ${(0.13 + x).toFixed(2)}), 0.0).g))); }`).join('\n          ')}
          float high = nz(mp * 0.62 + 0.2, 0.0).g - 0.5;   // the broken highlands
          vec3 mn = vec3(mp, sqrt(max(1.0 - dot(mp, mp), 0.0)));
          // a rough ball lit from beside the eye: flat to the limb, and dark past the terminator
          float day = smoothstep(-0.10, 0.42, dot(mn, vec3(0.36, 0.10, 0.928)) + high * 0.25);
          col = mix(col, mix(vec3(1.0, 0.95, 0.86), vec3(0.88, 0.92, 1.0), sea * 0.5) * 1.5 * (0.10 + 0.90 * day) * (1.0 - 0.60 * sea * (0.8 + high) + high * 0.55 * (1.0 - sea) + 0.42 * min(ray, 1.0)), disc);
        }
        float mo = max(ma - mr * 0.5, 0.0), veil = 0.35 + 0.9 * cl;
        col = mix(col, clCol, cl * 0.80 * (1.0 - (0.92 - 0.55 * thick) * disc));
        col += (vec3(0.36, 0.39, 0.42) * exp(-mo * 85.0) * (1.0 - 0.7 * disc) + vec3(0.065, 0.082, 0.100) * exp(-mo * 17.0)
          + vec3(0.070, 0.036, 0.012) * exp(-pow((ma - 0.040) / 0.012, 2.0))) * veil * (1.0 - 0.45 * thick);

        /* a shooting star, now and then */
        if (uMeteor.w >= 0.0) {
          vec3 m0 = uMeteor.xyz, sideN = normalize(cross(m0, uMeteorDir));
          float al = dot(d, uMeteorDir) / max(dot(d, m0), 0.1), ac = dot(d, sideN);
          float head = uMeteor.w * 0.42, tail = head - al;
          float w = max(uPix * 0.8, 0.0007);
          float streak = exp(-ac * ac / (w * w)) * step(0.0, tail) * exp(-tail * 16.0) * step(0.0, al) * step(0.0, dot(d, m0));
          col += vec3(0.8, 0.9, 1.0) * streak * 2.4 * sin(3.14159 * uMeteor.w) * (1.0 - 0.7 * cl);
        }

        /* the mountains, and the forest at their feet */
        if (e < ${RANGE_H.toFixed(2)}) {
          vec4 m = textureLod(tRange, vec2(atan(d.x, -d.z) / 6.2831853, e / ${RANGE_H.toFixed(2)}), log2(uPix * 1304.0));
          col = col * (1.0 - m.a) + m.rgb;
        }
        col = mix(col, uFog, smoothstep(0.035, -0.01, e));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(450, 48, 24), mat);
  mesh.renderOrder = 0.95;   // after all that hides it
  mesh.frustumCulled = false;
  mesh.userData.uniforms = uniforms;

  /* ---- shooting stars: one every so often, or where the sky is clicked ---- */
  const met = { t: -1, next: 14, dur: 0.9 };
  mesh.userData.shoot = (dir) => {
    const m = uniforms.uMeteor.value, side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const s = Math.random() < 0.5 ? -1 : 1;
    const v = side.multiplyScalar(s).add(new THREE.Vector3(0, -0.45 - Math.random() * 0.4, 0));
    v.addScaledVector(dir, -v.dot(dir)).normalize();
    uniforms.uMeteorDir.value.copy(v);
    m.set(dir.x, dir.y, dir.z, 0);
    met.t = 0;
    met.dur = 0.7 + Math.random() * 0.5;
  };
  mesh.userData.update = (t, dt, cam) => {
    uniforms.uTime.value = t;
    mesh.position.copy(cam.position);
    if (met.t >= 0) {
      met.t += dt / met.dur;
      if (met.t >= 1) { met.t = -1; met.next = t + 25 + Math.random() * 50; }
      uniforms.uMeteor.value.w = met.t;
    } else if (t > met.next && dt > 0) {
      const f = cam.getWorldDirection(new THREE.Vector3()), a = Math.atan2(f.x, -f.z) + (Math.random() - 0.5) * 0.9, e = 0.3 + Math.random() * 0.25;
      mesh.userData.shoot(new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)));
    }
  };
  return mesh;
}
