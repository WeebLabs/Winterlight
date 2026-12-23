import { clamp, smoothstep, noise2 } from './util.js';

/*
  What the walker hears. The wind you hear is the wind you see: each ear listens to the gusts
  (wind.js) a few metres out on its own side, so a gust comes in from upwind, passes through and
  moves off as the trees bend. Over it lie footsteps in the snow, in time with the distance
  walked; branches shedding their snow; glass baubles touching when a gust stirs a decorated
  tree; lantern hooks squeaking at the end of a wide swing; and now and then an owl, far off.

  Browsers only let a page make a sound once the viewer has clicked or pressed a key, so it
  fades in then. It falls silent while the page is hidden or the walk is paused.
*/

const STORE = 'winterlight:sound:v1';
const EAR = 13;             // how far out each ear listens for gusts (m)
const STRIDE = 0.68;        // metres to a footstep
const TICK = 0.06;          // seconds between updates of the wind's sound
const GAIN = { step: 0.11, shed: 0.30, glass: 0.075, creak: 0.080, owl: 0.013, bell: 0.55 };   // of each kind of sound, close by
const COUNT = { step: 14, shed: 4, glass: 8, creak: 5, owl: 1, bell: 2 };

export class Sound {
  constructor() {
    this.on = true;
    this.volume = 0.6;
    try {
      const o = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (o) { this.on = o.on !== false; this.volume = clamp(+o.volume || 0, 0.05, 1); }
    } catch {}
    this.ctx = null;
    this.t = 0;
    this.lastStep = null;
    this.paused = false;
    this.owlAt = 50 + Math.random() * 60;
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) this.ctx.suspend();
      else if (this.on) this.ctx.resume();
    });
  }
  get live() { return !!this.ctx && this.ctx.state === 'running' && this.on; }

  /* ---- switching it on and off ---- */
  save() { try { localStorage.setItem(STORE, JSON.stringify({ on: this.on, volume: this.volume })); } catch {} }
  // call from a click or a key press
  start() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!this.on || !AC || document.hidden) return;
    if (!this.ctx) this.build(new AC({ latencyHint: 'playback' }));
    clearTimeout(this.sleep);
    this.ctx.resume();
    this.level(1.1);
  }
  toggle() {
    if (this.on && !this.live) this.start();   // it was on, only waiting for a click
    else {
      this.on = !this.on;
      if (this.on) this.start();
      else if (this.ctx) {
        this.level(0.2);
        this.sleep = setTimeout(() => { if (!this.on) this.ctx.suspend(); }, 1200);
      }
    }
    this.save();
  }
  setVolume(v) {
    this.volume = clamp(Math.round(v * 20) / 20, 0.05, 1);
    this.level(0.05);
    this.save();
  }
  level(fade) {
    if (this.ctx) this.master.gain.setTargetAtTime(this.on && !this.paused ? this.volume ** 2 * 2.2 : 0, this.ctx.currentTime, fade);
  }

  /* ---- the graph ---- */
  build(ctx) {
    this.ctx = ctx;
    const node = (type, o = {}) => {
      const n = ctx['create' + type]();
      for (const k in o) (n[k] instanceof AudioParam ? (n[k].value = o[k]) : (n[k] = o[k]));
      return n;
    };
    this.node = node;
    this.master = node('Gain', { gain: 0 });
    const comp = node('DynamicsCompressor', { threshold: -16, ratio: 4, attack: 0.004, release: 0.25, knee: 12 });
    this.bus = node('Gain');
    this.bus.connect(comp).connect(this.master).connect(ctx.destination);
    this.wet = node('Gain');
    this.bufs = null;
    this.ready = this.prepare();
  }
  // Has the sounds made by a worker (synth.js), so the walk does not stutter, and starts the wind
  // as soon as it can.
  async prepare() {
    const ctx = this.ctx, sr = ctx.sampleRate, worker = new Worker(new URL('./synth.js', import.meta.url), { type: 'module' });
    const wait = new Map();
    let next = 0;
    worker.onmessage = ({ data }) => { wait.get(data.id)(data.out); wait.delete(data.id); };
    const make = (...calls) => new Promise((r) => { wait.set(++next, r); worker.postMessage({ id: next, calls }); });
    const buffer = (...chs) => {
      const b = ctx.createBuffer(chs.length, chs[0].length, sr);
      chs.forEach((c, i) => b.copyToChannel(c, i));
      return b;
    };
    this.wind(buffer(...await make(['pink', sr, 7, 11], ['pink', sr, 7, 12])));
    const conv = this.node('Convolver');
    conv.normalize = false;
    conv.buffer = buffer(...await make(['echo', sr, 21], ['echo', sr, 22]));
    this.wet.connect(conv).connect(this.bus);
    const bufs = {};
    for (const kind in COUNT) {
      bufs[kind] = [];
      for (let i = 0; i < COUNT[kind]; i++) bufs[kind].push(buffer(...await make([kind, sr, 100 + i * 7])));
    }
    worker.terminate();
    this.bufs = bufs;
  }

  /* The wind in the trees, for each ear: a low body, the sough of a million needles, whose pitch
     rises as it blows harder, and a thin hiss on top at the height of a gust. Under both ears
     there is a deep, slow rumble, and where the trail lies open, a faint whistle. */
  wind(noise) {
    const node = this.node, out = node('Gain', { gain: 1 });
    out.connect(this.bus);
    const play = (rate) => {
      const s = node('BufferSource', { buffer: noise, loop: true, playbackRate: rate });
      s.start(0, Math.random() * 5);
      return s;
    };
    const merge = node('ChannelMerger', { channelCount: 1 });
    merge.connect(out);
    const srcA = play(1), srcB = play(0.79), splitA = node('ChannelSplitter'), splitB = node('ChannelSplitter');
    srcA.connect(splitA); srcB.connect(splitB);
    this.ears = [0, 1].map((c) => {
      const body = node('BiquadFilter', { type: 'lowpass', frequency: 260, Q: 0.3 }), bodyG = node('Gain', { gain: 0 });
      const sough = node('BiquadFilter', { type: 'bandpass', frequency: 520, Q: 0.55 }), soughG = node('Gain', { gain: 0 });
      const hiss = node('BiquadFilter', { type: 'bandpass', frequency: 3200, Q: 0.5 }), hissG = node('Gain', { gain: 0 });
      splitA.connect(body, c); body.connect(bodyG).connect(merge, 0, c);
      splitB.connect(sough, c); sough.connect(soughG).connect(merge, 0, c);
      splitA.connect(hiss, 1 - c); hiss.connect(hissG).connect(merge, 0, c);
      return { body, bodyG, sough, soughG, hiss, hissG };
    });
    const rumble = node('BiquadFilter', { type: 'lowpass', frequency: 95, Q: 0.4 });
    this.rumbleG = node('Gain', { gain: 0 });
    play(0.37).connect(rumble).connect(this.rumbleG).connect(out);
    this.whistles = [610, 930].map((f) => {
      const w = node('BiquadFilter', { type: 'bandpass', frequency: f, Q: 28 }), g = node('Gain', { gain: 0 });
      srcB.connect(w).connect(g).connect(out);
      return { w, g, f };
    });
  }
  blow(wind, cam) {
    const now = this.ctx.currentTime, set = (p, v) => p.setTargetAtTime(v, now, 0.18);
    const m = cam.matrixWorld.elements, x = cam.position.x, z = cam.position.z;
    let mean = 0;
    this.ears.forEach((e, c) => {
      const o = c ? EAR : -EAR, near = wind.gustAt(x, z), g = 0.35 * near + 0.65 * wind.gustAt(x + m[0] * o, z + m[2] * o);
      mean += g / 2;
      set(e.body.frequency, 210 + 330 * g); set(e.bodyG.gain, 0.05 + 0.20 * g);
      set(e.sough.frequency, 430 + 620 * g); set(e.soughG.gain, 0.07 + 1.25 * g ** 1.25);
      set(e.hiss.frequency, 2700 + 1400 * g); set(e.hissG.gain, 0.02 + 0.40 * g ** 1.8);
    });
    set(this.rumbleG.gain, 0.04 + 0.22 * mean);
    this.whistles.forEach(({ w, g, f }, i) => {
      set(w.frequency, f * (0.9 + 0.35 * mean + 0.05 * noise2(this.t * 0.4, i * 9, 5)));
      set(g.gain, 0.35 * wind.expo * smoothstep(0.35, 0.8, mean) * (0.4 + 0.6 * Math.abs(noise2(this.t * 0.23, i * 7, 6))));
    });
  }

  /* ---- single sounds ---- */
  // Plays one of a kind of sound. pan is -1 (left) to 1, dist how far off it is (m), and wet how
  // much of it echoes.
  one(kind, { gain = 1, pan = 0, dist = 0, rate = 1, wet = 0.1, dull = 20000 } = {}) {
    if (!this.bufs || !this.live) return;
    const list = this.bufs[kind], node = this.node;
    let i = Math.floor(Math.random() * list.length);
    if (i === this['was' + kind]) i = (i + 1) % list.length;   // never the same one twice running
    this['was' + kind] = i;
    const s = node('BufferSource', { buffer: list[i], playbackRate: rate });
    const f = node('BiquadFilter', { type: 'lowpass', frequency: Math.min(dull, 19000 / (1 + dist / 9)), Q: 0.3 });
    const g = node('Gain', { gain: GAIN[kind] * gain / Math.hypot(1, dist / 4) }), p = node('StereoPanner', { pan: clamp(pan, -1, 1) });
    const w = node('Gain', { gain: wet });
    s.connect(f).connect(g).connect(p).connect(this.bus);
    p.connect(w).connect(this.wet);
    s.onended = () => { for (const n of [s, f, g, p, w]) n.disconnect(); };
    s.start();
  }
  // the same at a point of the scene
  at(kind, p, cam, o = {}, far = 45) {
    const m = cam.matrixWorld.elements, dx = p.x - cam.position.x, dy = p.y - cam.position.y, dz = p.z - cam.position.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > far) return;
    this.one(kind, { ...o, dist, pan: 0.85 * (dx * m[0] + dy * m[1] + dz * m[2]) / Math.max(dist, 1.5) });
  }
  // something happened in the scene: a branch shed its snow, or a lantern squeaked
  cue(kind, p, force, cam) {
    if (kind === 'shed') this.at('shed', p, cam, { gain: force, rate: 1.15 - 0.25 * force + 0.1 * Math.random(), wet: 0.16 });
    else if (kind === 'owl') {
      // one on a lamp close by, still soft; the far one keeps quiet for a while
      this.at('owl', p, cam, { gain: 2.1, rate: force, wet: 0.7, dull: 2600 }, 60);
      this.owlAt = Math.max(this.owlAt, this.t + 45);
    } else if (kind === 'pad') this.at('step', p, cam, { gain: force, rate: 1.25 + 0.3 * Math.random(), wet: 0.08, dull: 5000 }, 30);
    else if (kind === 'creak' && Math.random() < 0.6 && Math.hypot(p.x - cam.position.x, p.z - cam.position.z) < 22) this.at('creak', p, cam, { gain: 0.3 + 0.7 * force, rate: 0.92 + 0.16 * Math.random(), wet: 0.12 });
  }

  // once a frame. dt is real time; paused is whether the walk is
  update(dt, { wind, camera, track, camS, paused }) {
    if (paused !== this.paused) { this.paused = paused; this.level(paused ? 0.15 : 0.4); }
    if (!this.live || paused) { this.lastStep = null; return; }
    this.t += dt;
    if (this.ears && this.t >= (this.nextTick ?? 0)) {
      this.nextTick = this.t + TICK;
      this.blow(wind, camera);
    }
    // footsteps, left and right in turn, deeper and duller where a drift has covered the trail
    const n = Math.floor(camS / STRIDE);
    if (this.lastStep !== null && n !== this.lastStep && this.t - (this.stepT ?? -1) > 0.3) {
      this.stepT = this.t;
      track.groundH(camS, 0);
      const deep = track.cover, soft = 0.75 + 0.25 * Math.random();
      this.one('step', { gain: soft * (1 - 0.15 * deep), pan: n % 2 ? 0.13 : -0.13, rate: (0.94 + 0.12 * Math.random()) * (1 - 0.16 * deep), wet: 0.05, dull: 9000 - 5200 * deep });
    }
    this.lastStep = n;
    // baubles, more often the harder a gust stirs the tree
    for (const sec of track.live) for (const v of sec.voices) {
      const x = v.p.x + sec.group.position.x, z = v.p.z + sec.group.position.z;
      const d = Math.hypot(x - camera.position.x, z - camera.position.z);
      if (v.kind === 'bell') {
        // the church strikes six slow notes, by turns high and low, as one comes near, and again
        // every so often
        if (d > 95 || this.t < (v.next ?? 0)) continue;
        v.left ||= 6;
        this.at('bell', { x, y: v.p.y, z }, camera, { gain: 0.8 + 0.2 * Math.random(), wet: 0.8, dull: 5200 }, 120);
        v.next = this.t + (--v.left ? 2.1 : 75 + 40 * Math.random());
        continue;
      }
      if (d > 22 || Math.random() > dt * 3.2 * wind.gustAt(x, z) ** 1.5) continue;
      this.at('glass', { x, y: v.p.y + (Math.random() - 0.3) * 2, z }, camera, { gain: 0.3 + 0.7 * Math.random() ** 2, rate: 0.88 + 0.3 * Math.random(), wet: 0.22 });
    }
    // the owl calls between gusts, a little to one side
    if (this.t > this.owlAt && wind.gustAt(camera.position.x, camera.position.z) < 0.25) {
      this.owlAt = this.t + 110 + Math.random() * 190;
      this.one('owl', { pan: (Math.random() < 0.5 ? -1 : 1) * (0.3 + 0.5 * Math.random()), rate: 0.97 + 0.06 * Math.random(), wet: 1.1, dull: 1500, gain: 0.6 + 0.4 * Math.random() });
    }
  }
}
