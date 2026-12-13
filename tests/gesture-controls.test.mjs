import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Gestures } from '../src/gestures.js';
import { Table } from '../src/table.js';
const poses = JSON.parse(
  await readFile(
    new URL('./fixtures/hand-poses.json', import.meta.url),
    'utf8',
  ),
);

// These are real model outputs from the public hand images linked in the
// fixture. A closed fist must mute/release, never accidentally grab a glyph.
test('a real closed fist releases a glyph instead of pinching it', () => {
  const pose = poses.find((pose) => pose.name === 'fist');
  const [fist] = new Gestures().read(
    pose.result,
    { ...pose, width: 1280, height: 720 },
    100,
  );
  const table = new Table();
  const glyph = { id: 1, type: 'echo', ...fist.pinch, level: 0.6, held: false };
  table.glyphs.push(glyph);
  table.update([fist]);
  assert.equal(fist.openness, 0);
  assert.equal(glyph.held, false, 'a closed fist grabbed the echo glyph');
  assert.equal(fist.pinching, false);
});

test('real open, pointing, thumbs-up, and victory poses keep their finger states', () => {
  const expected = {
    hands: [1, 1],
    pointing_up: [0.25],
    thumb_up: [0],
    victory: [0.5],
  };
  for (const pose of poses.filter((pose) => pose.name in expected)) {
    const hands = new Gestures().read(
      pose.result,
      { ...pose, width: 1280, height: 720 },
      100,
    );
    assert.deepEqual(
      hands.map((hand) => hand.openness),
      expected[pose.name],
      pose.name,
    );
    assert.ok(
      hands.every((hand) => !hand.pinching),
      pose.name,
    );
  }
});

test('a compact pinch releases into a fist and stays released as the wrist tilts', () => {
  const pose = poses.find((p) => p.name === 'fist');
  const aspect = pose.videoHeight / pose.videoWidth;
  const gestures = new Gestures();
  const viewport = { ...pose, width: 720, height: 720 };
  const [grip] = structuredClone(pose.result.landmarks);
  // Move the thumb and index out together, keeping the other fingers curled.
  grip[8] = { ...grip[6], x: grip[6].x + 0.13 };
  grip[4] = { ...grip[8], x: grip[8].x - 0.035 };
  const [pinch] = gestures.read({ landmarks: [grip] }, viewport, 0);
  assert.equal(pinch.openness, 0);
  assert.equal(pinch.gesture, 'pinch');
  for (const tilt of [0, 0.4, 0.6, 0.8, 1]) {
    // Project the recorded fist around the horizontal axis. The folded
    // fingertip can appear above its knuckle without extending at all.
    const lm = pose.result.landmarks[0].map(({ x, y, z }) => ({
      x,
      y: 0.5 + (y - 0.5) * Math.cos(tilt) + (z * Math.sin(tilt)) / aspect,
      z: z * Math.cos(tilt) - (y - 0.5) * aspect * Math.sin(tilt),
    }));
    const [hand] = gestures.read(
      { landmarks: [lm] },
      viewport,
      33 + tilt * 200,
    );
    assert.equal(hand.gesture, 'fist');
  }
});

test('projected fingertip overlap only grabs when the tips meet in depth', () => {
  const pose = poses.find((p) => p.name === 'hands');
  const lm = structuredClone(pose.result.landmarks[0]);
  const gestures = new Gestures();
  function read(depth, time) {
    lm[4] = { ...lm[8], z: lm[8].z + depth };
    return gestures.read(
      { landmarks: [lm] },
      { ...pose, width: 720, height: 382 },
      time,
    )[0];
  }
  assert.equal(read(0.2, 0).pinching, false);
  assert.equal(read(0.01, 33).pinching, true);
  assert.equal(read(0.2, 66).pinching, false);
});

test('nearby stationary hands keep their slots when the detector swaps labels', () => {
  const pose = poses.find((p) => p.name === 'hands');
  const [a] = pose.result.landmarks;
  const b = a.map((p) => ({ ...p, x: p.x - 0.08 }));
  const gestures = new Gestures();
  function read(names, time) {
    const handednesses = names.map((categoryName) => [{ categoryName }]);
    return gestures
      .read(
        { landmarks: [a, b], handednesses },
        { ...pose, width: 720, height: 382 },
        time,
      )
      .map((hand) => hand.slot);
  }
  const first = read(['Right', 'Left'], 0);
  assert.deepEqual(read(['Left', 'Right'], 33), first);
});

test('turning around a stationary wrist adjusts the dial even though the pinch point moves', () => {
  const table = new Table();
  const seed = table.dockSlots()[0];
  table.update([
    {
      slot: 0,
      pinching: true,
      pinch: seed,
      roll: 0,
      landmarks: [{ x: seed.x, y: seed.y + 0.15 }],
    },
  ]);
  const wrist = { x: 0.5, y: 0.65 };
  const handAt = (angle) => ({
    slot: 0,
    pinching: true,
    roll: angle,
    landmarks: [wrist],
    palm: { x: 0.5, y: 0.55 },
    pinch: {
      x: wrist.x + 0.15 * Math.sin(angle),
      y: wrist.y - 0.15 * Math.cos(angle),
    },
  });
  table.update([handAt(0)]);
  const glyph = table.glyphs[0];
  const initial = glyph.level;
  for (let i = 1; i <= 5; i++) table.update([handAt(i * 0.12)]);
  assert.ok(
    glyph.level > initial + 0.25,
    `wrist turn was ignored: ${glyph.level}`,
  );
  assert.equal(glyph.x, 0.5, 'turning the dial should not drag the glyph');
});

test('an angled pinch survives depth noise and a missing detection, then releases', () => {
  const pose = poses.find((p) => p.name === 'hands');
  const lm = structuredClone(pose.result.landmarks[0]);
  const g = new Gestures();
  const scale = Math.hypot(
    lm[0].x - lm[9].x,
    ((lm[0].y - lm[9].y) * pose.videoHeight) / pose.videoWidth,
    lm[0].z - lm[9].z,
  );
  function frame(x, z, time) {
    lm[4] = { ...lm[8], x: lm[8].x + x * scale, z: lm[8].z + z * scale };
    return g.read({ landmarks: [lm] }, pose, time)[0].pinching;
  }
  assert.equal(frame(0.3, 0.37, 0), true);
  assert.deepEqual(g.read({ landmarks: [] }, pose, 40), []);
  assert.equal(frame(0.47, 0.18, 80), true);
  assert.equal(frame(0.79, 0.08, 120), false);
});
