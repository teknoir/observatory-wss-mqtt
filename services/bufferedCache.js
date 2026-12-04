const CacheService = require('./cache');
const logger = require('./logger');

const FLUSH_CACHE_BUFFER_INTERVAL = Number(process.env.FLUSH_CACHE_BUFFER_INTERVAL) || 30000; // 30 seconds

class BufferedCacheService extends CacheService {
  constructor() {
    super();
    this.buffer = {};
    // When each `set`/`key` was last written, so a clear can tell a camera that still sends (events, not only
    // video) from a stale one. Pruned on flush after a day, like the hash members themselves.
    this.lastWrite = new Map();
  }

  lastWriteAt(set, key) {
    return this.lastWrite.get(`${set}\n${key}`);
  }

  async init() {
    await super.init();

    logger.debug('BufferedCacheService inited');

    this.flushTimer = setInterval(() => {
      this.flushBuffer().catch(err => {
        logger.error('Error flushing buffer', { error: err });
      });
    }, FLUSH_CACHE_BUFFER_INTERVAL);
  }

  async flushBuffer() {
    if (!this.inited) {
      return;
    }

    logger.debug('Flushing buffer to Redis');

    const keys = Object.keys(this.buffer);
    if (keys.length === 0) {
      return;
    }

    const multi = this.client.multi();
    for (const set of keys) {
      const entries = this.buffer[set];
      for (const [key, { value, expiration, onlyIfAbsent }] of Object.entries(entries)) {
        // A keepExisting write buffered while KeyDB was unreachable must not replace a richer member.
        if (onlyIfAbsent) {
          multi.hSetNX(set, key, value);
        } else {
          multi.hSet(set, key, value);
        }
        multi.addCommand(['EXPIREMEMBER', set, key, expiration.toString()]);
      }
      logger.debug(`Flushing buffer to Redis for set '${set}': ${Object.keys(entries).length} entries`);
    }

    this.buffer = {};
    const cutoff = Date.now() - 60 * 60 * 24 * 1000;
    for (const [k, at] of this.lastWrite) {
      if (at < cutoff) {
        this.lastWrite.delete(k);
      }
    }
    try {
      await multi.exec();
    } catch (err) {
      logger.error('Failed to execute redis multi command', { error: err });
    }
  }

  async set(set, key, value, expiration = 60 * 60 * 24, options = {}) {
    if (options.keepExisting) {
      const buffered = this.buffer[set]?.[key];
      if (buffered) {
        // A pending write for this key is at least as rich: keep its value, refresh only the expiry.
        buffered.expiration = expiration;
        this.lastWrite.set(`${set}\n${key}`, Date.now());
        return;
      }
      if (!this.inited) {
        // KeyDB cannot say whether a richer member exists: buffer it, written only if absent (HSETNX).
        this.bufferValue(set, key, value, expiration, { onlyIfAbsent: true });
        return;
      }
      if (await super.has(set, key)) {
        await super.expire(set, key, expiration);
        this.lastWrite.set(`${set}\n${key}`, Date.now());
        return;
      }
    }

    this.bufferValue(set, key, value, expiration);
  }

  bufferValue(set, key, value, expiration, { onlyIfAbsent = false } = {}) {

    if (!this.buffer[set]) {
      this.buffer[set] = {};
    }

    if (typeof value === 'object') {
      value = JSON.stringify(value);
    }

    this.buffer[set][key] = onlyIfAbsent ? { value, expiration, onlyIfAbsent } : { value, expiration };
    this.lastWrite.set(`${set}\n${key}`, Date.now());
  }

  /** On shutdown: stop the flush timer, write what is buffered, and close the KeyDB client. */
  async close() {
    clearInterval(this.flushTimer);
    await this.flushBuffer();
    if (this.client?.isOpen) {
      await this.client.quit();
    }
  }

  async delete(set, key) {
    if (this.buffer[set]) {
      delete this.buffer[set][key];
    }
    this.lastWrite.delete(`${set}\n${key}`);
    return super.delete(set, key);
  }
}

module.exports = BufferedCacheService;
