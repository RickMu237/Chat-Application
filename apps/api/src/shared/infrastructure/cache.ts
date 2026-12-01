/**
 * Cache adapters — Redis when REDIS_URL is configured, in-process LRU otherwise.
 *
 * The application depends on CachePort only; swapping backends is a
 * composition-root decision. Cache failures never break a request: every
 * operation degrades to a miss rather than throwing.
 */
import { Redis } from 'ioredis';
import type { CachePort } from '../application/ports.ts';
import { logger } from './logger.ts';

// ── In-process fallback ──────────────────────────────────────────────
interface Entry {
  value: string;
  expiresAt: number;
}

class MemoryCache implements CachePort {
  readonly backend = 'memory' as const;
  private store = new Map<string, Entry>();
  private readonly maxEntries = 5000;

  async get<T>(key: string): Promise<T | undefined> {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt !== 0 && hit.expiresAt < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return JSON.parse(hit.value) as T;
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    if (this.store.size >= this.maxEntries) {
      // Evict the oldest insertion (Map preserves order).
      const oldest = this.store.keys().next();
      if (!oldest.done) this.store.delete(oldest.value);
    }
    this.store.set(key, {
      value: JSON.stringify(value),
      expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : 0,
    });
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }

  async delByPrefix(prefix: string): Promise<void> {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }

  async healthy(): Promise<boolean> {
    return true;
  }
}

// ── Redis ────────────────────────────────────────────────────────────
class RedisCache implements CachePort {
  readonly backend = 'redis' as const;
  constructor(private readonly client: Redis) {}

  async get<T>(key: string): Promise<T | undefined> {
    try {
      const raw = await this.client.get(key);
      return raw ? (JSON.parse(raw) as T) : undefined;
    } catch (err) {
      logger.warn('cache.redis_get_failed', { key, error: (err as Error).message });
      return undefined;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    try {
      const payload = JSON.stringify(value);
      if (ttlSeconds) await this.client.set(key, payload, 'EX', ttlSeconds);
      else await this.client.set(key, payload);
    } catch (err) {
      logger.warn('cache.redis_set_failed', { key, error: (err as Error).message });
    }
  }

  async del(key: string): Promise<void> {
    try {
      await this.client.del(key);
    } catch (err) {
      logger.warn('cache.redis_del_failed', { key, error: (err as Error).message });
    }
  }

  /** SCAN-based prefix delete so a large keyspace never blocks Redis. */
  async delByPrefix(prefix: string): Promise<void> {
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.client.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 200);
        cursor = next;
        if (keys.length) await this.client.del(...keys);
      } while (cursor !== '0');
    } catch (err) {
      logger.warn('cache.redis_prefix_del_failed', { prefix, error: (err as Error).message });
    }
  }

  async healthy(): Promise<boolean> {
    try {
      return (await this.client.ping()) === 'PONG';
    } catch {
      return false;
    }
  }
}

export interface CacheOptions {
  url?: string;
}

export async function createCache(opts: CacheOptions = {}): Promise<CachePort> {
  if (!opts.url) {
    logger.info('cache.memory_backend', {
      note: 'REDIS_URL not set — using in-process cache (fine for a single instance)',
    });
    return new MemoryCache();
  }

  const client = new Redis(opts.url, {
    maxRetriesPerRequest: 2,
    // Keep the offline queue ON during startup so the first command waits for
    // the connection instead of failing with "Stream isn't writeable".
    enableOfflineQueue: true,
    lazyConnect: false,
    connectTimeout: 4000,
    retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 1000)),
  });

  // Never let a Redis outage crash the process.
  client.on('error', (err) => logger.warn('cache.redis_error', { error: err.message }));

  try {
    // Wait for 'ready' rather than racing the first command.
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Redis connect timeout')), 5000);
      client.once('ready', () => {
        clearTimeout(timer);
        resolve();
      });
      client.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      if (client.status === 'ready') {
        clearTimeout(timer);
        resolve();
      }
    });
    await client.ping();
    logger.info('cache.redis_connected', { backend: 'redis' });
    // From here on, queueing is undesirable: a Redis blip should degrade to a
    // cache miss rather than buffer commands indefinitely.
    client.options.enableOfflineQueue = false;
    return new RedisCache(client);
  } catch (err) {
    logger.warn('cache.redis_unreachable', {
      error: (err as Error).message,
      fallback: 'memory',
    });
    client.disconnect();
    return new MemoryCache();
  }
}

export { MemoryCache, RedisCache };
