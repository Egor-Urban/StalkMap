export const TILE_SIZE = 256;
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 19;
export const MAX_LAT = 85.05112877980659;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_CIRCUMFERENCE_M = 40075016.68557849;



export function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}


function clamp_lat(lat) {
  return clamp(lat, -MAX_LAT, MAX_LAT);
}


function wrap_lon(lon) {
  if (lon >= -180 && lon <= 180) {
    return lon;
  }
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;

  return wrapped === -180 && lon > 0 ? 180 : wrapped;
}


function wrap_tile_x(tx, z) {
  const n = 1 << z;

  return ((tx % n) + n) % n;
}


function lat_lon_to_world_px(lat, lon, zoom) {
  const world_size = TILE_SIZE * Math.pow(2, zoom);
  const clamped_lat = clamp_lat(lat);
  const sin_lat = Math.sin(clamped_lat * DEG_TO_RAD);

  const x = ((lon + 180) / 360) * world_size;
  const y =
    (0.5 - Math.log((1 + sin_lat) / (1 - sin_lat)) / (4 * Math.PI)) * world_size;

  return { x, y };
}


function world_px_to_lat_lon(x, y, zoom) {
  const world_size = TILE_SIZE * Math.pow(2, zoom);
  const lon = wrap_lon((x / world_size) * 360 - 180);
  const n = Math.PI - (2 * Math.PI * clamp(y, 0, world_size)) / world_size;
  const lat = RAD_TO_DEG * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));

  return { lat: clamp_lat(lat), lon };
}


function meters_per_pixel(lat, zoom) {
  const lat_rad = clamp_lat(lat) * DEG_TO_RAD;

  return (
    (EARTH_CIRCUMFERENCE_M * Math.cos(lat_rad)) /
    (TILE_SIZE * Math.pow(2, zoom))
  );
}


function tile_key(z, x, y) {
  return `${z}/${x}/${y}`;
}


function compute_visible_tiles(options) {
  const {
    centerLat: center_lat,
    centerLon: center_lon,
    zoom,
    viewportWidth: viewport_width,
    viewportHeight: viewport_height,
    edgeMarginPx: edge_margin_px = 96,
    maxTileZoom: max_tile_zoom = MAX_ZOOM,
  } = options;

  const effective_max_zoom = clamp(max_tile_zoom, MIN_ZOOM, MAX_ZOOM);
  if (viewport_width <= 0 || viewport_height <= 0) {
    return { tileZoom: clamp(Math.round(zoom), MIN_ZOOM, effective_max_zoom), scale: 1, tiles: [] };
  }

  const tile_zoom = clamp(Math.round(zoom), MIN_ZOOM, effective_max_zoom);
  const scale = Math.pow(2, zoom - tile_zoom);
  const tile_display_size = TILE_SIZE * scale;
  const max_tile_idx = (1 << tile_zoom) - 1;

  const center_px = lat_lon_to_world_px(center_lat, center_lon, tile_zoom);

  const half_w = viewport_width / 2 / scale;
  const half_h = viewport_height / 2 / scale;
  const margin = edge_margin_px / scale;

  const min_px_x = center_px.x - half_w - margin;
  const max_px_x = center_px.x + half_w + margin;
  const min_px_y = center_px.y - half_h - margin;
  const max_px_y = center_px.y + half_h + margin;

  const vis_min_tx = Math.floor((center_px.x - half_w) / TILE_SIZE);
  const vis_max_tx = Math.floor((center_px.x + half_w) / TILE_SIZE);
  const vis_min_ty = Math.floor((center_px.y - half_h) / TILE_SIZE);
  const vis_max_ty = Math.floor((center_px.y + half_h) / TILE_SIZE);

  const min_tx = Math.floor(min_px_x / TILE_SIZE);
  const max_tx = Math.floor(max_px_x / TILE_SIZE);
  const min_ty = Math.max(0, Math.floor(min_px_y / TILE_SIZE));
  const max_ty = Math.min(max_tile_idx, Math.floor(max_px_y / TILE_SIZE));

  const center_tx = center_px.x / TILE_SIZE;
  const center_ty = center_px.y / TILE_SIZE;

  const tiles = [];
  const seen_keys = new Set();

  for (let ty = min_ty; ty <= max_ty; ty++) {
    for (let tx = min_tx; tx <= max_tx; tx++) {
      const wrapped_x = wrap_tile_x(tx, tile_zoom);
      const key = tile_key(tile_zoom, wrapped_x, ty);
      const screen_x = viewport_width / 2 + (tx * TILE_SIZE - center_px.x) * scale;
      const screen_y = viewport_height / 2 + (ty * TILE_SIZE - center_px.y) * scale;

      const is_visible =
        tx >= vis_min_tx &&
        tx <= vis_max_tx &&
        ty >= vis_min_ty &&
        ty <= vis_max_ty;

      const dx = tx + 0.5 - center_tx;
      const dy = ty + 0.5 - center_ty;
      const dist_sq = dx * dx + dy * dy;

      const is_unique_fetch = !seen_keys.has(key);
      if (is_unique_fetch) {
        seen_keys.add(key);
      }

      const entry = {
        key,
        z: tile_zoom,
        x: wrapped_x,
        y: ty,
        rawX: tx,
        screenX: screen_x,
        screenY: screen_y,
        drawSize: tile_display_size,
        isVisible: is_visible,
        isUniqueFetch: is_unique_fetch,
        distSq: dist_sq,
      };

      tiles.push(entry);
    }
  }

  const compare_entries = (a, b) => {
    if (a.isVisible !== b.isVisible) {
      return a.isVisible ? -1 : 1;
    }

    return a.distSq - b.distSq;
  };

  tiles.sort(compare_entries);

  return { tileZoom: tile_zoom, scale, tiles };
}



export {
  clamp_lat as clampLat,
  wrap_lon as wrapLon,
  wrap_tile_x as wrapTileX,
  lat_lon_to_world_px as latLonToWorldPx,
  world_px_to_lat_lon as worldPxToLatLon,
  meters_per_pixel as metersPerPixel,
  tile_key as tileKey,
  compute_visible_tiles as computeVisibleTiles,
};
