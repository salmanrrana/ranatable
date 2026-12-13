# ✦ RANATABLE

**A spectral instrument played entirely with your hands.**

Part theremin from another dimension, part table of living glyphs. Your camera watches your hands; your hands make the music. No mouse. No touch. Just gesture.

The sound world lives somewhere between Stars of the Lid, Philip Glass, Steve Reich, Björk, and the Angelo Badalamenti / David Lynch red-curtain dreamspace.

## ▶ Play it

**Live:** https://screenpowers.netlify.app

For local play, run the development server. It disables browser caching so
changes to hand tracking and audio load together when you refresh.

```bash
pnpm dev
# then open http://localhost:3000
```

Headphones recommended. Everything runs on-device — no video ever leaves your machine.

## ✋ How to play

| Gesture                                         | What happens                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Open hand, move around**                      | You are the theremin. Left/right = pitch (quantized to the current mode), up/down = brightness and intensity. |
| **Close your fist**                             | That voice falls silent.                                                                                      |
| **Two open hands**                              | Rightmost hand plays the lead voice, the other plays a warm lower harmony voice below it.                     |
| **Pinch a glyph in the left dock, drag it out** | A live glyph is born on the table.                                                                            |
| **Pinch + drag a placed glyph**                 | Reposition it — _where_ it sits on the table shapes its sound (e.g. Echo: x = delay time, y = feedback).      |
| **Pinch a glyph and twist your wrist**          | The dial. Clockwise = turn it up, counter-clockwise = down. The glowing ring shows the level.                 |
| **Drag a glyph back into the dock**             | It dissolves.                                                                                                 |

Aim the gold ring between your thumb and index finger at a sound on the left.
When the row lights up, pinch, pull to the right and open your fingers to place
it. A closed fist releases the sound. To adjust its level, pinch the object and
turn your hand around a stationary wrist. Sound and Tonality are selectors, so
move them sideways to change the palette or mode.

**Drone** and **Pulse** play on their own. The other objects play a short preview
when grabbed, then shape the music. Place an effect and open your hand over the
table to hear it on the hand voice.

**Volume** adjusts the whole instrument down to silence. **Vibrance** changes
brightness and harmonic richness. Both controls work while you play.

## Sound palettes

Use the **Sound** menu while playing, or move the **Sound** glyph horizontally:

| Sound      | Character                             |
| ---------- | ------------------------------------- |
| **Aether** | Airy, blooming tones.                 |
| **Velvet** | Warm, rounded reeds and strings.      |
| **Glass**  | Crystalline bells and bright mallets. |
| **Ember**  | Smoky, resonant brass.                |

Each palette changes both hand voices and the pulse's mallet sound. The drone's
lowest note is now C2 (65 Hz), with a quieter bass layer; harmony stays at C3 or
higher. This keeps the low end audible without the old sub-bass rumble.

**Pause** rests the sound, camera frames, and drawing. Switching tabs pauses
automatically; press **Resume** when you return. For steady tracking, light your
hands evenly and keep your whole hand in view. When a hand disappears, its voice releases immediately. A held object stays
still for 210–500 ms, depending on detection speed, so a missed frame
doesn’t interrupt a drag. Opening the fingers releases it immediately.

The table fits the whole camera image, so you can see both hands even if the
camera and screen have different orientations. If you see no hand guide,
bring an open palm closer to the camera in even light. Tracking requires
WebGL 2. Tracking accepts the latest
completed detection even on slower devices; only missing results expire, with
a short timeout adjusted to the detection rate (at most one second). The first
detection gets up to 15 seconds for mobile model startup. If a worker stops
responding, tracking retries once in a fresh CPU worker; time spent paused does
not count toward the response timeout. A completed
result with no hands still releases notes immediately.

## ⛫ The glyphs

| Glyph           | Sound                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| ∿ **Drone**     | Endless swelling tones — Stars of the Lid on the horizon. x = root note, y = swell speed.                                |
| ⣿ **Pulse**     | Glass/Reich arpeggios in the current mode. x = tempo, y = octave span.                                                   |
| ⟳ **Echo**      | Feedback delay. x = time, y = regeneration.                                                                              |
| ⛫ **Cathedral** | Vast stone reverb. Level = how much of the room you're standing in.                                                      |
| ✦ **Shimmer**   | Pitch-shifted sparkle rising off everything. x = fifth vs octave, y = feedback.                                          |
| ▚ **Crush**     | Broken-transmission bit reduction. x = bit depth.                                                                        |
| ≈ **Tides**     | A slow breathing filter over the whole world. x = rate, y = depth.                                                       |
| ↯ **Vibrato**   | Trembling pitch, from subtle to seasick. x = speed, y = depth.                                                           |
| ◈ **Sound**     | x selects Aether, Velvet, Glass, or Ember.                                                                               |
| ♯ **Tonality**  | A switch, not a dial — its x position picks the mode: Lydian, Dorian, Whole Tone, Hirajoshi, Phrygian, Major Pentatonic. |

One glyph per effect: plucking its dock seed again picks up the existing glyph.

## ⚙ How it works

- **Hand tracking** — [MediaPipe HandLandmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker/web_js) normally runs in a worker at up to 30 detections per second, with GPU acceleration where available. If a browser only supports WebGL 2 on the page or repeatedly fails to transfer camera frames, the CPU detector reads video directly on the page at up to 15 detections per second. Slow devices can feel less responsive in this mode.
- **Gestures** — Fingertip distance accounts for camera aspect ratio, hand size and estimated depth. Pinches have distinct grab and release thresholds. The index must reach beyond the palm when the other fingers curl. Wrist position helps keep each hand attached to its own control if the detector switches labels.
- **Sound** — [Tone.js](https://tonejs.github.io/): two FM voices through a bass cleanup filter, vibrato, bitcrusher, autofilter, feedback delay, shimmer, six-second reverb, and limiter. A detuned drone and a six-voice maximum pulse instrument fill out the sound. Unchanged controls skip audio automation; reverb is generated once per audio session.
- **Drawing** — up to 60 frames per second, a three-million-pixel canvas budget, cached glyph glows, and bounded particles. Reduced-motion preferences suppress decorative motion.
- **No build step** — plain ES modules + canvas. Deploys as static files. Node dependencies are only for local checks.

## Local checks

```bash
pnpm install
pnpm check:fast
pnpm test
pnpm exec playwright install chromium webkit
pnpm test:browser
# Include the real MediaPipe model and Google's public two-hand test image:
REAL_TRACKING=1 pnpm test:browser
```

`pnpm install` also configures the repository's executable pre-commit hook. It
checks an isolated snapshot of staged JavaScript and configuration with Oxlint
and Prettier, then runs the fast Node test suite for changes that can affect it.
Deleted source files trigger tests, and unstaged edits are left alone. Browser
tests remain a separate command because they install and launch browsers.

The browser checks start their own temporary localhost server and use a fake
camera. They cover slow inference responsiveness, stale-hand release, sound
output and bass bounds, slow detections reaching the playing screen, idle automation, camera denial/retry, pause/resume,
tracker failure cleanup, automatic recovery from a silent worker, and mobile retry layout. The optional real-model check exercises Chromium and WebKit and also saves desktop
and mobile screenshots under `test-results/` (gitignored). Set `CHROMIUM_PATH`
if you want to use an existing Chromium installation, or `WEBKIT_PATH` for WebKit.
WebKit runs the real model even when only the page supports WebGL 2.
A separate test simulates failed camera frame transfers, then checks that
a pinch can pull Pulse onto the table and the master volume can mute it.

The gesture checks include recorded model outputs from public MediaPipe hand
images (source URLs are stored with the fixtures), plus pinch/release and wrist
rotation sequences. They cover fist/pinch confusion and fingers moving around
a stationary wrist while turning a glyph.

The slow-inference check deliberately takes 120 ms per detection. Before the
worker change it stalled the browser heartbeat for about 130 ms; afterward it
stayed below 15 ms on the development machine. This is a controlled stress
check, not a promise of a particular frame rate on every camera or device.

## License

MIT
