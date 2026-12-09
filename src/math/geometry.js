function compute_polygon_metrics(polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) {
    throw new Error("Territory polygon must contain at least 3 points");
  }

  let min_lat = Infinity;
  let max_lat = -Infinity;
  let min_lon = Infinity;
  let max_lon = -Infinity;

  let area_sum = 0;
  let cx_sum = 0;
  let cy_sum = 0;

  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const [lat1, lon1] = polygon[i];
    const [lat2, lon2] = polygon[(i + 1) % n];

    if (lat1 < min_lat) {
      min_lat = lat1;
    }
    if (lat1 > max_lat) {
      max_lat = lat1;
    }
    if (lon1 < min_lon) {
      min_lon = lon1;
    }
    if (lon1 > max_lon) {
      max_lon = lon1;
    }

    const cross = lon1 * lat2 - lon2 * lat1;
    area_sum += cross;
    cx_sum += (lon1 + lon2) * cross;
    cy_sum += (lat1 + lat2) * cross;
  }

  let lat;
  let lon;
  if (Math.abs(area_sum) > 1e-12) {
    const factor = 1 / (3 * area_sum);
    lon = cx_sum * factor;
    lat = cy_sum * factor;
  } else {
    let sum_lat = 0;
    let sum_lon = 0;
    for (const [p_lat, p_lon] of polygon) {
      sum_lat += p_lat;
      sum_lon += p_lon;
    }
    lat = sum_lat / n;
    lon = sum_lon / n;
  }

  return {
    lat,
    lon,
    minLat: min_lat,
    maxLat: max_lat,
    minLon: min_lon,
    maxLon: max_lon,
    bboxArea: Math.abs((max_lat - min_lat) * (max_lon - min_lon)),
  };
}


function point_in_polygon(lat, lon, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) {
    return false;
  }

  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const yi = polygon[i][0];
    const xi = polygon[i][1];
    const yj = polygon[j][0];
    const xj = polygon[j][1];

    const intersects =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }

  return inside;
}


function find_objects_inside_territory(territory, items) {
  if (!territory?.polygon || territory.polygon.length < 3) {
    return [];
  }

  const { minLat: min_lat, maxLat: max_lat, minLon: min_lon, maxLon: max_lon, polygon } = territory;
  const inside = [];

  for (const item of items) {
    if (item.type !== "object") {
      continue;
    }
    if (
      item.lat < min_lat ||
      item.lat > max_lat ||
      item.lon < min_lon ||
      item.lon > max_lon
    ) {
      continue;
    }
    if (point_in_polygon(item.lat, item.lon, polygon)) {
      inside.push(item);
    }
  }

  return inside;
}


function hit_test_territory(lat, lon, territories) {
  let best = null;
  let best_area = Infinity;

  for (const t of territories) {
    if (
      lat < t.minLat ||
      lat > t.maxLat ||
      lon < t.minLon ||
      lon > t.maxLon
    ) {
      continue;
    }
    if (point_in_polygon(lat, lon, t.polygon)) {
      const area = (t.maxLat - t.minLat) * (t.maxLon - t.minLon);
      if (area < best_area) {
        best_area = area;
        best = t;
      }
    }
  }

  return best;
}


function distance_to_segment_sq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len_sq = dx * dx + dy * dy;
  if (len_sq === 0) {
    const ex = px - ax;
    const ey = py - ay;

    return ex * ex + ey * ey;
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / len_sq;
  if (t < 0) {
    t = 0;
  } else if (t > 1) {
    t = 1;
  }
  const proj_x = ax + t * dx;
  const proj_y = ay + t * dy;
  const ex = px - proj_x;
  const ey = py - proj_y;

  return ex * ex + ey * ey;
}


function haversine_meters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const to_rad = Math.PI / 180;
  const d_lat = (lat2 - lat1) * to_rad;
  const d_lon = (lon2 - lon1) * to_rad;
  const a =
    Math.sin(d_lat / 2) * Math.sin(d_lat / 2) +
    Math.cos(lat1 * to_rad) *
      Math.cos(lat2 * to_rad) *
      Math.sin(d_lon / 2) *
      Math.sin(d_lon / 2);

  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}


function analyze_route_graph(nodes, segments) {
  const node_map = new Map();
  const degrees = new Map();
  for (const n of nodes) {
    node_map.set(n.id, n);
    degrees.set(n.id, 0);
  }

  let total_meters = 0;
  for (const seg of segments) {
    degrees.set(seg.from, (degrees.get(seg.from) ?? 0) + 1);
    degrees.set(seg.to, (degrees.get(seg.to) ?? 0) + 1);
    const a = node_map.get(seg.from);
    const b = node_map.get(seg.to);
    if (a && b) {
      total_meters += haversine_meters(a.lat, a.lon, b.lat, b.lon);
    }
  }

  const start_id = nodes[0]?.id ?? null;
  const end_numbers = new Map();
  let end_counter = 0;
  for (const n of nodes) {
    if (n.id !== start_id && (degrees.get(n.id) ?? 0) === 1) {
      end_counter++;
      end_numbers.set(n.id, end_counter);
    }
  }

  return {
    nodeMap: node_map,
    degrees,
    startId: start_id,
    endNumbers: end_numbers,
    endCount: end_counter,
    totalMeters: total_meters,
  };
}


function can_delete_route_segment(nodes, segments, seg_idx) {
  if (!Array.isArray(segments) || segments.length <= 1) {
    return false;
  }
  if (seg_idx < 0 || seg_idx >= segments.length) {
    return false;
  }
  if (!Array.isArray(nodes) || nodes.length < 2) {
    return false;
  }

  const start_id = nodes[0].id;
  const remaining = segments.filter((_, i) => i !== seg_idx);

  const adj = new Map();
  for (const s of remaining) {
    if (!adj.has(s.from)) {
      adj.set(s.from, []);
    }
    if (!adj.has(s.to)) {
      adj.set(s.to, []);
    }
    adj.get(s.from).push(s.to);
    adj.get(s.to).push(s.from);
  }

  if (!adj.has(start_id)) {
    return false;
  }

  const visited = new Set([start_id]);
  const queue = [start_id];
  while (queue.length > 0) {
    const curr = queue.shift();
    for (const next of adj.get(curr) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  return visited.size === adj.size;
}


function delete_route_segment(nodes, segments, seg_idx) {
  if (!can_delete_route_segment(nodes, segments, seg_idx)) {
    throw new Error("Нельзя удалить связующий сегмент маршрута");
  }

  const next_segments = segments.filter((_, i) => i !== seg_idx);
  const used_ids = new Set();
  for (const s of next_segments) {
    used_ids.add(s.from);
    used_ids.add(s.to);
  }
  const next_nodes = nodes.filter((n) => used_ids.has(n.id));

  return { nodes: next_nodes, segments: next_segments };
}



export {
  compute_polygon_metrics as computePolygonMetrics,
  point_in_polygon as pointInPolygon,
  find_objects_inside_territory as findObjectsInsideTerritory,
  hit_test_territory as hitTestTerritory,
  distance_to_segment_sq as distanceToSegmentSq,
  haversine_meters as haversineMeters,
  analyze_route_graph as analyzeRouteGraph,
  can_delete_route_segment as canDeleteRouteSegment,
  delete_route_segment as deleteRouteSegment,
};
