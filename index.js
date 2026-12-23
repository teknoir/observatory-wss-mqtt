require('dotenv').config();
const { WebSocketServer } = require('ws');
const { MQTTServiceClass } = require("./services/mqtt");
const CacheServiceClass = require("./services/bufferedCache");
const {
  attachPublic,
  attachInternal,
  parseAllowedOrigins,
  createVerifyClient,
} = require('./services/wsServer');

const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const options = {
  host: "0.0.0.0",
  port: process.env.WSS_PORT || 8080,
  perMessageDeflate: false,
  maxPayload: 4096,
  verifyClient: createVerifyClient({ allowedOrigins }),
};

const wss = new WebSocketServer(options);

const CacheService = new CacheServiceClass();
CacheService.init();
const MQTTService = new MQTTServiceClass();
MQTTService.init(CacheService.set.bind(CacheService));

const liveWindowMs = Number(process.env.TIME_INTERVAL) || 60000;

// Public listener: the CACHE_STAT camera list on connect, CLEAR_CAMERA refused.
attachPublic(wss, { cache: CacheService, liveWindowMs });

// The internal listener: CLEAR_CAMERA only, nothing streamed. No VirtualService routes this port, and the
// chart's AuthorizationPolicy admits only the portal's service accounts to it, so the portal's gate (write
// claim, unit scope, rate limit, audit) cannot be bypassed from a browser. INTERNAL_WSS_PORT=0 turns it off.
const internalPort = process.env.INTERNAL_WSS_PORT === undefined ? 8081 : Number(process.env.INTERNAL_WSS_PORT);
const internalWss = internalPort > 0
  ? new WebSocketServer({ host: '0.0.0.0', port: internalPort, perMessageDeflate: false, maxPayload: 4096 })
  : null;
if (internalWss) {
  attachInternal(internalWss, { cache: CacheService, liveWindowMs });
}

process.on('SIGTERM', async () => {
  console.info('SIGTERM signal received.');
  wss?.close();
  internalWss?.close();
  MQTTService?.disconnect();
  // Write the buffered 'stat' entries, then exit: the KeyDB client and the flush timer would keep the
  // process alive until the kubelet's SIGKILL.
  try {
    await CacheService.close();
  } catch (error) {
    console.error('Shutdown flush failed', error);
  }
  process.exit(0);
});
