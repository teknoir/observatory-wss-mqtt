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

const { WsMessageService } = require('./wsMessage');

/**
 * Answers one CLEAR_CAMERA request on `send` (the requesting socket only). `allowed` is false on the public
 * listener: browsers reach it through the teamspace's Observatory route with only a read claim, so a clear
 * there is refused with reason `forbidden` and nothing is touched. Only the internal listener (not routed by
 * any VirtualService; the chart limits it to the portal's service accounts) passes `allowed: true`.
 */
async function handleClearRequest({ data, send, allowed, cache, collector, now, liveWindowMs, log }) {
  const { device, peripheralId } = data;
  const requestId = typeof data.requestId === 'string' && data.requestId.length <= 64
    ? data.requestId
    : undefined;
  const reply = (fields) => send(JSON.stringify(WsMessageService.getCameraCleared({
    requestId, device, peripheralId, ...fields,
  })));

  if (!allowed) {
    log.warn('camera clear refused on the public listener', { device, peripheralId });
    reply({ ok: false, reason: 'forbidden' });
    return;
  }
  let result;
  try {
    result = await clearCamera({ cache, collector, device, peripheralId, now, liveWindowMs });
  } catch (error) {
    log.error('camera clear failed', { error });
    reply({ ok: false, reason: 'error' });
    return;
  }
  if (result.ok) {
    log.info('camera cleared', { device, peripheralId, removed: result.removed });
  } else {
    log.info('camera clear refused', { device, peripheralId, reason: result.reason });
  }
  reply({ ok: result.ok, reason: result.reason, removed: result.removed });
}

module.exports = { clearCamera, handleClearRequest };
