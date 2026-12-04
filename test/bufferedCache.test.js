const { test } = require('node:test');
const assert = require('node:assert/strict');
const BufferedCacheService = require('../services/bufferedCache');

test('delete removes a buffered set entry and resolves to 0 when not inited', async () => {
  const cache = new BufferedCacheService();

  await cache.set('stat', 'k', { a: 1 });
  assert.deepEqual(Object.keys(cache.buffer.stat), ['k']);

  const removed = await cache.delete('stat', 'k');

  assert.equal(removed, 0);
  assert.deepEqual(Object.keys(cache.buffer.stat), []);
});

test('delete on a set that was never buffered is harmless', async () => {
  const cache = new BufferedCacheService();

  const removed = await cache.delete('stat', 'k');

  assert.equal(removed, 0);
  assert.deepEqual(cache.buffer, {});
});

test('keepExisting on a key already in KeyDB refreshes the expiry and records the write', async () => {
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
  const before = Date.now();

  await cache.set('stat', 'k', { a: 1 }, 1234, { keepExisting: true });

  assert.deepEqual(cache.buffer, {});
  assert.deepEqual(commands, [['EXPIREMEMBER', 'stat', 'k', '1234']]);
  const lastWrite = cache.lastWriteAt('stat', 'k');
  assert.equal(typeof lastWrite, 'number');
  assert.ok(lastWrite >= before && lastWrite <= Date.now());
});

function recordingMulti(log) {
  return {
    hSet: (...args) => log.push(['HSET', ...args]),
    hSetNX: (...args) => log.push(['HSETNX', ...args]),
    addCommand: args => log.push(args),
    exec: async () => [],
  };
}

test('a keepExisting write while KeyDB is unreachable is flushed with HSETNX, never replacing a member', async () => {
  const cache = new BufferedCacheService();
  cache.inited = false;

  await cache.set('stat', 'k', { info: { id: 'k' } }, 1234, { keepExisting: true });
  assert.equal(cache.buffer.stat.k.onlyIfAbsent, true);
  assert.ok(cache.lastWriteAt('stat', 'k') > 0);

  const log = [];
  cache.inited = true;
  cache.client = { multi: () => recordingMulti(log) };
  await cache.flushBuffer();

  assert.deepEqual(log, [
    ['HSETNX', 'stat', 'k', JSON.stringify({ info: { id: 'k' } })],
    ['EXPIREMEMBER', 'stat', 'k', '1234'],
  ]);
});

test('a plain write after a buffered keepExisting one is flushed with HSET', async () => {
  const cache = new BufferedCacheService();
  cache.inited = false;

  await cache.set('stat', 'k', { info: { id: 'k' } }, 1234, { keepExisting: true });
  await cache.set('stat', 'k', { info: { id: 'k', name: 'Dock' } }, 1234);

  const log = [];
  cache.inited = true;
  cache.client = { multi: () => recordingMulti(log) };
  await cache.flushBuffer();

  assert.deepEqual(log[0], ['HSET', 'stat', 'k', JSON.stringify({ info: { id: 'k', name: 'Dock' } })]);
});

test('close stops the timer, flushes the buffer and quits the client', async () => {
  const cache = new BufferedCacheService();
  const log = [];
  let quit = false;
  cache.inited = true;
  cache.flushTimer = setInterval(() => {}, 100000);
  cache.client = { multi: () => recordingMulti(log), isOpen: true, quit: async () => { quit = true; } };
  await cache.set('stat', 'k', { a: 1 }, 10);

  await cache.close();

  assert.equal(log[0][0], 'HSET');
  assert.equal(quit, true);
});
