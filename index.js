require('dotenv').config();
const { WebSocketServer } = require('ws');
const { MQTTServiceClass } = require("./services/mqtt");
const DeviceServiceClass = require("./services/device");
const CacheServiceClass = require("./services/bufferedCache");
const { TYPES, WsMessageService} = require("./services/wsMessage");
const { getUniqueID, decomposePeripheralKey, composePeripheralKey, isSubscribedToData } = require("./utils");
const log = require('./services/logger');
const SchedulerClass = require('./services/messageScheduler');
const MessageCollectorClass = require('./services/messageCollector');
const { handleClearRequest } = require('./services/cameraClear');
 
const options = {
  host: "0.0.0.0",
  port: process.env.WSS_PORT || 8080,
  perMessageDeflate: false,
}

const wss = new WebSocketServer(options);

const messageCollector = new MessageCollectorClass();

const subscribers = new Map();

const sendToSubscribers = (data) => {
  const isStream = data?.type === TYPES.MESSAGE;
  const dataStr = JSON.stringify(data);

  log.debug('sendToSubscribers', { subscribers: subscribers?.size });

  for (const [id, subscriber] of subscribers.entries()) {
    if (subscriber.readyState === 0) { // 0 = CONNECTING
      // Skip connecting sockets
      log.debug('subscriber is connecting - skip', { id });
      continue;
    }

    if (subscriber.readyState !== 1) { // 1 = OPEN
      // Remove dead socket - CLOSING or CLOSED states
      subscriber.scheduler?.stop();
      subscribers.delete(id);
      log.warn('subscriber is not open - removed', { id });
      continue;
    }

    if (isStream && !isSubscribedToData(subscriber, data)) {
      continue;
    }

    subscriber.send(dataStr);
  }
};

const DeviceService = new DeviceServiceClass(sendToSubscribers);

const sendToSubscribersFromMqtt = (data) => {
  // sendToSubscribers(data);
  messageCollector.addMessage(data);
  DeviceService.track(data);
  if (!DeviceService.isCheckActivity()) {
    DeviceService.startCheckActivity();
  }
};

const sendCacheStat = async (ws) => {
  const size = await CacheService.size('stat');
  const stat = {
    size,
    devices: {},
  };

  if (size != 0) {
    await CacheService.forEachEntry('stat', (key, message) => {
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

const sendCachedVideo = async (ws) => {
  if (ws.skipStream) {
    log.debug('skip stream set - not sending cached video', { id: ws.ID });
    return;
  }

  await Promise.all(await CacheService.forEachEntry('video', (_, message) => {
    if (!isSubscribedToData(ws, message)) {
      log.debug('skip stream - not subscribed', { id: ws.ID, device: ws.device, peripheral: ws.peripheral });
      return Promise.resolve();
    }
    return new Promise(resolve => {
      log.debug('send cached video', { id: ws.ID });
      ws.send(JSON.stringify(message), resolve);
    });
  }));
};

const initSubscriber = (ws, incomingMessage) => {
  ws.ID = getUniqueID();

  log.info('initSubscriber', { id: ws.ID });

  const u = new URL(incomingMessage.url || '/', 'http://localhost');
  const device = u.searchParams.get('device');
  const peripheral = u.searchParams.get('peripheral');
  const skipStream = u.searchParams.get('skipstream');

  if (device) {
    ws.device = device;
  }

  if (peripheral) {
    ws.peripheral = peripheral;
  }

  ws.scheduler = new SchedulerClass(
    ws.ID,
    (key, message) => {
      if (ws.readyState === 0) {
        log.debug('subscriber is connecting - skip', { id: ws.ID });
        return;
      }
      if (ws.readyState !== 1) {
        log.warn('subscriber is not open - removed', { id: ws.ID });
        ws.scheduler.stop();
        subscribers.delete(ws.ID);
        return;
      }
      if (ws.skipStream) {
        log.debug('skip stream set - not sending cached video', { id: ws.ID });
        return;
      }
      if (!isSubscribedToData(ws, message)) {
        log.debug('skip stream - not subscribed', { id: ws.ID, device: ws.device, peripheral: ws.peripheral });
        return;
      }
      log.debug('send video', { id: ws.ID, bufferedAmount: ws.bufferedAmount });
      ws.send(JSON.stringify(message));
    },
    messageCollector,
  );

  ws.skipStream = !!skipStream;
  if (!skipStream) {
    subscribers.set(ws.ID, ws);
  }
};

const CacheService = new CacheServiceClass();
CacheService.init();
const MQTTService = new MQTTServiceClass();
MQTTService.init(
  sendToSubscribersFromMqtt,
  CacheService.set.bind(CacheService),
);

wss.on('connection', function connection(ws, incomingMessage) {
  log.info(`WS user connection opened url = ${incomingMessage.url}`);

  initSubscriber(ws, incomingMessage);

  ws.on('error', function error(err) {
    log.error('WS error', { error: err });
  });

  // Send cache stat to new client
  sendCacheStat(ws);
  // Send to client existing images from the CacheService
  sendCachedVideo(ws);

  ws.on('message', async function message(dataRaw) {
    let data;
    try {
      data = JSON.parse(dataRaw);
    } catch (err) {
      log.warn('WS message is not valid JSON - ignored', { error: err });
      return;
    }
    const { device, peripheralId, duration, maxFrameRate } = data;

    switch (data.type) {
      case TYPES.START_IMAGES_STREAM:
        MQTTService.playFrontEndVideo({
          device,
          peripheralId,
          duration,
          maxFrameRate,
        });
        ws.scheduler.setKeyInterval(
          composePeripheralKey({ device, peripheralId }),
          1000 / (maxFrameRate || 1),
        );
        // TODO: use for testing next line
        // MQTTService.playFrontEndVideoTest({ peripheralId: data.peripheralId });
        break;
      case TYPES.START_RAW_IMAGES_STREAM:
        MQTTService.playFrontEndRawVideo({
          device,
          peripheralId,
          duration,
          maxFrameRate,
        });
        break;
      case TYPES.CLEAR_CAMERA:
        // Never on this (public) listener: see handleClearRequest and the internal listener below.
        await clearOn(ws, data, false);
        break;
    }
  });

  ws.on('close', function() {
    log.info('connection closed', { id: ws.ID });
    ws.scheduler.stop();
    subscribers.delete(ws.ID);
    if (subscribers.size === 0) {
      DeviceService.stopCheckActivity();
    }
  });

  ws.send(
    JSON.stringify({
      status: "connected WSS-MQTT",
    }),
  );
});

/** One CLEAR_CAMERA request, answered on `ws` only. */
function clearOn(ws, data, allowed) {
  return handleClearRequest({
    data,
    send: (msg) => ws.send(msg),
    allowed,
    cache: CacheService,
    collector: messageCollector,
    now: Date.now(),
    liveWindowMs: Number(process.env.TIME_INTERVAL) || 60000,
    log,
  });
}

// The internal listener: CLEAR_CAMERA only, nothing streamed. No VirtualService routes this port, and the
// chart's AuthorizationPolicy admits only the portal's service accounts to it, so the portal's gate (write
// claim, unit scope, rate limit, audit) cannot be bypassed from a browser. INTERNAL_WSS_PORT=0 turns it off.
const internalPort = process.env.INTERNAL_WSS_PORT === undefined ? 8081 : Number(process.env.INTERNAL_WSS_PORT);
const internalWss = internalPort > 0
  ? new WebSocketServer({ host: '0.0.0.0', port: internalPort, perMessageDeflate: false, maxPayload: 4096 })
  : null;
internalWss?.on('connection', (ws) => {
  ws.on('error', (err) => log.error('internal WS error', { error: err }));
  ws.on('message', async (dataRaw) => {
    let data;
    try {
      data = JSON.parse(dataRaw);
    } catch (err) {
      log.warn('internal WS message is not valid JSON - ignored', { error: err });
      return;
    }
    if (data?.type === TYPES.CLEAR_CAMERA) {
      await clearOn(ws, data, true);
    }
  });
});

process.on('SIGTERM', () => {
  console.info('SIGTERM signal received.');
  wss?.close();
  internalWss?.close();
  MQTTService?.disconnect();
});

// ====================== TESTING ======================
// MQTTService.runTest();
// MQTTService.runNotificationsTest();

// To test removing cameras on FE side
// setInterval(() => {
//   sendToSubscribers(
//     WsMessageService.getInactiveDevices(['boxerproperty3', 'boxerproperty11'])
//   )
// }, 10000)
