import {
  createItem as create_item,
  createRoute as create_route,
  deleteItem as delete_item,
  deleteRoute as delete_route,
  fetchAdminUsers as fetch_admin_users,
  fetchAuthMe as fetch_auth_me,
  fetchCategories as fetch_categories,
  fetchItems as fetch_items,
  fetchMarks as fetch_marks,
  fetchRoutes as fetch_routes,
  fetchRoutesConfig as fetch_routes_config,
  logout,
  has_pending_changes,
  getActiveMapUserId as get_active_map_user_id,
  setActiveMapUserId as set_active_map_user_id,
  updateItem as update_item,
  updateRoute as update_route,
} from "./api/client.js";
import { FULL_DETAIL_MIN_ZOOM } from "./map/clustering.js";
import { MapEngine } from "./map/map_engine.js";
import {
  canDeleteRouteSegment as can_delete_route_segment,
  deleteRouteSegment as delete_route_segment,
  findObjectsInsideTerritory as find_objects_inside_territory,
  hitTestTerritory as hit_test_territory,
} from "./math/geometry.js";
import { render_filter_popover } from "./ui/filter_popover.js";
import { ItemModal } from "./ui/item_modal.js";
import {
  MarkerLayer,
  mountCategorySprite as mount_category_sprite,
  mountMarkSprite as mount_mark_sprite,
} from "./ui/marker_layer.js";
import { PopupCard } from "./ui/popup_card.js";
import { RouteModal } from "./ui/route_modal.js";
import { filterVisibleItems as filter_visible_items, filterVisibleRoutes as filter_visible_routes, hasActiveFilters as has_active_filters } from "./utils/filters.js";
import { computeScaleBar as compute_scale_bar, formatCoords as format_coords, formatHashView as format_hash_view, parseHashView as parse_hash_view } from "./utils/format.js";
import { HistoryManager } from "./utils/history.js";
import { searchUserEntries as search_user_entries } from "./utils/search.js";

const DEFAULT_VIEW = {
  lat: 55.7558,
  lon: 37.6173,
  zoom: 8.5,
};
const TILE_LAYERS = {
  osm: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    maxTileZoom: 19,
    overlayUrl: null,
    attrText: "© OpenStreetMap",
    attrHref: "https://www.openstreetmap.org/copyright",
  },
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    maxTileZoom: 18,
    overlayUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attrText: "© Esri, Maxar, Earthstar Geographics · © OpenStreetMap",
    attrHref: "https://www.esri.com",
  },
};
const saved_layer =
  localStorage.getItem("stalkmap:layer") === "satellite" ? "satellite" : "osm";
const map_shell = document.getElementById("map-shell");
const canvas = document.getElementById("map-canvas");
const vector_canvas = document.getElementById("vector-canvas");
const markers_container = document.getElementById("markers-layer");
const coords_btn = document.getElementById("hud-coords");
const coords_text_el = document.getElementById("coords-text");
const zoom_text_el = document.getElementById("zoom-text");
const scale_line_el = document.getElementById("scale-line");
const scale_text_el = document.getElementById("scale-text");
const zoom_in_btn = document.getElementById("btn-zoom-in");
const zoom_out_btn = document.getElementById("btn-zoom-out");
const locate_btn = document.getElementById("btn-locate");
const satellite_btn = document.getElementById("btn-satellite");
const theme_btn = document.getElementById("btn-theme");
const map_attr_el = document.getElementById("map-attr");
const toast_el = document.getElementById("hud-toast");
const search_box_el = document.getElementById("search-box");
const search_input_el = document.getElementById("search-input");
const search_clear_el = document.getElementById("search-clear");
const search_results_el = document.getElementById("search-results");
const filter_btn = document.getElementById("btn-filters");
const filter_dot_el = document.getElementById("filter-dot");
const filter_popover_el = document.getElementById("filter-popover");
const undo_btn = document.getElementById("btn-undo");
const redo_btn = document.getElementById("btn-redo");
const history = new HistoryManager(10);
let history_busy = false;

const context_menu_el = document.getElementById("map-context-menu");
const ctx_coords_el = document.getElementById("ctx-coords");
const ctx_create_object_btn = document.getElementById("ctx-create-object");
const ctx_create_mark_btn = document.getElementById("ctx-create-mark");
const ctx_create_territory_btn = document.getElementById("ctx-create-territory");
const ctx_route_start_btn = document.getElementById("ctx-route-start");

const draw_bar_el = document.getElementById("draw-bar");
const draw_count_el = document.getElementById("draw-count");
const draw_undo_btn = document.getElementById("btn-draw-undo");
const draw_finish_btn = document.getElementById("btn-draw-finish");
const draw_cancel_btn = document.getElementById("btn-draw-cancel");

const route_bar_el = document.getElementById("route-bar");
const route_bar_title_el = document.getElementById("route-bar-title");
const route_bar_hint_el = document.getElementById("route-bar-hint");
const route_undo_btn = document.getElementById("btn-route-undo");
const route_finish_btn = document.getElementById("btn-route-finish");
const route_cancel_btn = document.getElementById("btn-route-cancel");
const route_seg_types_el = document.getElementById("route-seg-types");

const popup_card_el = document.getElementById("popup-card");
const item_modal_el = document.getElementById("item-modal");
const admin_user_select_el = document.getElementById("admin-user-select");

let categories = [];
const category_map = new Map();
let marks = [];
const mark_map = new Map();
let route_config = null;
let items = [];
let territories = [];
let routes = [];
let selected_item = null;
let selected_route = null;
let pending_context_geo = null;
let drawing_state = null;
let route_state = null;
let dragging_object_backup = null;
let dragging_route_node_backup = null;
const filter_state = load_filter_state();

let follow_user = false;
let geo_watch_id = null;
let hash_sync_timer = 0;
let toast_timer = 0;
let last_scale_label = "";
let last_scale_width = -1;
let is_selection_pinned = false;
let is_pointer_over_popup = false;
let hover_leave_timer = 0;

let marker_layer;
let popup_card;
let route_modal;
let item_modal;
let engine;
let current_layer;

let search_matches = [];
let search_active_idx = -1;



function sync_history_buttons() {
  if (undo_btn) {
    undo_btn.disabled = history_busy || !history.canUndo;
  }
  if (redo_btn) {
    redo_btn.disabled = history_busy || !history.canRedo;
  }
}


async function item_snapshot(it) {
  const new_photos = [];
  for (const photo_id of it.photoIds ?? []) {
    const response = await fetch(`/api/photos/${photo_id}?private=1`);
    if (!response.ok) {
      throw new Error("Не удалось сохранить фотографии для отмены");
    }
    const blob = await response.blob();
    const read_photo = (resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    };
    const data = await new Promise(read_photo);
    new_photos.push({ mimeType: blob.type, data });
  }

  return {
    id: it.id,
    type: it.type,
    name: it.name,
    categoryId: it.categoryId,
    lat: it.lat,
    lon: it.lon,
    polygon: it.polygon ? it.polygon.map((p) => [...p]) : null,
    security: it.security,
    preservation: it.preservation,
    interest: it.interest,
    visitedAt: it.visitedAt ?? null,
    description: it.description ?? "",
    isUnderground: Boolean(it.isUnderground),
    isArchived: Boolean(it.isArchived),
    azimuth: it.azimuth ?? null,
    verifiedAt: it.verifiedAt ?? null,
    keepPhotoIds: [],
    newPhotos: new_photos,
  };
}


function route_snapshot(r) {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? "",
    nodes: (r.nodes ?? []).map((n) => ({ ...n })),
    segments: (r.segments ?? []).map((s) => ({ ...s })),
  };
}



async function run_history_step(direction) {
  if (history_busy) {
    return;
  }
  const stack = direction === "undo" ? history.undoStack : history.redoStack;
  const entry = stack.at(-1);
  if (!entry) {
    return;
  }

  history_busy = true;
  sync_history_buttons();
  try {
    const is_undo = direction === "undo";
    if (entry.kind === "item") {
      const op = is_undo
        ? entry.op
        : entry.op === "create"
          ? "delete"
          : entry.op === "delete"
            ? "create"
            : "update";
      if (op === "create") {
        entry.before = await item_snapshot(items.find((item) => item.id === entry.id));
        await delete_item(entry.id);
        items = items.filter((it) => it.id !== entry.id);
        if (selected_item?.id === entry.id) {
          clear_selection();
        }
        sync_data_to_layers();
      } else if (op === "delete") {
        const created = await create_item(entry.before);
        history.remapId("item", entry.id, created.id);
        items = [created, ...items];
        sync_data_to_layers();
      } else {
        const target_payload = is_undo ? entry.before : entry.after;
        const updated = await update_item(entry.id, target_payload);
        items = items.map((it) => (it.id === updated.id ? updated : it));
        sync_data_to_layers();
        if (selected_item?.id === updated.id) {
          select_item(updated);
        }
      }
    } else if (entry.kind === "route") {
      const op = is_undo
        ? entry.op
        : entry.op === "create"
          ? "delete"
          : entry.op === "delete"
            ? "create"
            : "update";
      if (op === "create") {
        await delete_route(entry.id);
        routes = routes.filter((r) => r.id !== entry.id);
        engine.setRoutes(routes);
        if (selected_route?.id === entry.id) {
          clear_selection();
        }
      } else if (op === "delete") {
        const created = await create_route(entry.before);
        history.remapId("route", entry.id, created.id);
        routes = [created, ...routes];
        engine.setRoutes(routes);
      } else {
        const target_payload = is_undo ? entry.before : entry.after;
        const updated = await update_route(entry.id, target_payload);
        routes = routes.map((r) => (r.id === updated.id ? updated : r));
        engine.setRoutes(routes);
        if (selected_route?.id === updated.id) {
          select_route(updated);
        }
      }
    }
    if (is_undo) {
      history.popUndo();
    } else {
      history.popRedo();
    }
    show_toast(is_undo ? "Действие отменено" : "Действие возвращено");
  } catch (err) {
    show_toast(err?.message ?? "Не удалось выполнить отмену/возврат");
  } finally {
    history_busy = false;
    sync_history_buttons();
  }
}


function load_filter_state() {
  try {
    const raw = localStorage.getItem("stalkmap:filters");
    if (raw) {
      const parsed = JSON.parse(raw);

      return {
        types: {
          object: parsed?.types?.object !== false,
          territory: parsed?.types?.territory !== false,
          mark: parsed?.types?.mark !== false,
          route: parsed?.types?.route !== false,
        },
        status: {
          visited: parsed?.status?.visited !== false,
          unvisited: parsed?.status?.unvisited !== false,
          active: parsed?.status?.active !== false,
          archived: parsed?.status?.archived !== false,
          surface: parsed?.status?.surface !== false,
          underground: parsed?.status?.underground !== false,
          freshMarks: parsed?.status?.freshMarks !== false,
          staleMarks: parsed?.status?.staleMarks !== false,
        },
        hiddenCategories: new Set(Array.isArray(parsed?.hiddenCategories) ? parsed.hiddenCategories : []),
        hiddenStats: {
          security: new Set(Array.isArray(parsed?.hiddenStats?.security) ? parsed.hiddenStats.security : []),
          preservation: new Set(Array.isArray(parsed?.hiddenStats?.preservation) ? parsed.hiddenStats.preservation : []),
          interest: new Set(Array.isArray(parsed?.hiddenStats?.interest) ? parsed.hiddenStats.interest : []),
        },
      };
    }
  } catch {
  }

  return {
    types: { object: true, territory: true, mark: true, route: true },
    status: {
      visited: true,
      unvisited: true,
      active: true,
      archived: true,
      surface: true,
      underground: true,
      freshMarks: true,
      staleMarks: true,
    },
    hiddenCategories: new Set(),
    hiddenStats: {
      security: new Set(),
      preservation: new Set(),
      interest: new Set(),
    },
  };
}


function save_filter_state() {
  try {
    const saved_filters = {
      types: filter_state.types,
      status: filter_state.status,
      hiddenCategories: Array.from(filter_state.hiddenCategories),
      hiddenStats: {
        security: Array.from(filter_state.hiddenStats.security),
        preservation: Array.from(filter_state.hiddenStats.preservation),
        interest: Array.from(filter_state.hiddenStats.interest),
      },
    };

    localStorage.setItem("stalkmap:filters", JSON.stringify(saved_filters));
  } catch {
  }
}


function schedule_hover_close() {
  if (hover_leave_timer) {
    clearTimeout(hover_leave_timer);
  }
  const on_timeout = () => {
    hover_leave_timer = 0;
    if (!is_selection_pinned && !is_pointer_over_popup && selected_item) {
      clear_selection();
    }
  };

  hover_leave_timer = setTimeout(on_timeout, 120);
}


function handle_map_click(x, y, lat, lon) {
  if (drawing_state) {
    drawing_state.points.push([lat, lon]);
    update_drawing_ui();

    return;
  }

  if (route_state) {
    handle_route_map_click(x, y, lat, lon);

    return;
  }

  const current_zoom = engine.getView().zoom;

  if (current_zoom < FULL_DETAIL_MIN_ZOOM) {
    const lod_hit = engine.hitTestLod(x, y);
    if (lod_hit) {
      close_context_menu();
      if (lod_hit.kind === "dot") {
        select_item(lod_hit.item);
      } else if (lod_hit.kind === "region") {
        clear_selection();
        const center_lat = (lod_hit.minLat + lod_hit.maxLat) / 2;
        const center_lon = (lod_hit.minLon + lod_hit.maxLon) / 2;
        const next_zoom = Math.min(11, Math.max(current_zoom + 2.4, 8.5));
        engine.setView(center_lat, center_lon, next_zoom, { animate: true });
      }

      return;
    }
  }

  const route_hit = engine.hitTestRoute(x, y);
  if (route_hit) {
    close_context_menu();
    select_route(route_hit.route);

    return;
  }

  const clicked_territory =
    current_zoom >= FULL_DETAIL_MIN_ZOOM
      ? hit_test_territory(lat, lon, territories)
      : null;

  if (!context_menu_el.hidden) {
    if (clicked_territory) {
      close_context_menu();
      select_item(clicked_territory);

      return;
    }
    open_context_menu(x, y, lat, lon);

    return;
  }

  if (selected_route) {
    if (clicked_territory) {
      select_item(clicked_territory);

      return;
    }
    clear_selection();

    return;
  }

  if (selected_item) {
    if (
      selected_item.type === "territory" &&
      clicked_territory &&
      clicked_territory.id === selected_item.id
    ) {
      clear_selection();
      open_context_menu(x, y, lat, lon);

      return;
    }

    if (clicked_territory && clicked_territory.id !== selected_item.id) {
      select_item(clicked_territory);

      return;
    }

    clear_selection();

    return;
  }

  if (clicked_territory) {
    select_item(clicked_territory);

    return;
  }

  open_context_menu(x, y, lat, lon);
}


function select_item(item, { pinned = true } = {}) {
  close_context_menu();
  if (hover_leave_timer) {
    clearTimeout(hover_leave_timer);
    hover_leave_timer = 0;
  }
  is_selection_pinned = pinned;
  selected_route = null;
  engine.setSelectedRouteId(null);
  selected_item = item;
  marker_layer.setSelectedId(item.id);
  engine.setSelectedId(item.id);

  const cat =
    item.type === "mark"
      ? mark_map.get(item.categoryId)
      : category_map.get(item.categoryId);
  const inside_objects =
    item.type === "territory" ? find_objects_inside_territory(item, items) : [];

  popup_card.open({ item, category: cat, insideObjects: inside_objects });
  const pos = engine.geoToScreen(item.lat, item.lon);
  const { width, height } = engine.getViewportSize();
  popup_card.updatePosition(pos.x, pos.y, width, height);
}


function select_route(route) {
  close_context_menu();
  if (hover_leave_timer) {
    clearTimeout(hover_leave_timer);
    hover_leave_timer = 0;
  }
  is_selection_pinned = true;
  selected_item = null;
  marker_layer.setSelectedId(null);
  engine.setSelectedId(null);
  selected_route = route;
  engine.setSelectedRouteId(route.id);

  popup_card.openRoute({ route });
  if (route.nodes.length > 0) {
    const pos = engine.geoToScreen(route.nodes[0].lat, route.nodes[0].lon);
    const { width, height } = engine.getViewportSize();
    popup_card.updatePosition(pos.x, pos.y, width, height);
  }
}


function clear_selection() {
  if (hover_leave_timer) {
    clearTimeout(hover_leave_timer);
    hover_leave_timer = 0;
  }
  is_selection_pinned = false;
  is_pointer_over_popup = false;
  if (!selected_item && !selected_route) {
    return;
  }
  selected_item = null;
  selected_route = null;
  marker_layer.setSelectedId(null);
  engine.setSelectedId(null);
  engine.setSelectedRouteId(null);
  popup_card.close();
}


function open_context_menu(x, y, lat, lon) {
  pending_context_geo = { lat, lon };
  ctx_coords_el.textContent = format_coords(lat, lon);
  ctx_route_start_btn.disabled = Boolean(route_state);
  engine.setTargetPin({ lat, lon });
  context_menu_el.hidden = false;

  const { width, height } = engine.getViewportSize();
  const menu_w = context_menu_el.offsetWidth || 196;
  const menu_h = context_menu_el.offsetHeight || 86;
  const pad = 10;

  let left = x + 10;
  if (left + menu_w > width - pad) {
    left = x - menu_w - 10;
  }
  left = Math.max(pad, Math.min(width - menu_w - pad, left));

  let top = y + 10;
  if (top + menu_h > height - pad) {
    top = y - menu_h - 10;
  }
  top = Math.max(pad, Math.min(height - menu_h - pad, top));

  context_menu_el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}


function close_context_menu() {
  if (context_menu_el.hidden) {
    return;
  }
  context_menu_el.hidden = true;
  pending_context_geo = null;
  engine.setTargetPin(null);
}


function start_route_drawing(start_lat, start_lon) {
  clear_selection();
  close_context_menu();
  if (drawing_state) {
    stop_territory_drawing();
  }

  route_state = {
    mode: "create",
    route: null,
    nodes: [{ id: 1, lat: start_lat, lon: start_lon }],
    segments: [],
    nextNodeId: 2,
    activeBranchNodeId: 1,
    selectedSegmentIdx: -1,
    history: [],
  };
  route_bar_el.hidden = false;
  update_route_ui();
}


function start_route_editing(route) {
  clear_selection();
  close_context_menu();
  if (drawing_state) {
    stop_territory_drawing();
  }

  const nodes = route.nodes.map((n) => ({ ...n }));
  const segments = route.segments.map((s) => ({ ...s }));
  const max_id = nodes.reduce((m, n) => Math.max(m, n.id), 0);

  route_state = {
    mode: "edit",
    route,
    nodes,
    segments,
    nextNodeId: max_id + 1,
    activeBranchNodeId: null,
    selectedSegmentIdx: -1,
    history: [],
  };
  engine.setEditingRouteId(route.id);
  route_bar_el.hidden = false;
  update_route_ui();
}


function stop_route_mode() {
  route_state = null;
  route_bar_el.hidden = true;
  route_seg_types_el.hidden = true;
  route_seg_types_el.innerHTML = "";
  engine.setEditingRouteId(null);
  engine.setDraftRoute(null);
}


function push_route_history() {
  if (!route_state) {
    return;
  }
  const history_entry = {
    nodes: route_state.nodes.map((n) => ({ ...n })),
    segments: route_state.segments.map((s) => ({ ...s })),
    activeBranchNodeId: route_state.activeBranchNodeId,
    nextNodeId: route_state.nextNodeId,
  };

  route_state.history.push(history_entry);
  if (route_state.history.length > 40) {
    route_state.history.shift();
  }
}


function segment_exists(segments, a, b) {
  return segments.some((s) => (s.from === a && s.to === b) || (s.from === b && s.to === a));
}


function handle_route_map_click(x, y, lat, lon) {
  const st = route_state;
  if (!st) {
    return;
  }

  const hit = engine.hitTestDraftRoute(x, y);

  if (st.mode === "create") {
    push_route_history();
    if (hit && hit.nodeId !== null && st.activeBranchNodeId !== null && hit.nodeId !== st.activeBranchNodeId) {
      if (!segment_exists(st.segments, st.activeBranchNodeId, hit.nodeId)) {
        st.segments.push({ from: st.activeBranchNodeId, to: hit.nodeId, typeId: "default" });
      }
      st.activeBranchNodeId = hit.nodeId;
    } else {
      const new_id = st.nextNodeId++;
      st.nodes.push({ id: new_id, lat, lon });
      if (st.activeBranchNodeId !== null) {
        st.segments.push({ from: st.activeBranchNodeId, to: new_id, typeId: "default" });
      }
      st.activeBranchNodeId = new_id;
    }
    update_route_ui();

    return;
  }

  if (hit && hit.nodeId !== null) {
    st.selectedSegmentIdx = -1;
    if (st.activeBranchNodeId !== null && st.activeBranchNodeId !== hit.nodeId) {
      if (!segment_exists(st.segments, st.activeBranchNodeId, hit.nodeId)) {
        push_route_history();
        const entry = {
          from: st.activeBranchNodeId,
          to: hit.nodeId,
          typeId: "default",
        };

        st.segments.push(entry);
      }
      st.activeBranchNodeId = null;
    } else {
      st.activeBranchNodeId =
        st.activeBranchNodeId === hit.nodeId ? null : hit.nodeId;
    }
    update_route_ui();

    return;
  }

  if (hit && hit.segmentIdx >= 0) {
    st.activeBranchNodeId = null;
    st.selectedSegmentIdx =
      st.selectedSegmentIdx === hit.segmentIdx ? -1 : hit.segmentIdx;
    update_route_ui();

    return;
  }

  if (st.activeBranchNodeId !== null) {
    push_route_history();
    const new_id = st.nextNodeId++;
    st.nodes.push({ id: new_id, lat, lon });
    st.segments.push({ from: st.activeBranchNodeId, to: new_id, typeId: "default" });
    st.activeBranchNodeId = new_id;
    update_route_ui();
  }
}


function recompute_route_bounds(route) {
  let min_lat = Infinity;
  let max_lat = -Infinity;
  let min_lon = Infinity;
  let max_lon = -Infinity;
  for (const n of route.nodes) {
    if (n.lat < min_lat) {
      min_lat = n.lat;
    }
    if (n.lat > max_lat) {
      max_lat = n.lat;
    }
    if (n.lon < min_lon) {
      min_lon = n.lon;
    }
    if (n.lon > max_lon) {
      max_lon = n.lon;
    }
  }
  route.minLat = min_lat;
  route.maxLat = max_lat;
  route.minLon = min_lon;
  route.maxLon = max_lon;
}


function update_route_ui() {
  if (!route_state) {
    return;
  }
  const st = route_state;
  const is_create = st.mode === "create";

  route_bar_title_el.textContent = is_create
    ? "МАРШРУТ"
    : `РЕД: ${st.route?.name ?? "МАРШРУТ"}`;

  if (is_create) {
    route_bar_hint_el.textContent = `Точек: ${st.nodes.length} · ПКМ — закончить`;
  } else if (st.selectedSegmentIdx >= 0) {
    route_bar_hint_el.textContent = "Выберите тип сегмента ниже";
  } else if (st.activeBranchNodeId !== null) {
    route_bar_hint_el.textContent = "Клик на карту (ветка) или на другую точку (соединить)";
  } else {
    route_bar_hint_el.textContent = "Клик по линии — тип · по точке — ветка · перетаскивание";
  }

  route_undo_btn.disabled = st.history.length === 0;
  route_finish_btn.disabled = st.nodes.length < 2 || st.segments.length < 1;

  if (!is_create && st.selectedSegmentIdx >= 0 && st.segments[st.selectedSegmentIdx]) {
    const active_type_id = st.segments[st.selectedSegmentIdx].typeId;
    route_seg_types_el.innerHTML = "";
    for (const seg_type of route_config?.segmentTypes ?? []) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `seg-type-chip${seg_type.id === active_type_id ? " is-active" : ""}`;
      chip.style.setProperty("--seg-color", seg_type.color);

      const swatch = document.createElement("span");
      swatch.className = "seg-type-swatch";
      if (Array.isArray(seg_type.dash) && seg_type.dash.length > 0) {
        swatch.style.borderTopStyle = "dashed";
      }

      const label = document.createElement("span");
      label.textContent = seg_type.name;
      chip.append(swatch, label);

      const handle_chip_click = () => {
        push_route_history();
        st.segments[st.selectedSegmentIdx].typeId = seg_type.id;
        update_route_ui();
      };

      chip.addEventListener("click", handle_chip_click);

      route_seg_types_el.appendChild(chip);
    }

    const can_delete = can_delete_route_segment(st.nodes, st.segments, st.selectedSegmentIdx);
    const del_seg_btn = document.createElement("button");
    del_seg_btn.type = "button";
    del_seg_btn.className = "seg-type-chip seg-delete-btn";
    del_seg_btn.textContent = "Удалить сегмент";
    del_seg_btn.disabled = !can_delete;
    if (!can_delete) {
      del_seg_btn.title = "Можно удалить только конечный или дублирующий сегмент";
    }
    const handle_del_seg_click = () => {
      if (!can_delete_route_segment(st.nodes, st.segments, st.selectedSegmentIdx)) {
        return;
      }
      push_route_history();
      const next = delete_route_segment(st.nodes, st.segments, st.selectedSegmentIdx);
      st.nodes = next.nodes;
      st.segments = next.segments;
      st.selectedSegmentIdx = -1;
      update_route_ui();
    };

    del_seg_btn.addEventListener("click", handle_del_seg_click);
    route_seg_types_el.appendChild(del_seg_btn);

    route_seg_types_el.hidden = false;
  } else {
    route_seg_types_el.hidden = true;
    route_seg_types_el.innerHTML = "";
  }

  const draft_route = {
    nodes: st.nodes,
    segments: st.segments,
    activeBranchNodeId: st.activeBranchNodeId,
    selectedSegmentIdx: st.selectedSegmentIdx,
  };

  engine.setDraftRoute(draft_route);
}


async function finish_route_draft() {
  if (!route_state || route_state.nodes.length < 2 || route_state.segments.length < 1) {
    return;
  }
  const st = route_state;
  const nodes = st.nodes.map((n) => ({ ...n }));
  const segments = st.segments.map((s) => ({ ...s }));
  const existing_route = st.route;
  const mode = st.mode;
  const modal_draft = route_modal.getDraftValues();
  if (route_modal.isOpen) {
    route_modal.close();
  }

  stop_route_mode();

  if (mode === "edit" && existing_route) {
    try {
      const changes = {
        name: modal_draft?.name ?? existing_route.name,
        description: modal_draft?.description ?? existing_route.description,
        nodes,
        segments,
      };

      const updated = await update_route(existing_route.id, changes);
      routes = routes.map((r) => (r.id === updated.id ? updated : r));
      engine.setRoutes(routes);
      select_route(updated);
      show_toast("Маршрут обновлён");
    } catch (err) {
      show_toast(err?.message ?? "Ошибка сохранения маршрута");
    }
  } else {
    route_modal.open({ mode: "create", nodes, segments });
    engine.requestRender();
  }
}


function start_territory_drawing(initial_points = [], edit_draft = null) {
  clear_selection();
  close_context_menu();
  drawing_state = {
    points: [...initial_points],
    editDraft: edit_draft,
    directEditTerritory: null,
  };
  engine.setEditingTerritoryId(null);
  draw_bar_el.hidden = false;
  update_drawing_ui();
}


function start_territory_vertex_edit(territory) {
  clear_selection();
  close_context_menu();
  drawing_state = {
    points: territory.polygon.map(([la, lo]) => [la, lo]),
    editDraft: null,
    directEditTerritory: territory,
  };
  engine.setEditingTerritoryId(territory.id);
  draw_bar_el.hidden = false;
  update_drawing_ui();
  show_toast("Перетащите точки границ территории");
}


function stop_territory_drawing() {
  drawing_state = null;
  draw_bar_el.hidden = true;
  engine.setEditingTerritoryId(null);
  engine.setDraftPolygon(null);
}


function update_drawing_ui() {
  if (!drawing_state) {
    return;
  }
  const count = drawing_state.points.length;
  draw_count_el.textContent = `Точек: ${count}`;
  draw_undo_btn.disabled = count === 0;
  draw_finish_btn.disabled = count < 3;

  const cat_id =
    drawing_state.directEditTerritory?.categoryId ??
    drawing_state.editDraft?.categoryId;
  const color = category_map.get(cat_id)?.color ?? "#f0aa14";
  engine.setDraftPolygon(drawing_state.points, color);
}


function sync_data_to_layers() {
  const visible_items = filter_visible_items(items, filter_state);
  const visible_routes = filter_visible_routes(routes, filter_state);

  territories = visible_items.filter((it) => it.type === "territory");
  engine.setItems(visible_items);
  engine.setRoutes(visible_routes);
  marker_layer.setItems(visible_items);

  filter_dot_el.hidden = !has_active_filters(filter_state);

  if (selected_item && !visible_items.some((it) => it.id === selected_item.id)) {
    clear_selection();
  }
  if (selected_route && !visible_routes.some((r) => r.id === selected_route.id)) {
    clear_selection();
  }

  engine.requestRender();
}


function handle_view_change(view) {
  update_hud(view);
  schedule_hash_sync();
}


function update_hud(view) {
  coords_text_el.textContent = format_coords(view.lat, view.lon);
  zoom_text_el.textContent = `Z${view.zoom.toFixed(1)}`;

  const { widthPx: width_px, label } = compute_scale_bar(view.lat, view.zoom, 96);
  if (width_px !== last_scale_width) {
    last_scale_width = width_px;
    scale_line_el.style.width = `${width_px}px`;
  }
  if (label !== last_scale_label) {
    last_scale_label = label;
    scale_text_el.textContent = label;
  }
}


function schedule_hash_sync() {
  if (hash_sync_timer) {
    return;
  }
  const on_timeout = () => {
    hash_sync_timer = 0;
    const next_hash = format_hash_view(engine.getView());
    if (window.location.hash !== next_hash) {
      window.history.replaceState(null, "", next_hash);
    }
  };

  hash_sync_timer = setTimeout(on_timeout, 280);
}


function show_toast(message) {
  toast_el.textContent = message;
  toast_el.hidden = false;
  if (toast_timer) {
    clearTimeout(toast_timer);
  }
  const on_timeout = () => {
    toast_el.hidden = true;
  };

  toast_timer = setTimeout(on_timeout, 2200);
}


function apply_theme(theme) {
  if (theme === "osm") {
    delete document.documentElement.dataset.theme;
    theme_btn.setAttribute("aria-pressed", "false");
  } else {
    document.documentElement.dataset.theme = "zone";
    theme_btn.setAttribute("aria-pressed", "true");
  }
}


function apply_layer(layer, { updateEngine: update_engine = true } = {}) {
  current_layer = layer === "satellite" ? "satellite" : "osm";
  const cfg = TILE_LAYERS[current_layer];
  if (current_layer === "satellite") {
    document.documentElement.dataset.layer = "satellite";
    satellite_btn.setAttribute("aria-pressed", "true");
  } else {
    delete document.documentElement.dataset.layer;
    satellite_btn.setAttribute("aria-pressed", "false");
  }
  if (map_attr_el) {
    map_attr_el.textContent = cfg.attrText;
    map_attr_el.href = cfg.attrHref;
  }
  if (update_engine) {
    const layer_options = {
      urlTemplate: cfg.url,
      maxTileZoom: cfg.maxTileZoom,
      overlayUrlTemplate: cfg.overlayUrl,
      overlayAlpha: 0.22,
    };

    engine.setTileLayer(layer_options);
  }
}


function apply_geo_fix(pos, first_fix_ref) {
  const { latitude, longitude, accuracy } = pos.coords;
  engine.setUserLocation({ lat: latitude, lon: longitude, accuracy });

  if (follow_user) {
    const current_zoom = engine.getView().zoom;
    const target_zoom = first_fix_ref.value ? Math.max(current_zoom, 15) : current_zoom;
    engine.setView(latitude, longitude, target_zoom, { animate: first_fix_ref.value });
    locate_btn.dataset.state = "following";
  } else {
    locate_btn.dataset.state = "active";
  }
  first_fix_ref.value = false;
}


function start_geolocation_watch(high_accuracy) {
  const first_fix_ref = { value: !engine.userLocation };
  let had_fix_in_watch = false;

  if (geo_watch_id !== null) {
    navigator.geolocation.clearWatch(geo_watch_id);
    geo_watch_id = null;
  }

  if (high_accuracy && !engine.userLocation) {
    const on_cached_position = (pos) => {
      if (!had_fix_in_watch) {
        apply_geo_fix(pos, first_fix_ref);
      }
    };
    const cached_options = { enableHighAccuracy: false, maximumAge: 60000, timeout: 10000 };

    navigator.geolocation.getCurrentPosition(on_cached_position, () => {}, cached_options);
  }

  const on_position = (pos) => {
    had_fix_in_watch = true;
    apply_geo_fix(pos, first_fix_ref);
  };
  const on_position_error = (err) => {
    if (err.code === err.PERMISSION_DENIED) {
      stop_geolocation();
      show_toast("Доступ к геолокации отклонён");

      return;
    }

    if (high_accuracy && !had_fix_in_watch && !engine.userLocation) {
      start_geolocation_watch(false);

      return;
    }

    if (had_fix_in_watch || engine.userLocation) {
      return;
    }

    stop_geolocation();
    const message = err.code === err.TIMEOUT
      ? "Таймаут определения позиции"
      : "Не удалось определить позицию";

    show_toast(message);
  };
  const position_options = {
    enableHighAccuracy: high_accuracy,
    maximumAge: high_accuracy ? 10000 : 60000,
    timeout: high_accuracy ? 30000 : 20000,
  };

  geo_watch_id = navigator.geolocation.watchPosition(on_position, on_position_error, position_options);
}


function stop_geolocation() {
  if (geo_watch_id !== null) {
    navigator.geolocation.clearWatch(geo_watch_id);
    geo_watch_id = null;
  }
  follow_user = false;
  locate_btn.dataset.state = "idle";
}


function render_search_results() {
  const query = search_input_el.value;
  search_clear_el.hidden = query.length === 0;

  if (!query.trim()) {
    search_matches = [];
    search_active_idx = -1;
    search_results_el.hidden = true;
    search_results_el.innerHTML = "";

    return;
  }

  const search_options = {
    query,
    items,
    routes,
    categoryMap: category_map,
    markMap: mark_map,
    limit: 25,
  };

  search_matches = search_user_entries(search_options);
  search_active_idx = search_matches.length > 0 ? 0 : -1;
  search_results_el.innerHTML = "";

  if (search_matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "search-empty";
    empty.textContent = "Ничего не найдено";
    search_results_el.appendChild(empty);
    search_results_el.hidden = false;

    return;
  }

  const visit_search_matches_entry = (match, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `search-item${idx === search_active_idx ? " is-active" : ""}`;
    btn.setAttribute("role", "option");

    const top = document.createElement("div");
    top.className = "search-item-top";

    const title = document.createElement("span");
    title.className = "search-item-title";
    title.textContent = match.entry.name;

    const tag = document.createElement("span");
    tag.className = "search-item-tag";
    tag.style.color = match.color;
    tag.textContent = match.subLabel
      ? `${match.typeLabel} · ${match.subLabel}`
      : match.typeLabel;

    top.append(title, tag);
    btn.appendChild(top);

    if (match.snippet) {
      const sub = document.createElement("div");
      sub.className = "search-item-sub";
      sub.textContent = match.snippet;
      btn.appendChild(sub);
    }

    btn.addEventListener("click", () => select_search_result(match));
    search_results_el.appendChild(btn);
  };

  search_matches.forEach(visit_search_matches_entry);

  search_results_el.hidden = false;
}


function select_search_result(match) {
  if (!match) {
    return;
  }
  search_results_el.hidden = true;
  search_input_el.blur();

  if (match.kind === "coords") {
    const { lat, lon } = match.entry;
    const target_zoom = Math.max(engine.getView().zoom, 15);
    engine.setView(lat, lon, target_zoom, { animate: true });
    show_toast(`Координаты: ${lat.toFixed(5)}, ${lon.toFixed(5)}`);

    return;
  }

  if (match.kind === "route") {
    const r = match.entry;
    if (!filter_state.types.route) {
      filter_state.types.route = true;
      save_filter_state();
      sync_data_to_layers();
    }
    if (r.nodes?.length > 0) {
      const target_zoom = Math.max(engine.getView().zoom, 13);
      engine.setView(r.nodes[0].lat, r.nodes[0].lon, target_zoom, { animate: true });
    }
    select_route(r);
  } else {
    const it = match.entry;
    let changed = false;
    if (filter_state.types[it.type] === false) {
      filter_state.types[it.type] = true;
      changed = true;
    }
    if (
      (it.type === "object" || it.type === "territory") &&
      filter_state.hiddenCategories.has(it.categoryId)
    ) {
      filter_state.hiddenCategories.delete(it.categoryId);
      changed = true;
    }
    if (changed) {
      save_filter_state();
      sync_data_to_layers();
    }
    const target_zoom = Math.max(engine.getView().zoom, it.type === "mark" ? 14 : 13);
    engine.setView(it.lat, it.lon, target_zoom, { animate: true });
    select_item(it);
  }
}


function update_active_search_row() {
  const rows = search_results_el.querySelectorAll(".search-item");
  rows.forEach((row, i) => row.classList.toggle("is-active", i === search_active_idx));
  rows[search_active_idx]?.scrollIntoView({ block: "nearest" });
}


function render_filters() {
  render_filter_popover(filter_popover_el, filter_state, categories, apply_filter_changes);
}


function apply_filter_changes() {
  save_filter_state();
  sync_data_to_layers();
  render_filters();
}


function close_filter_popover() {
  if (filter_popover_el.hidden) {
    return;
  }
  filter_popover_el.hidden = true;
  filter_btn.setAttribute("aria-expanded", "false");
}


async function setup_admin_user_switcher(me) {
  if (!admin_user_select_el || me?.role !== "admin") {
    return;
  }
  try {
    const users = await fetch_admin_users();
    admin_user_select_el.innerHTML = "";
    for (const u of users) {
      const opt = document.createElement("option");
      opt.value = String(u.id);
      opt.textContent = u.role === "admin" ? `Карта: ${u.username} (админ)` : `Карта: ${u.username}`;
      admin_user_select_el.appendChild(opt);
    }
    admin_user_select_el.value = String(me.userId);
    set_active_map_user_id(me.userId);
    admin_user_select_el.hidden = false;

    const handle_admin_user_select_change = async () => {
      if (has_pending_changes() || history_busy || item_modal.isOpen || route_modal.isOpen) {
        admin_user_select_el.value = String(get_active_map_user_id());
        show_toast("Завершите редактирование перед переключением карты");

        return;
      }
      const next_uid = Number(admin_user_select_el.value);
      const previous_uid = Number(get_active_map_user_id());
      admin_user_select_el.disabled = true;
      map_shell.inert = true;
      clear_selection();
      history.undoStack.length = 0;
      history.redoStack.length = 0;
      sync_history_buttons();
      try {
        const [next_items, next_routes] = await Promise.all([fetch_items(next_uid), fetch_routes(next_uid)]);
        set_active_map_user_id(next_uid);
        items = next_items;
        routes = next_routes;
        sync_data_to_layers();
        engine.setRoutes(routes);
        const sel_user = users.find((u) => u.id === next_uid);
        show_toast(`Открыта карта: ${sel_user?.username ?? next_uid}`);
      } catch (err) {
        admin_user_select_el.value = String(previous_uid);
        show_toast(err?.message ?? "Ошибка переключения карты");
      } finally {
        map_shell.inert = false;
        admin_user_select_el.disabled = false;
      }
    };

    admin_user_select_el.addEventListener("change", handle_admin_user_select_change);
  } catch {
  }
}


async function init() {
  try {
    const requests = [
      fetch_auth_me(),
      fetch_categories(),
      fetch_marks(),
      fetch_routes_config(),
    ];

    const [
      me,
      loaded_categories,
      loaded_marks,
      loaded_route_config,
    ] = await Promise.all(requests);

    categories = loaded_categories;
    category_map.clear();
    for (const cat of categories) {
      category_map.set(cat.id, cat);
    }

    marks = loaded_marks;
    mark_map.clear();
    for (const m of marks) {
      mark_map.set(m.id, m);
    }

    route_config = loaded_route_config;

    mount_category_sprite(categories);
    mount_mark_sprite(marks);
    engine.setCategories(category_map);
    engine.setRouteConfig(route_config);
    marker_layer.setCategories(category_map);
    marker_layer.setMarks(mark_map);

    const show_items = (loaded_items) => {
      items = loaded_items;
      sync_data_to_layers();
    };
    const show_routes = (loaded_routes) => {
      routes = loaded_routes;
      sync_data_to_layers();
    };
    await Promise.all([fetch_items(null, show_items), fetch_routes(null, show_routes)]);
    await setup_admin_user_switcher(me);
  } catch (err) {
    show_toast(err?.message ?? "Ошибка загрузки данных");
  }
}


function bind_history_controls() {
  undo_btn?.addEventListener("click", () => run_history_step("undo"));

  redo_btn?.addEventListener("click", () => run_history_step("redo"));

  const handle_keydown = (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) {
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      run_history_step(e.shiftKey ? "redo" : "undo");
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      run_history_step("redo");
    }
  };

  window.addEventListener("keydown", handle_keydown);
}


function bind_popup_controls() {
  const handle_popup_card_pointerenter = (e) => {
    if (e.pointerType !== "mouse") {
      return;
    }
    is_pointer_over_popup = true;
    if (hover_leave_timer) {
      clearTimeout(hover_leave_timer);
      hover_leave_timer = 0;
    }
  };

  popup_card_el.addEventListener("pointerenter", handle_popup_card_pointerenter);

  const handle_popup_card_pointerleave = (e) => {
    if (e.pointerType !== "mouse") {
      return;
    }
    is_pointer_over_popup = false;
    if (!is_selection_pinned && selected_item) {
      schedule_hover_close();
    }
  };

  popup_card_el.addEventListener("pointerleave", handle_popup_card_pointerleave);

  const handle_contextmenu = (e) => {
    e.preventDefault();
  };

  document.addEventListener("contextmenu", handle_contextmenu);
}


function create_marker_layer() {
  const options = {
    container: markers_container,
    onSelectItem: (item) => select_item(item, { pinned: true }),
    onHoverEnter: (item) => {
      if (
        is_selection_pinned ||
        drawing_state ||
        route_state ||
        item_modal.isOpen ||
        route_modal.isOpen ||
        dragging_object_backup ||
        dragging_route_node_backup ||
        !context_menu_el.hidden
      ) {
        return;
      }
      if (hover_leave_timer) {
        clearTimeout(hover_leave_timer);
        hover_leave_timer = 0;
      }
      select_item(item, { pinned: false });
    },
    onHoverLeave: (item) => {
      if (is_selection_pinned || selected_item?.id !== item.id) {
        return;
      }
      schedule_hover_close();
    },
  };

  marker_layer = new MarkerLayer(options);
}


function create_popup_card() {
  const options = {
    element: popup_card_el,
    onClose: () => clear_selection(),
    onEdit: (item) => {
      close_context_menu();
      popup_card.close();
      const modal_options = {
        mode: "edit",
        type: item.type,
        categories: item.type === "mark" ? marks : categories,
        item,
      };

      item_modal.open(modal_options);
      if (item.type === "territory" && item.polygon?.length) {
        const color = category_map.get(item.categoryId)?.color ?? "#f0aa14";
        engine.setEditingTerritoryId(item.id);
        engine.setDraftPolygon(item.polygon.map(([la, lo]) => [la, lo]), color);
      }
      engine.requestRender();
    },
    onDelete: async (item) => {
      try {
        const before = await item_snapshot(item);
        await delete_item(item.id);
        history.push({ kind: "item", op: "delete", id: item.id, before });
        sync_history_buttons();
        items = items.filter((it) => it.id !== item.id);
        sync_data_to_layers();
        clear_selection();
        show_toast("Удалено");
      } catch (err) {
        show_toast(err?.message ?? "Ошибка удаления");
      }
    },
    onDeletePhoto: async (item, photo_id) => {
      try {
        const before = await item_snapshot(item);
        const keep_photo_ids = (item.photoIds ?? []).filter((id) => id !== photo_id);
        const updated = await update_item(item.id, { keepPhotoIds: keep_photo_ids });
        const history_entry = {
          kind: "item",
          op: "update",
          id: updated.id,
          before,
          after: await item_snapshot(updated),
        };

        history.push(history_entry);
        sync_history_buttons();
        items = items.map((it) => (it.id === updated.id ? updated : it));
        sync_data_to_layers();
        select_item(updated);
        show_toast("Фото удалено");
      } catch (err) {
        show_toast(err?.message ?? "Ошибка удаления фото");
      }
    },
    onSelectChildObject: (child_id) => {
      const child = items.find((it) => it.id === child_id);
      if (!child) {
        return;
      }
      select_item(child);
      const zoom = Math.max(engine.getView().zoom, 15);
      engine.setView(child.lat, child.lon, zoom, { animate: true });
    },
    onCopyCoords: async (item) => {
      const text = format_coords(item.lat, item.lon);
      try {
        await navigator.clipboard.writeText(text);
        show_toast(`Скопировано: ${text}`);
      } catch {
        show_toast(text);
      }
    },
    onEditRoute: (route) => {
      close_context_menu();
      start_route_editing(route);
      const modal_options = {
        mode: "edit",
        route,
        nodes: route_state.nodes,
        segments: route_state.segments,
      };

      route_modal.open(modal_options);
      engine.requestRender();
    },
    onDeleteRoute: async (route) => {
      try {
        const before = route_snapshot(route);
        await delete_route(route.id);
        history.push({ kind: "route", op: "delete", id: route.id, before });
        sync_history_buttons();
        routes = routes.filter((r) => r.id !== route.id);
        engine.setRoutes(routes);
        clear_selection();
        show_toast("Маршрут удалён");
      } catch (err) {
        show_toast(err?.message ?? "Ошибка удаления маршрута");
      }
    },
  };

  popup_card = new PopupCard(options);
}


function create_route_modal() {
  const options = {
    element: item_modal_el,
    onSave: async (payload) => {
      const final_nodes = route_state ? route_state.nodes.map((n) => ({ ...n })) : payload.nodes;
      const final_segments = route_state ? route_state.segments.map((s) => ({ ...s })) : payload.segments;
      stop_route_mode();

      if (payload.mode === "edit" && payload.id) {
        const existing = routes.find((r) => r.id === payload.id);
        const before = existing ? route_snapshot(existing) : null;
        const changes = {
          name: payload.name,
          description: payload.description,
          nodes: final_nodes,
          segments: final_segments,
        };

        const updated = await update_route(payload.id, changes);
        if (before) {
          const history_entry = {
            kind: "route",
            op: "update",
            id: updated.id,
            before,
            after: route_snapshot(updated),
          };

          history.push(history_entry);
          sync_history_buttons();
        }
        routes = routes.map((r) => (r.id === updated.id ? updated : r));
        engine.setRoutes(routes);
        select_route(updated);
        show_toast("Маршрут сохранён");
      } else {
        const route_data = {
          ...payload,
          nodes: final_nodes,
          segments: final_segments,
        };

        const created = await create_route(route_data);
        const history_entry = {
          kind: "route",
          op: "create",
          id: created.id,
          after: route_snapshot(created),
        };

        history.push(history_entry);
        sync_history_buttons();
        routes = [created, ...routes];
        engine.setRoutes(routes);
        select_route(created);
        show_toast("Маршрут создан");
      }
    },
    onCancel: () => {
      stop_route_mode();
    },
  };

  route_modal = new RouteModal(options);
}


function create_item_modal() {
  const options = {
    element: item_modal_el,
    onSave: async (payload) => {
      engine.setEditingTerritoryId(null);
      engine.setDraftPolygon(null);
      if (payload.mode === "edit" && payload.id) {
        const existing = items.find((it) => it.id === payload.id);
        const before = existing ? await item_snapshot(existing) : null;
        const updated = await update_item(payload.id, payload);
        if (before) {
          const history_entry = {
            kind: "item",
            op: "update",
            id: updated.id,
            before,
            after: await item_snapshot(updated),
          };

          history.push(history_entry);
          sync_history_buttons();
        }
        items = items.map((it) => (it.id === updated.id ? updated : it));
        sync_data_to_layers();
        select_item(updated);
        show_toast("Сохранено");
      } else {
        const created = await create_item(payload);
        const history_entry = {
          kind: "item",
          op: "create",
          id: created.id,
          after: await item_snapshot(created),
        };

        history.push(history_entry);
        sync_history_buttons();
        items = [created, ...items];
        sync_data_to_layers();
        select_item(created);
        const message = created.type === "territory"
          ? "Территория создана"
          : created.type === "mark"
            ? "Метка создана"
            : "Объект создан";

        show_toast(message);
      }
    },
    onCancel: () => {
      engine.setEditingTerritoryId(null);
      engine.setDraftPolygon(null);
    },
    onRedrawTerritory: (edit_draft) => {
      clear_selection();
      start_territory_drawing([], edit_draft);
      show_toast("Отметьте новые точки территории на карте");
    },
  };

  item_modal = new ItemModal(options);
}


function create_map_engine() {
  const initial_view = parse_hash_view(window.location.hash) ?? DEFAULT_VIEW;

  const options = {
    canvas,
    vectorCanvas: vector_canvas,
    interactionRoot: map_shell,
    initialLat: initial_view.lat,
    initialLon: initial_view.lon,
    initialZoom: initial_view.zoom,
    tileUrlTemplate: TILE_LAYERS[saved_layer].url,
    maxTileZoom: TILE_LAYERS[saved_layer].maxTileZoom,
    overlayUrlTemplate: TILE_LAYERS[saved_layer].overlayUrl,
    overlayAlpha: 0.22,
    onViewChange: handle_view_change,
    onUserPan: () => {
      close_context_menu();
      if (follow_user) {
        follow_user = false;
        locate_btn.dataset.state = geo_watch_id !== null ? "active" : "idle";
      }
    },
    onMapClick: ({ x, y, lat, lon }) => handle_map_click(x, y, lat, lon),
    onDraftPolygonChange: (points) => {
      if (drawing_state) {
        drawing_state.points = points;
      }
      if (item_modal.isOpen && item_modal.itemType === "territory") {
        item_modal.setPolygon(points.map(([la, lo]) => [la, lo]));
      }
    },
    onMarkerLongPress: (marker_id) => {
      const item = items.find((it) => it.id === marker_id);
      if (!item) {
        return;
      }
      if (item.type === "territory") {
        start_territory_vertex_edit(item);

        return;
      }
      close_context_menu();
      is_selection_pinned = true;
      dragging_object_backup = { item, origLat: item.lat, origLon: item.lon };
      marker_layer.setDraggingId(marker_id);
      const message = item.type === "mark"
        ? "Перетащите метку в новое место"
        : "Перетащите объект в новое место";

      show_toast(message);
    },
    onMarkerDragMove: (marker_id, { lat, lon }) => {
      if (!dragging_object_backup || dragging_object_backup.item.id !== marker_id) {
        return;
      }
      const item = dragging_object_backup.item;
      item.lat = lat;
      item.lon = lon;
      if (item.type !== "territory") {
        item.minLat = lat;
        item.maxLat = lat;
        item.minLon = lon;
        item.maxLon = lon;
      }
      engine.requestRender();
    },
    onMarkerDragEnd: async (marker_id, { lat, lon }) => {
      marker_layer.setDraggingId(null);
      marker_layer.suppressNextClick();
      const backup = dragging_object_backup;
      dragging_object_backup = null;
      if (!backup || backup.item.id !== marker_id) {
        return;
      }

      const item = backup.item;
      item.lat = lat;
      item.lon = lon;
      if (item.type !== "territory") {
        item.minLat = lat;
        item.maxLat = lat;
        item.minLon = lon;
        item.maxLon = lon;
      }
      engine.requestRender();

      try {
        const before = {
          ...await item_snapshot(item),
          lat: backup.origLat,
          lon: backup.origLon,
        };
        const updated = await update_item(item.id, { lat, lon });
        const history_entry = {
          kind: "item",
          op: "update",
          id: updated.id,
          before,
          after: await item_snapshot(updated),
        };

        history.push(history_entry);
        sync_history_buttons();
        items = items.map((it) => (it.id === updated.id ? updated : it));
        sync_data_to_layers();
        if (selected_item?.id === updated.id) {
          select_item(updated);
        }
        const message = item.type === "territory"
          ? "Позиция иконки территории обновлена"
          : "Позиция объекта обновлена";

        show_toast(message);
      } catch (err) {
        item.lat = backup.origLat;
        item.lon = backup.origLon;
        if (item.type !== "territory") {
          item.minLat = backup.origLat;
          item.maxLat = backup.origLon;
          item.minLon = backup.origLon;
          item.maxLon = backup.origLon;
        }
        sync_data_to_layers();
        show_toast(err?.message ?? "Ошибка сохранения позиции");
      }
    },
    onTerritoryLongPress: ({ lat, lon }) => {
      const territory = hit_test_territory(lat, lon, territories);
      if (!territory) {
        return false;
      }
      start_territory_vertex_edit(territory);

      return true;
    },
    onRouteNodeLongPress: (route, node_id) => {
      const node = route.nodes.find((n) => n.id === node_id);
      if (!node) {
        return;
      }
      close_context_menu();
      dragging_route_node_backup = {
        route,
        node,
        origLat: node.lat,
        origLon: node.lon,
      };
      show_toast("Перетащите точку маршрута");
    },
    onRouteNodeDragMove: (route, node_id, { lat, lon }) => {
      if (!dragging_route_node_backup || dragging_route_node_backup.route.id !== route.id) {
        return;
      }
      const node = dragging_route_node_backup.node;
      node.lat = lat;
      node.lon = lon;
      recompute_route_bounds(route);
      engine.requestRender();
    },
    onRouteNodeDragEnd: async (route, node_id, { lat, lon }) => {
      const backup = dragging_route_node_backup;
      dragging_route_node_backup = null;
      if (!backup || backup.route.id !== route.id) {
        return;
      }

      backup.node.lat = lat;
      backup.node.lon = lon;
      recompute_route_bounds(route);
      engine.requestRender();

      try {
        const updated = await update_route(route.id, { nodes: route.nodes });
        routes = routes.map((r) => (r.id === updated.id ? updated : r));
        engine.setRoutes(routes);
        if (selected_route?.id === updated.id) {
          select_route(updated);
        }
        show_toast("Точка маршрута обновлена");
      } catch (err) {
        backup.node.lat = backup.origLat;
        backup.node.lon = backup.origLon;
        recompute_route_bounds(route);
        engine.requestRender();
        show_toast(err?.message ?? "Ошибка сохранения маршрута");
      }
    },
    onRenderFrame: (frame) => {
      marker_layer.syncFrame(frame);
      if (item_modal.isOpen && item_modal.anchorGeo) {
        const pt = frame.projectFast(item_modal.anchorGeo.lat, item_modal.anchorGeo.lon);
        item_modal.updatePosition(pt.x, pt.y, frame.width, frame.height);
      } else if (route_modal.isOpen && route_modal.anchorGeo) {
        const pt = frame.projectFast(route_modal.anchorGeo.lat, route_modal.anchorGeo.lon);
        route_modal.updatePosition(pt.x, pt.y, frame.width, frame.height);
      } else if (selected_item) {
        const pt = frame.projectFast(selected_item.lat, selected_item.lon);
        popup_card.updatePosition(pt.x, pt.y, frame.width, frame.height);
      } else if (selected_route && selected_route.nodes.length > 0) {
        const anchor = selected_route.nodes[0];
        const pt = frame.projectFast(anchor.lat, anchor.lon);
        popup_card.updatePosition(pt.x, pt.y, frame.width, frame.height);
      }
    },
  };

  engine = new MapEngine(options);
}


function bind_context_controls() {
  const handle_map_shell_contextmenu = (e) => {
    if (e.target.closest("[data-map-ui]")) {
      return;
    }
    if (drawing_state) {
      return;
    }
    e.preventDefault();
    if (route_state) {
      if (route_state.mode === "create") {
        if (route_state.nodes.length >= 2) {
          finish_route_draft();
        } else {
          show_toast("Поставьте минимум 2 точки маршрута");
        }
      }

      return;
    }
    if (!context_menu_el.hidden) {
      close_context_menu();

      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const geo = engine.screenToGeo(x, y);
    open_context_menu(x, y, geo.lat, geo.lon);
  };

  map_shell.addEventListener("contextmenu", handle_map_shell_contextmenu);

  const handle_ctx_create_object_click = () => {
    const geo = pending_context_geo;
    close_context_menu();
    if (!geo) {
      return;
    }
    const modal_options = {
      mode: "create",
      type: "object",
      categories,
      lat: geo.lat,
      lon: geo.lon,
    };

    item_modal.open(modal_options);
  };

  ctx_create_object_btn.addEventListener("click", handle_ctx_create_object_click);

  const handle_ctx_create_mark_click = () => {
    const geo = pending_context_geo;
    close_context_menu();
    if (!geo) {
      return;
    }
    const modal_options = {
      mode: "create",
      type: "mark",
      categories: marks,
      lat: geo.lat,
      lon: geo.lon,
    };

    item_modal.open(modal_options);
  };

  ctx_create_mark_btn.addEventListener("click", handle_ctx_create_mark_click);

  const handle_ctx_create_territory_click = () => {
    const geo = pending_context_geo;
    close_context_menu();
    if (!geo) {
      return;
    }
    start_territory_drawing([[geo.lat, geo.lon]]);
  };

  ctx_create_territory_btn.addEventListener("click", handle_ctx_create_territory_click);

  const handle_ctx_route_start_click = () => {
    const geo = pending_context_geo;
    close_context_menu();
    if (!geo || route_state) {
      return;
    }
    start_route_drawing(geo.lat, geo.lon);
  };

  ctx_route_start_btn.addEventListener("click", handle_ctx_route_start_click);
}


function bind_drawing_controls() {
  const handle_route_undo_click = () => {
    if (!route_state || route_state.history.length === 0) {
      return;
    }
    const prev = route_state.history.pop();
    route_state.nodes = prev.nodes;
    route_state.segments = prev.segments;
    route_state.activeBranchNodeId = prev.activeBranchNodeId;
    route_state.nextNodeId = prev.nextNodeId;
    route_state.selectedSegmentIdx = -1;
    update_route_ui();
  };

  route_undo_btn.addEventListener("click", handle_route_undo_click);

  const handle_route_cancel_click = () => {
    if (route_modal.isOpen) {
      route_modal.close();
    }
    stop_route_mode();
  };

  route_cancel_btn.addEventListener("click", handle_route_cancel_click);

  const handle_route_finish_click = () => {
    finish_route_draft();
  };

  route_finish_btn.addEventListener("click", handle_route_finish_click);

  const handle_draw_undo_click = () => {
    if (!drawing_state || drawing_state.points.length === 0) {
      return;
    }
    drawing_state.points.pop();
    update_drawing_ui();
  };

  draw_undo_btn.addEventListener("click", handle_draw_undo_click);

  const handle_draw_cancel_click = () => {
    stop_territory_drawing();
  };

  draw_cancel_btn.addEventListener("click", handle_draw_cancel_click);

  const handle_draw_finish_click = async () => {
    if (!drawing_state || drawing_state.points.length < 3) {
      return;
    }
    const polygon = drawing_state.points.map(([la, lo]) => [la, lo]);
    const edit_draft = drawing_state.editDraft;
    const direct_target = drawing_state.directEditTerritory;
    stop_territory_drawing();

    if (direct_target) {
      try {
        const updated = await update_item(direct_target.id, { polygon });
        items = items.map((it) => (it.id === updated.id ? updated : it));
        sync_data_to_layers();
        select_item(updated);
        show_toast("Границы территории обновлены");
      } catch (err) {
        show_toast(err?.message ?? "Ошибка сохранения границ");
      }

      return;
    }

    if (edit_draft) {
      const modal_options = {
        mode: "edit",
        type: "territory",
        categories,
        item: {
          id: edit_draft.id,
          type: "territory",
          name: edit_draft.name,
          categoryId: edit_draft.categoryId,
          security: edit_draft.security,
          preservation: edit_draft.preservation,
          interest: edit_draft.interest,
          visitedAt: edit_draft.visitedAt,
          description: edit_draft.description,
          photoIds: edit_draft.keepPhotoIds,
        },
        polygon,
      };

      item_modal.open(modal_options);
    } else {
      const modal_options = {
        mode: "create",
        type: "territory",
        categories,
        polygon,
      };

      item_modal.open(modal_options);
    }
  };

  draw_finish_btn.addEventListener("click", handle_draw_finish_click);
}


function bind_map_controls() {
  update_hud(engine.getView());

  zoom_in_btn.addEventListener("click", () => engine.zoomBy(1));

  zoom_out_btn.addEventListener("click", () => engine.zoomBy(-1));

  const handle_coords_click = async () => {
    const { lat, lon } = engine.getView();
    const text = format_coords(lat, lon);
    try {
      await navigator.clipboard.writeText(text);
      show_toast(`Скопировано: ${text}`);
    } catch {
      show_toast(text);
    }
  };

  coords_btn.addEventListener("click", handle_coords_click);

  current_layer = saved_layer;

  const saved_theme = localStorage.getItem("stalkmap:theme") ?? "zone";

  apply_theme(saved_theme);

  apply_layer(current_layer, { updateEngine: false });

  const handle_satellite_click = () => {
    const next = current_layer === "satellite" ? "osm" : "satellite";
    apply_layer(next);
    localStorage.setItem("stalkmap:layer", next);
    show_toast(next === "satellite" ? "Слой: Спутник (Esri)" : "Слой: OpenStreetMap");
  };

  satellite_btn.addEventListener("click", handle_satellite_click);

  const handle_theme_click = () => {
    const is_zone = document.documentElement.dataset.theme === "zone";
    const next = is_zone ? "osm" : "zone";
    apply_theme(next);
    localStorage.setItem("stalkmap:theme", next);
    if (current_layer === "satellite") {
      apply_layer("osm");
      localStorage.setItem("stalkmap:layer", "osm");
    }
    show_toast(next === "zone" ? "Карта: ПДА (Зона)" : "Карта: Стандартный OSM");
  };

  theme_btn.addEventListener("click", handle_theme_click);

  const handle_locate_click = () => {
    if (!("geolocation" in navigator)) {
      show_toast("Геолокация недоступна в браузере");

      return;
    }

    if (!window.isSecureContext) {
      show_toast("Для геолокации нужен HTTPS или localhost");

      return;
    }

    if (geo_watch_id !== null && follow_user) {
      stop_geolocation();
      show_toast("GPS слежение отключено");

      return;
    }

    follow_user = true;
    locate_btn.dataset.state = "loading";

    if (geo_watch_id !== null) {
      if (engine.userLocation) {
        const target_zoom = Math.max(engine.getView().zoom, 15);
        engine.setView(engine.userLocation.lat, engine.userLocation.lon, target_zoom, { animate: true });
        locate_btn.dataset.state = "following";
      }

      return;
    }

    start_geolocation_watch(true);
  };

  locate_btn.addEventListener("click", handle_locate_click);

  const handle_keydown = (e) => {
    if (e.key !== "Escape") {
      return;
    }
    if (!item_modal_el.hidden) {
      item_modal.close();
      route_modal.close();
      engine.setEditingTerritoryId(null);
      engine.setDraftPolygon(null);
      if (route_state) {
        stop_route_mode();
      }
    } else if (route_state) {
      stop_route_mode();
    } else if (drawing_state) {
      stop_territory_drawing();
    } else if (!context_menu_el.hidden) {
      close_context_menu();
    } else if (selected_item || selected_route) {
      clear_selection();
    }
  };

  window.addEventListener("keydown", handle_keydown);

  const handle_hashchange = () => {
    const parsed = parse_hash_view(window.location.hash);
    if (parsed) {
      engine.setView(parsed.lat, parsed.lon, parsed.zoom);
    }
  };

  window.addEventListener("hashchange", handle_hashchange);

  const handle_pagehide = () => {
    stop_geolocation();
    engine.trimMemory();
  };

  window.addEventListener("pagehide", handle_pagehide);
}


function bind_search_controls() {
  search_input_el.addEventListener("input", render_search_results);

  const handle_search_input_focus = () => {
    if (search_input_el.value.trim()) {
      render_search_results();
    }
  };

  search_input_el.addEventListener("focus", handle_search_input_focus);

  const handle_search_input_keydown = (e) => {
    if (e.key === "Escape") {
      search_results_el.hidden = true;
      search_input_el.blur();

      return;
    }
    if (search_matches.length === 0) {
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      search_active_idx = (search_active_idx + 1) % search_matches.length;
      update_active_search_row();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      search_active_idx =
        (search_active_idx - 1 + search_matches.length) % search_matches.length;
      update_active_search_row();
    } else if (e.key === "Enter" && search_active_idx >= 0) {
      e.preventDefault();
      select_search_result(search_matches[search_active_idx]);
    }
  };

  search_input_el.addEventListener("keydown", handle_search_input_keydown);

  const handle_search_clear_click = () => {
    search_input_el.value = "";
    render_search_results();
    search_input_el.focus();
  };

  search_clear_el.addEventListener("click", handle_search_clear_click);

  const handle_pointerdown = (e) => {
    if (!e.target.closest?.("#search-box")) {
      search_results_el.hidden = true;
    }
    if (!e.target.closest?.("#filter-wrap")) {
      close_filter_popover();
    }
  };

  document.addEventListener("pointerdown", handle_pointerdown);
}


function bind_filter_controls() {
  const handle_filter_click = () => {
    const will_open = filter_popover_el.hidden;
    if (will_open) {
      search_results_el.hidden = true;
      render_filters();
      filter_popover_el.hidden = false;
      filter_btn.setAttribute("aria-expanded", "true");
    } else {
      close_filter_popover();
    }
  };

  filter_btn.addEventListener("click", handle_filter_click);
}


function setup_browser() {
  const logout_btn = document.getElementById("btn-logout");

  if (logout_btn) {
    const handle_logout_click = async () => {
      try {
        await logout();
      } catch (error) {
        show_toast(error?.message ?? "Не удалось выйти. Повторите попытку.");
      }
    };

    logout_btn.addEventListener("click", handle_logout_click);
  }

  if (typeof window !== "undefined") {
    const tg = window.Telegram?.WebApp;
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        tg.setHeaderColor?.("#11110f");
        tg.setBackgroundColor?.("#11110f");
        tg.disableVerticalSwipes?.();
      } catch {
      }
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }
}



function start_app() {
  bind_history_controls();
  bind_popup_controls();
  create_marker_layer();
  create_popup_card();
  create_route_modal();
  create_item_modal();
  create_map_engine();
  bind_context_controls();
  bind_drawing_controls();
  bind_map_controls();
  bind_search_controls();
  bind_filter_controls();
  setup_browser();
  init();
}



start_app();
