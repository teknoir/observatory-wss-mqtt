// Camera state messages: `Metrics` documents published on the two camera state topics
//   /devices/<device>/state/observatory/cameras   (event-processing app, NVR pipeline cameras)
//   /devices/<device>/state/nvr-live/cameras      (NVR relay sidecar, every live camera)
// They let the 'stat' camera list survive the retirement of the websocket image stream, which was the only
// source of `events/inference` messages. See README, "MQTT topics".

const CAMERA_STATE_TOPIC = /^\/devices\/[^/]+\/state\/[^/]+\/cameras$/;

function isCameraStateTopic(topic) {
  return typeof topic === 'string' && CAMERA_STATE_TOPIC.test(topic);
}

/**
 * The distinct, non-empty camera ids in a camera `Metrics` document, in message order.
 * Anything else (invalid JSON, a missing `spec`, a non-Metrics `kind`, an empty or missing
 * `spec.metrics`) yields [] - this never throws.
 */
function cameraIdsFromMetricsMessage(messageStr) {
  let message;
  try {
    message = JSON.parse(messageStr);
  } catch (e) {
    return [];
  }

  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return [];
  }

  if (message.kind !== 'Metrics' || !Array.isArray(message.spec?.metrics)) {
    return [];
  }

  const cameraIds = new Set();
  for (const metric of message.spec.metrics) {
    const camera = metric?.labels?.camera;
    if (typeof camera === 'string' && camera) {
      cameraIds.add(camera);
    }
  }

  return [...cameraIds];
}

/**
 * What the camera state topics write into the 'stat' cache: the minimum the camera list needs. The inference
 * path writes a richer `{ info: peripheral }`; see `keepExisting` on the cache's `set`.
 */
function cameraStatEntry(camera) {
  return { info: { id: camera, name: camera } };
}

module.exports = {
  isCameraStateTopic,
  cameraIdsFromMetricsMessage,
  cameraStatEntry,
};
