const { composePeripheralKey } = require('../utils');

const MAX_ID_LENGTH = 253;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isValidId(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_ID_LENGTH
    && !CONTROL_CHARS.test(value);
}

/**
 * Removes one camera from the `stat` and `video` caches and the message collector,
 * unless it sent a message inside the live window (it would come right back).
 */
async function clearCamera({ cache, collector, device, peripheralId, now, liveWindowMs }) {
  if (!isValidId(device) || !isValidId(peripheralId)) {
    return { ok: false, reason: 'invalid' };
  }

  const key = composePeripheralKey({ device, peripheralId });

  // Live if it sent a video frame (collector) or any message with this camera (the last `stat` write) lately.
  const seenAt = Math.max(
    collector.getLatestMessage(key)?.timestamp ?? 0,
    (typeof cache.lastWriteAt === 'function' && cache.lastWriteAt('stat', key)) || 0,
  );
  if (now - seenAt < liveWindowMs) {
    return { ok: false, reason: 'live' };
  }

  const removed = (await cache.delete('stat', key)) + (await cache.delete('video', key));
  collector.delete(key);

  return { ok: true, removed };
}

module.exports = { clearCamera };
