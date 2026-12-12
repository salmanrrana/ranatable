// The table: Reactable-style glyphs you pinch, place, twist, and dissolve.
//
// Interaction model (all by hand, via the camera):
//   - The dock on the left edge holds one seed of each glyph type.
//   - Pinch a dock seed and drag right  -> a live glyph is born on the table.
//   - Pinch a live glyph and move       -> reposition (x/y drive its parameters).
//   - Pinch a live glyph and TWIST      -> wrist roll turns its level up/down.
//   - Drag a live glyph into the dock   -> it dissolves.
//
// Coordinates are normalized 0..1 (x right, y down) to stay resolution-free.

export const GLYPH_TYPES = [
  {
    type: 'drone',
    label: 'DRONE',
    symbol: '∿',
    hue: 265,
    desc: 'endless swelling tone',
  },
  {
    type: 'pulse',
    label: 'PULSE',
    symbol: '⣿',
    hue: 205,
    desc: 'glass arpeggios',
  },
  {
    type: 'echo',
    label: 'ECHO',
    symbol: '⟳',
    hue: 175,
    desc: 'repeating shadows',
  },
  {
    type: 'cathedral',
    label: 'CATHEDRAL',
    symbol: '⛫',
    hue: 300,
    desc: 'vast stone air',
  },
  {
    type: 'shimmer',
    label: 'SHIMMER',
    symbol: '✦',
    hue: 45,
    desc: 'ascending light',
  },
  { type: 'crush', label: 'CRUSH', symbol: '▚', hue: 0, desc: 'broken signal' },
  {
    type: 'tides',
    label: 'TIDES',
    symbol: '≈',
    hue: 140,
    desc: 'breathing filter',
  },
  {
    type: 'vibrato',
    label: 'VIBRATO',
    symbol: '↯',
    hue: 25,
    desc: 'trembling pitch',
  },
  {
    type: 'sound',
    label: 'SOUND',
    symbol: '◈',
    hue: 220,
    desc: 'Aether · Velvet · Glass · Ember',
  },
  {
    type: 'tonality',
    label: 'TONALITY',
    symbol: '♯',
    hue: 330,
    desc: 'change the mode',
  },
];

export const DOCK_W = 0.12; // left strip, normalized
const GRAB_RADIUS = 0.075; // how close a pinch must be to seize a glyph
const TWIST_GAIN = 0.55; // wrist radians -> level change
const TWIST_DEADZONE = 0.06; // ignore tiny jitter
const MOVE_FREEZE = 0.012; // motion threshold in units of the short screen edge
const DOCK_SLOTS = GLYPH_TYPES.map((g, i) => ({
  ...g,
  x: DOCK_W / 2,
  y: (i + 0.5) / GLYPH_TYPES.length,
}));

export class Table {
  constructor() {
    this.glyphs = []; // { id, type, x, y, level, held, birth }
    this._nextId = 1;
    this.resetZoom();
    this.resize(1280, 720);
    // one grab slot per hand
    this._grabs = new Map(); // slot -> { glyph, lastRoll, lastAnchor }
  }

  resize(width, height) {
    const short = Math.min(width, height);
    this._scaleX = width / short;
    this._scaleY = height / short;
  }

  _distance(a, b) {
    return Math.hypot((a.x - b.x) * this._scaleX, (a.y - b.y) * this._scaleY);
  }

  dockSlots() {
    return DOCK_SLOTS;
  }

  resetZoom() {
    this.zoom = 1;
    this.offset = { x: 0, y: 0 };
    this.zoomGesture = null;
    this._lostZoom = null;
    this._ignoreSlot = undefined;
  }

  // Only the view changes. Glyph positions continue to drive the same sound.
  project(point) {
    return {
      x: point.x * this.zoom + this.offset.x,
      y: point.y * this.zoom + this.offset.y,
    };
  }

  _unproject(point) {
    return {
      x: (point.x - this.offset.x) / this.zoom,
      y: (point.y - this.offset.y) / this.zoom,
    };
  }

  _zoom(a, b) {
    const span = this._distance(a, b);
    if (!this.zoomGesture) {
      if (span < 0.16) return;
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      this.zoomGesture = {
        center,
        focus: this._unproject(center),
        span,
        initial: this.zoom,
      };
      return;
    }
    // Measure from the initial span so noise never accumulates as zoom drift.
    const { center, focus, initial, span: start } = this.zoomGesture;
    const next = clamp((initial * span) / start, 1, 3);
    if (
      Math.abs(next - this.zoom) < 0.025 * this.zoom &&
      next !== 1 &&
      next !== 3
    )
      return;
    this.zoom = next;
    this.offset = {
      x: clamp(center.x - focus.x * next, 1 - next, DOCK_W * (1 - next)),
      y: clamp(center.y - focus.y * next, 1 - next, 0),
    };
  }

  update(hands, now = performance.now()) {
    const pinches = hands.filter((hand) => hand.pinching);
    for (const [slot, grab] of this._grabs) {
      if (!pinches.some((hand) => hand.slot === slot))
        this._release(slot, grab);
    }
    // A missed frame while spreading over the dock must not turn the next
    // pair of pinches into a new grab. Never move the view without both hands.
    if (this._lostZoom) {
      if (now - this._lostZoom.time > 350 || hands.length > pinches.length) {
        this._lostZoom = null;
      } else if (pinches.length === 2) {
        this.zoomGesture = this._lostZoom.gesture;
        this._lostZoom = null;
      } else return;
    }
    if (this.zoomGesture && pinches.length < 2) {
      if (pinches.length === hands.length)
        this._lostZoom = { gesture: this.zoomGesture, time: now };
      this.zoomGesture = null;
      this._ignoreSlot = pinches[0]?.slot;
    }
    // A finger left down after zooming must not latch onto a passing glyph.
    if (!pinches.some((hand) => hand.slot === this._ignoreSlot))
      this._ignoreSlot = undefined;
    if (!this.zoomGesture) {
      for (const hand of pinches) {
        const grab = this._grabs.get(hand.slot);
        if (grab) this._drag(hand, grab);
        else if (hand.slot !== this._ignoreSlot) this._tryGrab(hand);
      }
    }
    if (pinches.length === 2 && !this._grabs.size)
      this._zoom(pinches[0].pinch, pinches[1].pinch);
  }

  // Rendering and hit testing must agree about what's in the visible table.
  visiblePosition(glyph) {
    const point = this.project(glyph);
    if (
      glyph.held ||
      (point.x >= DOCK_W && point.x <= 1 && point.y >= 0 && point.y <= 1)
    )
      return point;
    return null;
  }

  _tryGrab(hand) {
    const p = hand.pinch;
    if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
    let glyph;
    if (p.x < DOCK_W) {
      // Give each seed its entire row, even on a very wide camera.
      const row = Math.min(
        DOCK_SLOTS.length - 1,
        Math.floor(p.y * DOCK_SLOTS.length),
      );
      const { type } = DOCK_SLOTS[row];
      glyph = this.glyphs.find((g) => g.type === type);
      if (glyph?.held) return;
      if (!glyph) {
        glyph = {
          id: this._nextId++,
          type,
          level: 0.6,
          birth: performance.now(),
        };
        this.glyphs.push(glyph);
      }
      Object.assign(glyph, this._unproject(p));
    } else {
      let nearest = GRAB_RADIUS * Math.sqrt(this.zoom);
      for (const candidate of this.glyphs) {
        if (candidate.held) continue;
        const point = this.visiblePosition(candidate);
        if (!point) continue;
        const distance = this._distance(point, p);
        if (distance < nearest) {
          nearest = distance;
          glyph = candidate;
        }
      }
    }
    if (!glyph) return;
    glyph.held = true;
    this._grabs.set(hand.slot, {
      glyph,
      lastRoll: hand.roll,
      lastAnchor: hand.landmarks?.[0] ?? hand.palm ?? p,
    });
  }

  _drag(hand, grab) {
    const g = grab.glyph;
    const p = hand.pinch;
    const anchor = hand.landmarks?.[0] ?? hand.palm ?? p;
    const moved = this._distance(anchor, grab.lastAnchor);

    // Translation follows the wrist. Rotating around it naturally moves the
    // fingertips; that movement must not drag the glyph or disable its dial.
    const screen = this.project(g);
    Object.assign(
      g,
      this._unproject({
        x: clamp(screen.x + anchor.x - grab.lastAnchor.x, 0, 1),
        y: clamp(screen.y + anchor.y - grab.lastAnchor.y, 0, 1),
      }),
    );

    // Twist-to-dial: only when the hand is roughly stationary, so dragging
    // across the table doesn't accidentally crank the level.
    if (moved < MOVE_FREEZE) {
      let d = hand.roll - grab.lastRoll;
      if (d > Math.PI) d -= 2 * Math.PI;
      if (d < -Math.PI) d += 2 * Math.PI;
      if (Math.abs(d) > Math.PI / 2) {
        // A hand turning edge-on can flip the projected knuckle line. Do not
        // turn that discontinuity into a jump to full volume.
        grab.lastRoll = hand.roll;
      } else if (Math.abs(d) > TWIST_DEADZONE) {
        // Clockwise twist (screen space) turns it up.
        g.level = clamp(g.level + d * TWIST_GAIN, 0, 1);
        grab.lastRoll = hand.roll;
        g.twistFlash = performance.now();
      }
    } else {
      grab.lastRoll = hand.roll;
    }
    grab.lastAnchor = anchor;
  }

  _release(handed, grab) {
    const g = grab.glyph;
    g.held = false;
    // Dropped back into the dock: dissolve.
    if (this.project(g).x < DOCK_W) {
      this.glyphs = this.glyphs.filter((o) => o.id !== g.id);
      g.dissolved = true;
    }
    this._grabs.delete(handed);
  }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
