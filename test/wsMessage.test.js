const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TYPES, WsMessageService } = require('../services/wsMessage');

test('getCacheStatMessage has the CACHE_STAT shape', () => {
  assert.equal(TYPES.CACHE_STAT, 'CACHE_STAT');

  const meta = { size: 1, devices: { 'amr-01': { peripherals: { cam1: { info: { id: 'cam1' } } } } } };
  assert.deepEqual(WsMessageService.getCacheStatMessage(meta), {
    type: TYPES.CACHE_STAT,
    meta,
  });
});

test('getCameraCleared has the CAMERA_CLEARED shape', () => {
  assert.equal(TYPES.CLEAR_CAMERA, 'CLEAR_CAMERA');
  assert.equal(TYPES.CAMERA_CLEARED, 'CAMERA_CLEARED');

  assert.deepEqual(
    WsMessageService.getCameraCleared({ requestId: 'r1', device: 'amr-01', peripheralId: 'cam1', ok: true }),
    {
      type: TYPES.CAMERA_CLEARED,
      meta: { requestId: 'r1', device: 'amr-01', peripheralId: 'cam1', ok: true },
    },
  );
});

test('getCameraCleared includes the reason when given', () => {
  assert.deepEqual(
    WsMessageService.getCameraCleared({ requestId: 'r1', device: 'amr-01', peripheralId: 'cam1', ok: false, reason: 'live' }),
    {
      type: TYPES.CAMERA_CLEARED,
      meta: { requestId: 'r1', device: 'amr-01', peripheralId: 'cam1', ok: false, reason: 'live' },
    },
  );
  assert.equal('reason' in WsMessageService.getCameraCleared({ ok: true }).meta, false);
});

test('getCameraCleared forwards removed when given', () => {
  const m = WsMessageService.getCameraCleared({ requestId: 'r', device: 'd', peripheralId: 'p', ok: true, removed: 0 });
  assert.equal(m.meta.removed, 0);
  assert.equal('reason' in m.meta, false);
});
