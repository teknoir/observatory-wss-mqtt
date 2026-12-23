const mqtt = require("mqtt");
const { composePeripheralKey } = require('../utils');
const {
  isCameraStateTopic,
  cameraIdsFromMetricsMessage,
  cameraStatEntry,
} = require('./cameraMetrics');
const { sanitizePeripheral } = require('./peripheralSanitizer');
const log = require('./logger');

const MQTT_HOST = process.env.MQTT_HOST;
const MQTT_PORT = process.env.MQTT_PORT;
const MQTT_USER = process.env.MQTT_USER;
const MQTT_PASS = process.env.MQTT_PASS;
const brokerUrl = `mqtt://${MQTT_HOST}:${MQTT_PORT}`;
const TOPIC = process.env.MQTT_IN_0 || `/devices/+/events/inference`;
const TOPIC_CAMERAS = process.env.MQTT_IN_1 || '/devices/+/state/observatory/cameras';
const TOPIC_CAMERAS_NVR_LIVE = process.env.MQTT_IN_2 || '/devices/+/state/nvr-live/cameras';
const SUBSCRIBED_TOPICS = [...new Set([TOPIC, TOPIC_CAMERAS, TOPIC_CAMERAS_NVR_LIVE])];
const statExpiration = 60 * 60 * 24; // 1 day


class MQTTService {
  constructor() {
    this.client = null;
    this.setCacheFn = null;
  }

  init(setCacheFn) {
    try {
      this.setCacheFn = setCacheFn;
      log.info('Connecting to MQTT', { brokerUrl });
      this.client = mqtt.connect(brokerUrl, {
        username: MQTT_USER,
        password: MQTT_PASS
      });
      this.client.on("connect", () => {
        log.info('MQTT connected');
        for (const topic of SUBSCRIBED_TOPICS) {
          this.subscribe(topic);
        }
      });
      this.client.on("message", this.onMessage.bind(this));
    } catch (e) {
      log.error('MQTT error', { error: e });
    }
  }

  subscribe(topic) {
    this.client.subscribe(topic, (err) => {
      if (err) {
        log.error('err', { error: err })
      }
    });
  }

  onMessage(topic, bufferMessage) {
    log.debug('------MESSAGE MQTT----', { topic });
    const messageStr = bufferMessage.toString();

    if (isCameraStateTopic(topic)) {
      return this.cacheCamerasFromMetrics(topic, messageStr);
    }

    let message;
    try {
      message = JSON.parse(messageStr);
    } catch (e) {
      log.debug('MQTT message is not valid JSON - ignored', { topic, error: e });
      return;
    }

    if (typeof message !== 'object' || message === null) {
      log.warn(`Received bad format message from topic: ${topic}`);
      return;
    }

    const peripheral = message.data?.peripheral || message.peripheral;

    const device = this.getDeviceFromTopic(topic);
    const peripheralId = peripheral?.id;
    // caching key if not exists to collect statistics for each device and peripheral
    if (device && peripheralId) {
      this.setCacheFn(
        'stat',
        composePeripheralKey({ device, peripheralId }),
        { info: sanitizePeripheral(peripheral) },
        statExpiration,
      );
    }
  }

  /**
   * Fill the 'stat' camera list from a camera metrics document. Never replaces a richer entry (the inference
   * path's `{ info: peripheral }`): an existing one only gets its expiry refreshed. Never throws.
   */
  async cacheCamerasFromMetrics(topic, messageStr) {
    try {
      const cameraIds = cameraIdsFromMetricsMessage(messageStr);
      if (cameraIds.length === 0) {
        return;
      }

      const device = this.getDeviceFromTopic(topic);
      if (!device || !this.setCacheFn) {
        return;
      }

      for (const camera of cameraIds) {
        await this.setCacheFn(
          'stat',
          composePeripheralKey({ device, peripheralId: camera }),
          cameraStatEntry(camera),
          statExpiration,
          { keepExisting: true },
        );
      }
    } catch (e) {
      log.debug('camera metrics message ignored', { topic, error: e });
    }
  }

  getDeviceFromTopic(topic) {
    const res = topic.match(/^\/devices\/(?<device>[^/]+)\/(?:events\/inference|state\/[^/]+\/cameras)$/);
    return res?.[1];
  }

  async disconnect() {
    if (this.client) {
      this.client.end();
    }
  }
}

module.exports = {
  MQTTServiceClass: MQTTService,
}
