import { hitTestTerritory as hit_test_territory } from "../math/geometry.js";
import { latLonToWorldPx as lat_lon_to_world_px } from "../math/mercator.js";

export const FULL_DETAIL_MIN_ZOOM = 10;



function filter_items_for_lod(items, territories = null) {
  const terr_list = territories ?? items.filter((it) => it.type === "territory");

  const matches_filter = (it) => {
    if (it.type === "mark") {
      return false;
    }
    if (it.type === "object" && hit_test_territory(it.lat, it.lon, terr_list)) {
      return false;
    }

    return true;
  };

  return items.filter(matches_filter);
}


function get_cell_size_for_zoom(zoom) {
  if (zoom < 5.5) {
    return 46;
  }
  if (zoom < 7.5) {
    return 34;
  }

  return 22;
}


function build_lod_entries({ items, zoom, width, height, centerLat: center_lat, centerLon: center_lon }) {
  if (!items || items.length === 0) {
    return [];
  }

  const grid_zoom = Math.floor(zoom);
  const scale = Math.pow(2, zoom - grid_zoom);
  const cell_size = get_cell_size_for_zoom(zoom);
  const center_grid_px = lat_lon_to_world_px(center_lat, center_lon, grid_zoom);
  const half_w = width / 2;
  const half_h = height / 2;
  const margin = 64;

  const cells = new Map();

  for (const item of items) {
    const pt_px = lat_lon_to_world_px(item.lat, item.lon, grid_zoom);
    const screen_x = half_w + (pt_px.x - center_grid_px.x) * scale;
    const screen_y = half_h + (pt_px.y - center_grid_px.y) * scale;

    if (
      screen_x < -margin ||
      screen_y < -margin ||
      screen_x > width + margin ||
      screen_y > height + margin
    ) {
      continue;
    }

    const gx = Math.floor(pt_px.x / cell_size);
    const gy = Math.floor(pt_px.y / cell_size);
    const cell_key = `${gx}:${gy}`;

    let bucket = cells.get(cell_key);
    if (!bucket) {
      bucket = [];
      cells.set(cell_key, bucket);
    }
    bucket.push({ item, screenX: screen_x, screenY: screen_y });
  }

  const entries = [];

  for (const bucket of cells.values()) {
    if (bucket.length === 1) {
      const { item, screenX: screen_x, screenY: screen_y } = bucket[0];
      const entry = {
        kind: "dot",
        x: screen_x,
        y: screen_y,
        item,
      };

      entries.push(entry);
      continue;
    }

    let sum_x = 0;
    let sum_y = 0;
    let min_lat = Infinity;
    let max_lat = -Infinity;
    let min_lon = Infinity;
    let max_lon = -Infinity;
    const cat_counts = new Map();

    for (const entry of bucket) {
      const it = entry.item;
      sum_x += entry.screenX;
      sum_y += entry.screenY;
      if (it.lat < min_lat) {
        min_lat = it.lat;
      }
      if (it.lat > max_lat) {
        max_lat = it.lat;
      }
      if (it.lon < min_lon) {
        min_lon = it.lon;
      }
      if (it.lon > max_lon) {
        max_lon = it.lon;
      }

      cat_counts.set(it.categoryId, (cat_counts.get(it.categoryId) ?? 0) + 1);
    }

    let dominant_category_id = bucket[0].item.categoryId;
    let max_cat_count = -1;
    for (const [cat_id, count] of cat_counts) {
      if (count > max_cat_count) {
        max_cat_count = count;
        dominant_category_id = cat_id;
      }
    }

    const cluster = {
      kind: "region",
      x: sum_x / bucket.length,
      y: sum_y / bucket.length,
      count: bucket.length,
      categoryId: dominant_category_id,
      minLat: min_lat,
      maxLat: max_lat,
      minLon: min_lon,
      maxLon: max_lon,
      items: bucket.map((b) => b.item),
    };

    entries.push(cluster);
  }

  return entries;
}



export {
  filter_items_for_lod as filterItemsForLod,
  build_lod_entries as buildLodEntries,
};
