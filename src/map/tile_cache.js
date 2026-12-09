import { TILE_SIZE, tileKey as tile_key } from "../math/mercator.js";



export class TileCache {
  constructor({ maxTiles: max_tiles = 64 } = {}) {
    this.maxTiles = max_tiles;
    this.map = new Map();
  }


  get size() {
    return this.map.size;
  }


  setBudgetForViewport(visible_tile_count) {
    const desired = Math.max(96, visible_tile_count + 64);
    this.maxTiles = desired;
    this.#evict_to_limit(this.maxTiles);
  }


  has(key) {
    return this.map.has(key);
  }


  get(key) {
    const entry = this.map.get(key);
    if (!entry) {
      return null;
    }
    this.map.delete(key);
    this.map.set(key, entry);

    return entry.bitmap;
  }


  peek(key) {
    return this.map.get(key)?.bitmap ?? null;
  }


  set(key, bitmap) {
    const existing = this.map.get(key);
    if (existing) {
      if (existing.bitmap !== bitmap) {
        this.#dispose_bitmap(existing.bitmap);
      }
      this.map.delete(key);
    }

    this.map.set(key, { bitmap, key });
    this.#evict_to_limit(this.maxTiles);
  }


  findParentFallback(z, x, y, max_levels = 3) {
    let curr_z = z;
    let curr_x = x;
    let curr_y = y;

    for (let level = 1; level <= max_levels && curr_z > 0; level++) {
      curr_z -= 1;
      curr_x >>= 1;
      curr_y >>= 1;

      const parent_bitmap = this.peek(tile_key(curr_z, curr_x, curr_y));
      if (parent_bitmap) {
        const factor = 1 << level;
        const sub_size = TILE_SIZE / factor;
        const offset_x = (x - (curr_x << level)) * sub_size;
        const offset_y = (y - (curr_y << level)) * sub_size;

        return {
          bitmap: parent_bitmap,
          sx: offset_x,
          sy: offset_y,
          sSize: sub_size,
        };
      }
    }

    return null;
  }


  pruneUnused(active_keys, reserve_count = 12) {
    const max_allowed = active_keys.size + reserve_count;
    if (this.map.size <= max_allowed) {
      return 0;
    }

    let evicted = 0;
    for (const [key, entry] of this.map) {
      if (this.map.size <= max_allowed) {
        break;
      }
      if (!active_keys.has(key)) {
        this.map.delete(key);
        this.#dispose_bitmap(entry.bitmap);
        evicted++;
      }
    }

    return evicted;
  }


  clear() {
    for (const entry of this.map.values()) {
      this.#dispose_bitmap(entry.bitmap);
    }
    this.map.clear();
  }


  #evict_to_limit(limit) {
    while (this.map.size > limit) {
      const oldest_key = this.map.keys().next().value;
      const entry = this.map.get(oldest_key);
      this.map.delete(oldest_key);
      if (entry) {
        this.#dispose_bitmap(entry.bitmap);
      }
    }
  }


  #dispose_bitmap(bitmap) {
    if (bitmap && typeof bitmap.close === "function") {
      try {
        bitmap.close();
      } catch {
      }
    }
  }
}
