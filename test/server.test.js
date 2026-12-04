const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocketServer, WebSocket } = require('ws');
const { attachPublic, attachInternal } = require('../services/wsServer');
const { composePeripheralKey } = require('../utils');

const quietLog = { info() {}, warn() {}, error() {}, debug() {} };
const LIVE_WINDOW_MS = 60000;

function fakeCache({ entries = {}, lastWrite = {} } = {}) {
  const cache = {
    deleted: [],
    async size(set) {
      return Object.keys(entries[set] ?? {}).length;
    },
    async forEachEntry(set, cb) {
      return Object.entries(entries[set] ?? {}).map(([key, value]) => cb(key, value));
    },
    async delete(set, key) {
      cache.deleted.push([set, key]);
      return entries[set]?.[key] ? 1 : 0;
    },
    lastWriteAt(set, key) {
      return lastWrite[`${set}\n${key}`];
    },
  };
  return cache;
}

async function startServer(t, attach, cache) {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  attach(wss, { cache, log: quietLog, liveWindowMs: LIVE_WINDOW_MS });
  await once(wss, 'listening');
  const { port } = wss.address();
  t.after(async () => {
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise(resolve => wss.close(resolve));
  });
  return `ws://127.0.0.1:${port}/`;
}

async function connect(t, url) {
  const ws = new WebSocket(url);
  const received = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    const waiter = waiters.shift();
    if (waiter) {
      waiter(message);
    } else {
      received.push(message);
    }
  });
  await once(ws, 'open');
  t.after(() => {
    if (ws.readyState !== WebSocket.CLOSED) {
      ws.terminate();
    }
  });
  const next = () => (received.length > 0
    ? Promise.resolve(received.shift())
    : new Promise((resolve) => waiters.push(resolve)));
  return { ws, next, received };
}

test('a client with skipstream=true gets CACHE_STAT then the connected status', async (t) => {
  const key = composePeripheralKey({ device: 'amr-01', peripheralId: 'cam1' });
  const cache = fakeCache({
    entries: { stat: { [key]: { info: { id: 'cam1', name: 'Loading dock' } } } },
  });
  const url = await startServer(t, attachPublic, cache);
  const client = await connect(t, `${url}?skipstream=true`);

  assert.deepEqual(await client.next(), {
    type: 'CACHE_STAT',
    meta: {
      size: 1,
      devices: { 'amr-01': { peripherals: { cam1: { info: { id: 'cam1', name: 'Loading dock' } } } } },
    },
  });
  assert.deepEqual(await client.next(), { status: 'connected WSS-MQTT' });
});

test('an empty cache sends CACHE_STAT with size 0 and no devices', async (t) => {
  const url = await startServer(t, attachPublic, fakeCache());
  const client = await connect(t, `${url}?whatever=1`);

  assert.deepEqual(await client.next(), { type: 'CACHE_STAT', meta: { size: 0, devices: {} } });
  assert.deepEqual(await client.next(), { status: 'connected WSS-MQTT' });
});

test('START_IMAGES_STREAM gets no reply and changes nothing', async (t) => {
  const cache = fakeCache();
  const url = await startServer(t, attachPublic, cache);
  const client = await connect(t, `${url}?skipstream=true`);
  await client.next();
  await client.next();

  client.ws.send(JSON.stringify({
    type: 'START_IMAGES_STREAM', device: 'amr-01', peripheralId: 'cam1', duration: 12, maxFrameRate: 10,
  }));

  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(client.ws.readyState, WebSocket.OPEN);
  assert.deepEqual(client.received, []);
  assert.deepEqual(cache.deleted, []);
});

test('CLEAR_CAMERA on the public listener answers forbidden and touches nothing', async (t) => {
  const key = composePeripheralKey({ device: 'amr-01', peripheralId: 'cam1' });
  const cache = fakeCache({ entries: { stat: { [key]: { info: { id: 'cam1' } } } } });
  const url = await startServer(t, attachPublic, cache);
  const client = await connect(t, `${url}?skipstream=true`);
  await client.next();
  await client.next();

  client.ws.send(JSON.stringify({
    type: 'CLEAR_CAMERA', device: 'amr-01', peripheralId: 'cam1', requestId: 'r1',
  }));

  assert.deepEqual(await client.next(), {
    type: 'CAMERA_CLEARED',
    meta: { requestId: 'r1', device: 'amr-01', peripheralId: 'cam1', ok: false, reason: 'forbidden' },
  });
  assert.deepEqual(cache.deleted, []);
});

test('CLEAR_CAMERA on the internal listener clears a stale camera from stat only', async (t) => {
  const key = composePeripheralKey({ device: 'amr-01', peripheralId: 'cam1' });
  const cache = fakeCache({ entries: { stat: { [key]: { info: { id: 'cam1' } } } } });
  const url = await startServer(t, attachInternal, cache);
  const client = await connect(t, url);

  client.ws.send(JSON.stringify({ type: 'CLEAR_CAMERA', device: 'amr-01', peripheralId: 'cam1' }));

  assert.deepEqual(await client.next(), {
    type: 'CAMERA_CLEARED',
    meta: { device: 'amr-01', peripheralId: 'cam1', ok: true, removed: 1 },
  });
  assert.deepEqual(cache.deleted, [['stat', key]]);
});

test('CLEAR_CAMERA on the internal listener refuses a live camera', async (t) => {
  const key = composePeripheralKey({ device: 'amr-01', peripheralId: 'cam1' });
  const cache = fakeCache({
    entries: { stat: { [key]: { info: { id: 'cam1' } } } },
    lastWrite: { [`stat\n${key}`]: Date.now() },
  });
  const url = await startServer(t, attachInternal, cache);
  const client = await connect(t, url);

  client.ws.send(JSON.stringify({ type: 'CLEAR_CAMERA', device: 'amr-01', peripheralId: 'cam1' }));

  assert.deepEqual(await client.next(), {
    type: 'CAMERA_CLEARED',
    meta: { device: 'amr-01', peripheralId: 'cam1', ok: false, reason: 'live' },
  });
  assert.deepEqual(cache.deleted, []);
});
