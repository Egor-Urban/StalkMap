import { MAX_ZOOM, MIN_ZOOM, clamp, clampLat as clamp_lat, metersPerPixel as meters_per_pixel, wrapLon as wrap_lon } from "../math/mercator.js";

const SCALE_STEPS_M = [
  1, 2, 5,
  10, 20, 50,
  100, 200, 500,
  1000, 2000, 5000,
  10000, 20000, 50000,
  100000, 200000, 500000,
  1000000, 2000000, 5000000,
];
export const STAT_TOOLTIPS = {
  security: {
    0: "отсутствует",
    1: "прохожие/редкий сторож",
    2: "охранник в будке",
    3: "Охрана",
    4: "ЧОП",
    5: "серьёзно охраняется",
  },
  interest: {
    0: "не интересно",
    1: "интересное строение",
    2: "немного интересно",
    3: "интересно",
    4: "очень интересно",
    5: "действительно интересно",
  },
  preservation: {
    0: "руины",
    1: "голые стены",
    2: "целы окна",
    3: "есть немного вещей",
    4: "хороший сохран",
    5: "нетронуто",
  },
};



function parse_hash_view(hash) {
  if (!hash || !hash.startsWith("#")) {
    return null;
  }
  const parts = hash.slice(1).split("/");
  if (parts.length !== 3) {
    return null;
  }

  const zoom = Number(parts[0]);
  const lat = Number(parts[1]);
  const lon = Number(parts[2]);

  if (!Number.isFinite(zoom) || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }

  return {
    zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM),
    lat: clamp_lat(lat),
    lon: wrap_lon(lon),
  };
}


function format_hash_view({ zoom, lat, lon }) {
  const precision = zoom >= 14 ? 5 : zoom >= 9 ? 4 : 3;

  return `#${zoom.toFixed(2)}/${lat.toFixed(precision)}/${lon.toFixed(precision)}`;
}


function compute_scale_bar(lat, zoom, max_width_px = 96) {
  const mpp = meters_per_pixel(lat, zoom);
  const max_meters = mpp * max_width_px;

  let chosen = SCALE_STEPS_M[0];
  for (const step of SCALE_STEPS_M) {
    if (step <= max_meters) {
      chosen = step;
    } else {
      break;
    }
  }

  const width_px = Math.max(24, Math.round(chosen / mpp));
  const label = chosen >= 1000 ? `${chosen / 1000} km` : `${chosen} m`;

  return { widthPx: width_px, label };
}


function format_coords(lat, lon) {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}



export {
  parse_hash_view as parseHashView,
  format_hash_view as formatHashView,
  compute_scale_bar as computeScaleBar,
  format_coords as formatCoords,
};
