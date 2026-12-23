import { PRESETS, presetById, gradeMatrix } from './grade.js';
import { clamp } from './util.js';

/*
  The settings panel, opened with the button in the corner or the comma key. It keeps what is
  chosen between visits, and eases the picture from one grade to the next. Each grade in it is
  shown on the view as it is now, drawn small by the real last pass (post.preview).

  A setting is a range with a name, limits and the value it starts from. main.js is told of the
  ones that change the walk; the ones that change the picture are handled here.
*/

const STORE = 'winterlight:settings:v1';
const pct = (v) => Math.round(v * 100) + '%';
const signed = (v) => (Math.abs(v) < 0.005 ? '0' : (v > 0 ? '+' : '\u2212') + Math.abs(v * 100).toFixed(0));
const PICTURE = [
  ['bright', 'Brightness', -1, 1, 0, signed],
  ['contrast', 'Contrast', 0.75, 1.25, 1, pct],
  ['colour', 'Colour', 0, 1.5, 1, pct],
  ['warmth', 'Warmth', -1, 1, 0, signed],
  ['glow', 'Glow', 0, 2, 1, pct],
  ['grain', 'Film grain', 0, 2, 1, pct],
];
const WALK = [
  ['speed', 'Walking pace', 0, 2, 1, pct],
  ['wind', 'Wind', 0, 1.25, 1, pct],
  ['mist', 'Mist', 0, 2, 1, pct],
  ['wild', 'Wildlife', 0, 2, 1, pct],
];
const SNOW = [
  ['snow', 'Amount', 0, 2, 1, pct],
  ['flakeBright', 'Flake brightness', 0, 3, 1, pct],
  ['flakeGlow', 'Glow near lights', 0, 2, 1, pct],
  ['flakeSize', 'Flake size', 0.5, 2, 1, pct],
];
const RANGES = [...PICTURE, ...SNOW, ...WALK];
const OUTSIDE = [...SNOW, ...WALK].map(([name]) => name);   // handled by main.js
const SHARPNESS = [['auto', 'Automatic'], ['1', 'Full'], ['0.75', 'Three quarters'], ['0.5', 'Half']];

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in props) (k in e ? (e[k] = props[k]) : e.setAttribute(k, props[k]));
  e.append(...kids);
  return e;
};

export class Settings {
  // on: { change(name, value), fullscreen(), newForest() }; keep: read and write what was chosen
  constructor({ post, sound, grade, keep = true, on }) {
    Object.assign(this, { post, sound, keep, on });
    this.v = { grade: PRESETS[0].id, sharp: 'auto' };
    for (const [name, , , , def] of RANGES) this.v[name] = def;
    if (keep) this.load();
    if (grade && PRESETS.some((p) => p.id === grade)) this.v.grade = grade;
    this.now = this.goal();
    this.open = false;
    this.nextShot = 0;
    this.build();
    this.apply(this.now);
    for (const name of OUTSIDE) on.change(name, this.v[name]);
    on.change('sharp', this.v.sharp);
  }

  load() {
    let o = null;
    try { o = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch {}
    if (!o || typeof o !== 'object') return;
    for (const [name, , lo, hi] of RANGES) if (Number.isFinite(o[name])) this.v[name] = clamp(o[name], lo, hi);
    if (PRESETS.some((p) => p.id === o.grade)) this.v.grade = o.grade;
    if (SHARPNESS.some(([k]) => k === o.sharp)) this.v.sharp = o.sharp;
  }
  save() { if (this.keep) try { localStorage.setItem(STORE, JSON.stringify(this.v)); } catch {} }

  /* ---- the picture ---- */
  goal() {
    const v = this.v, p = presetById(v.grade);
    return { exposure: p.exposure * 2 ** v.bright, contrast: p.contrast * v.contrast, colour: p.colour * v.colour, glow: v.glow, grain: v.grain, mist: v.mist, tint: gradeMatrix(p, v.warmth) };
  }
  apply(g) { this.post.setLook(g); }
  // eases toward what is chosen, over about half a second
  update(dt, clock) {
    if (this.moving) {
      const g = this.goal(), k = 1 - Math.exp(-dt * 7);
      let far = 0;
      const ease = (a, b) => { const d = b - a; far = Math.max(far, Math.abs(d)); return Math.abs(d) < 1e-3 ? b : a + d * k; };
      for (const n of ['exposure', 'contrast', 'colour', 'glow', 'grain', 'mist']) this.now[n] = ease(this.now[n], g[n]);
      const a = this.now.tint.elements, b = g.tint.elements;
      for (let i = 0; i < 9; i++) a[i] = ease(a[i], b[i]);
      this.moving = far >= 1e-3;
      this.apply(this.now);
    }
    if (this.open && clock >= this.nextShot) {
      this.nextShot = clock + 4;
      this.shoot();
    }
  }
  // the view as each grade would show it, onto the buttons
  async shoot() {
    if (this.shooting) return;
    this.shooting = true;
    try {
      const { data, w, h } = await this.post.preview(PRESETS.map((p) => ({ exposure: p.exposure, contrast: p.contrast, colour: p.colour, tint: gradeMatrix(p) })));
      this.shots.forEach((c, i) => {
        c.width = w; c.height = h;
        const im = new ImageData(w, h);
        // the rows come bottom first
        for (let y = 0; y < h; y++) im.data.set(data.subarray((i * h + h - 1 - y) * w * 4, (i * h + h - y) * w * 4), y * w * 4);
        c.getContext('2d').putImageData(im, 0, 0);
      });
    } catch (e) { console.warn(e); }
    this.shooting = false;
  }

  /* ---- the panel ---- */
  build() {
    const range = ([name, label, lo, hi, def, show]) => {
      const out = el('output'), input = el('input', { type: 'range', min: lo, max: hi, step: 0.01, id: 'set-' + name });
      const put = () => { input.value = this.v[name]; out.textContent = show(this.v[name]); };
      out.htmlFor?.add(input.id);
      input.addEventListener('input', () => {
        const x = +input.value, near = (hi - lo) * 0.02;
        this.set(name, Math.abs(x - def) < near ? def : x);   // easy to put back
        out.textContent = show(this.v[name]);
      });
      this.puts.push(put);
      return el('div', { className: 'row' }, el('label', { htmlFor: input.id, textContent: label }), out, input);
    };
    this.puts = [];
    this.shots = PRESETS.map(() => el('canvas', { width: 16, height: 9, ariaHidden: 'true' }));
    const grades = el('div', { className: 'grades', role: 'radiogroup', ariaLabel: 'Colour grade' }, ...PRESETS.map((p, i) => {
      const input = el('input', { type: 'radio', name: 'grade', value: p.id });
      input.addEventListener('change', () => this.set('grade', p.id));
      this.puts.push(() => { input.checked = this.v.grade === p.id; });
      return el('label', {}, input, this.shots[i], el('span', { textContent: p.name }));
    }));
    const button = (text, fn) => { const b = el('button', { type: 'button', textContent: text }); b.addEventListener('click', fn); return b; };
    const section = (title, ...kids) => el('section', {}, el('h3', { textContent: title }), ...kids);

    const sharp = el('select', { id: 'set-sharp' }, ...SHARPNESS.map(([value, text]) => el('option', { value, textContent: text })));
    sharp.addEventListener('change', () => this.set('sharp', sharp.value));
    this.puts.push(() => { sharp.value = this.v.sharp; });

    const parts = [
      section('Colour grade', grades),
      section('Picture', ...PICTURE.map(range), el('div', { className: 'line' }, el('label', { htmlFor: 'set-sharp', textContent: 'Resolution' }), sharp)),
      section('Falling snow', ...SNOW.map(range)),
      section('The walk', ...WALK.map(range)),
    ];
    if (this.sound) {
      const s = this.sound, on = el('input', { type: 'checkbox', id: 'set-sound' }), vol = el('input', { type: 'range', min: 0.05, max: 1, step: 0.05, id: 'set-volume' }), out = el('output');
      on.addEventListener('change', () => { if (on.checked !== s.on) s.toggle(); this.syncSound(); });
      vol.addEventListener('input', () => { s.setVolume(+vol.value); this.syncSound(); });
      this.syncSound = () => { on.checked = s.on; vol.value = s.volume; vol.disabled = !s.on; out.textContent = pct(s.volume); };
      this.puts.push(this.syncSound);
      parts.push(section('Sound', el('div', { className: 'line' }, el('label', { htmlFor: 'set-sound', textContent: 'Sound' }), on),
        el('div', { className: 'row' }, el('label', { htmlFor: 'set-volume', textContent: 'Volume' }), out, vol)));
    }
    parts.push(el('div', { className: 'foot' }, button('Full screen', () => this.on.fullscreen()), button('New forest', () => this.on.newForest()), button('Reset', () => this.reset())));

    const shut = button('', () => this.show(false));
    shut.className = 'shut'; shut.setAttribute('aria-label', 'Close settings');
    this.panel = el('div', { id: 'settings', role: 'dialog', ariaLabel: 'Settings', hidden: true }, el('header', {}, el('h2', { textContent: 'Settings' }), shut), el('div', { className: 'body' }, ...parts));
    this.gear = button('', () => this.show(!this.open));
    this.gear.id = 'gear'; this.gear.title = 'Settings ( , )';
    this.gear.setAttribute('aria-label', 'Settings'); this.gear.setAttribute('aria-expanded', 'false'); this.gear.setAttribute('aria-controls', 'settings');
    this.gear.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg>';
    document.body.append(this.gear, this.panel);
    this.panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { this.show(false); e.stopPropagation(); } });
    for (const put of this.puts) put();
  }
  set(name, value) {
    this.v[name] = value;
    this.moving = true;
    if (name === 'sharp' || OUTSIDE.includes(name)) this.on.change(name, value);
    this.save();
  }
  reset() {
    this.set('grade', PRESETS[0].id);
    this.set('sharp', 'auto');
    for (const [name, , , , def] of RANGES) this.set(name, def);
    for (const put of this.puts) put();
  }
  syncSound() {}
  // whether an event belongs to the panel, and so should not reach the walk
  owns(e) { return !!e.target?.closest?.('#settings, #gear'); }
  show(open) {
    if (open === this.open) return;
    this.open = open;
    this.nextShot = 0;
    this.panel.hidden = !open;
    this.gear.setAttribute('aria-expanded', String(open));
    document.body.classList.toggle('settings', open);
    if (open) { for (const put of this.puts) put(); this.panel.querySelector('input[name=grade]:checked')?.focus({ preventScroll: true }); }
    else if (this.panel.contains(document.activeElement) || document.activeElement === document.body) this.gear.focus({ preventScroll: true });
  }
}
