const TYPES = {
  MESSAGE: 'MESSAGE',
  INACTIVE: 'INACTIVE',
  CACHE_STAT: 'CACHE_STAT',
  START_IMAGES_STREAM: 'START_IMAGES_STREAM',
  START_RAW_IMAGES_STREAM: 'START_RAW_IMAGES_STREAM',
  CLEAR_CAMERA: 'CLEAR_CAMERA',
  CAMERA_CLEARED: 'CAMERA_CLEARED',
}
class WsMessageService {
  static getInactiveDevices(ids) {
    return {
      type: TYPES.INACTIVE,
      meta: {
        ids
      }
    }
  }

  static getFrontEndVideo(device, message) {
    return {
      ...message,
      type: TYPES.MESSAGE,
      device,
    }
  }

  static getFrontEndAlert(message) {
    return {
      ...message,
      type: TYPES.MESSAGE,
    }
  }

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
