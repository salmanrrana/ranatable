const VISION_CDN =
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export async function createLandmarker(canvas, delegate) {
  const { FilesetResolver, HandLandmarker } = await import(
    `${VISION_CDN}/vision_bundle.mjs`
  );
  const fileset = await FilesetResolver.forVisionTasks(`${VISION_CDN}/wasm`);
  return HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    canvas,
    runningMode: 'VIDEO',
    numHands: 2,
    // Look for smaller palms while keeping the landmark presence check strict.
    minHandDetectionConfidence: 0.35,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}
