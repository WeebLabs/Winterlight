/*
  Keeping the walk smooth. Every frame reports how long it took, and from that this file works out:
  - `base`, the display's own interval between frames;
  - how sharp a picture the graphics card can draw in time. The scene is drawn at `scale` times the
    display's resolution. It is lowered only when nearly half of all frames come late for some
    seconds; for a steady few it is trimmed once, by too little to see. It is raised again after a
    long quiet spell, and a raise that fails makes the next wait longer, so it settles instead of
    wavering, for each change is a change in the picture, and costs a frame or two.

  It begins at a size most cards can manage and finds its level behind the title. The level is
  remembered for each size of window, so the next start begins there.
*/

const GOAL = 1 / 60;        // no display is asked for more than this
const START_PX = 8e6;       // pixels to begin with, if this size of window is new
const MIN = 0.5;            // never less than this share of the display's resolution, but for the trim
const HEAVY = 0.45;         // the share of late frames that means the picture is too large
const TRIM = 0.94;          // for a few late frames, one step down, too small to see
const LATE = 1.4;           // a frame that takes this many times the interval is late
const KEY = 'winterlight.sharp';

export class Pace {
  constructor({ still = false } = {}) {
    this.base = GOAL;
    this.scale = 1;
    this.still = still;      // a frozen scene is always drawn at full size
    this.fixed = false;      // the resolution was chosen in the settings
    this.n = this.late = 0;
    this.seen = [];
    this.key = '';
    this.settled = this.trimmed = false;
    this.bad = this.good = 0;
    this.t = 0; this.changed = this.raised = -1e9;
    this.wait = 60;          // seconds of quiet before trying a sharper picture
  }
  // The window has w x h pixels of the display's own. Returns true if the scale is now another.
  size(w, h) {
    const key = `${Math.round(w)}x${Math.round(h)}`;
    if (key === this.key || this.fixed || this.still) return false;
    this.key = key;
    const was = this.scale;
    let known = 0;
    try { known = +JSON.parse(localStorage.getItem(KEY) ?? '{}')[key] || 0; } catch { /* private window */ }
    this.scale = Math.min(1, Math.max(MIN, known || Math.sqrt(START_PX / (w * h))));
    this.settled = this.scale === 1;
    this.clear();
    this.wait = 60;
    return this.scale !== was;
  }
  // a scale chosen in the settings, or null to go back to finding one
  fix(scale) {
    this.fixed = scale !== null;
    if (this.fixed) this.scale = scale; else this.key = '';
  }
  clear() { this.n = this.late = this.bad = this.good = 0; }
  set(scale) {
    this.scale = Math.min(1, Math.max(MIN * TRIM, scale));
    this.changed = this.t;
    this.clear();
    return true;
  }
  keep() {
    try {
      const all = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      delete all[this.key]; all[this.key] = +this.scale.toFixed(3);
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-8))));
    } catch { /* private window */ }
  }

  // One frame took dt seconds. Returns true if the scale has changed.
  frame(dt) {
    if (dt <= 0 || dt > 0.25) return false;   // the tab was hidden
    this.t += dt;
    this.seen.push(dt);
    if (this.seen.length >= 90) {
      const quick = this.seen.sort((a, b) => a - b)[9];
      this.base = Math.min(Math.max(Math.min(quick, this.base * 1.05), 1 / 170), 1 / 50);
      this.seen.length = 0;
    }
    if (this.fixed || this.still || this.t - this.changed < 0.35) return false;   // a change costs a frame or two itself
    this.n++;
    if (dt > Math.max(this.base, GOAL) * LATE) this.late++;
    if (this.n < (this.settled ? 60 : 24)) return false;
    const share = this.late / this.n;
    this.n = this.late = 0;
    const heavy = share > HEAVY || (!this.settled && share > 0.06);
    if (heavy || (share > 0.06 && !this.trimmed)) {
      this.good = 0;
      if (this.settled && ++this.bad < 3) return false;   // it may pass
      const to = Math.max(MIN * (heavy ? 1 : TRIM), this.scale * (heavy ? 0.9 : TRIM));
      this.settled = true;
      if (this.scale - to < 0.005) { this.bad = 0; return false; }
      if (this.t - this.raised < 25) this.wait = Math.min(this.wait * 3, 3600);
      this.trimmed = !heavy;
      this.set(to);
      this.keep();
      return true;
    }
    this.bad = Math.max(0, this.bad - 0.5);
    this.good = share > 0.02 ? 0 : this.good + 1;
    if (this.scale >= 1) { this.settled = true; return false; }
    if (!this.settled ? this.good >= 1 : this.good >= 8 && this.t - this.changed > this.wait) {
      this.raised = this.t;
      this.trimmed = false;
      this.set(this.scale * (this.settled ? 1.05 : 1.14));
      if (this.settled) this.keep();
      return true;
    }
    return false;
  }
}
