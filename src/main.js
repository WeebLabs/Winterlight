import * as THREE from 'three';
import { makeKit } from './world/kit.js';
import { makeSky } from './world/sky.js';
import { drawRange } from './world/range.js';
import { Snowfall, Powder } from './world/snowfall.js';
import { Wind } from './world/wind.js';
import { Wildlife } from './world/wildlife.js';
import { Sound } from './sound.js';
import { TIES } from './world/decor.js';
import { Track } from './track.js';
import { GIBaker, makeGIState } from './gi.js';
import { makePost } from './post.js';
import { Settings } from './settings.js';
import { Pace } from './pace.js';
import { damp } from './util.js';
import { COLORS, FOG_DENSITY, SPEED, EYE } from './config.js';

window.__winterStarted = true;

/* ---------------- options ----------------
   ?seed=N        a different forest
   ?villages      reach the first village after 100 m of forest
   ?novillages    forest all the way
   ?s=N           start N metres along the trail
   ?speed=N       walking speed in m/s
   ?notitle       skip the title
   ?freeze        hold still (for screenshots)
   ?sound         try to start the sound without waiting for a click
   ?nosound       no sound at all
   ?meet=KIND     meet a fox, deer, hare or owl right away
   ?grade=ID      start with this colour grade (the ids are in src/grade.js)
*/
const q = new URLSearchParams(location.search);
const opts = {
  seed: parseInt(q.get('seed'), 10) || 1224,
  villages: !q.has('novillages'),
  villageAfter: q.has('villages') ? 1 : undefined,
  start: parseFloat(q.get('s')) || 0,
  speed: q.has('speed') ? parseFloat(q.get('speed')) : SPEED,
  pace: 1,
  freeze: q.has('freeze'),
  look: (q.get('look') || '0,0').split(',').map((v) => THREE.MathUtils.degToRad(parseFloat(v) || 0)),
};
// ?diag messages go to the console and to window.__diag
window.__diag = [];
function diag(...a) {
  const line = a.join(' ');
  window.__diag.push(line);
  console.log('[diag] ' + line);
}
const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ---------------- renderer, scene, camera ---------------- */
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NoToneMapping;   // the last pass in post.js does it

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(COLORS.fog, FOG_DENSITY);
const camera = new THREE.PerspectiveCamera(52, 1, 0.08, 500);

const kit = makeKit();
const wind = kit.wind = new Wind(kit.U, reduceMotion ? 0.4 : 1);
const sky = makeSky();
scene.add(sky);
const range = drawRange(renderer);     // the mountains, drawn a piece at a time during start-up
function rangeStep() {
  const k = range.next();
  if (k.done && k.value) sky.userData.uniforms.tRange.value = k.value;
  return k;
}
const rangeDone = () => !!sky.userData.uniforms.tRange.value;

const root = new THREE.Group();
scene.add(root);
const track = new Track(kit, root, opts);
// Bake each section once the one after it exists; forget a section's bake if it is dropped.
const baker = new GIBaker(renderer, kit.U.tNeedle);
track.onBuilt = (sec) => {
  const i = track.live.indexOf(sec), prev = track.live[i - 1];
  if (prev) baker.enqueue(prev, track.live[i - 2], sec);
};
track.onDropped = (sec) => baker.cancel(sec);
const snow = new Snowfall(kit);
const powder = new Powder(kit);
scene.add(snow.object, powder.points);
const wildlife = new Wildlife(kit, track, scene);
// things in the scene that make a sound report it here
const sound = q.has('nosound') || opts.freeze ? null : new Sound();
kit.cue = powder.cue = (kind, p, force) => sound?.cue(kind, p, force, camera);
const post = makePost(renderer, scene, camera, kit, track);

/* ---------------- size and adaptive resolution ---------------- */
const DPR = Math.min(window.devicePixelRatio || 1, 2);
const pace = new Pace({ still: opts.freeze });
const tmpV = new THREE.Vector2();
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  pace.size(w * DPR, h * DPR);
  const pr = DPR * pace.scale;
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h, false);
  post.setSize(w, h, pr);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const bh = renderer.getDrawingBufferSize(tmpV).y;
  const f = 1 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  kit.U.uPxScale.value = (bh / 2) * f;
  kit.U.uMinPx.value = 1.4 * pr;
  sky.userData.uniforms.uPix.value = 2 / (bh * f);
}
window.addEventListener('resize', resize);
resize();

/* ---------------- gaze: the view turns gently toward the pointer ---------------- */
const gaze = { x: 0, y: 0, tx: 0, ty: 0 };
window.addEventListener('pointermove', (e) => {
  if (settings.owns(e)) return;
  gaze.tx = (e.clientX / window.innerWidth) * 2 - 1;
  gaze.ty = (e.clientY / window.innerHeight) * 2 - 1;
});
document.addEventListener('pointerleave', () => { gaze.tx = 0; gaze.ty = 0; });

/* ---------------- camera rig ---------------- */
let camS = opts.start;
let eyeY = null;
const cs = {}, ct = {};
function placeCamera(dt) {
  const lat = 0.22 * Math.sin(camS / 47 + 1.0);   // a slight wander across the trail
  const p = track.sample(camS, cs);
  const ex = p.x + lat * p.nx, ez = p.z + lat * p.nz;
  const gy = track.walkH(camS, lat) + EYE;
  eyeY = eyeY === null ? gy : damp(eyeY, gy, 2.5, dt);
  if (track.rebase(ex, ez)) kit.U.uSpkShift.value.set(((track.shift.x % 256) + 256) % 256, 0, ((track.shift.z % 256) + 256) % 256);
  const sh = track.shift;
  const a = track.sample(camS + 11, ct);
  const ly = track.walkH(camS + 11, 0) + EYE + 0.25 + (eyeY - gy);
  camera.position.set(ex - sh.x, eyeY, ez - sh.z);
  camera.lookAt(a.x - sh.x, ly, a.z - sh.z);
  camera.rotateY(-gaze.x * 0.12);
  camera.rotateX(-gaze.y * 0.05);
  if (opts.look[0] || opts.look[1]) { camera.rotateY(opts.look[0]); camera.rotateX(opts.look[1] || 0); }
}

/* ---------------- clicks: a tree sheds its snow, the open sky gives a shooting star ---------------- */
const caster = new THREE.Raycaster(), ptr = new THREE.Vector2();
canvas.addEventListener('pointerup', (e) => {
  if (!ready || e.button) return;
  ptr.set((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2);
  caster.setFromCamera(ptr, camera);
  const hit = powder.pick(track, caster.ray);
  if (wildlife.pick(caster.ray)) return;
  if (hit) powder.shed(hit.sec, hit.it, hit.u, camera);
  else if (caster.ray.direction.y > 0.12) sky.userData.shoot(caster.ray.direction.clone());
});

/* ---------------- settings ---------------- */
const calm = wind.calm;
const settings = new Settings({
  post, sound, grade: q.get('grade'), keep: !opts.freeze,
  on: {
    change(name, v) {
      if (name === 'speed') opts.pace = v;
      else if (name === 'snow') snow.amount = v;
      else if (name === 'flakeBright') snow.bright = v;
      else if (name === 'flakeGlow') snow.glow = v;
      else if (name === 'flakeSize') snow.size = v;
      else if (name === 'wild') wildlife.amount = v;
      else if (name === 'wind') wind.calm = calm * v;
      else if (name === 'sharp') {
        pace.fix(v === 'auto' ? null : +v);
        resize();
      }
    },
    fullscreen: () => toggleFull(),
    newForest() {
      const u = new URL(location.href);
      u.searchParams.set('seed', 1 + Math.floor(Math.random() * 99999));
      u.searchParams.delete('s');
      location.href = u.href;
    },
  },
});

/* ---------------- input ---------------- */
let paused = opts.freeze;
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  // the panel's own controls use these
  if (settings.owns(e) && (e.key === ' ' || e.key.startsWith('Arrow'))) return;
  if (e.key === ',' && titleDone) settings.show(!settings.open);
  else if (e.key === 'Escape') settings.show(false);
  else if (e.key === 'f' || e.key === 'F') toggleFull();
  else if (e.key === ' ') { paused = !paused; e.preventDefault(); }
  else if (sound && (e.key === 's' || e.key === 'S')) {
    if (e.repeat) return;
    sound.toggle();
    settings.syncSound();
    say(sound.on ? `Sound ${Math.round(sound.volume * 100)}%` : 'Sound off');
  } else if (sound && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    sound.setVolume(sound.volume + (e.key === 'ArrowUp' ? 0.05 : -0.05));
    settings.syncSound();
    say(sound.on ? `Sound ${Math.round(sound.volume * 100)}%` : 'Sound off');
    e.preventDefault();
  }
});
// The first click or key press starts the sound (S has its own say, above).
if (sound) {
  const wake = (e) => {
    if (e.type === 'keydown' && (e.key === 's' || e.key === 'S' || e.metaKey || e.ctrlKey || e.altKey)) return;
    if (!sound.on || sound.live) return;
    sound.start();
    noteEl.classList.remove('on');
  };
  for (const ev of ['pointerdown', 'pointerup', 'keydown']) window.addEventListener(ev, wake, true);
}
// a few words at the foot of the page, for a moment
const noteEl = document.getElementById('note');
let noteT = null;
function say(text, ms = 1600) {
  noteEl.textContent = text;
  noteEl.classList.add('on');
  clearTimeout(noteT);
  noteT = setTimeout(() => noteEl.classList.remove('on'), ms);
}
window.addEventListener('dblclick', (e) => { if (!settings.owns(e)) toggleFull(); });
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
let idleT = null;
window.addEventListener('pointermove', () => {
  document.body.classList.remove('idle');
  clearTimeout(idleT);
  idleT = setTimeout(() => document.body.classList.add('idle'), 2500);
});

/* ---------------- title: the scene opens out of focus behind it, then sharpens ---------------- */
const titleEl = document.getElementById('title');
const titleOn = !!titleEl && !q.has('notitle') && !opts.freeze;
if (titleEl && !titleOn) titleEl.remove();
if (titleOn) canvas.classList.add('soft');
let titleDone = !titleOn;
document.body.classList.add('idle');   // no pointer or button until the mouse moves
document.body.classList.toggle('walking', titleDone && !opts.freeze);
function clearTitle() {
  if (titleDone) return;
  titleDone = true;
  document.body.classList.add('walking');
  titleEl.classList.add('gone');
  canvas.classList.remove('soft');
  setTimeout(() => titleEl.remove(), 2600);
  if (sound?.on) setTimeout(() => { if (!sound.live) say('Click for sound', 6000); }, 2200);
}
if (titleOn) {
  titleEl.addEventListener('pointerdown', clearTitle);
  window.addEventListener('keydown', clearTitle);
}

/* ---------------- start-up ----------------
   Every shader is compiled before the first frame, in the background where the browser allows
   it (KHR_parallel_shader_compile), while the title shows. A cold compile can take several
   seconds, and done lazily it would freeze the page, or stall the walk the first time some kind
   of decoration came into view. So a hidden set holding one of every kind of object goes into
   the scene for the compile, whether or not the first sections happen to contain one.
*/
function warmupGroup() {
  const g = new THREE.Group();
  const m4 = new THREE.Matrix4(), white = new THREE.Color(1, 1, 1);
  const inst = (geo, mat) => {
    const im = new THREE.InstancedMesh(geo, mat, 1);
    im.setMatrixAt(0, m4);
    im.setColorAt(0, white);
    return im;
  };
  const tv = kit.trees.forest[0], mats = kit.sectionMaterials(makeGIState());
  g.add(inst(tv.geos[0], mats.tree), inst(tv.geos[3], mats.tree), inst(kit.trees.showy[0].geos[0], mats.treeLit), inst(kit.ornGeo, mats.orn), inst(kit.flora.shrub[0], mats.flora));
  g.add(new THREE.Mesh(kit.flora.lantern[0].glass, kit.glassMat));
  const cone = kit.coneGeo.clone();
  cone.setAttribute('aHang', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
  g.add(inst(kit.things.ice[0].glass, kit.glassMat), inst(kit.things.cabin.glass, kit.windowMat), inst(cone, kit.coneMat));
  // specks with nothing to see, but with the same attributes as the real things
  const speck = (attrs, each = {}) => {
    const s = Object.keys(each).length ? new THREE.InstancedBufferGeometry() : new THREE.BufferGeometry();
    for (const k in attrs) s.setAttribute(k, new THREE.BufferAttribute(new Float32Array(attrs[k] * 3), attrs[k]));
    for (const k in each) s.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(each[k]), each[k]));
    if (s.isInstancedBufferGeometry) s.instanceCount = 1;
    return s;
  };
  const ties = Object.fromEntries(TIES.map((k) => [k, 4]));
  g.add(...wildlife.warm());
  g.add(new THREE.Mesh(speck({ position: 3, normal: 3, color: 3, aTrail: 2, aEdge: 2 }), mats.ground), new THREE.Mesh(kit.starGeo, kit.starMat),
    new THREE.Points(speck({ position: 3, aColor: 3, aSize: 1, aPhase: 1, ...ties }), kit.bulbMat), new THREE.LineSegments(speck({ position: 3, ...ties }), kit.wireMat),
    new THREE.Mesh(speck({ position: 3 }, { aCenter: 3, aRadius: 1, aColor: 3 }), kit.hazeMat), new THREE.Mesh(speck({ position: 3 }, { aPuff: 4 }), kit.smokeMat));
  g.traverse((o) => { o.frustumCulled = false; o.scale.setScalar(1e-4); });
  return g;
}

let meet = q.get('meet');
let last = performance.now(), clock = 0, simT = 0, frame = 0;
const titleBar = document.getElementById('title-bar');
let ready = false, startT = 0;
// the sections in view are lit and can be shown
const IN_VIEW = 220, DUE = 200;   // baked before the walk begins if nearer than this (m); later, by the time it is this near
function inViewBaked() {
  return track.live.filter((s) => s.s0 < camS + IN_VIEW).every((s) => s.gi.baked);
}
async function start() {
  startT = performance.now();
  track.camS = camS;
  track.fill(camS);
  placeCamera(0);
  wind.update(simT, track.shift, track.windAt(camS).expo);
  const warm = warmupGroup();
  for (const sec of track.live) sec.group.visible = true;   // compile against the real scene
  scene.add(warm);
  try {
    // compile for the buffer the scene is really drawn into (linear, not the sRGB canvas),
    // or every material compiles a second time on the first frame
    renderer.setRenderTarget(post.sceneRT);
    await renderer.compileAsync(scene, camera);
    renderer.setRenderTarget(null);
    await wildlife.compile(renderer);
    for (const m of baker.programs) {
      baker.quad.material = m;
      await renderer.compileAsync(baker.quadScene, baker.cam);
    }
    for (let k = rangeStep(); k.value; k = rangeStep()) await k.value;   // its two shaders
    for (const m of post.programs) {
      post.quad.material = m;
      await renderer.compileAsync(post.quadScene, post.quadCam);
    }
    // and draw one of each: the graphics card finishes a shader only when it is first drawn with
    renderer.setRenderTarget(post.sceneRT);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
  } catch (e) { console.warn(e); }
  scene.remove(warm);
  track.show(camS);
  post.render(0);   // compiles the small bloom and output shaders, while the canvas is still hidden
  if (q.has('diag')) diag('built and compiled in', (performance.now() - startT).toFixed(0) + ' ms');
  last = performance.now();
  requestAnimationFrame(bakeFirst);
}
// at start-up, bake the sections in view as fast as the GPU allows, then begin the walk
function bakeFirst(now) {
  // a few large slices a frame: about 60 ms of GPU work on a recent laptop, so the page keeps
  // drawing and the title stays smooth (CPU time says nothing about queued GPU work)
  for (let k = 0; k < 3 && !inViewBaked(); k++) baker.step(6);
  if (!rangeDone()) rangeStep();
  const total = track.live.filter((s) => s.s0 < camS + IN_VIEW).length;
  const done = track.live.filter((s) => s.s0 < camS + IN_VIEW && s.gi.baked).length;
  if (titleBar) titleBar.style.width = ((done / total) * 100).toFixed(1) + '%';
  if (!inViewBaked() || !rangeDone()) { requestAnimationFrame(bakeFirst); return; }
  if (q.has('diag')) {
    diag('first bake done in', (performance.now() - startT).toFixed(0) + ' ms');
    window.__progsBefore = renderer.info.programs.length;
  }
  ready = true;
  if (sound && q.has('sound')) sound.start();
  last = now;
  requestAnimationFrame(loop);
}

function loop(now) {
  const raw = Math.max(0, (now - last) / 1000);
  last = now;
  const dt = Math.min(raw, 0.1);
  clock += dt;
  if (!paused) {
    simT += dt;
    camS += dt * opts.speed * opts.pace * (reduceMotion ? 0.35 : 1);
  }
  gaze.x = damp(gaze.x, gaze.tx, 1.2, dt);
  gaze.y = damp(gaze.y, gaze.ty, 1.2, dt);

  placeCamera(dt);
  track.camS = camS;
  track.update(camS);
  track.show(camS);
  kit.U.uLodNow.value = now / 1000;
  const here = track.live.find((s) => camS < s.s1);
  wind.update(simT, track.shift, track.windAt(camS).expo);
  for (const sec of track.live) sec.update(simT, camera);
  kit.U.uTime.value = simT;
  sky.userData.update(simT, dt, camera);
  snow.update(simT, camera, track, here, wind);
  powder.update(simT, camera, track, here, wind);
  wildlife.update(paused ? 0 : dt, camS, camera, paused ? 0 : opts.speed * opts.pace);
  if (meet && !paused && (meet === 'owl' ? wildlife.kinds.owl && !wildlife.owl && wildlife.perch(true) : wildlife.call(meet, true))) meet = null;
  sound?.update(dt, { wind, camera, track, camS, paused });
  settings.update(dt, clock);
  wildlife.shadow(renderer);
  post.render(clock);
  const job = baker.jobs[0];
  baker.step(1, job ? Math.max(job.sec.s0 - camS - DUE, 0) / Math.max(opts.speed * opts.pace, 0.5) : Infinity, pace.base);

  frame++;
  if (q.has('diag') && frame === 3) {
    diag('programs compiled in the first frames:', renderer.info.programs.length - window.__progsBefore);
  }
  if (q.has('diag') && (frame === 1 || raw > 0.1)) {
    diag('frame', frame, 'at', (now / 1000).toFixed(2) + ' s', 'took', (raw * 1000).toFixed(0) + ' ms', 's =', camS.toFixed(1));
  }
  if (frame === 3) {
    canvas.classList.add('on');
    if (titleOn) setTimeout(clearTitle, 3800);
  }
  if (pace.frame(raw)) resize();
  requestAnimationFrame(loop);
}

// for debugging from the console
window.__winter = { THREE, renderer, scene, camera, track, kit, post, baker, pace, sky, snow, powder, wildlife, wind, sound, settings, placeCamera, look: opts.look, get s() { return camS; }, set s(v) { camS = v; } };
start();
