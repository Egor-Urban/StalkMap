import { fetch_cached_tile } from "./tile_store.js";

const DEFAULT_OSM_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const RETRY_COOLDOWN_MS = 5000;



async function default_decode_blob(blob) {
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(blob);
  }

  const run = (resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  };

  return new Promise(run);
}



export class TileLoader {
  constructor(options) {
    const {
      cache,
      urlTemplate: url_template = DEFAULT_OSM_URL,
      maxConcurrent: max_concurrent = 6,
      onTileReady: on_tile_ready = null,
      fetchFn: fetch_fn = null,
      decodeFn: decode_fn = null,
    } = options;

    this.cache = cache;
    this.urlTemplate = url_template;
    this.maxConcurrent = max_concurrent;
    this.onTileReady = on_tile_ready;
    this.fetchFn = fetch_fn ?? fetch_cached_tile;
    this.decodeFn = decode_fn ?? default_decode_blob;

    this.inFlight = new Map();
    this.queue = [];
    this.desiredKeys = new Set();
    this.failedAt = new Map();
    this.retry_timer = null;
  }


  get pendingCount() {
    return this.inFlight.size + this.queue.length;
  }


  setUrlTemplate(url_template) {
    if (this.urlTemplate === url_template) {
      return;
    }
    this.urlTemplate = url_template;
    this.abortAll();
    this.failedAt.clear();
  }


  syncDesired(desired_tiles) {
    const next_desired_keys = new Set();
    const next_queue = [];
    const now = Date.now();

    for (const tile of desired_tiles) {
      if (!tile.isUniqueFetch) {
        continue;
      }
      next_desired_keys.add(tile.key);

      if (this.cache.has(tile.key) || this.inFlight.has(tile.key)) {
        continue;
      }

      const last_fail = this.failedAt.get(tile.key);
      if (last_fail !== undefined && now - last_fail < RETRY_COOLDOWN_MS) {
        continue;
      }

      this.failedAt.delete(tile.key);
      next_queue.push(tile);
    }

    this.desiredKeys = next_desired_keys;

    for (const [key, controller] of this.inFlight) {
      if (!next_desired_keys.has(key)) {
        controller.abort();
        this.inFlight.delete(key);
      }
    }

    this.queue = next_queue;
    const failed_times = [];
    for (const key of next_desired_keys) {
      if (this.failedAt.has(key)) {
        failed_times.push(this.failedAt.get(key));
      }
    }
    if (failed_times.length && !this.retry_timer) {
      const delay = Math.max(20, Math.min(...failed_times) + RETRY_COOLDOWN_MS - now + 20);
      const retry_tiles = () => {
        this.retry_timer = null;
        this.onTileReady?.();
      };
      this.retry_timer = setTimeout(retry_tiles, delay);
    }
    this.#prune_failed_cache(now);
    this.#pump();
  }


  abortAll() {
    clearTimeout(this.retry_timer);
    this.retry_timer = null;
    for (const controller of this.inFlight.values()) {
      controller.abort();
    }
    this.inFlight.clear();
    this.queue.length = 0;
    this.desiredKeys.clear();
  }


  #pump() {
    while (this.inFlight.size < this.maxConcurrent && this.queue.length > 0) {
      const tile = this.queue.shift();
      if (!this.desiredKeys.has(tile.key)) {
        continue;
      }
      if (this.cache.has(tile.key) || this.inFlight.has(tile.key)) {
        continue;
      }
      this.#start_tile_fetch(tile);
    }
  }


  async #start_tile_fetch(tile) {
    const controller = new AbortController();
    this.inFlight.set(tile.key, controller);

    const url = this.urlTemplate
      .replace("{z}", tile.z)
      .replace("{x}", tile.x)
      .replace("{y}", tile.y);

    let timed_out = false;
    const stop_request = () => {
      timed_out = true;
      controller.abort();
    };
    const timeout = setTimeout(stop_request, 15000);
    try {
      const fetch_options = {
        signal: controller.signal,
        mode: "cors",
        credentials: "omit",
      };

      const response = await this.fetchFn(url, fetch_options);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const blob = await response.blob();
      if (controller.signal.aborted || !this.desiredKeys.has(tile.key)) {
        return;
      }

      const bitmap = await this.decodeFn(blob);
      if (controller.signal.aborted || !this.desiredKeys.has(tile.key)) {
        if (bitmap && typeof bitmap.close === "function") {
          bitmap.close();
        }

        return;
      }

      this.failedAt.delete(tile.key);
      this.cache.set(tile.key, bitmap);
      this.onTileReady?.(tile);
    } catch (err) {
      if (this.desiredKeys.has(tile.key) && (!controller.signal.aborted || timed_out)) {
        this.failedAt.set(tile.key, Date.now());
        if (!this.retry_timer) {
          const retry_tile = () => {
            this.retry_timer = null;
            this.onTileReady?.(tile);
          };
          this.retry_timer = setTimeout(retry_tile, RETRY_COOLDOWN_MS + 20);
        }
      }
    } finally {
      clearTimeout(timeout);
      if (this.inFlight.get(tile.key) === controller) {
        this.inFlight.delete(tile.key);
      }
      this.#pump();
    }
  }


  #prune_failed_cache(now) {
    if (this.failedAt.size <= 64) {
      return;
    }
    for (const [key, ts] of this.failedAt) {
      if (now - ts >= RETRY_COOLDOWN_MS) {
        this.failedAt.delete(key);
      }
    }
  }
}
