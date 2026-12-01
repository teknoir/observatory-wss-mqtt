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
