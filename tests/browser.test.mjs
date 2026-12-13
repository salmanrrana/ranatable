import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createAppServer } from '../scripts/serve.mjs';
import { chromium, webkit } from 'playwright';

let browser, server, origin;
const emptyDetector = `export const FilesetResolver = { forVisionTasks: async () => ({}) };
export const HandLandmarker = { createFromOptions: async () => ({ detectForVideo() {
  const end = performance.now() + 120; while (performance.now() < end) {}
  return { landmarks: [], handednesses: [] };
}, close() {} }) };`;

before(async () => {
  server = createAppServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
});
after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

async function probePage(context) {
  await context.route('**/probe', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<video id="video" muted playsinline></video>',
    }),
  );
  const page = await context.newPage();
  await page.goto(origin + '/probe');
  return page;
}

test(
  'slow hand inference cannot freeze input, queue frames, or retain stale gestures',
  { timeout: 20000 },
  async () => {
    const context = await browser.newContext();
    try {
      await context.route('**/@mediapipe/**', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: emptyDetector }),
      );
      const page = await probePage(context);
      const metrics = await page.evaluate(async () => {
        const { Hands } = await import('/src/hands.js');
        const hands = new Hands();
        const video = document.querySelector('video');
        video.srcObject = await navigator.mediaDevices.getUserMedia({
          video: true,
        });
        await video.play();
        await hands.init();
        let results = 0;
        hands.worker.addEventListener('message', () => results++);
        const gaps = [];
        const updates = [];
        let last = performance.now(),
          raf,
          frames = 0;
        const beat = setInterval(() => {
          const now = performance.now();
          gaps.push(now - last);
          last = now;
        }, 10);
        const frame = () => {
          const start = performance.now();
          hands.update(video);
          updates.push(performance.now() - start);
          frames++;
          raf = requestAnimationFrame(frame);
        };
        raf = requestAnimationFrame(frame);
        await new Promise((resolve) => setTimeout(resolve, 1800));
        cancelAnimationFrame(raf);
        clearInterval(beat);
        hands.hands = [{ slot: 0 }];
        hands._lastResultAt = performance.now() - 1100;
        hands.update(video);
        const staleCleared = hands.hands.length === 0;
        hands.pause(true);
        await new Promise((resolve) => setTimeout(resolve, 180));
        const pausedCleared = hands.hands.length === 0;
        hands.dispose();
        video.srcObject.getTracks().forEach((track) => track.stop());
        return {
          frames,
          results,
          worstUpdateMs: Math.round(Math.max(...updates)),
          worstHeartbeatMs: Math.round(Math.max(...gaps)),
          staleCleared,
          pausedCleared,
        };
      });
      console.log('Responsiveness:', metrics);
      assert.ok(
        metrics.results >= 5 && metrics.results <= 16,
        'bounded worker made progress without queuing frames',
      );
      assert.ok(
        metrics.worstHeartbeatMs < 100,
        'hand detection froze the browser for >= 100ms',
      );
      assert.ok(metrics.frames > 65);
      assert.ok(metrics.staleCleared && metrics.pausedCleared);
    } finally {
      await context.close();
    }
  },
);

test(
  'the playing screen survives a slow first detection and releases hands when they leave',
  { timeout: 20000 },
  async () => {
    const context = await browser.newContext();
    try {
      // A complete but slow result must reach the same UI/audio path as a fast
      // result. Earlier tests returned no hands and missed this regression.
      const detector = `
      export const FilesetResolver = { forVisionTasks: async () => ({}) };
      let frames = 0;
      export const HandLandmarker = { createFromOptions: async () => ({
        detectForVideo() {
          const end = performance.now() + (frames === 0 ? 3400 : 320); while (performance.now() < end) {}
          if (++frames > 8) return { landmarks: [], handednesses: [] };
          const lm = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.65, z: 0 }));
          lm[0].y = 0.8;
          for (const [i, mcp] of [5, 9, 13, 17].entries()) {
            for (let j = 0; j < 4; j++) lm[mcp + j] = { x: 0.41 + i * 0.06, y: 0.6 - j * 0.075, z: 0 };
          }
          lm[4] = { x: 0.25, y: 0.65, z: 0 };
          return { landmarks: [lm], handednesses: [[{ categoryName: 'Right' }]] };
        }, close() {}
      }) };`;
      await context.route('**/@mediapipe/**', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: detector }),
      );
      const page = await context.newPage();
      await page.goto(origin);
      await page.evaluate(async () => {
        const { RanaAudio } = await import('/src/audio.js');
        const original = RanaAudio.prototype.setLead;
        RanaAudio.prototype.setLead = function (hand) {
          original.call(this, hand);
          window.leadPlayingForTest = !!this._leadOn;
        };
      });
      await page.getByRole('button', { name: 'BEGIN', exact: true }).click();
      await page.waitForFunction(
        () =>
          document.querySelector('#status').textContent === '1 hand in view',
        null,
        { timeout: 8000 },
      );
      assert.equal(await page.evaluate(() => window.leadPlayingForTest), true);
      // Wait across multiple slow results: the hand must not blink out between
      // responses simply because inference takes longer than a fast camera.
      await page.waitForTimeout(400);
      assert.equal(
        await page.locator('#status').textContent(),
        '1 hand in view',
      );
      assert.equal(await page.evaluate(() => window.leadPlayingForTest), true);
      await page.waitForFunction(
        () =>
          document
            .querySelector('#status')
            .textContent.startsWith('Show an open hand'),
        null,
        { timeout: 5000 },
      );
      assert.equal(await page.evaluate(() => window.leadPlayingForTest), false);
    } finally {
      await context.close();
    }
  },
);

test(
  'all sound palettes produce bounded audio and stationary controls stop scheduling ramps',
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(origin);
      const metrics = await page.evaluate(async () => {
        const { RanaAudio } = await import('/src/audio.js');
        const { SOUNDS } = await import('/src/sounds.js');
        const { GLYPH_TYPES } = await import('/src/table.js');
        const audio = new RanaAudio();
        await audio.start();
        const analyser = new Tone.Waveform(2048);
        audio.limiter.connect(analyser);
        const original = Tone.Param.prototype.rampTo;
        let ramps = 0;
        Tone.Param.prototype.rampTo = function (...args) {
          ramps++;
          return original.apply(this, args);
        };
        const hand = { x: 0.5, y: 0.3, openness: 1, active: true };
        for (let frame = 0; frame < 60; frame++) {
          for (const glyph of GLYPH_TYPES)
            audio.setGlyph(glyph.type, {
              x: 0.6,
              y: 0.4,
              level: 0.6,
              active: true,
            });
          audio.setLead(hand);
          audio.setHarmony(hand);
        }
        const initialRamps = ramps;
        for (let frame = 0; frame < 60; frame++) {
          for (const glyph of GLYPH_TYPES)
            audio.setGlyph(glyph.type, {
              x: 0.6,
              y: 0.4,
              level: 0.6,
              active: true,
            });
          audio.setLead(hand);
          audio.setHarmony(hand);
        }
        const unchangedRamps = ramps - initialRamps;
        Tone.Param.prototype.rampTo = original;
        const levels = [];
        for (const sound of SOUNDS) {
          audio.setSound(sound.id);
          audio.setLead(hand);
          audio.setHarmony(hand);
          await new Promise((resolve) => setTimeout(resolve, 600));
          const wave = analyser.getValue();
          levels.push({
            sound: sound.id,
            rms: Math.sqrt(
              wave.reduce((sum, v) => sum + v * v, 0) / wave.length,
            ),
            peak: Math.max(...wave.map(Math.abs)),
          });
        }
        audio.setGlyph('drone', { x: 0, y: 0.5, level: 0.5, active: true });
        audio.setHarmony({ ...hand, x: 0 });
        const bassTarget = audio.droneSub.frequency.getValueAtTime(
          Tone.now() + 3,
        );
        const harmonyTarget = audio.harmony.frequency.getValueAtTime(
          Tone.now() + 1,
        );
        await audio.pause();
        const suspended = Tone.getContext().state === 'suspended';
        await audio.resume();
        const resumed = Tone.getContext().state === 'running';
        analyser.dispose();
        audio.dispose();
        return {
          initialRamps,
          unchangedRamps,
          levels,
          bassTarget,
          harmonyTarget,
          suspended,
          resumed,
        };
      });
      console.log('Audio:', metrics);
      assert.equal(metrics.unchangedRamps, 0);
      assert.ok(metrics.initialRamps < 80);
      for (const level of metrics.levels)
        assert.ok(
          Number.isFinite(level.rms) && level.rms > 0.001 && level.peak < 1,
          JSON.stringify(level),
        );
      assert.ok(metrics.bassTarget >= 65 && metrics.harmonyTarget >= 130);
      assert.ok(metrics.suspended && metrics.resumed);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  },
);

test(
  'camera denial can retry; playing can pause, resume, and recover from a tracker crash',
  { timeout: 30000 },
  async () => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    try {
      await context.route('**/@mediapipe/**', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: emptyDetector }),
      );
      const page = await context.newPage();
      await page.goto(origin);
      await page.evaluate(() => {
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(
          navigator.mediaDevices,
        );
        let first = true;
        navigator.mediaDevices.getUserMedia = async (...args) => {
          if (first) {
            first = false;
            throw new DOMException('Denied in test', 'NotAllowedError');
          }
          return getUserMedia(...args);
        };
        const OriginalWorker = window.Worker;
        window.Worker = class extends OriginalWorker {
          constructor(...args) {
            super(...args);
            window.trackerForTest = this;
          }
        };
      });
      await page.getByRole('button', { name: 'BEGIN', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('#err').hidden);
      assert.match(await page.locator('#err').textContent(), /denied/i);
      await page.getByRole('button', { name: 'BEGIN', exact: true }).click();
      await page.waitForFunction(
        () => !document.querySelector('#controls').hidden,
      );
      await page.locator('#sound').selectOption('glass');
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      await page.waitForFunction(() => Tone.getContext().state === 'suspended');
      assert.equal(
        await page
          .locator('#video')
          .evaluate(
            (video) =>
              video.paused && !video.srcObject.getVideoTracks()[0].enabled,
          ),
        true,
      );
      await page.getByRole('button', { name: 'Resume', exact: true }).click();
      await page.waitForFunction(() => Tone.getContext().state === 'running');
      assert.equal(
        await page
          .locator('#video')
          .evaluate(
            (video) =>
              !video.paused && video.srcObject.getVideoTracks()[0].enabled,
          ),
        true,
      );
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', {
          configurable: true,
          get: () => true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForFunction(() => Tone.getContext().state === 'suspended');
      await page.evaluate(() => {
        delete document.hidden;
      });
      await page.getByRole('button', { name: 'Resume', exact: true }).click();
      await page.evaluate(() =>
        trackerForTest.dispatchEvent(
          new ErrorEvent('error', { message: 'Test tracker failure' }),
        ),
      );
      await page.waitForFunction(() => !document.querySelector('#err').hidden);
      assert.equal(
        await page.locator('#video').evaluate((video) => video.srcObject),
        null,
      );
      assert.equal(
        await page
          .getByRole('button', { name: 'BEGIN', exact: true })
          .isEnabled(),
        true,
      );
    } finally {
      await context.close();
    }
  },
);

// Opt in to a real model download and Google's two-hand image. No personal
// camera footage is needed. This verifies integration, not real-life accuracy.
test(
  'real MediaPipe worker recognizes two hands and the UI fits desktop and mobile',
  { skip: !process.env.REAL_TRACKING, timeout: 60000 },
  async () => {
    const context = await browser.newContext();
    try {
      const page = await probePage(context);
      const tracked = await page.evaluate(async () => {
        const { Hands } = await import('/src/hands.js');
        const hands = new Hands();
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src =
          'https://storage.googleapis.com/mediapipe-assets/right_hands.jpg';
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        const video = document.querySelector('video');
        video.srcObject = canvas.captureStream(30);
        const paint = setInterval(() => ctx.drawImage(image, 0, 0), 33);
        await video.play();
        await hands.init();
        const deadline = performance.now() + 8000;
        while (hands.hands.length < 2 && performance.now() < deadline) {
          hands.update(video);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const result = hands.hands.map(({ slot, openness, pinching }) => ({
          slot,
          openness,
          pinching,
        }));
        clearInterval(paint);
        hands.dispose();
        video.srcObject.getTracks().forEach((track) => track.stop());
        return result;
      });
      console.log('Real hand detection:', tracked);
      assert.equal(tracked.length, 2);
      assert.equal(new Set(tracked.map((hand) => hand.slot)).size, 2);
      assert.ok(
        tracked.every((hand) => hand.openness >= 0.75 && !hand.pinching),
      );
      await mkdir(new URL('../test-results/', import.meta.url), {
        recursive: true,
      });
      await context.route('**/@mediapipe/**', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: emptyDetector }),
      );
      for (const [name, width, height] of [
        ['desktop', 1440, 900],
        ['mobile', 390, 844],
      ]) {
        await page.setViewportSize({ width, height });
        await page.goto(origin);
        await page.screenshot({
          path: new URL(`../test-results/${name}-welcome.png`, import.meta.url)
            .pathname,
        });
        await page.getByRole('button', { name: 'BEGIN', exact: true }).click();
        await page.waitForFunction(
          () => !document.querySelector('#controls').hidden,
        );
        await page.waitForFunction(() =>
          document
            .querySelector('#overlay')
            .getAnimations()
            .every((animation) => animation.playState === 'finished'),
        );
        await page.screenshot({
          path: new URL(`../test-results/${name}-playing.png`, import.meta.url)
            .pathname,
        });
        const bounds = await page.locator('#controls').boundingBox();
        assert.ok(
          bounds.x >= 0 &&
            bounds.x + bounds.width <= width &&
            bounds.y + bounds.height <= height,
        );
      }
    } finally {
      await context.close();
    }
  },
);

test(
  'mobile recovers from a silent tracker and keeps retry errors above BEGIN',
  { timeout: 30000 },
  async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 700 },
      isMobile: true,
    });
    const errors = [],
      warnings = [];
    try {
      // A worker can report ready while its first inference never returns.
      // Exercise the real frame watchdog, replacement worker and playing UI.
      await context.route('**/hands-worker.js', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `
      let delegate;
      onmessage = ({ data }) => {
        if (data.type === 'init') { delegate = data.delegate; postMessage({ type: 'ready' }); }
        if (data.type === 'frame') {
          data.bitmap.close();
          if (delegate === 'CPU') postMessage({ type: 'result', result: { landmarks: [], handednesses: [] },
            timestamp: data.timestamp, generation: data.generation, inferenceMs: 10 });
        }
      };`,
        }),
      );
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'warning') warnings.push(message.text());
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.goto(origin);
      await page.evaluate(() => {
        const OriginalWorker = Worker;
        window.Worker = class extends OriginalWorker {
          constructor(...args) {
            super(...args);
            window.trackerForTest = this;
            this.addEventListener('message', ({ data }) => {
              if (data.type === 'result')
                window.recoveredFrames = (window.recoveredFrames || 0) + 1;
            });
          }
        };
      });
      await page.getByRole('button', { name: 'BEGIN', exact: true }).click();
      await page.waitForFunction(() => window.recoveredFrames > 1, null, {
        timeout: 22000,
      });
      assert.equal(await page.locator('#err').isHidden(), true);
      assert.equal(await page.locator('#controls').isVisible(), true);
      assert.deepEqual(errors, []);
      assert.deepEqual(warnings, [
        'Hand tracking stalled; restarting with CPU processing.',
      ]);
      // Deliberately fail the replacement to inspect the actual retry surface.
      await page.evaluate(() =>
        trackerForTest.dispatchEvent(
          new ErrorEvent('error', { message: 'Test tracker failure' }),
        ),
      );
      await page.waitForFunction(() => !document.querySelector('#err').hidden);
      await page.waitForFunction(
        () =>
          getComputedStyle(document.querySelector('#overlay')).opacity === '1',
      );
      await page.locator('#start').scrollIntoViewIfNeeded();
      const errorBounds = await page.locator('#err').boundingBox();
      const buttonBounds = await page.locator('#start').boundingBox();
      assert.ok(
        errorBounds.y + errorBounds.height <= buttonBounds.y,
        'error must not cover retry',
      );
      assert.ok(
        buttonBounds.x >= 0 && buttonBounds.x + buttonBounds.width <= 390,
      );
      await mkdir(new URL('../test-results/', import.meta.url), {
        recursive: true,
      });
      await page.screenshot({
        path: new URL('../test-results/mobile-error.png', import.meta.url)
          .pathname,
      });
      assert.ok(
        errors.every((message) => message.includes('Test tracker failure')),
        JSON.stringify(errors),
      );
      console.log('Mobile recovery logs:', {
        warnings,
        expectedErrors: errors,
      });
    } finally {
      await context.close();
    }
  },
);

test(
  'real MediaPipe processes mobile frames in WebKit',
  { skip: !process.env.REAL_TRACKING, timeout: 60000 },
  async () => {
    const safari = await webkit.launch({
      executablePath: process.env.WEBKIT_PATH || undefined,
    });
    try {
      const context = await safari.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
      });
      const page = await probePage(context);
      const errors = [],
        logs = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (['warning', 'error'].includes(message.type()))
          logs.push(message.text());
      });
      const tracked = await page
        .evaluate(async () => {
          const { Hands } = await import('/src/hands.js');
          const hands = new Hands();
          const image = new Image();
          image.crossOrigin = 'anonymous';
          image.src =
            'https://storage.googleapis.com/mediapipe-assets/right_hands.jpg';
          await image.decode();
          // WebKit has no canvas.captureStream. Feed real bitmap pixels through
          // Hands.update with video frame metadata, including the CPU fallback.
          const source = document.createElement('canvas');
          source.width = source.videoWidth = image.width;
          source.height = source.videoHeight = image.height;
          source.readyState = 2;
          source.getContext('2d').drawImage(image, 0, 0);
          try {
            await hands.init();
            const deadline = performance.now() + 35000;
            while (hands.hands.length < 2 && performance.now() < deadline) {
              source.currentTime = performance.now() / 1000;
              hands.update(source);
              await new Promise((resolve) => setTimeout(resolve, 30));
            }
            return hands.hands.map((hand) => hand.palm);
          } finally {
            hands.dispose();
          }
        })
        .catch((error) => {
          console.log('WebKit tracking failure logs:', { errors, logs });
          throw error;
        });
      console.log('WebKit real tracking:', { hands: tracked, errors, logs });
      assert.equal(tracked.length, 2);
      assert.ok(
        tracked.every(({ x, y }) => x >= 0 && x <= 1 && y >= 0 && y <= 1),
        'both palms must be visible',
      );
      assert.deepEqual(errors, []);
      await page.goto(origin);
      await page.evaluate(() => {
        const error = document.querySelector('#err');
        error.textContent =
          'Could not start the instrument: Hand tracking stopped responding. Please try again.';
        error.hidden = false;
        document.querySelector('#start').scrollIntoView({ block: 'center' });
      });
      await page.screenshot({
        path: new URL(
          '../test-results/webkit-mobile-error.png',
          import.meta.url,
        ).pathname,
      });
      const bounds = await page.locator('#err').boundingBox();
      const button = await page.locator('#start').boundingBox();
      assert.ok(bounds.y + bounds.height <= button.y);
      assert.ok(button.x >= 0 && button.x + button.width <= 390);
    } finally {
      await safari.close();
    }
  },
);

test(
  'camera transfer failures recover and a dock pinch places a playing pulse',
  { timeout: 20000 },
  async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    try {
      const poses = JSON.parse(
        await readFile(
          new URL('./fixtures/hand-poses.json', import.meta.url),
          'utf8',
        ),
      );
      const { result } = poses.find((pose) => pose.name === 'hands');
      // Drive the playing screen through actual gesture recognition after transfer fails.
      await context.route('**/@mediapipe/**', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `
      export const FilesetResolver = { forVisionTasks: async () => ({}) };
      export const HandLandmarker = {createFromOptions: async () => ({
        detectForVideo(video) {
          if (!(video instanceof HTMLVideoElement)) throw Error('expected camera video');
          if (!window.cursor) return {landmarks:[]};
          const source = ${JSON.stringify(result.landmarks[0])};
          const points = source.map(p => ({...p, x:p.x+1-window.cursor-source[8].x, y:p.y+.20-source[8].y}));
          points[4] = points[8];
          return {landmarks:[points]};
        },
        close() {}
      })};`,
        }),
      );
      const page = await context.newPage();
      await page.goto(origin);
      await page.evaluate(() => {
        window.failures = 0;
        window.createImageBitmap = async () => {
          window.failures++;
          throw Error('camera transfer unavailable');
        };
        window.cursor = 0.16;
      });
      await page.click('#start');
      await page.waitForFunction(() =>
        document
          .querySelector('#status')
          .textContent.startsWith('PULSE · pull'),
      );
      assert.equal(await page.evaluate(() => window.failures), 3);
      const aligned = await page.evaluate(() => {
        const video = document.querySelector('#video');
        const stage = document.querySelector('#stage').getBoundingClientRect();
        return (
          stage.width <= innerWidth &&
          stage.height <= innerHeight &&
          Math.abs(
            stage.width / stage.height - video.videoWidth / video.videoHeight,
          ) < 0.001
        );
      });
      assert.ok(aligned);
      await page.evaluate(() => (window.cursor = 0.46));
      await page.waitForFunction(() =>
        document
          .querySelector('#status')
          .textContent.startsWith('PULSE · open'),
      );
      await page.evaluate(() => (window.cursor = 0));
      await page.waitForFunction(() =>
        document
          .querySelector('#status')
          .textContent.startsWith('Show an open hand'),
      );
      assert.equal(
        await page.evaluate(() => Tone.getTransport().state),
        'started',
      );
      const levels = await page.evaluate(async () => {
        const wave = new Tone.Waveform(4096);
        Tone.getDestination().connect(wave);
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        async function peak() {
          let max = 0;
          for (let i = 0; i < 10; i++) {
            await wait(60);
            max = Math.max(max, ...wave.getValue().map(Math.abs));
          }
          return max;
        }
        const audible = await peak();
        const volume = document.getElementById('volume');
        volume.value = 0;
        volume.dispatchEvent(new Event('input'));
        await wait(300);
        const muted = await peak();
        wave.dispose();
        return { audible, muted };
      });
      assert.ok(
        levels.audible > 0.04 && levels.audible < 1,
        JSON.stringify(levels),
      );
      assert.equal(levels.muted, 0);
      assert.ok(await page.locator('#err').isHidden());
    } finally {
      await context.close();
    }
  },
);

test(
  'an effect previews without a hand voice and vibrance changes the sound independently of volume',
  { timeout: 15000 },
  async () => {
    const page = await browser.newPage();
    try {
      await page.goto(origin);
      const metrics = await page.evaluate(async () => {
        const { RanaAudio } = await import('/src/audio.js');
        const audio = new RanaAudio();
        await audio.start();
        const waveform = new Tone.Waveform(4096);
        audio.output.connect(waveform);
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        audio.setGlyph('echo', { x: 0.3, y: 0.4, level: 0.7, active: true });
        audio.audition('echo');
        await wait(220);
        const preview = Math.max(...waveform.getValue().map(Math.abs));
        audio.setGlyph('echo', { x: 0.3, y: 0.4, level: 0, active: false });
        audio.setLead({ x: 0.5, y: 0.1, active: true, openness: 1 });
        const brightness = async (value) => {
          audio.setVibrance(value);
          await wait(550);
          const wave = waveform.getValue();
          let energy = 0,
            change = 0;
          for (let i = 1; i < wave.length; i++) {
            energy += wave[i] ** 2;
            change += (wave[i] - wave[i - 1]) ** 2;
          }
          return change / energy;
        };
        const dark = await brightness(0);
        const bright = await brightness(1);
        const volume = audio.output.gain.value;
        waveform.dispose();
        audio.dispose();
        return { preview, dark, bright, volume };
      });
      assert.ok(metrics.preview > 0.02, JSON.stringify(metrics));
      assert.ok(metrics.bright > metrics.dark * 1.25, JSON.stringify(metrics));
      assert.ok(Math.abs(metrics.volume - 0.8) < 0.01);
    } finally {
      await page.close();
    }
  },
);

test(
  'a missing sound preview cannot end a grab or close the camera',
  { timeout: 15000 },
  async () => {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.route('**/@mediapipe/**', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: emptyDetector }),
      );
      await page.goto(origin);
      await page.evaluate(async () => {
        const { RanaAudio } = await import('/src/audio.js');
        // A previous cached audio engine had no preview method.
        delete RanaAudio.prototype.audition;
        const { Hands } = await import('/src/hands.js');
        const hand = {
          slot: 0,
          roll: 0,
          pinching: true,
          openness: 1,
          palm: { x: 0.2, y: 0.4 },
          pinch: { x: 0.12, y: 0.29 },
          landmarks: Array.from({ length: 21 }, () => ({ x: 0.2, y: 0.4 })),
        };
        window.moveHand = (x, pinching) => {
          Hands.prototype.update = function () {
            this.hands = [{ ...hand, pinching, pinch: { x, y: 0.29 } }];
          };
        };
        window.moveHand(0.12, true);
      });
      await page.click('#start');
      const checkStatus = async (text) => {
        await page.waitForFunction(
          (text) =>
            !document.querySelector('#err').hidden ||
            document.querySelector('#status').textContent.includes(text),
          text,
        );
        assert.equal(await page.locator('#err').textContent(), '');
        assert.match(await page.locator('#status').textContent(), /^ECHO · /);
      };
      await checkStatus('pull right');
      await page.selectOption('#sound', 'glass');
      await page.evaluate(() => window.moveHand(0.5, true));
      await checkStatus('open fingers');
      await page.evaluate(() => window.moveHand(0.5, false));
      await checkStatus('pinch thumb');
      assert.equal(
        await page.locator('video').evaluate((v) => v.srcObject.active),
        true,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  },
);
