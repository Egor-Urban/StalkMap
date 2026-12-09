const CACHE_NAME = "stalkmap-tiles-v1";
const MAX_TILES = 2500;
const TRIM_INTERVAL = 64;
let cache_promise;
let write_count = 0;
let trim_task = null;



async function open_cache() {
  if (!globalThis.caches) {
    return null;
  }
  if (!cache_promise) {
    cache_promise = caches.open(CACHE_NAME).catch(() => null);
  }

  return cache_promise;
}


async function save_tile(cache, url, response) {
  try {
    await cache.put(url, response);
    write_count += 1;
    if (write_count < TRIM_INTERVAL || trim_task) {
      return;
    }
    write_count = 0;
    const trim_keys = async (keys) => {
      const count = Math.max(0, keys.length - MAX_TILES);
      for (const key of keys.slice(0, count)) {
        await cache.delete(key);
      }
    };
    const finish_trim = () => {
      trim_task = null;
    };
    trim_task = cache.keys().then(trim_keys).finally(finish_trim);
    await trim_task;
  } catch {
  }
}



export async function fetch_cached_tile(url, options = {}) {
  const cache = await open_cache();
  if (cache) {
    try {
      const response = await cache.match(url);
      if (response) {
        return response;
      }
    } catch {
    }
  }

  const response = await fetch(url, options);
  if (cache && response.ok) {
    void save_tile(cache, url, response.clone());
  }

  return response;
}
