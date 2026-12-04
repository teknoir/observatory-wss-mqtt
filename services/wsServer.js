// WebSocket listeners for the camera list ('stat'). The public listener serves the CACHE_STAT snapshot on
// connect and refuses CLEAR_CAMERA; the internal listener accepts CLEAR_CAMERA only. Attached to a
// `WebSocketServer` by index.js and by the server tests (with a fake cache).
const { getUniqueID, decomposePeripheralKey } = require('../utils');
const { TYPES, WsMessageService } = require('./wsMessage');
const { handleClearRequest } = require('./cameraClear');
const defaultLog = require('./logger');

const DEFAULT_LIVE_WINDOW_MS = 60000;

function defaultLiveWindowMs() {
  return Number(process.env.TIME_INTERVAL) || DEFAULT_LIVE_WINDOW_MS;
}

async function sendCacheStat(ws, cache) {
  const size = await cache.size('stat');
  const stat = {
    size,
    devices: {},
  };

  if (size != 0) {
    await cache.forEachEntry('stat', (key, message) => {
      const { device, peripheralId } = decomposePeripheralKey(key);
      if (!stat.devices[device]) {
        stat.devices[device] = {
          peripherals: {},
        };
      }

      stat.devices[device].peripherals[peripheralId] = message;
    });
  }

  ws.send(JSON.stringify(WsMessageService.getCacheStatMessage(stat)));
}

function parseMessage(dataRaw, log, prefix) {
  try {
    return JSON.parse(dataRaw);
  } catch (err) {
    log.warn(`${prefix} message is not valid JSON - ignored`, { error: err });
    return undefined;
  }
}

/** One CLEAR_CAMERA request, answered on `ws` only. */
function clearOn(ws, data, allowed, { cache, liveWindowMs, log }) {
  return handleClearRequest({
    data,
    send: (msg) => ws.send(msg),
    allowed,
    cache,
    now: Date.now(),
    liveWindowMs,
    log,
  });
}

/** The public listener: CACHE_STAT and the connected status on connect; CLEAR_CAMERA is refused. */
function attachPublic(wss, { cache, log = defaultLog, liveWindowMs = defaultLiveWindowMs() } = {}) {
  wss.on('connection', function connection(ws, incomingMessage) {
    ws.ID = getUniqueID();
    log.info(`WS user connection opened url = ${incomingMessage?.url}`);

    ws.on('error', function error(err) {
      log.error('WS error', { error: err });
    });

    ws.on('message', async function message(dataRaw) {
      const data = parseMessage(dataRaw, log, 'WS');
      if (data?.type === TYPES.CLEAR_CAMERA) {
        // Never on this (public) listener: see handleClearRequest and the internal listener.
        await clearOn(ws, data, false, { cache, liveWindowMs, log });
      }
    });

    ws.on('close', function () {
      log.info('connection closed', { id: ws.ID });
    });

    (async () => {
      try {
        await sendCacheStat(ws, cache);
      } catch (err) {
        log.error('failed to send cache stat', { error: err });
      }
      ws.send(JSON.stringify({
        status: "connected WSS-MQTT",
      }));
    })();
  });
}

/** The internal listener: CLEAR_CAMERA only, nothing streamed. */
function attachInternal(wss, { cache, log = defaultLog, liveWindowMs = defaultLiveWindowMs() } = {}) {
  wss.on('connection', (ws) => {
    ws.on('error', (err) => log.error('internal WS error', { error: err }));
    ws.on('message', async (dataRaw) => {
      const data = parseMessage(dataRaw, log, 'internal WS');
      if (data?.type === TYPES.CLEAR_CAMERA) {
        await clearOn(ws, data, true, { cache, liveWindowMs, log });
      }
    });
  });
}

module.exports = { attachPublic, attachInternal };
