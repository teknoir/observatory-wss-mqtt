const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clearCamera, handleClearRequest } = require('../services/cameraClear');
const { composePeripheralKey } = require('../utils');

const device = 'amr-01';
const peripheralId = 'cam1';
const key = composePeripheralKey({ device, peripheralId });
const LIVE_WINDOW_MS = 60000;

function fakeCache({ value = 1, lastWriteAt } = {}) {
  return {
    deleted: [],
    lastWriteAt(set, k) {
      return lastWriteAt?.(set, k);
    },
    async delete(set, k) {
      this.deleted.push([set, k]);
      return value;
    },
  };
}

test('clears a stale camera from stat only', async () => {
  const cache = fakeCache();
  const now = Date.now();

  const result = await clearCamera({
    cache, device, peripheralId, now: now + 10 * LIVE_WINDOW_MS, liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: true, removed: 1 });
  assert.deepEqual(cache.deleted, [['stat', key]]);
});

test('refuses to clear a camera inside the live window', async () => {
  const cache = fakeCache({ lastWriteAt: () => Date.now() });

  const result = await clearCamera({
    cache, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: false, reason: 'live' });
  assert.deepEqual(cache.deleted, []);
});

test('clears a camera that has no last write recorded', async () => {
  const cache = fakeCache();

  const result = await clearCamera({
    cache, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: true, removed: 1 });
  assert.deepEqual(cache.deleted, [['stat', key]]);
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

    const result = await clearCamera({
      cache, ...c, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
    });

    assert.deepEqual(result, { ok: false, reason: 'invalid' });
    assert.deepEqual(cache.deleted, []);
  }
});

test('is ok with removed 0 when the camera is not cached', async () => {
  const cache = fakeCache({ value: 0 });

  const result = await clearCamera({
    cache, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS,
  });

  assert.deepEqual(result, { ok: true, removed: 0 });
});

test('propagates a cache error', async () => {
  const cache = {
    async delete() {
      throw new Error('redis down');
    },
  };

  await assert.rejects(
    clearCamera({ cache, device, peripheralId, now: Date.now(), liveWindowMs: LIVE_WINDOW_MS }),
    /redis down/,
  );
});

test('refuses with live when the camera wrote stat inside the window, and clears it later', async () => {
  const BufferedCacheService = require('../services/bufferedCache');
  const cache = new BufferedCacheService();
  // KeyDB reachable (a clear while it is not answers error, see below).
  cache.inited = true;
  cache.client = { hDel: async () => 1 };
  const deleted = [];
  const realDelete = cache.delete.bind(cache);
  cache.delete = async (set, k) => { deleted.push([set, k]); return realDelete(set, k); };
  const statKey = composePeripheralKey({ device: 'd1', peripheralId: 'cam1' });
  await cache.set('stat', statKey, { info: {} });
  const result = await clearCamera({
    cache, device: 'd1', peripheralId: 'cam1', now: Date.now(), liveWindowMs: 60000,
  });
  assert.deepEqual(result, { ok: false, reason: 'live' });
  assert.equal(deleted.length, 0);
  const later = await clearCamera({
    cache, device: 'd1', peripheralId: 'cam1', now: Date.now() + 61000, liveWindowMs: 60000,
  });
  assert.equal(later.ok, true);
  assert.deepEqual(deleted, [['stat', statKey]]);
  assert.equal(cache.lastWriteAt('stat', statKey), undefined);
});

test('handleClearRequest refuses on the public listener and touches nothing', async () => {
  const deleted = [];
  const sent = [];
  const log = { warn() {}, info() {}, error() {} };
  await handleClearRequest({
    data: { type: 'CLEAR_CAMERA', device: 'd1', peripheralId: 'cam1', requestId: 'r1' },
    send: (m) => sent.push(JSON.parse(m)),
    allowed: false,
    cache: { async delete(set, k) { deleted.push([set, k]); return 1; } },
    now: Date.now(),
    liveWindowMs: 60000,
    log,
  });
  assert.equal(deleted.length, 0);
  assert.deepEqual(sent, [{ type: 'CAMERA_CLEARED', meta: { requestId: 'r1', device: 'd1', peripheralId: 'cam1', ok: false, reason: 'forbidden' } }]);
});

test('handleClearRequest clears on the internal listener and reports removed', async () => {
  const sent = [];
  const log = { warn() {}, info() {}, error() {} };
  await handleClearRequest({
    data: { type: 'CLEAR_CAMERA', device: 'd1', peripheralId: 'cam1', requestId: 'x'.repeat(65) },
    send: (m) => sent.push(JSON.parse(m)),
    allowed: true,
    cache: { async delete() { return 1; } },
    now: Date.now(),
    liveWindowMs: 60000,
    log,
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].meta.ok, true);
  assert.equal(sent[0].meta.removed, 1);
  assert.equal(sent[0].meta.requestId, undefined);
});

test('handleClearRequest answers error when the cache throws', async () => {
  const sent = [];
  const log = { warn() {}, info() {}, error() {} };
  await handleClearRequest({
    data: { type: 'CLEAR_CAMERA', device: 'd1', peripheralId: 'cam1' },
    send: (m) => sent.push(JSON.parse(m)),
    allowed: true,
    cache: { async delete() { throw new Error('redis down'); } },
    now: Date.now(),
    liveWindowMs: 60000,
    log,
  });
  assert.equal(sent[0].meta.reason, 'error');
});

test('answers error and deletes nothing while KeyDB is unreachable', async () => {
  const cache = fakeCache();
  cache.inited = false;

  const result = await clearCamera({
    cache, device: 'amr-01', peripheralId: 'cam1', now: Date.now(), liveWindowMs: 60000,
  });

  assert.deepEqual(result, { ok: false, reason: 'error' });
  assert.deepEqual(cache.deleted, []);
});
