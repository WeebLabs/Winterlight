import * as THREE from 'three';

/*
  Light snowfall in a box that travels with the camera. Each flake drifts and sways on its own
  timing, and wraps around the box using the camera's true world position (mod the box size),
  so flakes never jump when the scene origin is rebased. Flakes fade at the box's edges and very
  close to the lens.
*/
export class Snowfall {
  constructor(kit, n = 4500) {
    this.box = new THREE.Vector3(44, 22, 44);
    const seed = new Float32Array(n * 3), size = new Float32Array(n), rate = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      seed[i * 3] = Math.random(); seed[i * 3 + 1] = Math.random(); seed[i * 3 + 2] = Math.random();
      size[i] = 0.01 + Math.random() * 0.018;
      rate[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(seed, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('aRate', new THREE.BufferAttribute(rate, 1));
    this.uniforms = {
      uTime: kit.U.uTime,
      uPxScale: kit.U.uPxScale,
      uFogDensity: kit.U.uFogDensity,
      uBox: { value: this.box },
      uCam: { value: new THREE.Vector3() },
      uCamMod: { value: new THREE.Vector3() },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        uniform float uTime, uPxScale, uFogDensity;
        uniform vec3 uBox, uCam, uCamMod;
        attribute float aSize, aRate;
        varying float vA;
        varying float vSoft;
        void main() {
          vec3 p = position * uBox;
          float t = uTime;
          p.y -= t * (0.35 + aRate * 0.4);
          p.x += t * 0.12 + sin(t * (0.25 + aRate * 0.35) + position.z * 40.0) * 0.4;
          p.z += cos(t * (0.21 + aRate * 0.3) + position.x * 37.0) * 0.3;
          vec3 rel = mod(p - uCamMod + uBox * 0.5, uBox) - uBox * 0.5;
          vec4 mv = viewMatrix * vec4(uCam + rel, 1.0);
          float depth = max(-mv.z, 0.05);
          float px = aSize * uPxScale / depth;
          float sz = max(px, 1.2);
          float k = px / sz;
          vec3 b = abs(rel) / uBox;
          float edge = 1.0 - smoothstep(0.36, 0.5, max(max(b.x, b.z), b.y));
          vSoft = smoothstep(2.5, 0.5, depth);
          float fog = exp(-pow(uFogDensity * depth, 2.0));
          vA = k * k * edge * smoothstep(0.5, 1.4, depth) * fog / (1.0 + vSoft * 5.0);
          gl_PointSize = sz * (2.0 + vSoft * 1.5);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        varying float vSoft;
        void main() {
          vec2 d = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(d, d);
          if (r2 > 1.0) discard;
          float a = mix(exp(-r2 * 9.0), exp(-r2 * 3.5) * (1.0 - r2), vSoft);
          gl_FragColor = vec4(vec3(0.62, 0.7, 0.9) * vA * a * 1.4, 1.0);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
  }
  update(camera, shift) {
    const u = this.uniforms, b = this.box, p = camera.position;
    u.uCam.value.copy(p);
    const m = (x, n) => ((x % n) + n) % n;
    u.uCamMod.value.set(m(p.x + shift.x, b.x), m(p.y, b.y), m(p.z + shift.z, b.z));
  }
}
