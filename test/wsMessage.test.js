const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TYPES, WsMessageService } = require('../services/wsMessage');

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
  const { WsMessageService } = require('../services/wsMessage');
  const m = WsMessageService.getCameraCleared({ requestId: 'r', device: 'd', peripheralId: 'p', ok: true, removed: 0 });
  assert.equal(m.meta.removed, 0);
  assert.equal('reason' in m.meta, false);
});
