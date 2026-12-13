// Classic worker: MediaPipe's pinned WASM loader uses importScripts internally.
let landmarker;

self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    try {
      // Even the CPU delegate needs WebGL to upload frames. Some browsers
      // only provide it on a regular canvas, outside the worker.
      let probe;
      try {
        probe = new OffscreenCanvas(1, 1).getContext('webgl2');
      } catch {
        // Some workers expose only 2D contexts or lack OffscreenCanvas.
      }
      if (!probe) {
        self.postMessage({ type: 'needs-canvas' });
        return;
      }
      const { createLandmarker } = await import('./landmarker.js');
      const info = probe.getExtension('WEBGL_debug_renderer_info');
      const renderer = info
        ? probe.getParameter(info.UNMASKED_RENDERER_WEBGL)
        : '';
      const hardwareGPU =
        data.delegate !== 'CPU' &&
        !/swiftshader|llvmpipe|software/i.test(renderer);
      probe.getExtension('WEBGL_lose_context')?.loseContext();
      if (hardwareGPU) {
        try {
          landmarker = await createLandmarker(new OffscreenCanvas(1, 1), 'GPU');
        } catch {
          /* Retry with the CPU below. */
        }
      }
      landmarker ??= await createLandmarker(new OffscreenCanvas(1, 1), 'CPU');
      self.postMessage({ type: 'ready' });
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message });
    }
    return;
  }
  if (data.type === 'frame') {
    const start = performance.now();
    try {
      const result = landmarker.detectForVideo(data.bitmap, data.timestamp);
      self.postMessage({
        type: 'result',
        result,
        generation: data.generation,
        timestamp: data.timestamp,
        inferenceMs: performance.now() - start,
      });
    } catch (error) {
      self.postMessage({ type: 'frame-error', message: error.message });
    } finally {
      data.bitmap.close();
    }
  }
};
