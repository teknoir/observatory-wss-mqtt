const { createClient } = require('redis');
const log = require('./logger');

class CacheService {
  constructor() {
    this.client = null;
    this.inited = false;
  }

  async init() {
    const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    log.info('Connecting to Redis', { url });
    this.client = await createClient({ url })
      .on('error', err => {
        log.error('Redis Client Error', { err });
        this.inited = false;
      })
      .on('ready', () => {
        log.info('Redis Client Ready');
        this.inited = true;
      })
      .on('end', () => {
        log.info('Redis Client End');
        this.inited = false;
      })
      .on('reconnecting', () => {
        log.info('Redis Client Reconnecting');
        this.inited = false;
      })
      .connect();
  }

  /**
   * `keepExisting`: never replace a value that is already cached for this key (the inference path writes a
   * richer stat entry than a camera metrics message can), only refresh its expiry.
   */
  async set(set, key, value, expiration = 60 * 60 * 24, { keepExisting = false } = {}) {
    if (!this.inited) {
      return;
    }
    if (keepExisting && await this.has(set, key)) {
      await this.expire(set, key, expiration);
      return;
    }
    if (typeof value === 'object') {
      value = JSON.stringify(value);
    }
    await Promise.all([
      this.client.hSet(set, key, value),
      this.client.sendCommand(['EXPIREMEMBER', set, key, expiration.toString()])
    ]);
  }

  async has(set, key) {
    if (!this.inited) {
      return false;
    }
    return (await this.client.hExists(set, key)) === true;
  }

  async expire(set, key, expiration = 60 * 60 * 24) {
    if (!this.inited) {
      return;
    }
    await this.client.sendCommand(['EXPIREMEMBER', set, key, expiration.toString()]);
  }

  async delete(set, key) {
    if (!this.inited) {
      return 0;
    }
    return await this.client.hDel(set, key);
  }

  async size(set) {
    if (!this.inited) {
      return 0;
    }
    return await this.client.hLen(set);
  }

  async forEachEntry(set, cb) {
    const result = [];
    if (!this.inited) {
      return result;
    }

    let cursor = 0;
    do {
      const { cursor:nextCursor, tuples} = await this.client.hScan(set, cursor);
      cursor = nextCursor;
      for (const {field, value} of tuples) {
        result.push(cb(field, JSON.parse(value)));
      }
    } while (cursor !== 0);

    return result;
  }

}

module.exports = CacheService;
