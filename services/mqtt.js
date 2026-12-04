const mqtt = require("mqtt");
const { timer, getUniqueID, composePeripheralKey } = require('../utils');
const { WsMessageService } = require('./wsMessage');
const { MqttMessageService } = require("./mqttMessage");
const {
  isCameraStateTopic,
  cameraIdsFromMetricsMessage,
  cameraStatEntry,
} = require('./cameraMetrics');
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
const TOPIC_VIDEO = 'front-end-video';
const RAW_TOPIC_VIDEO = 'raw-front-end-video';
const TOPIC_ALERT = 'front-end-alert';
const videoExpiration = 60 * 60; // 1 hour
const statExpiration = 60 * 60 * 24; // 1 day


class MQTTService {
  constructor() {
    this.client = null;
    this.sendFn = null;
    this.setCacheFn = null;
    // TODO: remove next line
    this.maxDevicesTest = 10;
  }

  init(sendFn, setCacheFn) {
    try {
      this.sendFn = sendFn;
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

    const message = JSON.parse(messageStr);

    if (typeof message !== 'object' || message === null) {
      log.warn(`Received bad format message from topic: ${topic}`);
      return;
    }

    const peripheral = message.data?.peripheral || message.peripheral;
    
    const device = this.getDeviceFromTopic(topic);
    const peripheralId = peripheral?.id;
    // caching key if not exists to collect statistics for each device and peripheral
    if (device && peripheralId) {
      this.setCacheFn('stat', composePeripheralKey({ device, peripheralId }), { info: peripheral }, statExpiration);
    }

    if (this.sendFn && this.isFrontEndVideoTopic(message?.topic)) {
      log.debug('Video message from topic:', { topic });
      const frontEndVideoMessage = WsMessageService.getFrontEndVideo(device, message)
      this.sendFn(frontEndVideoMessage);
      if (device && peripheralId) {
        this.setCacheFn('video', composePeripheralKey({ device, peripheralId }), frontEndVideoMessage, videoExpiration);
      }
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

  publish(topic, message) {
    this.client.publish(topic, message);
  }

  playFrontEndVideo(options) {
    const { device, peripheralId, duration = 12, maxFrameRate = 10 } = options;
    const topic = this.getTopicPlayVideo(device);
    this.publish(topic, JSON.stringify(
        MqttMessageService.getFrontEndVideo(device, maxFrameRate, duration, peripheralId))
    );
  }

  playFrontEndRawVideo(options) {
    const { device, peripheralId, duration = 12, maxFrameRate = 10 } = options;
    const topic = this.getTopicPlayVideo(device);
    this.publish(topic, JSON.stringify(
        MqttMessageService.getFrontEndRawVideo(device, maxFrameRate, duration, peripheralId))
    );
  }

  isFrontEndVideoTopic(topic) {
    return topic === TOPIC_VIDEO || topic === RAW_TOPIC_VIDEO;
  }

  getDeviceFromTopic(topic) {
    const res = topic.match(/^\/devices\/(?<device>[^/]+)\/(?:events\/inference|state\/[^/]+\/cameras)$/);
    return res?.[1];
  }

  getTopicPlayVideo = device => `/devices/${device}/commands/framerates`;

  // TODO: All lines below for testing purposes, they might be removed in future
  runNotificationsTest() {
    this.testNotification();
    const testId = setInterval(() => {
      this.testNotification();
    }, 20000);
  }

  testNotification() {
    const detectionId = getUniqueID();
    const peripheralId = 'parkinglot1';
    // const now = (new Date()).toISOString();
    const startDate = new Date();
    const endDate = new Date();
    startDate.setSeconds(startDate.getSeconds() - 30);
    endDate.setSeconds(endDate.getSeconds() - 15);
    const message = {
      topic: TOPIC_ALERT,
      event: {
        detection_id: detectionId,
        peripheral_id: peripheralId,
        peripheral_name: peripheralId,
        start_time: startDate.toISOString(),
        end_time: endDate.toISOString(),
        is_verified: false
      }
    }
    this.sendFn(WsMessageService.getFrontEndAlert(message));
  }

  runTest() {
    this.test();
    const testId = setInterval(() => {
      this.test();
    }, 20000);
  }

  getMessage (id) {
    const getRandomId = (maxVal = this.maxDevicesTest) => Math.floor(Math.random() * maxVal) + 1
    const getCameraId = () => `${getRandomId()}`;
    const message =  {
      topic: TOPIC_VIDEO,
      image: 'https://picsum.photos/400/300?random&t=' + new Date().getTime(),
      peripheral: {
        type: "camera",
        name: `camera_${id}`,
        id: id || getCameraId()
      },
      detections: []
    }
    return WsMessageService.getFrontEndVideo('test-device', message)
  }

  async test() {
    for (let i = 0; i < this.maxDevicesTest; i++) {
      log.info('---PUBLISH---', { i });
      const message = this.getMessage(i + 1);
      this.sendFn(message);
      await timer(10000);
    }
  }

  // Imitation a video playing on front-end, like 5 image per second, during 6 seconds
  async playFrontEndVideoTest(options) {
    const { peripheralId } = options;
    let isShow = true
    const timerId = setTimeout(() => {
      isShow = false;
    }, 10000)
    while(isShow) {
      const message = this.getMessage(peripheralId);
      this.sendFn(message);
      await timer(500);
    }
  }

  async disconnect() {
    if (this.client) {
      this.client.end();
    }
  }
}

module.exports = {
  MQTTServiceClass: MQTTService,
  TOPIC
}
