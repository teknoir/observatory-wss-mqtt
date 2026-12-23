const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MQTTServiceClass } = require('../services/mqtt');
const BufferedCacheService = require('../services/bufferedCache');
const { composePeripheralKey } = require('../utils');

const STAT_EXPIRATION = 60 * 60 * 24;

function metricsDocument(cameras) {
  return JSON.stringify({
    apiVersion: 'teknoir.org/v1',
    kind: 'Metrics',
    metadata: { name: 'lab-robot-cameras' },
    spec: {
      metrics: cameras.flatMap(camera => [
        { metricId: 'camera_up', labels: { camera }, value: 1 },
        { metricId: 'camera_frames_total', labels: { camera }, value: 42 },
      ]),
    },
  });
}

function serviceWithRecorder() {
  const service = new MQTTServiceClass();
  const calls = [];
  service.setCacheFn = (...args) => {
    calls.push(args);
    return Promise.resolve();
  };
  return { service, calls };
}

test('getDeviceFromTopic reads the device from the inference topic', () => {
  const service = new MQTTServiceClass();

  assert.equal(service.getDeviceFromTopic('/devices/lab-robot/events/inference'), 'lab-robot');
});

test('getDeviceFromTopic reads the device from both camera state topics', () => {
  const service = new MQTTServiceClass();

  assert.equal(service.getDeviceFromTopic('/devices/lab-robot/state/observatory/cameras'), 'lab-robot');
  assert.equal(service.getDeviceFromTopic('/devices/lab-robot/state/nvr-live/cameras'), 'lab-robot');
});

test('getDeviceFromTopic returns undefined for other topics', () => {
  const service = new MQTTServiceClass();

  assert.equal(service.getDeviceFromTopic('/devices/lab-robot/commands/start'), undefined);
  assert.equal(service.getDeviceFromTopic('/devices/lab-robot/events/other'), undefined);
});

for (const topic of ['/devices/lab-robot/state/observatory/cameras', '/devices/lab-robot/state/nvr-live/cameras']) {
  test(`a Metrics document with two cameras writes two stat entries (${topic})`, async () => {
    const { service, calls } = serviceWithRecorder();

    await service.onMessage(topic, Buffer.from(metricsDocument(['cam1', 'cam2'])));

    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(([, key, , , options]) => ({ ...JSON.parse(key), options })), [
      { device: 'lab-robot', peripheralId: 'cam1', options: { keepExisting: true } },
      { device: 'lab-robot', peripheralId: 'cam2', options: { keepExisting: true } },
    ]);
    for (const [set, key, value, expiration] of calls) {
      assert.equal(set, 'stat');
      const { peripheralId } = JSON.parse(key);
      assert.deepEqual(value, { info: { id: peripheralId, name: peripheralId } });
      assert.equal(expiration, STAT_EXPIRATION);
    }
  });
}

test('duplicate camera rows in one document write each camera once', async () => {
  const { service, calls } = serviceWithRecorder();

  await service.onMessage('/devices/lab-robot/state/observatory/cameras', Buffer.from(metricsDocument(['cam1'])));

  assert.equal(calls.length, 1);
});

test('a non-Metrics kind, invalid JSON and an empty metrics array write nothing and do not throw', async () => {
  const { service, calls } = serviceWithRecorder();
  const topic = '/devices/lab-robot/state/observatory/cameras';
  const documents = [
    JSON.stringify({ kind: 'Other', spec: { metrics: [{ labels: { camera: 'cam1' }, value: 1 }] } }),
    '{not json',
    JSON.stringify({ kind: 'Metrics', spec: { metrics: [] } }),
    JSON.stringify({ kind: 'Metrics' }),
  ];

  for (const document of documents) {
    await assert.doesNotReject(service.onMessage(topic, Buffer.from(document)));
  }

  assert.deepEqual(calls, []);
});

test('an inference message writes the rich stat entry and nothing else', async () => {
  const { service, calls } = serviceWithRecorder();
  const peripheral = { id: 'cam1', name: 'Loading dock', type: 'camera' };

  await service.onMessage('/devices/lab-robot/events/inference', Buffer.from(JSON.stringify({
    topic: 'some-topic',
    data: { peripheral, image: 'x' },
  })));

  assert.equal(calls.length, 1);
  const [set, key, value, expiration] = calls[0];
  assert.equal(set, 'stat');
  assert.deepEqual(JSON.parse(key), { device: 'lab-robot', peripheralId: 'cam1' });
  assert.deepEqual(value, { info: peripheral });
  assert.equal(expiration, STAT_EXPIRATION);
  // No image path is left to publish or relay frames.
  assert.equal(service.publish, undefined);
  assert.equal(service.sendFn, undefined);
});

test('an inference message strips credentials and stream URIs from peripheral metadata before caching', async () => {
  const { service, calls } = serviceWithRecorder();
  const peripheral = {
    id: 'cam1',
    name: 'Loading dock',
    type: 'camera',
    resolution: '1920x1080',
    rtspUrl: 'rtsp://admin:hunter2@10.0.0.5:554/stream1',
    stream_uri: 'rtsp://10.0.0.5/live',
    password: 'super-secret-password',
    credentials: { user: 'admin', token: 'tok-123' },
    feed: 'rtsp://cam:pw@10.0.0.6/h264',
    webhook: 'https://user:pass@internal.local/hook',
    nested: { zone: 'bay-1', apiKey: 'secret-key' },
  };

  await service.onMessage('/devices/lab-robot/events/inference', Buffer.from(JSON.stringify({
    topic: 'some-topic',
    data: { peripheral, image: 'base64-frame' },
  })));

  assert.equal(calls.length, 1);
  const [, , value] = calls[0];
  assert.deepEqual(value, {
    info: {
      id: 'cam1',
      name: 'Loading dock',
      type: 'camera',
      resolution: '1920x1080',
      nested: { zone: 'bay-1' },
    },
  });
});

test('invalid JSON on the inference topic does not throw and writes nothing', async () => {
  const { service, calls } = serviceWithRecorder();

  await assert.doesNotReject(async () => {
    await service.onMessage('/devices/lab-robot/events/inference', Buffer.from('{not json'));
  });

  assert.deepEqual(calls, []);
});

test('a camera metrics message does not replace an existing richer stat entry', async () => {
  const cache = new BufferedCacheService();
  const device = 'lab-robot';
  const key = composePeripheralKey({ device, peripheralId: 'cam1' });
  const richEntry = { info: { id: 'cam1', name: 'Loading dock', type: 'camera' } };
  await cache.set('stat', key, richEntry, STAT_EXPIRATION);

  const service = new MQTTServiceClass();
  service.setCacheFn = cache.set.bind(cache);
  await service.onMessage('/devices/lab-robot/state/observatory/cameras', Buffer.from(metricsDocument(['cam1'])));

  assert.deepEqual(JSON.parse(cache.buffer.stat[key].value), richEntry);
  assert.equal(cache.buffer.stat[key].expiration, STAT_EXPIRATION);
});

test('an entry already in Redis is not replaced, only its expiry is refreshed', async () => {
  const cache = new BufferedCacheService();
  cache.inited = true;
  const commands = [];
  cache.client = {
    hExists: async () => true,
    sendCommand: async args => {
      commands.push(args);
      return 0;
    },
  };

  const service = new MQTTServiceClass();
  service.setCacheFn = cache.set.bind(cache);
  await service.onMessage('/devices/lab-robot/state/nvr-live/cameras', Buffer.from(metricsDocument(['cam1'])));

  assert.deepEqual(cache.buffer, {});
  assert.deepEqual(commands, [['EXPIREMEMBER', 'stat', composePeripheralKey({ device: 'lab-robot', peripheralId: 'cam1' }), String(STAT_EXPIRATION)]]);
});
