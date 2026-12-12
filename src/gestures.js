// Measure contact relative to the palm. Opening the pinch takes more
// movement than closing it, so small depth fluctuations don't drop grabs.
const PINCH_ON = 0.42;
const PINCH_OFF = 0.62;
const EXT_ON = 1.14;
const EXT_OFF = 1.02;
export const STALE_HAND_MS = 250;
function distance(a, b, depthWeight = 1) {
  const depth = a.z - b.z;
  return Math.hypot(
    a.x - b.x,
    a.y - b.y,
    Number.isFinite(depth) ? depth * depthWeight : 0,
  );
}

export class Gestures {
  constructor() {
    this.reset();
  }
  reset() {
    this.tracks = [null, null];
  }

  read(result, viewport, now, trackLifetime = STALE_HAND_MS) {
    const aspect = viewport.videoHeight / viewport.videoWidth;
    const labels = result.handednesses ?? result.handedness ?? [];
    const found = (result.landmarks ?? []).slice(0, 2).flatMap((lm, i) => {
      if (
        lm.length !== 21 ||
        lm.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))
      )
        return [];
      // MediaPipe z uses roughly the same units as x. Bring y into those
      // units before measuring tilted hands or comparing wrist movement.
      const geometry = lm.map(({ x, y, z }) => ({ x, y: y * aspect, z }));
      return [{ lm, geometry, label: labels[i]?.[0]?.categoryName }];
    });
    this.tracks = this.tracks.map((track) =>
      track && now - track.time <= trackLifetime ? track : null,
    );
    // Assign both hands together. Detector order or a flickering handedness
    // label must not hand a grabbed glyph to the other physical hand.
    const cost = (hand, slot) => {
      const previous = this.tracks[slot];
      if (!previous)
        return hand.label === (slot === 0 ? 'Right' : 'Left') ? 0.3 : 0.45;
      return (
        distance(hand.geometry[0], previous.wrist) +
        (hand.label === previous.label ? 0 : 0.025)
      );
    };
    let slots = [0, 1];
    if (found.length === 1)
      slots = cost(found[0], 0) <= cost(found[0], 1) ? [0] : [1];
    if (
      found.length === 2 &&
      cost(found[0], 1) + cost(found[1], 0) <
        cost(found[0], 0) + cost(found[1], 1)
    )
      slots = [1, 0];
    const hands = found.map((hand, index) => {
      const slot = slots[index],
        previous = this.tracks[slot],
        { lm, geometry } = hand;
      const scale = distance(geometry[0], geometry[9]) || 1e-4;
      const fingers = [5, 9, 13, 17].map((mcp, f) => {
        const extension =
          distance(geometry[mcp + 3], geometry[0]) /
          (distance(geometry[mcp + 1], geometry[0]) || 1e-4);
        return extension > (previous?.fingers[f] ? EXT_OFF : EXT_ON);
      });
      // With the other fingers curled, require the index tip to reach out
      // from its knuckle. A folded fist also brings thumb and index together.
      const indexOutsidePalm =
        distance(geometry[8], geometry[0]) >
          distance(geometry[5], geometry[0]) * 1.15 &&
        distance(geometry[8], geometry[5]) > scale * 0.45;
      const openness = fingers.filter(Boolean).length / 4;
      const fist = openness === 0 && !indexOutsidePalm;
      // Estimated depth is noisy when one tip covers the other. Give the
      // camera plane more weight, but reject clearly separated tips.
      const pinchRatio = distance(geometry[4], geometry[8], 0.65) / scale;
      const touching =
        previous?.pinching === true &&
        pinchRatio < 0.28 &&
        distance(geometry[8], geometry[12]) > scale * 0.4 &&
        distance(geometry[8], geometry[5]) > scale * 0.4;
      const pinching =
        (openness > 0.25 || indexOutsidePalm || touching) &&
        Math.abs((geometry[4].z ?? 0) - (geometry[8].z ?? 0)) < 0.75 * scale &&
        pinchRatio < (previous?.pinching ? PINCH_OFF : PINCH_ON);
      // MediaPipe already tracks video over time. Use its latest points
      // directly so grabs and wrist angles share the visible hand position.
      // The stage fits the full video frame. Only the x axis is mirrored.
      const points = lm.map(({ x, y }) => ({ x: 1 - x, y }));
      const palm = { x: 0, y: 0 };
      for (const i of [0, 5, 17]) {
        palm.x += points[i].x / 3;
        palm.y += points[i].y / 3;
      }
      // The line across the knuckles collapses when the palm is edge-on.
      // Follow the long axis of the palm instead.
      const roll = Math.atan2(
        (points[9].y - points[0].y) * viewport.videoHeight,
        (points[9].x - points[0].x) * viewport.videoWidth,
      );
      this.tracks[slot] = {
        wrist: geometry[0],
        label: hand.label,
        pinching,
        fingers,
        time: now,
      };
      return {
        slot,
        handed: hand.label,
        palm,
        roll,
        pinching,
        gesture: pinching
          ? 'pinch'
          : fist
            ? 'fist'
            : openness > 0.25
              ? 'open'
              : 'rest',
        pinch: {
          x: (points[4].x + points[8].x) / 2,
          y: (points[4].y + points[8].y) / 2,
        },
        pinchStrength: Math.max(0, 1 - pinchRatio / PINCH_OFF),
        openness,
        landmarks: points,
      };
    });
    // A missed frame reports no hand, but keep its pinch threshold until
    // the track expires. Otherwise reacquiring a held pinch needs a new squeeze.
    return hands;
  }
}
