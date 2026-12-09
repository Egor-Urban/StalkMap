function compute_match_score(q, name, description, category_name, coord_str = "") {
  const n = String(name ?? "").toLowerCase();
  const d = String(description ?? "").toLowerCase();
  const c = String(category_name ?? "").toLowerCase();
  const coords = String(coord_str ?? "").toLowerCase();

  if (n.startsWith(q)) {
    return 4;
  }
  if (n.includes(q)) {
    return 3;
  }
  if (coords && coords.includes(q)) {
    return 3;
  }
  if (d.includes(q)) {
    return 2;
  }
  if (c.includes(q)) {
    return 1;
  }

  return 0;
}


function extract_snippet(description, q) {
  if (!description) {
    return "";
  }
  const clean = description.replace(/\s+/g, " ").trim();
  if (!clean) {
    return "";
  }

  const idx = clean.toLowerCase().indexOf(q);
  if (idx === -1) {
    return clean.length > 68 ? `${clean.slice(0, 68)}…` : clean;
  }

  const start = Math.max(0, idx - 22);
  const end = Math.min(clean.length, idx + q.length + 40);

  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}



function parse_coordinate_query(raw) {
  const s = String(raw ?? "").trim();
  if (!s) {
    return null;
  }

  const dec_match = s.match(/^(-?\d{1,2}(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)$/);
  if (dec_match) {
    const lat = Number(dec_match[1].replace(",", "."));
    const lon = Number(dec_match[2].replace(",", "."));
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= -90 &&
      lat <= 90 &&
      lon >= -180 &&
      lon <= 180
    ) {
      return { lat, lon };
    }
  }

  const dms_regex =
    /(\d{1,3})\s*[°]\s*(\d{1,2})?\s*['′]?\s*(\d{1,2}(?:[.,]\d+)?)?\s*["″]?\s*([NSСЮns])[\s,;]+(\d{1,3})\s*[°]\s*(\d{1,2})?\s*['′]?\s*(\d{1,2}(?:[.,]\d+)?)?\s*["″]?\s*([EWЗВew])/i;
  const dms = s.match(dms_regex);
  if (dms) {
    const to_dec = (d, m, sec, hemi) => {
      const val =
        Number(d) +
        (Number(m || 0) / 60) +
        (Number(String(sec || 0).replace(",", ".")) / 3600);
      const h = hemi.toUpperCase();

      return h === "S" || h === "Ю" || h === "W" || h === "З" ? -val : val;
    };
    const lat = to_dec(dms[1], dms[2], dms[3], dms[4]);
    const lon = to_dec(dms[5], dms[6], dms[7], dms[8]);
    if (
      Number.isFinite(lat) &&
      Number.isFinite(lon) &&
      lat >= -90 &&
      lat <= 90 &&
      lon >= -180 &&
      lon <= 180
    ) {
      return { lat, lon };
    }
  }

  return null;
}


function search_user_entries(options) {
  const {
    query,
    items = [],
    routes = [],
    categoryMap: category_map = new Map(),
    markMap: mark_map = new Map(),
    limit = 25,
  } = options;

  const q = String(query ?? "").trim().toLowerCase();
  if (!q) {
    return [];
  }

  const parsed_coords = parse_coordinate_query(query);
  const scored = [];

  if (parsed_coords) {
    const item_match = {
      score: 10,
      kind: "coords",
      entry: {
        lat: parsed_coords.lat,
        lon: parsed_coords.lon,
        name: `${parsed_coords.lat.toFixed(5)}, ${parsed_coords.lon.toFixed(5)}`,
      },
      typeLabel: "КООРДИНАТЫ",
      subLabel: "Перейти на карту",
      color: "#f0aa14",
      snippet: "",
    };

    scored.push(item_match);
  }

  for (const item of items) {
    const is_mark = item.type === "mark";
    const meta = is_mark
      ? mark_map.get(item.categoryId)
      : category_map.get(item.categoryId);
    const cat_name = meta?.name ?? "";
    const color = meta?.borderColor ?? meta?.color ?? (is_mark ? "#ef5b52" : "#f0aa14");

    const coord_str =
      Number.isFinite(item.lat) && Number.isFinite(item.lon)
        ? `${item.lat.toFixed(5)}, ${item.lon.toFixed(5)}`
        : "";
    let score = compute_match_score(q, item.name, item.description, cat_name, coord_str);
    if (
      score === 0 &&
      parsed_coords &&
      Number.isFinite(item.lat) &&
      Number.isFinite(item.lon)
    ) {
      const d_lat = Math.abs(item.lat - parsed_coords.lat);
      const d_lon = Math.abs(item.lon - parsed_coords.lon);
      if (d_lat < 0.002 && d_lon < 0.003) {
        score = 2;
      }
    }
    if (score === 0) {
      continue;
    }

    const type_label =
      item.type === "territory"
        ? "ТЕРРИТОРИЯ"
        : is_mark
          ? "МЕТКА"
          : "ОБЪЕКТ";

    const item_match = {
      score,
      kind: "item",
      entry: item,
      typeLabel: type_label,
      subLabel: cat_name,
      color,
      snippet: extract_snippet(item.description, q) || (coord_str.includes(q) ? coord_str : ""),
    };

    scored.push(item_match);
  }

  for (const route of routes) {
    const score = compute_match_score(q, route.name, route.description, "маршрут");
    if (score === 0) {
      continue;
    }

    const route_match = {
      score,
      kind: "route",
      entry: route,
      typeLabel: "МАРШРУТ",
      subLabel: "",
      color: "#e04f44",
      snippet: extract_snippet(route.description, q),
    };

    scored.push(route_match);
  }

  const compare_entries = (a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }

    return a.entry.name.localeCompare(b.entry.name, "ru");
  };

  scored.sort(compare_entries);

  return scored.slice(0, limit);
}



export {
  parse_coordinate_query as parseCoordinateQuery,
  search_user_entries as searchUserEntries,
};
