const NodeCache = require('node-cache');

// Completed values expire; pending work is shared only until it settles.
function createCachedLoader({ maxEntries = 512 } = {}) {
  const cache = new NodeCache({ stdTTL: 0, checkperiod: 0 });
  const pending = new Map();

  return async function loadCached(key, ttlSeconds, load) {
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    if (pending.has(key)) return pending.get(key);

    const request = Promise.resolve().then(load).then((value) => {
      const keys = cache.keys();
      if (keys.length >= maxEntries) cache.del(keys[0]);
      cache.set(key, value, ttlSeconds);
      return value;
    }).finally(() => {
      pending.delete(key);
    });

    pending.set(key, request);
    return request;
  };
}

module.exports = { createCachedLoader };
