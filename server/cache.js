/**
 * @fileoverview Bounded LRU/TTL in-memory cache, request coalescer, and sliding-window
 * / distributed rate limiters with injectable monotonic/mock clock for deterministic testing.
 */

import { redactSecrets } from './httpClient.js';

/**
 * Resolve positive integer configuration with safe bounds.
 * @param {unknown} raw
 * @param {number} fallback
 * @param {number} [min]
 * @returns {number}
 */
function resolvePositiveInt(raw, fallback, min = 1) {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(min, Math.trunc(raw));
}

/**
 * Refresh LRU recency by moving an existing key to the Map insertion tail.
 * @template K, V
 * @param {Map<K, V>} store
 * @param {K} key
 * @param {V} entry
 * @returns {void}
 */
function touchEntry(store, key, entry) {
  store.delete(key);
  store.set(key, entry);
}

/**
 * Evict the oldest insertion-order entry from a Map when it has reached `maxEntries`.
 * @template K, V
 * @param {Map<K, V>} map
 * @param {number} maxEntries
 * @returns {void}
 */
function evictOldestIfFull(map, maxEntries) {
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
}

/**
 * Create an in-flight async request coalescer keyed by string to deduplicate
 * concurrent identical upstream or model invocations.
 * @returns {{
 *   run: <T>(key: string, fn: () => Promise<T>) => Promise<T>,
 *   readonly size: number
 * }}
 */
export function createRequestCoalescer() {
  /** @type {Map<string, Promise<unknown>>} */
  const inFlight = new Map();

  /**
   * Run `fn` for `key` or return the existing in-flight promise for that key.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  function run(key, fn) {
    const existing = inFlight.get(key);
    if (existing) {
      return /** @type {Promise<T>} */ (existing);
    }
    let promise;
    try {
      promise = Promise.resolve(fn()).finally(() => {
        inFlight.delete(key);
      });
    } catch (err) {
      return Promise.reject(err);
    }
    inFlight.set(key, promise);
    return promise;
  }

  return {
    run,
    get size() {
      return inFlight.size;
    }
  };
}

/**
 * Read a cache entry if present and unexpired, deleting expired entries lazily.
 * @template V
 * @param {Map<string, { value: V, expiresAt: number }>} store
 * @param {string} key
 * @param {() => number} now
 * @returns {{ value: V, expiresAt: number } | undefined}
 */
function readValidEntry(store, key, now) {
  const entry = store.get(key);
  if (!entry) {
    return undefined;
  }
  if (now() >= entry.expiresAt) {
    store.delete(key);
    return undefined;
  }
  return entry;
}

/**
 * Create a bounded LRU + TTL cache.
 * @param {{ maxEntries?: number, now?: () => number }} [options]
 * @returns {{
 *   get: (key: string) => unknown,
 *   set: (key: string, value: unknown, ttlMs?: number) => boolean,
 *   has: (key: string) => boolean,
 *   delete: (key: string) => boolean,
 *   clear: () => void,
 *   readonly size: number,
 *   readonly maxEntries: number
 * }}
 */
export function createTtlCache(options = {}) {
  const maxEntries = resolvePositiveInt(options.maxEntries, 200);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  /** @type {Map<string, { value: unknown, expiresAt: number }>} */
  const store = new Map();

  /**
   * Retrieve a non-expired entry and refresh its LRU position.
   * @param {string} key
   * @returns {unknown}
   */
  function get(key) {
    const entry = readValidEntry(store, key, now);
    if (!entry) {
      return undefined;
    }
    touchEntry(store, key, entry);
    return entry.value;
  }

  /**
   * Insert or update an entry with TTL in milliseconds, evicting LRU if at capacity.
   * @param {string} key
   * @param {unknown} value
   * @param {number} [ttlMs]
   * @returns {boolean}
   */
  function set(key, value, ttlMs = 300_000) {
    if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      store.delete(key);
      return false;
    }
    if (store.has(key)) {
      store.delete(key);
    } else {
      evictOldestIfFull(store, maxEntries);
    }
    store.set(key, { value, expiresAt: now() + ttlMs });
    return true;
  }

  return {
    get,
    set,
    has: (key) => Boolean(readValidEntry(store, key, now)),
    delete: (key) => store.delete(key),
    clear: () => store.clear(),
    get size() {
      return store.size;
    },
    get maxEntries() {
      return maxEntries;
    }
  };
}

/**
 * Drop expired sliding-window timestamps at or before `cutoff`.
 * @param {readonly number[]} stamps
 * @param {number} cutoff
 * @returns {number[]}
 */
function pruneStamps(stamps, cutoff) {
  const firstValid = stamps.findIndex((stamp) => stamp > cutoff);
  if (firstValid < 0) {
    return [];
  }
  return firstValid > 0 ? stamps.slice(firstValid) : [...stamps];
}

/**
 * @typedef {{
 *   allowed: boolean,
 *   remaining: number,
 *   limit: number,
 *   retryAfterSec: number,
 *   resetAt: number
 * }} RateLimitResult
 */

/**
 * Create a bounded sliding-window rate limiter with LRU IP eviction.
 * @param {{
 *   windowMs?: number,
 *   maxRequests?: number,
 *   maxEntries?: number,
 *   now?: () => number
 * }} [options]
 * @returns {{
 *   consume: (key: string) => RateLimitResult,
 *   clear: () => void,
 *   readonly size: number
 * }}
 */
export function createSlidingRateLimiter(options = {}) {
  const windowMs = resolvePositiveInt(options.windowMs, 60_000);
  const maxRequests = resolvePositiveInt(options.maxRequests, 60);
  const maxEntries = resolvePositiveInt(options.maxEntries, 5000);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  /** @type {Map<string, number[]>} */
  const buckets = new Map();

  /**
   * Consume one rate-limit token for `rawKey`.
   * @param {string} rawKey
   * @returns {RateLimitResult}
   */
  function consume(rawKey) {
    const key = String(rawKey || 'anonymous');
    const currentMs = now();
    const active = pruneStamps(buckets.get(key) ?? [], currentMs - windowMs);
    if (buckets.has(key)) {
      buckets.delete(key);
    } else {
      evictOldestIfFull(buckets, maxEntries);
    }

    if (active.length >= maxRequests) {
      buckets.set(key, active);
      const oldest = active[0] ?? currentMs;
      const retryAfterMs = Math.max(1, oldest + windowMs - currentMs);
      return {
        allowed: false,
        remaining: 0,
        limit: maxRequests,
        retryAfterSec: Math.ceil(retryAfterMs / 1000),
        resetAt: oldest + windowMs
      };
    }

    active.push(currentMs);
    buckets.set(key, active);
    return {
      allowed: true,
      remaining: maxRequests - active.length,
      limit: maxRequests,
      retryAfterSec: 0,
      resetAt: active[0] + windowMs
    };
  }

  return {
    consume,
    clear: () => buckets.clear(),
    get size() {
      return buckets.size;
    }
  };
}

/**
 * Strip trailing slash characters in linear time without backtracking regexes.
 * @param {string} raw
 * @returns {string}
 */
function stripTrailingSlashes(raw) {
  let end = raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === raw.length ? raw : raw.slice(0, end);
}

/**
 * Validate Upstash REST base URL (HTTPS required, or localhost/127.0.0.1 for local tests),
 * rejecting embedded credentials, queries, and hash fragments.
 * @param {string | undefined} rawUrl
 * @returns {string | null}
 */
function normalizeRedisBaseUrl(rawUrl) {
  const trimmed = stripTrailingSlashes(String(rawUrl ?? '').trim());
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    if ((parsed.protocol !== 'https:' && !isLocal) || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

/**
 * Execute an Upstash Redis REST pipeline (INCR + PEXPIRE) for a fixed-window bucket key.
 * @param {{
 *   baseUrl: string,
 *   token: string,
 *   bucketKey: string,
 *   windowMs: number,
 *   fetchImpl: typeof globalThis.fetch
 * }} cfg
 * @returns {Promise<number>}
 */
async function incrementUpstashBucket(cfg) {
  const res = await cfg.fetchImpl(`${cfg.baseUrl}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify([
      ['INCR', cfg.bucketKey],
      ['PEXPIRE', cfg.bucketKey, cfg.windowMs]
    ]),
    signal: AbortSignal.timeout(1500)
  });
  if (!res.ok) {
    throw new Error(`Upstash REST returned ${res.status}`);
  }
  const payload = await res.json();
  const count = Number(Array.isArray(payload) ? payload[0]?.result : Number.NaN);
  if (!Array.isArray(payload) || payload[0]?.error || !Number.isFinite(count) || count < 1) {
    throw new Error('Invalid Upstash REST pipeline response');
  }
  return count;
}

/**
 * Create an optional Upstash Redis REST distributed rate limiter (`INCR` + `PEXPIRE`)
 * with automatic graceful fallback to an in-memory sliding-window rate limiter.
 * @param {{
 *   redisUrl?: string,
 *   redisToken?: string,
 *   windowMs?: number,
 *   maxRequests?: number,
 *   fallbackLimiter?: ReturnType<typeof createSlidingRateLimiter>,
 *   fetchImpl?: typeof globalThis.fetch,
 *   now?: () => number
 * }} [options]
 * @returns {{
 *   consume: (rawKey: string) => Promise<RateLimitResult>,
 *   clear: () => void,
 *   readonly size: number
 * }}
 */
export function createDistributedRateLimiter(options = {}) {
  const windowMs = resolvePositiveInt(options.windowMs, 60_000);
  const maxRequests = resolvePositiveInt(options.maxRequests, 60);
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const fallbackLimiter =
    options.fallbackLimiter ?? createSlidingRateLimiter({ windowMs, maxRequests, now });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = normalizeRedisBaseUrl(options.redisUrl);
  const token = String(options.redisToken ?? '').trim();
  const configured = Boolean(baseUrl && token && typeof fetchImpl === 'function');

  /**
   * Consume one rate-limit token via Upstash REST, falling back to local sliding limiter on failure.
   * @param {string} rawKey
   * @returns {Promise<RateLimitResult>}
   */
  async function consume(rawKey) {
    const key = String(rawKey || 'anonymous');
    if (!configured || !baseUrl) {
      return fallbackLimiter.consume(key);
    }
    const currentMs = now();
    const windowIndex = Math.floor(currentMs / windowMs);
    const resetAt = (windowIndex + 1) * windowMs;
    const bucketKey = `rl:${key}:${windowIndex}`;

    try {
      const count = await incrementUpstashBucket({ baseUrl, token, bucketKey, windowMs, fetchImpl });
      const allowed = count <= maxRequests;
      return {
        allowed,
        remaining: Math.max(0, maxRequests - count),
        limit: maxRequests,
        retryAfterSec: allowed ? 0 : Math.max(1, Math.ceil((resetAt - currentMs) / 1000)),
        resetAt
      };
    } catch (err) {
      const safeErr = redactSecrets(err instanceof Error ? err.message : String(err), [token]);
      console.warn('Upstash distributed rate limiter failed; falling back to local limiter:', safeErr);
      return fallbackLimiter.consume(key);
    }
  }

  return {
    consume,
    clear: () => fallbackLimiter.clear(),
    get size() {
      return fallbackLimiter.size;
    }
  };
}
