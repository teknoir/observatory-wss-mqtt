const TYPES = {
  CACHE_STAT: 'CACHE_STAT',
  CLEAR_CAMERA: 'CLEAR_CAMERA',
  CAMERA_CLEARED: 'CAMERA_CLEARED',
}
class WsMessageService {
  static getCacheStatMessage(meta) {
    return {
      type: TYPES.CACHE_STAT,
      meta,
    }
  }

  static getCameraCleared({ requestId, device, peripheralId, ok, reason, removed }) {
    const meta = { requestId, device, peripheralId, ok };
    if (reason !== undefined) {
      meta.reason = reason;
    }
    if (removed !== undefined) {
      meta.removed = removed;
    }
    return {
      type: TYPES.CAMERA_CLEARED,
      meta,
    }
  }
}

module.exports = {
  WsMessageService,
  TYPES
}
