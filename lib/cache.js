/**
 * lib/cache.js
 * Lightweight in-memory TTL cache with singleflight stampede protection.
 * Keeps Render CPU and Supabase PostgreSQL query load low under high traffic.
 */

class TtlCache {
  constructor({ ttlMs = 25000, maxEntries = 200 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.store = new Map();
    this.inFlight = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      this.store.delete(key);
      return null;
    }
    return entry.value;
  }

  set(key, value, ttlMs = this.ttlMs) {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs
    });
    return value;
  }

  /**
   * Return cached value, or execute loader once per concurrent key burst (singleflight).
   */
  async getOrLoad(key, loader, ttlMs = this.ttlMs) {
    const hit = this.get(key);
    if (hit !== null) {
      return { value: hit, cacheHit: true };
    }

    if (this.inFlight.has(key)) {
      const value = await this.inFlight.get(key);
      return { value, cacheHit: true };
    }

    const promise = (async () => {
      const value = await loader();
      this.set(key, value, ttlMs);
      return value;
    })();

    this.inFlight.set(key, promise);
    try {
      const value = await promise;
      return { value, cacheHit: false };
    } finally {
      this.inFlight.delete(key);
    }
  }

  clear() {
    this.store.clear();
  }
}

const cardsCache = new TtlCache({ ttlMs: 25000, maxEntries: 250 });
const tradeListingsCache = new TtlCache({ ttlMs: 25000, maxEntries: 50 });
const kbAnswerCache = new TtlCache({ ttlMs: 60000, maxEntries: 100 });

/** Clear catalog and trade listing caches after card approval, edit, or deletion. */
function invalidateCatalogCaches() {
  cardsCache.clear();
  tradeListingsCache.clear();
  kbAnswerCache.clear();
}

module.exports = {
  TtlCache,
  cardsCache,
  tradeListingsCache,
  kbAnswerCache,
  invalidateCatalogCaches
};
