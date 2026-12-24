import * as THREE from 'three';
import { clamp, lerp, damp, smoothstep, TAU } from '../util.js';

/*
  How the animals move. Nothing is played back: each frame the pose is worked out from what the
  animal is doing.

  - Its feet are planted in the snow and stay where they are until the gait lifts them. A foot in
    the air heads for where it will be needed half a step on, so nothing slides, whatever the speed
    or the turn. A standing animal shuffles a foot only when it has been left too far behind.
  - The legs are bent to reach from the body to the feet: two bones by the law of cosines, and the
    long bone above the foot by a rule for each leg.
  - The back, neck, head, ears and tail are turned a little at each joint, eased by springs, so a
    look starts quickly and settles.

  A creature works in world coordinates (doubles), and its bones are set in scene coordinates. Its
  heading `yaw` turns x, forward, toward (cos yaw, 0, -sin yaw).
*/

const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), I4 = new THREE.Matrix4();
const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), e1 = new THREE.Euler(0, 0, 0, 'YZX');
const mA = new THREE.Matrix4(), mB = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
const turnTo = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
export { turnTo };

// a value drawn toward a goal as by a well damped spring; w is how stiff
export class Spring {
  constructor(x = 0, w = 7) { this.x = x; this.v = 0; this.w = w; }
  to(goal, dt, w = this.w) {
    const e = Math.exp(-w * dt), d = this.x - goal, k = this.v + w * d;
    this.x = goal + (d + k * dt) * e; this.v = (this.v - w * k * dt) * e;
    return this.x;
  }
}

// The skeleton and the two meshes that follow it: one to be seen, and one that throws the shadow.
export class Puppet {
  constructor(def, body, mat, shadeMat, size = 1) {
    this.def = def; this.body = body; this.size = def.size * size;
    this.at = def.bones.map((b) => new THREE.Vector3(...b.at));
    this.names = Object.fromEntries(def.bones.map((b, i) => [b.name, i]));
    this.parent = def.bones.map((b) => (b.parent ? this.names[b.parent] : -1));
    this.pos = this.at.map((p) => p.clone());          // of each bone's joint, in the scene
    this.rot = this.at.map(() => new THREE.Quaternion());
    this.own = this.at.map(() => new THREE.Quaternion());   // its turn at the joint
    this.scl = this.at.map(() => one.clone());
    this.bones = this.at.map(() => { const b = new THREE.Bone(); b.matrixAutoUpdate = false; return b; });
    this.skeleton = new THREE.Skeleton(this.bones, this.bones.map(() => I4));
    // (three would work the sphere out from every hair the first time it draws one, which takes a whole frame)
    const mk = (geo, m) => { const s = new THREE.SkinnedMesh(geo, m); s.bind(this.skeleton, I4); s.frustumCulled = false; s.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6); s.matrixAutoUpdate = false; return s; };
    const own = new THREE.BufferGeometry();     // its own draw range, on shared buffers
    for (const k in body.full.attributes) own.setAttribute(k, body.full.attributes[k]);
    own.setIndex(body.full.index);
    this.mesh = mk(own, mat);
    this.shade = mk(body.plain, shadeMat);
  }
  setSize(s) { this.size = s; }
  // from far off fewer layers of fur are drawn
  layers(n) { const r = this.body.ranges; this.mesh.geometry.setDrawRange(0, r[Math.min(n, r.length - 1)]); }
  turn(name, yaw, pitch, roll) { this.own[this.names[name]].setFromEuler(e1.set(roll, yaw, pitch, 'YZX')); }
  // carries a bone along with its parent
  follow(i) {
    const p = this.parent[i];
    this.rot[i].copy(this.rot[p]).multiply(this.own[i]);
    this.pos[i].copy(this.at[i]).sub(this.at[p]).multiplyScalar(this.size).applyQuaternion(this.rot[p]).add(this.pos[p]);
  }
  commit() {
    for (let i = 0; i < this.bones.length; i++) {
      v1.copy(this.scl[i]).multiplyScalar(this.size);
      this.bones[i].matrixWorld.compose(this.pos[i], this.rot[i], v1).multiply(mA.makeTranslation(-this.at[i].x, -this.at[i].y, -this.at[i].z));
    }
  }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.skeleton.dispose(); }
}

const LEGS = ['fR', 'fL', 'hR', 'hL'];
// when in the cycle each foot is lifted, and for how much of it it stands
const GAITS = {
  walk: { off: [0.25, 0.75, 0.0, 0.5], duty: 0.64 },
  trot: { off: [0.0, 0.5, 0.5, 0.0], duty: 0.46 },
  // A gallop: the hind feet land at 0 and 0.10, one after the other, and push off; the body flies
  // stretched out; the forefeet land at 0.46 and 0.58, the other way round; and it flies again,
  // gathered up, at about 0.9.
  run: { off: [0.79, 0.67, 0.21, 0.31], duty: 0.21 },
};
// A hare's bound. The forefeet come down one after the other; the hind feet swing past them on either
// side, land together ahead of their prints, and throw it into a long flat leap. These are the times
// at which the feet land; how long they stand depends on the speed.
const BOUND = [0.60, 0.48, 0.0, 0.05];

export class Walker extends Puppet {
  // ground(x, z) is the height of the snow at a place of the world
  constructor(def, body, mat, shadeMat, { size = 1, ground, r }) {
    super(def, body, mat, shadeMat, size);
    this.ground = ground; this.r = r;
    this.x = this.z = this.y = 0; this.yaw = 0; this.v = 0; this.phase = 0; this.t = r() * 100;
    this.slope = new Spring(0, 5); this.bank = new Spring(0, 5); this.height = new Spring(0, 9);
    this.want = { speed: 0, yaw: 0, look: null, graze: 0, alert: 0, sit: 0, flag: 0, tilt: 0, paw: 0, crouch: 0 };   // what its mind asks of it
    this.neckYaw = new Spring(0, 7); this.neckPitch = new Spring(0, 7); this.graze = new Spring(0, 2.6); this.alert = new Spring(0, 4); this.sit = new Spring(0, 3.5); this.flag = new Spring(0, 5); this.tilt = new Spring(0, 8); this.paw = new Spring(0, 6); this.crouch = new Spring(0, 12);
    this.line = this.line2 = 1;    // how far apart its left and right feet are set, fore and hind
    this.tailYaw = [0, 1, 2, 3].map((k) => new Spring(0, 9 - 1.6 * k)); this.tailPitch = [0, 1, 2, 3].map((k) => new Spring(0, 10 - 1.6 * k));
    this.ears = [0, 1].map(() => ({ yaw: new Spring(0, 14), goal: 0, next: 0, flick: 0 }));
    this.blink = 0; this.nextBlink = 1 + 3 * r(); this.chew = 0;
    this.fleet = 0;                // how far it has settled into a run
    this.spin = 0;
    this.setSize(this.size);
  }
  setSize(S) {
    const def = this.def;
    this.size = S;
    this.sink = def.gait.sink * S;
    this.legs = LEGS.map((name) => {
      const J = def.legs[name[0]], s = name[1] === 'R' ? 1 : -1, P = J.map((p) => new THREE.Vector3(p[0], p[1], p[2] * s)), i = [0, 1, 2, 3].map((k) => this.names[name[0] + k + name[1]]);
      const dir = (a, b) => v1.subVectors(P[b], P[a]).setZ(0).normalize().clone();
      const lean = (a, b) => Math.atan2(P[a].x - P[b].x, P[a].y - P[b].y);
      return {
        fore: name[0] === 'f', i, root: P[0], L: [P[0].distanceTo(P[1]) * S, P[1].distanceTo(P[2]) * S, P[2].distanceTo(P[3]) * S],
        rest: [dir(0, 1), dir(1, 2), dir(2, 3)], tilt0: lean(2, 3), lean0: lean(0, 3), knuckle: P[3].y * S, home: new THREE.Vector3(P[3].x * S, 0, P[3].z * S),
        p: { x: 0, y: 0, z: 0 }, from: { x: 0, z: 0 }, q: 1, dur: 1, high: 0, was: false, yaw: 0,
      };
    });
  }
  place(x, z, yaw) {
    this.x = x; this.z = z; this.yaw = this.want.yaw = yaw; this.v = 0;
    this.y = this.ground(x, z); this.height.x = this.y; this.height.v = 0;
    for (const l of this.legs) { this.home(l, 0, l.p); l.q = 1; l.yaw = yaw; }
  }
  // where a foot belongs under the body, `ahead` metres farther along
  home(l, ahead, out) {
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw), hx = l.home.x + ahead, hz = l.home.z * (l.fore ? this.line : this.line2);
    out.x = this.x + hx * c + hz * s; out.z = this.z - hx * s + hz * c;
    out.y = this.ground(out.x, out.z);
    return out;
  }

  update(dt, shift, eyes) {
    const w = this.want, g = this.def.gait, S = this.size, still = dt <= 0;
    dt = Math.min(dt, 0.05);
    this.t += dt;
    /* ---- the body goes along ---- */
    this.v = damp(this.v, w.speed, w.speed > this.v ? (w.dash ? 5 : 2.4) : 3.6, dt);
    if (this.v < 0.02 && w.speed === 0) this.v = 0;
    const turn = turnTo(this.yaw, w.yaw), most = (0.5 + 1.1 * Math.min(1, this.v / 1.2)) * (g.bound ? 2.2 : 1.25);
    const spin = clamp(turn * 2.6, -most, most);
    this.spin = damp(this.spin, Math.abs(turn) < 0.01 && this.v === 0 ? 0 : spin, 6, dt);
    this.yaw += this.spin * dt;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    this.x += this.v * c * dt; this.z -= this.v * s * dt;

    this.line = this.line2 = 1 - (g.narrow ?? 0) * smoothstep(0.25, 1, this.v);
    if (g.wide) this.line2 = 1 + g.wide * smoothstep(0.25, 1, this.v);

    /* ---- the gait ---- */
    const kind = g.bound ? 'bound' : this.v / S > (g.runAt ?? 99) ? 'run' : this.v / S > g.trotAt ? 'trot' : 'walk', fast = this.v / S, duties = g.bound ? [0, 1].map((h) => lerp(0.44, h ? 0.27 : 0.19, smoothstep(0.3, 3.5, fast))) : [GAITS[kind].duty, GAITS[kind].duty], off = g.bound ? BOUND.map((t, k) => (t + duties[k >> 1]) % 1) : GAITS[kind].off;
    const base = kind === 'walk' ? g.walk : kind === 'run' ? g.run : g.trot, ref = kind === 'walk' ? g.trotAt * 0.6 : kind === 'trot' ? g.trotAt * 1.7 : kind === 'run' ? g.runAt * 1.8 : 2.2;
    const stride = g.bound ? S * clamp(0.30 + 0.25 * fast, 0.36, 1.6) : base * S * clamp(0.6 + 0.4 * fast / ref, 0.55, 1.35), freq = this.v / stride;
    this.going = this.v > 0.05 ? kind : 'stand';
    const before = this.phase;
    this.phase = (this.phase + freq * dt) % 1;
    let up = 0;
    for (const l of this.legs) up += l.q < 1;
    this.legs.forEach((l, k) => {
      const duty = duties[k >> 1], lift = (this.phase - off[k] + 1) % 1, was = (before - off[k] + 1) % 1, stand = duty / Math.max(freq, 0.01);
      if (l.q >= 1) {
        this.home(l, 0, v1);
        const far = Math.hypot(v1.x - l.p.x, v1.z - l.p.z);
        // lifted by the gait, or, when all but standing, because it is out of place
        if ((this.v > 0.08 && lift < was) || (this.v > 0.08 && far > Math.min(0.62 * stride, 0.8 * (l.L[0] + l.L[1] + l.L[2])) && up < (g.bound ? 4 : 2)) || (this.v <= 0.3 && up < 1 && far > 0.055 * S * (g.bound ? 0.6 : 1) + 0.03)) {
          l.q = 0; l.from.x = l.p.x; l.from.z = l.p.z; l.fromY = l.p.y; up++;
          l.dur = this.v > 0.3 ? (1 - duty) / freq : 0.42 * Math.sqrt(S);
          l.lift = g.lift * S * (kind === 'walk' ? clamp(0.35 + far / (0.5 * stride), 0.4, 1) : g.bound ? 0.5 + (l.fore ? 0.8 : 0.35) * smoothstep(0.3, 3, fast) : 1.15);
        }
      }
      if (l.q < 1) {
        l.q = Math.min(1, l.q + dt / l.dur);
        // it lands ahead of its place by half of what the body will cover while it stands
        this.home(l, this.v * ((1 - l.q) * l.dur + (this.v > 0.3 ? Math.min(stand, 0.8) * 0.5 : 0)) + (g.bound && !l.fore ? 0.05 * S * Math.min(1, fast) : 0), v2);
        const q = g.bound ? Math.pow(l.q, lerp(1, l.fore ? 0.75 : 1.45, Math.min(1, fast / 3))) : l.q, e = q * q * (3 - 2 * q);
        if (l.q < 0.86 || !l.to) l.to = { x: v2.x, y: v2.y, z: v2.z };
        l.p.x = lerp(l.from.x, l.to.x, e); l.p.z = lerp(l.from.z, l.to.z, e);
        l.high = l.lift * Math.sin(Math.PI * Math.pow(l.q, 0.8)) ** 0.9;
        l.p.y = Math.max(lerp(l.fromY, l.to.y, e), this.ground(l.p.x, l.p.z)) + l.high;
        l.yaw += turnTo(l.yaw, this.yaw) * Math.min(1, dt * 14);
        if (l.q >= 1) { l.p.y = l.to.y; l.high = 0; l.to = null; this.onStep?.(l, this); }
      }
    });

    /* ---- the lie of the body ---- */
    const [fr, fl, hr, hl] = this.legs.map((l) => l.p.y - l.high * 0.85);
    const front = (fr + fl) / 2, back = (hr + hl) / 2, reach = this.legs[0].home.x - this.legs[2].home.x;
    const lean = this.slope.to(Math.atan2(front - back, reach) * 0.85, dt), bank = this.bank.to(clamp((fl + hl - fr - hr) * 0.3, -0.15, 0.15) - this.spin * this.v * 0.05, dt);
    const ph = this.phase * TAU, go = smoothstep(0.05, 0.6, this.v);
    const fleet = this.fleet = damp(this.fleet, kind === 'run' ? 1 : 0, 6, dt);
    let bob = 0, pitch = lean, sway = 0, roll = bank;
    if (kind === 'walk') { bob = go * 0.010 * S * Math.cos(ph * 2 + 0.8); pitch += go * 0.012 * Math.sin(ph * 2); sway = go * 0.045 * Math.sin(ph); roll += go * 0.022 * Math.sin(ph); }
    else if (kind === 'trot') { bob = go * 0.020 * S * Math.cos(ph * 2 - 0.4); sway = go * 0.025 * Math.sin(ph); }
    // it flows along, its back rounding and stretching but hardly rising
    const round = fleet * Math.cos(ph - 0.9 * TAU);
    if (kind === 'run') bob = -0.010 * S * round;
    pitch += 0.16 * round;
    // A bound: gathered up at 0.88, the rump high and the back round; stretched out at 0.38. It is
    // off the ground at both, and its shoulders go up with the push and down as the forefeet land.
    const bunch = kind === 'bound' ? go * Math.cos(ph - 0.88 * TAU) : 0, quick = smoothstep(0.5, 3.5, fast);
    if (kind === 'bound') { bob = go * S * ((0.010 + 0.016 * quick) * Math.cos(2 * (ph - 0.38 * TAU)) + quick * (0.016 - 0.014 * bunch)); pitch += go * (0.15 * Math.cos(ph - 0.20 * TAU) + 0.10 * (1 + bunch) - 0.04 - 0.13 * quick * Math.max(0, -bunch)); }
    const sit = this.sit.to(w.sit, dt), graze = this.graze.to(w.graze, dt), alert = this.alert.to(w.alert, dt);
    this.y = this.height.to((front + back) / 2, dt);
    const breath = 0.0022 * S * Math.sin(this.t * 1.9);
    const root = v3.set(this.x - shift.x, this.y - this.sink + bob + breath, this.z - shift.z);
    const crouch = this.crouch.to(w.crouch, dt), paw = this.paw.to(w.paw, dt);
    root.y -= (0.018 * fleet + (g.bound ? 0.075 : 0.045) * crouch) * S;   // and it runs low
    // it leans down a little to graze, and sits back on its haunches to look about
    pitch += -(this.def.stoop ?? 0.10) * graze + 0.52 * sit;
    const R0 = this.rot[0].setFromEuler(e1.set(roll, this.yaw + sway * 0.5, pitch, 'YZX'));
    v1.copy(this.at[0]); v1.y -= 0.02 * graze + (g.bound ? 0.072 : 0.12) * sit; v1.x += 0.0;
    this.pos[0].copy(v1.multiplyScalar(S)).applyQuaternion(q1.setFromEuler(e1.set(0, this.yaw, pitch * (1 - sit), 'YZX'))).add(root);
    const arch = kind === 'bound' ? -(0.24 + 0.08 * quick) * (go + bunch) : -0.23 * round;
    this.turn('spine', -sway + clamp(this.spin * 0.10, -0.16, 0.16), arch * 0.5, 0); this.turn('chest', -sway * 0.6 + clamp(this.spin * 0.10, -0.16, 0.16), arch * 0.5 - 0.05 * graze, -bank * 0.5);
    this.follow(1); this.follow(2);

    /* ---- where it looks ---- */
    let yawGoal = clamp(this.spin * 0.35, -0.5, 0.5), pitchGoal = 0;
    const calm = 1 - smoothstep(0.1, 0.6, graze);
    if (w.look) {
      const head = this.names.head;
      v1.set(w.look.x - shift.x, w.look.y, w.look.z - shift.z).sub(this.pos[head]).applyQuaternion(q1.copy(this.rot[2]).invert());
      yawGoal = clamp(Math.atan2(-v1.z, v1.x), -2.2, 2.2); pitchGoal = clamp(Math.atan2(v1.y, Math.hypot(v1.x, v1.z)) + 0.18, -0.7, 0.6);
    } else { yawGoal += 0.10 * Math.sin(this.t * 0.37) + 0.05 * Math.sin(this.t * 0.91); }
    const ny = this.neckYaw.to(yawGoal * calm, dt, w.look ? 7.5 : 4), np = this.neckPitch.to(pitchGoal * calm, dt);
    const low = (g.bound ? 0 : go) * (1 - alert) * (this.def.neckLow ?? 0.26) + 0.10 * fleet + 0.35 * crouch, nod = go * (kind === 'walk' ? 0.045 * Math.sin(ph * 2 + 2) : 0.015 * (1 - fleet) * Math.sin(ph * 2));
    // the neck reaches down in three places to bring the mouth to the snow
    const D = this.def.graze ?? [-1.02, -0.62, 0.20], browse = graze * (0.05 * Math.sin(this.t * 0.8) + 0.03 * Math.sin(this.t * 2.1));
    this.turn('neck1', ny * 0.30, D[0] * graze - low + nod + np * 0.2 + 0.10 * alert - pitch * 0.35 * (1 - graze), 0);
    this.turn('neck2', ny * 0.34, D[1] * graze + low * 0.35 + np * 0.25 + browse - 0.14 * sit, 0);
    this.turn('head', ny * 0.36, D[2] * graze + low * 0.6 - nod + np * 0.55 + browse + 0.02 * Math.sin(this.t * 1.3) * (1 - alert) - 0.12 * sit + 0.12 * bunch, this.tilt.to(w.tilt, dt));
    for (const n of ['neck1', 'neck2', 'head']) this.follow(this.names[n]);

    /* ---- eyelids, ears and tail ---- */
    this.nextBlink -= dt;
    if (this.nextBlink < 0) { this.blink = 1; this.nextBlink = 1.5 + 5 * this.r(); }
    this.blink = Math.max(0, this.blink - dt / 0.17);
    this.scl[this.names.eyes].set(1, 1 - 0.92 * Math.sin(Math.PI * this.blink), 1);
    this.follow(this.names.eyes);
    this.ears.forEach((ear, k) => {
      const side = k ? 1 : -1;   // 1: left
      ear.next -= dt;
      if (ear.next < 0) { ear.next = 0.7 + 3.5 * this.r(); ear.goal = (this.r() - 0.35) * 1.1 * (1 - alert); if (this.r() < 0.25) ear.flick = 1; }
      ear.flick = Math.max(0, ear.flick - dt / 0.32);
      const a = ear.yaw.to(ear.goal, dt) + 0.7 * Math.sin(ear.flick * TAU * 1.5) * ear.flick, flat = go * (kind === 'walk' ? 0.1 : 0.45) * (1 - alert);
      this.turn(k ? 'earL' : 'earR', side * (a * 0.8 + flat * 0.5), g.bound ? go * 0.16 + 0.10 * bunch + 0.85 * crouch : flat * 0.7, side * -0.12 * alert);
      this.follow(this.names[k ? 'earL' : 'earR']);
    });
    const flag = this.flag.to(w.flag, dt), tails = this.def.bones.filter((b) => b.name.startsWith('tail')).length;
    for (let k = 0; k < tails; k++) {
      const hang = this.def.tail ? this.def.tail(k, go, kind, sit) : 0;
      const ty = this.tailYaw[k].to(-this.spin * 0.22 + (go * 0.10 + 0.05 * (1 - go)) * Math.sin(ph - k * 0.9 + (1 - go) * this.t * 0.8), dt), tp = this.tailPitch[k].to(hang + go * 0.05 * (1 - fleet) * Math.sin(ph * 2 - k), dt);
      this.turn('tail' + k, ty, tp - flag * (k ? 0.5 : 1.5) - (k ? -0.07 * fleet * Math.cos(ph - 0.9 * TAU - k * 0.9) : 0.13 * round), 0);
      this.follow(this.names['tail' + k]);
    }

    /* ---- the legs reach for the feet ---- */
    for (const l of this.legs) this.leg(l, shift, R0, sit);
    this.commit();
    if (still) this.phase = before;
  }

  leg(l, shift, R0, sit) {
    const [i0, i1, i2, i3] = l.i, par = this.parent[i0], [L1, L2, L3] = l.L, S = this.size, slide = this.def.gait.slide ?? 0;
    const H = this.pos[i0].copy(l.root).sub(this.at[par]).multiplyScalar(S).applyQuaternion(this.rot[par]).add(this.pos[par]);
    const D = this.pos[i3];
    D.set(l.p.x - shift.x, l.p.y + l.knuckle - this.sink, l.p.z - shift.z);
    // the shoulder blade slides along the ribs, which lengthens the reach
    if (slide) { v1.copy(X).applyQuaternion(R0); H.addScaledVector(v1, clamp(slide * (v1.dot(v2.subVectors(D, H)) - (l.home.x - l.root.x * S)), -0.04 * S, 0.04 * S) * (l.fore ? 1 : 0.5)); }
    // one forefoot held up, in doubt
    const held = l === this.legs[1] ? this.paw.x : 0;
    if (held > 0.01) D.addScaledVector(Y, 0.075 * S * held).addScaledVector(v1.copy(X).applyQuaternion(R0), 0.022 * S * held);
    if (this.def.gait.bound && l.fore && sit > 0.01) D.addScaledVector(v1.copy(X).applyQuaternion(q1.setFromEuler(e1.set(0, this.yaw, 0, 'YZX'))), -0.040 * S * sit);   // sitting, it draws its forefeet in under it
    const f = v1.copy(X).applyQuaternion(R0), HD = v2.subVectors(H, D);
    // the plane the leg bends in: n points to the right, up0 as near upright as the plane allows
    const n = _n.crossVectors(f, HD).normalize(), up0 = _u.copy(Y).addScaledVector(n, -n.y).normalize(), fw = _f.crossVectors(up0, n).normalize();
    const lean = Math.atan2(HD.dot(fw), HD.dot(up0)) - l.lean0, swing = Math.max(l.q < 1 ? Math.sin(Math.PI * Math.min(1, l.q * 1.15)) : 0, 0.9 * held);
    // a hare's hind feet trail behind it after the push, soles up, before they swing forward
    const bound = this.def.gait.bound, trail = bound && !l.fore && l.q < 0.7 ? Math.sin(Math.PI * l.q / 0.7) * smoothstep(0.6, 4, this.v / S) : 0;
    const tilt = l.fore ? l.tilt0 + lean * 0.85 + swing * 0.95 : l.tilt0 + lean * 0.8 - (bound ? -1.05 * trail : 0.30 * swing);
    const Cc = this.pos[i2].copy(D).addScaledVector(up0, Math.cos(tilt) * L3).addScaledVector(fw, Math.sin(tilt) * L3);
    const HC = _c.subVectors(Cc, H);
    let d = HC.length();
    const most = (L1 + L2) * 0.997, least = Math.abs(L1 - L2) * 1.05 + 1e-4;
    HC.divideScalar(d || 1);
    if (d > most) { d = most; Cc.copy(H).addScaledVector(HC, d); D.sub(Cc).setLength(L3).add(Cc); }   // out of reach: the leg goes straight, and the foot follows
    else if (d < least) d = least;
    const ca = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1), sa = Math.sqrt(1 - ca * ca) * (l.fore ? -1 : 1);
    const perp = _p.crossVectors(n, HC);   // forward of the line from hip to hock
    const B = this.pos[i1].copy(H).addScaledVector(HC, ca * L1).addScaledVector(perp, sa * L1);
    this.aim(i0, l.rest[0], _d.subVectors(B, H).normalize(), n);
    this.aim(i1, l.rest[1], _d.subVectors(Cc, B).normalize(), n);
    this.aim(i2, l.rest[2], _d.subVectors(D, Cc).normalize(), n);
    // the foot lies flat, and hangs while it is in the air
    this.rot[i3].setFromEuler(e1.set(0, l.yaw || this.yaw, 0, 'YZX')).multiply(q1.setFromAxisAngle(Z, (bound && !l.fore ? -1.7 * trail : -swing * (l.fore ? 1.0 : 0.75)) + (l.q < 1 ? 0 : -clamp(lean, 0, 0.6) * 0.5)));
  }
  // turns a bone so that what pointed along `rest` points along `dir`, with n still to the right
  aim(i, rest, dir, n) {
    mA.makeBasis(rest, _t.crossVectors(Z, rest), Z);
    mB.makeBasis(dir, _t.crossVectors(n, dir), n);
    this.rot[i].setFromRotationMatrix(mB.multiply(mA.transpose()));
  }
}
const _n = new THREE.Vector3(), _u = new THREE.Vector3(), _f = new THREE.Vector3(), _c = new THREE.Vector3(), _p = new THREE.Vector3(), _d = new THREE.Vector3(), _t = new THREE.Vector3();

/* ---- the owl: it sits and turns its head, and may fly off ----
   In flight the wings beat deep and slowly. They go down stretched out, turned a little nose down,
   and forward; the stroke starts at the shoulder and runs out to the tip, which bends up under the
   load. They come up quicker, elbow first, with the wrist folded and the tip trailing. The body
   rises on each downstroke and sinks on the way up, while the head stays level. */
const LEAN = 1.18;             // how far the body tips forward to fly
export class Owl extends Puppet {
  constructor(def, body, mat, shadeMat, { size = 1, r }) {
    super(def, body, mat, shadeMat, size);
    this.r = r; this.t = r() * 50;
    this.x = this.y = this.z = 0; this.yaw = 0;
    this.want = { look: null, tilt: 0, hoot: 0, crouch: 0 };
    this.headYaw = new Spring(0, 9); this.headPitch = new Spring(0, 9); this.tilt = new Spring(0, 7); this.puff = new Spring(0, 6); this.crouch = new Spring(0, 11); this.lids = new Spring(0.2, 5);
    this.drowse = 0; this.nextDrowse = 0;
    this.blink = 0; this.nextBlink = 2; this.facing = 0; this.nextLook = 0;
    this.place(0, 0, 0, 0);
  }
  place(x, y, z, yaw) { this.x = x; this.y = y; this.z = z; this.yaw = yaw; this.open = 0; this.pitch = this.roll = 0; this.beat = 0; this.flap = 1; this.rate = 2.6; this.crouch.x = this.crouch.v = 0; }
  update(dt, shift) {
    dt = Math.min(dt, 0.05); this.t += dt;
    const w = this.want, N = this.names, S = this.size, o = smoothstep(0, 1, this.open), puff = this.puff.to(w.hoot, dt), low = this.crouch.to(w.crouch, dt);
    // where the wings are in their beat: 1 at the top, -1 at the bottom. The way up is the shorter.
    this.beat = (this.beat + dt * this.rate) % 1;
    const DOWN = 0.57, F = this.flap, turn = (lag) => { const u = (this.beat - lag + 1) % 1; return u < DOWN ? Math.PI * u / DOWN : Math.PI * (1 + (u - DOWN) / (1 - DOWN)); };
    const a0 = turn(0), a1 = turn(0.07), a2 = turn(0.13), push = Math.max(0, Math.sin(a0)), up = (a) => Math.max(0, -Math.sin(a));
    const heave = o * F * (0.030 * Math.sin(a0 - 0.9)), nod = o * F * 0.07 * Math.sin(a0 - 0.4);

    this.rot[0].setFromEuler(e1.set(this.roll, this.yaw, this.pitch - LEAN * o + nod - 0.22 * puff - 0.55 * low * (1 - o) + 0.012 * Math.sin(this.t * 0.7), 'YZX'));
    this.pos[0].set(this.x - shift.x, this.y + (this.at[0].y - 0.022 * low * (1 - o) + heave) * S, this.z - shift.z);
    this.scl[0].set(1 + 0.10 * puff - 0.17 * o, 1 + 0.004 * Math.sin(this.t * 1.7) + 0.07 * o, 1 + 0.07 * puff - 0.07 * o);   // drawn out long as it flies
    // it looks about in quick turns with long rests between them, and can look right behind it
    let pitchGoal = 0;
    if (w.look) {
      v1.set(w.look.x - shift.x, w.look.y, w.look.z - shift.z).sub(this.pos[1]);
      const flat = Math.atan2(-v1.z, v1.x);
      const goal = clamp(turnTo(this.yaw, flat), -2.75, 2.75);
      if (Math.abs(goal - this.facing) > 0.10) this.facing = goal;
      pitchGoal = clamp(Math.atan2(v1.y, Math.hypot(v1.x, v1.z)), -0.95, 0.6);
    } else if ((this.nextLook -= dt) < 0) { this.nextLook = 1.5 + 5 * this.r(); this.facing = (this.r() - 0.5) * 3.2; this.idlePitch = (this.r() - 0.6) * 0.4; }
    if (!w.look) pitchGoal = this.idlePitch ?? 0;
    const fly = Math.max(o, low), hy = this.headYaw.to(this.facing * (1 - fly), dt), hp = this.headPitch.to(pitchGoal * (1 - fly), dt);
    this.own[1].setFromEuler(e1.set(this.tilt.to(w.tilt, dt) - this.roll * 0.7 * o, hy, hp * 0.9 + 1.02 * o - nod + 0.42 * low * (1 - o) + 0.10 * puff, 'YZX'));
    this.follow(1);
    this.pos[1].y -= (0.012 * puff + heave * 0.45) * S;
    if (o > 0) this.pos[1].addScaledVector(v1.copy(Y).applyQuaternion(this.rot[0]), 0.066 * o * S);   // and stretched forward, clear of the shoulders, as it flies
    this.nextBlink -= dt;
    if (this.nextBlink < 0) { this.blink = 1; this.nextBlink = 2 + 6 * this.r(); }
    this.blink = Math.max(0, this.blink - dt / 0.26);
    // Its lids hang half over its eyes, now more and now less. They lift a little when someone comes
    // near and when it flies, and close as it blinks and while it hoots.
    if ((this.nextDrowse -= dt) < 0) { this.nextDrowse = 3 + 6 * this.r(); this.drowse = this.r() < 0.25 ? 0.05 : 0.28 + 0.16 * this.r(); }
    const lid = this.lids.to(Math.max(fly * 0.42, w.look ? 0.26 + 0.10 * smoothstep(16, 6, this.far ?? 99) + 0.4 * this.drowse : this.drowse), dt) * (1 - puff) - 0.55 * puff, shut0 = Math.sin(Math.PI * this.blink), lift0 = lerp(lid, -1.15, shut0);
    this.turn('lidR', 0, lift0, -0.07 * (1 - shut0)); this.turn('lidL', 0, lift0, 0.07 * (1 - shut0));
    // the tail opens into a fan, and tips with each beat and into each turn
    this.turn('tail', -this.roll * 0.25 * o, 0.10 * o + 0.12 * o * F * Math.sin(a0 + 0.6), this.roll * 0.35 * o); this.scl[N.tail].set(1, 1 + 0.35 * o, 1 + 0.7 * o);
    this.turn('footR', 0, -1.3 * o, 0); this.turn('footL', 0, -1.3 * o, 0); this.turn('foldR', 0, 0, 0); this.turn('foldL', 0, 0, 0);
    for (const n of ['eyes', 'lidR', 'lidL', 'tail', 'footR', 'footL', 'foldR', 'foldL', 'wingR', 'wingL']) this.follow(N[n]);

    // The wings are drawn in the body's own frame, which is upright, and LEAN lays them level again.
    // They unfold from along the sides: swung forward from the shoulder while the wrist straightens.
    const out = smoothstep(0.05, 0.95, this.open), shut = 1 - out, glide = 1 - F, sway = 0.02 * Math.sin(this.t * 2.3) * glide;
    for (const [s, g] of [['R', 1], ['L', -1]]) {
      const i = N['wing' + s], j = N['fore' + s], k = N['hand' + s];
      this.scl[N['fold' + s]].setScalar(1 - 0.72 * smoothstep(0, 0.5, this.open));
      const size = this.open > 0 ? 1 : 0.001;
      this.scl[i].set(lerp(0.45, 1, out) * size, size, lerp(0.35, 1, out) * size);
      this.scl[j].set(lerp(0.45, 1, out) * size, size, lerp(0.35, 1 - 0.10 * F * up(a1), out) * size);
      this.scl[k].set(lerp(0.45, 1, out) * size, size, lerp(0.35, 1 - 0.16 * F * up(a2), out) * size);
      // the shoulder: raised and lowered, drawn back or forward, and turned about its length
      const lift = out * (0.16 * glide + 0.10 * F + 0.86 * F * Math.cos(a0) + 0.18 * F * up(a0)) + sway - 0.35 * shut;
      hinge(this.own[i], LEAN * o, g, lift, 1.25 * shut + F * (0.14 * Math.cos(a0) + 0.24 * up(a0)), F * (0.30 * up(a0) - 0.20 * push));
      hinge(this.own[j], 0, g, out * (-0.05 * glide + F * (0.20 * Math.cos(a1) - 0.42 * up(a1))), -0.30 * shut - 0.22 * F * up(a1), F * (0.12 * up(a1) - 0.08 * push));
      hinge(this.own[k], 0, g, out * (-0.10 * glide + F * (0.34 * Math.max(0, Math.sin(a2)) - 0.72 * up(a2)) + 0.16 * F * Math.cos(a2)), 1.0 * shut + 0.10 * glide + F * (0.62 * up(a2) - 0.06), F * (0.22 * up(a2) - 0.14 * push));
      this.rot[i].copy(this.rot[0]).multiply(this.own[i]);
      for (const [c, p] of [[j, i], [k, j]]) {
        this.rot[c].copy(this.rot[p]).multiply(this.own[c]);
        this.pos[c].copy(this.at[c]).sub(this.at[p]).multiply(this.scl[p]).multiplyScalar(S).applyQuaternion(this.rot[p]).add(this.pos[p]);
      }
    }
    this.commit();
  }
}
// A joint of a wing: `lean` tips the whole wing about the line between the shoulders, then it is
// raised, swept back and twisted, front edge up. g is 1 for the right wing and -1 for the left.
function hinge(q, lean, g, up, back, twist) {
  q.setFromAxisAngle(Z, lean).multiply(q2.setFromAxisAngle(X, -g * up)).multiply(q2.setFromAxisAngle(Y, -g * back)).multiply(q2.setFromAxisAngle(Z, twist));
}
