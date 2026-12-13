import { createLandmarker } from './landmarker.js';
import { Gestures, STALE_HAND_MS } from './gestures.js';

// One frame in flight. Prefer the worker and drop frames when detection is slow.
export class Hands {
  constructor() {
    this.hands = [];
    this.gestures = new Gestures();
    this._generation = 0;
    this._interval = 1000 / 30;
    this._pending = false;
    this._paused = false;
    this._lastVideoTime = -1;
    this._lastSent = -Infinity;
    this._lastResultAt = -Infinity;
    this._resultLifetime = STALE_HAND_MS;
    this._errors = 0;
  }

  async init() {
    if (this.worker || this.detector) return;
    this.error = null;
    this._paused = false;
    this._usedFallback = false;
    if (
      typeof Worker === 'undefined' ||
      typeof createImageBitmap === 'undefined'
    )
      return this._initCanvas();
    await this._initWorker();
  }

  // Both paths load the same model. Stop waiting on navigation or a stalled download.
  async _load(start) {
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                'Hand tracking took too long to load. Check your connection and try again.',
              ),
            ),
          45000,
        );
        this._cancelInit = () =>
          reject(new DOMException('Hand tracking was stopped.', 'AbortError'));
        start(resolve, reject);
      });
    } finally {
      clearTimeout(timer);
      this._cancelInit = null;
    }
  }

  async _initWorker(delegate) {
    const worker = new Worker(new URL('./hands-worker.js', import.meta.url));
    this.worker = worker;
    this.error = null;
    this._ready = false;
    this._pending = false;
    this._lastVideoTime = -1;
    this._lastSent = -Infinity;
    this._receivedFrame = false;
    this._errors = 0;
    try {
      const needsCanvas = await this._load((resolve, reject) => {
        const fail = (error) => {
          if (worker !== this.worker) return;
          this.error = error;
          reject(error);
        };
        worker.onerror = (event) =>
          fail(
            new Error(
              event.message || 'Hand tracking stopped. Try starting again.',
            ),
          );
        worker.onmessage = ({ data }) => {
          if (worker !== this.worker) return;
          if (data.type === 'needs-canvas') resolve(true);
          else if (data.type === 'ready') {
            this._ready = true;
            resolve(false);
          } else if (data.type === 'error') fail(new Error(data.message));
          else {
            this._pending = false;
            if (data.type === 'frame-error') {
              this._frameFailed();
              return;
            }
            if (!this._paused && data.generation === this._generation)
              this._accept(data);
          }
        };
        worker.postMessage({ type: 'init', delegate });
      });
      if (needsCanvas && worker === this.worker) {
        worker.terminate();
        this.worker = null;
        await this._initCanvas();
      }
    } catch (error) {
      if (worker === this.worker) this.dispose();
      throw error;
    }
  }

  async _initCanvas() {
    const canvas = document.createElement('canvas');
    if (!canvas.getContext('webgl2'))
      throw new Error(
        'Hand tracking needs WebGL 2. Enable hardware acceleration or try a different browser.',
      );
    let cancelled = false;
    try {
      this.detector = await this._load((resolve, reject) => {
        createLandmarker(canvas, 'CPU').then((detector) => {
          if (cancelled) detector.close();
          else resolve(detector);
        }, reject);
      });
    } catch (error) {
      cancelled = true;
      throw error;
    }
    this._ready = true;
    this.error = null;
    this._lastSent = -Infinity;
    this._interval = 100;
  }

  _frameFailed() {
    if (++this._errors < 3) return;
    // Some browsers expose ImageBitmap but cannot transfer camera frames.
    this.worker.terminate();
    this.worker = null;
    this._ready = false;
    this.hands = [];
    this.gestures.reset();
    void this._initCanvas().catch((error) => {
      if (error.name !== 'AbortError') this.error = error;
    });
  }

  _accept({ result, inferenceMs, timestamp }) {
    this._receivedFrame = true;
    this._errors = 0;
    // Leave room for drawing and input if detection shares the UI thread.
    this._interval = this.detector
      ? Math.max(1000 / 15, Math.min(500, inferenceMs * 2))
      : Math.max(1000 / 30, Math.min(100, inferenceMs * 1.2));
    const receivedAt = performance.now();
    this._resultLifetime = Math.max(
      STALE_HAND_MS,
      Math.min(
        1000,
        Math.max(receivedAt - timestamp, this._interval) * 1.5 + 50,
      ),
    );
    this._lastResultAt = receivedAt;
    this.hands = this.gestures.read(
      result,
      this._viewport,
      receivedAt,
      this._resultLifetime,
    );
  }

  update(video, now = performance.now()) {
    if (this.error) throw this.error;
    if (this.hands.length && now - this._lastResultAt > this._resultLifetime)
      this.hands = [];
    if (!this._ready || this._paused || video.readyState < 2) return;
    if (this._pending) {
      // First inference includes lazy model/GPU setup on mobile. A ready
      // worker has not yet proved that its graphics path can process frames.
      if (now - this._lastSent > (this._receivedFrame ? 3000 : 15000)) {
        if (this._usedFallback)
          throw new Error(
            'Hand tracking stopped responding. Please try again.',
          );
        this._usedFallback = true;
        this.worker.terminate();
        this.worker = null;
        this._generation++;
        this.hands = [];
        this.gestures.reset();
        console.warn('Hand tracking stalled; restarting with CPU processing.');
        void this._initWorker('CPU').catch((error) => {
          if (error.name !== 'AbortError') this.error = error;
        });
      }
      return;
    }
    if (
      video.currentTime === this._lastVideoTime ||
      now - this._lastSent < this._interval
    )
      return;
    this._lastVideoTime = video.currentTime;
    this._lastSent = now;
    this._viewport = {
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
    };
    if (this.detector) {
      const start = performance.now();
      const result = this.detector.detectForVideo(video, now);
      this._accept({
        result,
        timestamp: now,
        inferenceMs: performance.now() - start,
      });
      return;
    }
    this._pending = true;
    const worker = this.worker,
      generation = this._generation;
    createImageBitmap(video)
      .then((bitmap) => {
        if (
          worker !== this.worker ||
          this._paused ||
          generation !== this._generation
        ) {
          bitmap.close();
          if (worker === this.worker) this._pending = false;
          return;
        }
        try {
          worker.postMessage(
            { type: 'frame', bitmap, timestamp: now, generation },
            [bitmap],
          );
        } catch (error) {
          bitmap.close();
          throw error;
        }
      })
      .catch(() => {
        if (worker !== this.worker) return;
        this._pending = false;
        this._frameFailed();
      });
  }

  pause(paused) {
    if (!paused && this._paused && this._pending)
      this._lastSent = performance.now();
    this._paused = paused;
    this._generation++;
    this.hands = [];
    this.gestures.reset();
    this._lastVideoTime = -1;
    this._lastResultAt = -Infinity;
  }

  dispose() {
    this._ready = false;
    this._cancelInit?.();
    this.detector?.close();
    this.detector = null;
    this.worker?.terminate();
    this.worker = null;
    this._pending = false;
    this.pause(true);
  }
}
