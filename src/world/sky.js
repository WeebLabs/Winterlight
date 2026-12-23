import * as THREE from 'three';
import { COLORS, MOON_DIR } from '../config.js';
import { hash2 } from '../util.js';

/*
  The sky: a deep blue gradient that meets the fog colour at the horizon, fine stars of many
  sizes and a few colours that twinkle gently, a faint Milky Way, thin drifting cloud lit by the
  moon, the moon itself, and snowy mountains, with the forest going on at their feet: three ridges
  of spruces, one behind the other, each paler than the one in front.
  It follows the camera, so it is always infinitely far.

  The clouds, the mountains and the mottling of the Milky Way all read one small texture of
  repeating noise, which keeps the sky cheap.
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
    uMount: { value: COLORS.mountain },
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
    depthTest: false,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith, uHorizon, uFog, uMount, uMoonDir, uMeteorDir;
      uniform vec4 uMeteor;
      uniform float uTime, uPix;
      uniform sampler2D tNoise;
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
      // skyline of a range: broad massifs with sharp crests, from az in turns
      float range(float az, float row, float lo, float hi, float freq) {
        float a = nz(vec2(az * freq, row), 0.0).r;
        float r1 = 1.0 - abs(2.0 * nz(vec2(az * freq * 2.0, row + 0.31), 0.0).r - 1.0);
        float r2 = 1.0 - abs(2.0 * nz(vec2(az * freq * 6.0, row + 0.67), 0.0).g - 1.0);
        return lo + (hi - lo) * (smoothstep(0.3, 0.7, a) * 0.55 + r1 * r1 * 0.32 + r2 * 0.13);
      }
      // the tops of a row of spruces, as a height above the ridge they stand on: n of them to a turn
      float spruces(float az, float n, float seed) {
        float x = az * n, top = 0.0;
        for (int k = -1; k <= 1; k++) {
          float c = floor(x) + float(k);
          vec3 h = h33(vec3(mod(c, n), seed, 3.0));
          float dx = abs(x - c - 0.25 - 0.5 * h.x), H = 0.35 + 0.65 * h.y * h.y + 0.25 * h.z, w = 0.42 + 0.3 * h.z;
          // boughs: the outline steps in and out on its way up
          float y = 1.0 - dx / w;
          y += 0.10 * (abs(fract(y * (5.0 + 3.0 * h.x)) - 0.5) - 0.25) * smoothstep(1.0, 0.7, y);
          top = max(top, H * y);
        }
        return max(top, 0.0);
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

        /* thin cloud on a flat layer overhead, so it stretches toward the horizon */
        vec2 cp = d.xz / (e + 0.16);
        float c1 = nz(cp * 0.085 - uTime * vec2(0.00045, 0.0003), 0.0).r;
        float c2 = nz(cp * vec2(0.21, 0.27) - uTime * vec2(0.0009, 0.0004) + c1 * 0.12, 0.0).g;
        // it is snowing, so there is cloud nearly everywhere: thick banks, and thin places between
        float cl = (0.38 + 0.62 * smoothstep(0.40, 0.72, c1 * 0.62 + c2 * 0.42)) * smoothstep(0.0, 0.12, e);
        float edge = cl * (1.0 - cl) * 4.0;
        vec3 clCol = uHorizon * 0.85 + vec3(0.030, 0.042, 0.070) + vec3(0.13, 0.16, 0.22) * (pow(md, 5.0) * 0.5 + pow(md, 60.0) * 3.0) * (0.45 + 0.55 * edge);
        float air = smoothstep(0.02, 0.32, e);   // the thick air low down hides the stars
        col += st * air * pow(1.0 - cl, 2.0) * (1.0 - smoothstep(0.985, 0.9985, md));

        /* the moon: a few days short of full, with its seas where they are, seen through the thin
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
          vec3 mn = vec3(mp, sqrt(max(1.0 - dot(mp, mp), 0.0)));
          // a rough ball lit from beside the eye: flat to the limb, and dark past the terminator
          float day = smoothstep(-0.02, 0.32, dot(mn, vec3(0.50, 0.14, 0.855)));
          col = mix(col, vec3(1.0, 0.95, 0.86) * 2.6 * day * (1.0 - 0.45 * sea + (nz(mp * 0.3, 0.0).g - 0.5) * 0.4), disc);
        }
        float mo = max(ma - mr * 0.5, 0.0), veil = 0.35 + 0.9 * cl;
        col = mix(col, clCol, cl * 0.72 * (1.0 - 0.85 * disc));
        col += (vec3(0.36, 0.39, 0.42) * exp(-mo * 85.0) * (1.0 - 0.7 * disc) + vec3(0.065, 0.082, 0.100) * exp(-mo * 17.0)
          + vec3(0.070, 0.036, 0.012) * exp(-pow((ma - 0.040) / 0.012, 2.0))) * veil;

        /* a shooting star, now and then */
        if (uMeteor.w >= 0.0) {
          vec3 m0 = uMeteor.xyz, sideN = normalize(cross(m0, uMeteorDir));
          float al = dot(d, uMeteorDir) / max(dot(d, m0), 0.1), ac = dot(d, sideN);
          float head = uMeteor.w * 0.42, tail = head - al;
          float w = max(uPix * 0.8, 0.0007);
          float streak = exp(-ac * ac / (w * w)) * step(0.0, tail) * exp(-tail * 16.0) * step(0.0, al) * step(0.0, dot(d, m0));
          col += vec3(0.8, 0.9, 1.0) * streak * 2.4 * sin(3.14159 * uMeteor.w) * (1.0 - 0.7 * cl);
        }

        /* mountains, paler with distance, their moonlit faces picked out by the slope */
        if (e < 0.30) {
          float az = atan(d.x, -d.z) / 6.2831853, da = 0.0012;
          float mside = sign(sin(atan(uMoonDir.x, -uMoonDir.z) - az * 6.2831853));
          float h1 = range(az, 0.13, 0.075, 0.235, 2.0);
          float m1 = smoothstep(h1 + uPix, h1 - uPix, e);
          if (m1 > 0.0) {
            // facets: ridges running down from the crest
            float dep = h1 - e;
            float f0 = nz(vec2(az * 11.0 + dep * 1.6, dep * 2.4 + 0.2), 0.0).g, f1 = nz(vec2(az * 11.0 + da * 11.0 + dep * 1.6, dep * 2.4 + 0.2), 0.0).g;
            float lit = clamp(0.42 + (f1 - f0) * mside * 16.0, 0.0, 1.0);
            float rock = smoothstep(0.52, 0.64, nz(vec2(az * 17.0 - dep, dep * 5.0), 0.0).g) * 0.55;
            vec3 mc = mix(uMount * 0.35, uMount * 1.25 + vec3(0.02), lit) * (1.0 - rock);
            mc = mix(mc, uHorizon * 0.9, 0.42 + 0.5 * smoothstep(0.10, 0.0, e));
            col = mix(col, mc, m1);
          }
          // the forest, ridge behind ridge, with mist lying between them
          for (int k = 0; k < 3; k++) {
            float f = float(k), n = 420.0 - 105.0 * f;
            float ridge = range(az, 0.57 + 0.17 * f, 0.050 - 0.013 * f, 0.112 - 0.026 * f, 3.0 + f);
            float h2 = ridge + (0.013 + 0.007 * f) * spruces(az, n, 11.0 + f * 7.0);
            float soft = uPix + 0.0006, m2 = smoothstep(h2 + soft, h2 - soft, e);
            if (m2 <= 0.0) continue;
            float below = max(h2 - e, 0.0);
            // moonlight catches the snowy crowns; lower down they sink into the mist of the valley
            float crown = nz(vec2(az * n * 0.11, e * n * 0.35), 0.0).g;
            vec3 tc = mix(uHorizon * (0.50 - 0.15 * f), uMount * 0.55, smoothstep(0.52, 0.74, crown) * (0.45 - 0.12 * f));
            tc = mix(tc, mix(uHorizon, uFog, 0.45 + 0.2 * f) * (0.92 - 0.08 * f), smoothstep(0.012, 0.055, below) * 0.8);
            col = mix(col, tc, m2);
          }
        }
        col = mix(col, uFog, smoothstep(0.035, -0.01, e));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(450, 48, 24), mat);
  mesh.renderOrder = -10;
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
