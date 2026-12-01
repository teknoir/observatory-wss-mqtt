const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clearCamera } = require('../services/cameraClear');
const MessageCollector = require('../services/messageCollector');
const { composePeripheralKey } = require('../utils');

const device = 'amr-01';
const peripheralId = 'cam1';
const key = composePeripheralKey({ device, peripheralId });
const LIVE_WINDOW_MS = 60000;

function fakeCache(value = 1) {
  return {
    deleted: [],
    async delete(set, k) {
      this.deleted.push([set, k]);
      return value;
    },
  };
}

test('clears a stale camera from stat and video and drops the collector entry', async () => {
  const cache = fakeCache();
  const collector = new MessageCollector();
  collector.addMessage({ device, peripheralId });
  const now = Date.now();

  const result = await clearCamera({
    cache, collector, device, peripheralId, now: now + 10 * LIVE_WINDOW_MS, liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: true, removed: 2 });
  assert.deepEqual(cache.deleted, [['stat', key], ['video', key]]);
  assert.equal(collector.getLatestMessage(key), undefined);
});

test('refuses to clear a camera inside the live window', async () => {
  const cache = fakeCache();
  const collector = new MessageCollector();
  collector.addMessage({ device, peripheralId });

  const result = await clearCamera({
    cache, collector, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: false, reason: 'live' });
  assert.deepEqual(cache.deleted, []);
  assert.notEqual(collector.getLatestMessage(key), undefined);
});

test('clears a camera that has no collector entry', async () => {
  const cache = fakeCache();
  const collector = new MessageCollector();

  const result = await clearCamera({
    cache, collector, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: true, removed: 2 });
  assert.deepEqual(cache.deleted, [['stat', key], ['video', key]]);
});

test('refuses invalid device or peripheralId and touches nothing', async () => {
  const cases = [
    { device: '', peripheralId },
    { device: 42, peripheralId },
    { device: 'a'.repeat(254), peripheralId },
    { device, peripheralId: 'cam\n1' },
  ];

  for (const c of cases) {
    const cache = fakeCache();
    const collector = new MessageCollector();

    const result = await clearCamera({
      cache, collector, ...c, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
    });

    assert.deepEqual(result, { ok: false, reason: 'invalid' });
    assert.deepEqual(cache.deleted, []);
  }
});

test('is ok with removed 0 when the camera is not cached', async () => {
  const cache = fakeCache(0);
  const collector = new MessageCollector();

  const result = await clearCamera({
    cache, collector, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: true, removed: 0 });
});

test('propagates a cache error', async () => {
  const cache = {
    async delete() {
      throw new Error('redis down');
    },
  };
  const collector = new MessageCollector();

  await assert.rejects(
    clearCamera({ cache, collector, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS }),
    /redis down/,
  );
});

test('refuses with live when the camera sent any message (a stat write) inside the window', async () => {
  const BufferedCacheService = require('../services/bufferedCache');
  const MessageCollector = require('../services/messageCollector');
  const cache = new BufferedCacheService();
  const deleted = [];
  const realDelete = cache.delete.bind(cache);
  cache.delete = async (set, key) => { deleted.push([set, key]); return realDelete(set, key); };
  const { composePeripheralKey } = require('../utils');
  const key = composePeripheralKey({ device: 'd1', peripheralId: 'cam1' });
  await cache.set('stat', key, { info: {} });
  const result = await clearCamera({
    cache, collector: new MessageCollector(), device: 'd1', peripheralId: 'cam1', now: Date.now(), liveWindowMs: 60000,
  });
  assert.deepEqual(result, { ok: false, reason: 'live' });
  assert.equal(deleted.length, 0);
  const later = await clearCamera({
    cache, collector: new MessageCollector(), device: 'd1', peripheralId: 'cam1', now: Date.now() + 61000, liveWindowMs: 60000,
  });
  assert.equal(later.ok, true);
  assert.equal(cache.lastWriteAt('stat', key), undefined);
});

test('handleClearRequest refuses on the public listener and touches nothing', async () => {
  const { handleClearRequest } = require('../services/cameraClear');
  const MessageCollector = require('../services/messageCollector');
  const deleted = [];
  const sent = [];
  const log = { warn() {}, info() {}, error() {} };
  await handleClearRequest({
    data: { type: 'CLEAR_CAMERA', device: 'd1', peripheralId: 'cam1', requestId: 'r1' },
    send: (m) => sent.push(JSON.parse(m)),
    allowed: false,
    cache: { async delete(set, key) { deleted.push([set, key]); return 1; } },
    collector: new MessageCollector(),
    now: Date.now(),
    liveWindowMs: 60000,
    log,
  });
  assert.equal(deleted.length, 0);
  assert.deepEqual(sent, [{ type: 'CAMERA_CLEARED', meta: { requestId: 'r1', device: 'd1', peripheralId: 'cam1', ok: false, reason: 'forbidden' } }]);
});

test('handleClearRequest clears on the internal listener and reports removed', async () => {
  const { handleClearRequest } = require('../services/cameraClear');
  const MessageCollector = require('../services/messageCollector');
  const sent = [];
  const log = { warn() {}, info() {}, error() {} };
  await handleClearRequest({
    data: { type: 'CLEAR_CAMERA', device: 'd1', peripheralId: 'cam1', requestId: 'x'.repeat(65) },
    send: (m) => sent.push(JSON.parse(m)),
    allowed: true,
    cache: { async delete() { return 1; } },
    collector: new MessageCollector(),
    now: Date.now(),
    liveWindowMs: 60000,
    log,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].meta.ok, true);
  assert.equal(sent[0].meta.removed, 2);
  assert.equal(sent[0].meta.requestId, undefined);
});

test('handleClearRequest answers error when the cache throws', async () => {
  const { handleClearRequest } = require('../services/cameraClear');
  const MessageCollector = require('../services/messageCollector');
  const sent = [];
  const log = { warn() {}, info() {}, error() {} };
  await handleClearRequest({
    data: { type: 'CLEAR_CAMERA', device: 'd1', peripheralId: 'cam1' },
    send: (m) => sent.push(JSON.parse(m)),
    allowed: true,
    cache: { async delete() { throw new Error('redis down'); } },
    collector: new MessageCollector(),
    now: Date.now(),
    liveWindowMs: 60000,
    log,
  });
  assert.equal(sent[0].meta.reason, 'error');
});
