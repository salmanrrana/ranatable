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

export const DOCK_W = 0.19;
const GRAB_RADIUS = 0.09;
const ROW_HEIGHT = 0.84 / GLYPH_TYPES.length;
// Leave room for the rest of the hand at the edges of the camera frame.
const DOCK_SLOTS = GLYPH_TYPES.map((g, i) => ({
  ...g,
  x: 0.12,
  y: 0.08 + (i + 0.5) * ROW_HEIGHT,
}));

export class Table {
  constructor() {
    this.glyphs = [];
    this._grabs = new Map();
    this._targets = new Map();
    this.nextRelease = Infinity;
    this.resize(1280, 720);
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
  target(slot) {
    return this._targets.get(slot);
  }

  _aim(hand) {
    const p = hand.pinch;
    const last = this.target(hand.slot);
    // Allow a little sideways and vertical drift as the fingers close.
    if (
      last &&
      DOCK_SLOTS.includes(last) &&
      p.x < DOCK_W + 0.045 &&
      Math.abs(p.y - last.y) < ROW_HEIGHT * 0.72
    )
      return last;
    let nearest,
      radius = GRAB_RADIUS;
    if (p.x >= DOCK_W) {
      for (const glyph of this.glyphs) {
        if (glyph.held) continue;
        const d = this._distance(glyph, p);
        if (d < radius) {
          nearest = glyph;
          radius = d;
        }
      }
    }
    if (nearest || p.x > DOCK_W + 0.02) return nearest;
    const row = clamp(
      Math.floor((p.y - 0.08) / ROW_HEIGHT),
      0,
      DOCK_SLOTS.length - 1,
    );
    return DOCK_SLOTS[row];
  }

  // Return newly picked sounds so the engine can audition each one once.
  update(hands, now = performance.now()) {
    const picked = [];
    this.nextRelease = Infinity;
    for (const [slot, grab] of this._grabs) {
      const hand = hands.find((h) => h.slot === slot);
      if (!hand) {
        // Start the grace period on the first missed result. On a slow
        // camera the previous result may already be hundreds of ms old.
        grab.releaseAt ??= now + clamp((now - grab.time) * 1.7, 210, 500);
        if (now < grab.releaseAt) {
          this.nextRelease = Math.min(this.nextRelease, grab.releaseAt);
          continue;
        }
      } else if (
        hand.pinching &&
        (grab.releaseAt === undefined ||
          (now < grab.releaseAt &&
            this._distance(grab.glyph, hand.pinch) < 0.5))
      ) {
        grab.releaseAt = undefined;
        this._drag(hand, grab);
        grab.time = now;
        continue;
      }
      this._release(slot, grab);
    }
    const targets = new Map();
    for (const hand of hands) {
      if (this._grabs.has(hand.slot) || hand.gesture === 'fist') continue;
      const target = this._aim(hand);
      if (!target) continue;
      if (!hand.pinching) {
        targets.set(hand.slot, target);
        continue;
      }
      let glyph = this.glyphs.find((g) => g.type === target.type);
      if (glyph?.held) continue;
      if (!glyph) {
        glyph = { type: target.type, level: 0.7, birth: now };
        this.glyphs.push(glyph);
      }
      if (target !== glyph) Object.assign(glyph, hand.pinch);
      glyph.held = true;
      this._grabs.set(hand.slot, {
        glyph,
        time: now,
        roll: hand.roll,
        wrist: hand.landmarks?.[0] ?? hand.pinch,
        offset: { x: glyph.x - hand.pinch.x, y: glyph.y - hand.pinch.y },
      });
      picked.push(glyph);
    }
    this._targets = targets;
    return picked;
  }

  _drag(hand, grab) {
    const { glyph, wrist, offset } = grab;
    const anchor = hand.landmarks?.[0] ?? hand.pinch;
    const moved = this._distance(anchor, wrist);
    const angle = hand.roll - grab.roll;
    const turn = Math.atan2(Math.sin(angle), Math.cos(angle));
    // A deliberate turn around a planted wrist locks position until the wrist
    // moves again. In all other cases the fingertips steer the object.
    if (
      glyph.x >= DOCK_W &&
      moved < 0.022 &&
      Math.abs(turn) < Math.PI / 2 &&
      glyph.type !== 'sound' &&
      glyph.type !== 'tonality'
    ) {
      if (Math.abs(turn) > (grab.dialing ? 0.045 : 0.11)) {
        grab.dialing = true;
        glyph.level = clamp(glyph.level + turn * 0.65, 0, 1);
        glyph.twistFlash = performance.now();
        grab.roll = hand.roll;
      }
      if (grab.dialing) return;
    } else {
      if (grab.dialing) {
        offset.x = glyph.x - hand.pinch.x + anchor.x - wrist.x;
        offset.y = glyph.y - hand.pinch.y + anchor.y - wrist.y;
      }
      grab.dialing = false;
      grab.roll = hand.roll;
      grab.wrist = anchor;
    }
    const point = {
      x: clamp(hand.pinch.x + offset.x, 0, 1),
      y: clamp(hand.pinch.y + offset.y, 0, 1),
    };
    const travel = this._distance(point, glyph);
    if (travel < 0.005) return;
    const follow = clamp(travel / 0.05, 0.35, 1);
    glyph.x += (point.x - glyph.x) * follow;
    glyph.y += (point.y - glyph.y) * follow;
  }

  _release(slot, { glyph }) {
    glyph.held = false;
    if (glyph.x < DOCK_W) this.glyphs = this.glyphs.filter((g) => g !== glyph);
    this._grabs.delete(slot);
  }

  releaseAll() {
    for (const [slot, grab] of this._grabs) this._release(slot, grab);
    this._targets.clear();
    this.nextRelease = Infinity;
  }
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}
