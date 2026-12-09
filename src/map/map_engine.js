import {
  MAX_ZOOM,
  MIN_ZOOM,
  TILE_SIZE,
  clamp,
  clampLat as clamp_lat,
  computeVisibleTiles as compute_visible_tiles,
  latLonToWorldPx as lat_lon_to_world_px,
  metersPerPixel as meters_per_pixel,
  worldPxToLatLon as world_px_to_lat_lon,
  wrapLon as wrap_lon,
} from "../math/mercator.js";
import { analyzeRouteGraph as analyze_route_graph, distanceToSegmentSq as distance_to_segment_sq } from "../math/geometry.js";
import { FULL_DETAIL_MIN_ZOOM, buildLodEntries as build_lod_entries, filterItemsForLod as filter_items_for_lod } from "./clustering.js";
import { TileCache } from "./tile_cache.js";
import { TileLoader } from "./tile_loader.js";

const EDGE_MARGIN_PX = 96;
const INERTIA_DECEL = 0.0045;
const INERTIA_MIN_SPEED = 0.04;
const ZOOM_ANIM_MS = 160;
const IDLE_PRUNE_DELAY_MS = 350;
const LONG_PRESS_MS = 750;



function hex_to_rgba(hex, alpha) {
  if (!hex || typeof hex !== "string") {
    return `rgba(240, 170, 20, ${alpha})`;
  }
  const clean = hex.replace("#", "");
  if (clean.length !== 6) {
    return `rgba(240, 170, 20, ${alpha})`;
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);

  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}



function compute_wheel_zoom(options) {
  const {
    deltaY: delta_y,
    deltaX: delta_x = 0,
    deltaMode: delta_mode = 0,
    ctrlKey: ctrl_key = false,
    isRecentTrackpad: is_recent_trackpad = false,
  } = options;

  const mode_scale = delta_mode === 1 ? 33 : delta_mode === 2 ? 300 : 1;
  const dy = delta_y * mode_scale;
  if (dy === 0) {
    return { deltaZoom: 0, animated: false, isTrackpad: is_recent_trackpad };
  }

  if (ctrl_key) {
    return {
      deltaZoom: clamp(-dy * 0.01, -0.5, 0.5),
      animated: false,
      isTrackpad: true,
    };
  }

  const is_trackpad =
    delta_mode === 0 &&
    (Math.abs(delta_y) < 50 || Math.abs(delta_x) > 0 || is_recent_trackpad);

  if (is_trackpad) {
    return {
      deltaZoom: clamp(-dy * 0.0045, -0.35, 0.35),
      animated: false,
      isTrackpad: true,
    };
  }

  const direction = dy < 0 ? 1 : -1;

  return {
    deltaZoom: direction * 0.85,
    animated: true,
    isTrackpad: false,
  };
}



export class MapEngine {
  constructor(options) {
    const {
      canvas,
      vectorCanvas: vector_canvas = null,
      interactionRoot: interaction_root = canvas,
      initialLat: initial_lat = 51.4045,
      initialLon: initial_lon = 30.0542,
      initialZoom: initial_zoom = 13,
      tileUrlTemplate: tile_url_template,
      maxTileZoom: max_tile_zoom = MAX_ZOOM,
      overlayUrlTemplate: overlay_url_template = null,
      overlayAlpha: overlay_alpha = 0.22,
      onViewChange: on_view_change = null,
      onUserPan: on_user_pan = null,
      onMapClick: on_map_click = null,
      onRenderFrame: on_render_frame = null,
      onDraftPolygonChange: on_draft_polygon_change = null,
      onMarkerLongPress: on_marker_long_press = null,
      onMarkerDragMove: on_marker_drag_move = null,
      onMarkerDragEnd: on_marker_drag_end = null,
      onTerritoryLongPress: on_territory_long_press = null,
      onRouteNodeLongPress: on_route_node_long_press = null,
      onRouteNodeDragMove: on_route_node_drag_move = null,
      onRouteNodeDragEnd: on_route_node_drag_end = null,
    } = options;

    this.canvas = canvas;
    this.vectorCanvas = vector_canvas;
    this.interactionRoot = interaction_root;
    this.ctx = canvas.getContext("2d", { alpha: true });
    this.vctx = vector_canvas
      ? vector_canvas.getContext("2d", { alpha: true })
      : this.ctx;
    this.onViewChange = on_view_change;
    this.onUserPan = on_user_pan;
    this.onMapClick = on_map_click;
    this.onRenderFrame = on_render_frame;
    this.onDraftPolygonChange = on_draft_polygon_change;
    this.onMarkerLongPress = on_marker_long_press;
    this.onMarkerDragMove = on_marker_drag_move;
    this.onMarkerDragEnd = on_marker_drag_end;
    this.onTerritoryLongPress = on_territory_long_press;
    this.onRouteNodeLongPress = on_route_node_long_press;
    this.onRouteNodeDragMove = on_route_node_drag_move;
    this.onRouteNodeDragEnd = on_route_node_drag_end;

    this.lat = clamp_lat(initial_lat);
    this.lon = wrap_lon(initial_lon);
    this.zoom = clamp(initial_zoom, MIN_ZOOM, MAX_ZOOM);

    this.width = 0;
    this.height = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.maxTileZoom = max_tile_zoom;
    this.cache = new TileCache({ maxTiles: 64 });
    const tile_options = {
      cache: this.cache,
      urlTemplate: tile_url_template,
      maxConcurrent: 6,
      onTileReady: () => this.#schedule_render(false),
    };

    this.loader = new TileLoader(tile_options);

    this.overlayUrlTemplate = overlay_url_template;
    this.overlayAlpha = overlay_alpha;
    this.overlayCache = new TileCache({ maxTiles: 40 });
    const overlay_options = {
      cache: this.overlayCache,
      urlTemplate: overlay_url_template ?? "",
      maxConcurrent: 4,
      onTileReady: () => this.#schedule_render(false),
    };

    this.overlayLoader = new TileLoader(overlay_options);

    this.allItems = [];
    this.territories = [];
    this.lastLodEntries = [];
    this.categoryMap = new Map();
    this.selectedId = null;
    this.draftPolygon = null;
    this.draftColor = "#f0aa14";
    this.targetPin = null;

    this.routes = [];
    this.routeConfig = null;
    this.routeSegmentTypes = new Map();
    this.routeEndpointPaths = { start: [], end: [] };
    this.selectedRouteId = null;
    this.editingRouteId = null;
    this.draftRoute = null;
    this.pendingRouteNodeId = null;
    this.draggingRouteNodeId = null;
    this.draggingSavedRouteNode = null;

    this.pointers = new Map();
    this.velocitySamples = [];
    this.inertia = null;
    this.zoomAnim = null;
    this.flyAnim = null;

    this.lastTapTime = 0;
    this.lastTapX = 0;
    this.lastTapY = 0;
    this.lastWheelTime = 0;
    this.lastWheelWasTrackpad = false;
    this.dragMoved = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.downOnMarker = false;
    this.downMarkerId = null;
    this.capturedPointerId = null;
    this.draggingVertexIdx = -1;
    this.draggingMarkerId = null;
    this.editingTerritoryId = null;
    this.longPressTimer = 0;

    this.userLocation = null;

    this.rafId = 0;
    this.pruneTimerId = 0;
    this.lastDesiredKeys = new Set();

    this.#bind_events();
    this.#update_canvas_size();
    this.#schedule_render();
  }


  getView() {
    return { lat: this.lat, lon: this.lon, zoom: this.zoom };
  }


  getViewportSize() {
    return { width: this.width, height: this.height };
  }


  geoToScreen(lat, lon) {
    const center_px = lat_lon_to_world_px(this.lat, this.lon, this.zoom);
    const pt_px = lat_lon_to_world_px(lat, lon, this.zoom);

    return {
      x: this.width / 2 + (pt_px.x - center_px.x),
      y: this.height / 2 + (pt_px.y - center_px.y),
    };
  }


  screenToGeo(screen_x, screen_y) {
    return this.#screen_to_geo(screen_x, screen_y);
  }


  setCategories(category_map) {
    this.categoryMap = category_map;
    this.#schedule_render();
  }


  setItems(items) {
    this.territories = items.filter((it) => it.type === "territory");
    this.allItems = filter_items_for_lod(items, this.territories);
    this.#schedule_render();
  }


  setTerritories(territories) {
    this.territories = territories;
    this.#schedule_render();
  }


  hitTestLod(screen_x, screen_y) {
    if (this.zoom >= FULL_DETAIL_MIN_ZOOM || this.lastLodEntries.length === 0) {
      return null;
    }

    for (let i = this.lastLodEntries.length - 1; i >= 0; i--) {
      const entry = this.lastLodEntries[i];
      const hit_radius = entry.kind === "region" ? entry.radius : 13;
      const dist = Math.hypot(screen_x - entry.x, screen_y - entry.y);
      if (dist <= hit_radius) {
        return entry;
      }
    }

    return null;
  }


  setSelectedId(id) {
    if (this.selectedId === id) {
      return;
    }
    this.selectedId = id;
    this.#schedule_render();
  }


  setEditingTerritoryId(id) {
    if (this.editingTerritoryId === id) {
      return;
    }
    this.editingTerritoryId = id;
    this.#schedule_render();
  }


  setDraftPolygon(points, color = "#f0aa14") {
    this.draftPolygon = points;
    this.draftColor = color;
    this.#schedule_render();
  }


  setTargetPin(pin) {
    this.targetPin = pin;
    this.#schedule_render();
  }


  setTileLayer(options) {
    const {
      urlTemplate: url_template,
      maxTileZoom: max_tile_zoom = MAX_ZOOM,
      overlayUrlTemplate: overlay_url_template = null,
      overlayAlpha: overlay_alpha = 0.22,
    } = options;

    this.maxTileZoom = max_tile_zoom;
    if (this.loader.urlTemplate !== url_template) {
      this.loader.setUrlTemplate(url_template);
      this.cache.clear();
    }

    this.overlayUrlTemplate = overlay_url_template;
    this.overlayAlpha = overlay_alpha;
    if (overlay_url_template) {
      this.overlayLoader.setUrlTemplate(overlay_url_template);
    } else {
      this.overlayLoader.abortAll();
      this.overlayCache.clear();
    }
    this.#schedule_render();
  }


  setRouteConfig(config) {
    this.routeConfig = config;
    this.routeSegmentTypes.clear();
    for (const seg of config?.segmentTypes ?? []) {
      this.routeSegmentTypes.set(seg.id, seg);
    }
    this.routeEndpointPaths = { start: [], end: [] };
    if (typeof Path2D !== "undefined") {
      for (const p of config?.endpoints?.start?.paths ?? []) {
        const entry = {
          path: new Path2D(p.d),
          fill: Boolean(p.fill),
          stroke: Boolean(p.stroke),
          strokeWidth: p.strokeWidth ?? 2,
        };

        this.routeEndpointPaths.start.push(entry);
      }
      for (const p of config?.endpoints?.end?.paths ?? []) {
        const entry = {
          path: new Path2D(p.d),
          fill: Boolean(p.fill),
          stroke: Boolean(p.stroke),
          strokeWidth: p.strokeWidth ?? 2,
        };

        this.routeEndpointPaths.end.push(entry);
      }
    }
    this.#schedule_render();
  }


  setRoutes(routes) {
    this.routes = routes;
    this.#schedule_render();
  }


  setSelectedRouteId(id) {
    if (this.selectedRouteId === id) {
      return;
    }
    this.selectedRouteId = id;
    this.#schedule_render();
  }


  setEditingRouteId(id) {
    if (this.editingRouteId === id) {
      return;
    }
    this.editingRouteId = id;
    this.#schedule_render();
  }


  setDraftRoute(draft_route) {
    this.draftRoute = draft_route;
    this.#schedule_render();
  }


  hitTestRoute(screen_x, screen_y) {
    if (this.zoom < FULL_DETAIL_MIN_ZOOM || this.routes.length === 0) {
      return null;
    }
    const max_dist_sq = 11 * 11;

    for (const route of this.routes) {
      if (route.id === this.editingRouteId) {
        continue;
      }
      const node_screen = new Map();
      for (const n of route.nodes) {
        const p = this.geoToScreen(n.lat, n.lon);
        node_screen.set(n.id, p);
        const dx = screen_x - p.x;
        const dy = screen_y - p.y;
        if (dx * dx + dy * dy <= 13 * 13) {
          return { route, nodeId: n.id, segmentIdx: -1 };
        }
      }

      for (let i = 0; i < route.segments.length; i++) {
        const seg = route.segments[i];
        const a = node_screen.get(seg.from);
        const b = node_screen.get(seg.to);
        if (!a || !b) {
          continue;
        }
        if (distance_to_segment_sq(screen_x, screen_y, a.x, a.y, b.x, b.y) <= max_dist_sq) {
          return { route, nodeId: null, segmentIdx: i };
        }
      }
    }

    return null;
  }


  hitTestDraftRoute(screen_x, screen_y) {
    if (!this.draftRoute) {
      return null;
    }
    const node_screen = new Map();

    for (const n of this.draftRoute.nodes) {
      const p = this.geoToScreen(n.lat, n.lon);
      node_screen.set(n.id, p);
      if (Math.hypot(screen_x - p.x, screen_y - p.y) <= 16) {
        return { nodeId: n.id, segmentIdx: -1 };
      }
    }

    const max_dist_sq = 11 * 11;
    for (let i = 0; i < this.draftRoute.segments.length; i++) {
      const seg = this.draftRoute.segments[i];
      const a = node_screen.get(seg.from);
      const b = node_screen.get(seg.to);
      if (!a || !b) {
        continue;
      }
      if (distance_to_segment_sq(screen_x, screen_y, a.x, a.y, b.x, b.y) <= max_dist_sq) {
        return { nodeId: null, segmentIdx: i };
      }
    }

    return null;
  }


  requestRender() {
    this.#schedule_render();
  }


  setView(lat, lon, zoom = this.zoom, { animate = false } = {}) {
    const target_lat = clamp_lat(lat);
    const target_lon = wrap_lon(lon);
    const target_zoom = clamp(zoom, MIN_ZOOM, MAX_ZOOM);

    this.inertia = null;
    this.zoomAnim = null;

    if (!animate) {
      this.flyAnim = null;
      this.lat = target_lat;
      this.lon = target_lon;
      this.zoom = target_zoom;
      this.#notify_view_change();
      this.#schedule_render();

      return;
    }

    this.flyAnim = {
      startLat: this.lat,
      startLon: this.lon,
      startZoom: this.zoom,
      targetLat: target_lat,
      targetLon: target_lon,
      targetZoom: target_zoom,
      startTime: performance.now(),
      duration: 280,
    };
    this.#schedule_render();
  }


  zoomBy(delta, anchor_x = this.width / 2, anchor_y = this.height / 2) {
    const base_zoom = this.zoomAnim ? this.zoomAnim.targetZoom : this.zoom;
    const target_zoom = clamp(base_zoom + delta, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(target_zoom - this.zoom) < 1e-4) {
      return;
    }

    this.inertia = null;
    this.flyAnim = null;
    this.onUserPan?.();
    const anchor_geo = this.#screen_to_geo(anchor_x, anchor_y);
    this.zoomAnim = {
      startZoom: this.zoom,
      targetZoom: target_zoom,
      anchorX: anchor_x,
      anchorY: anchor_y,
      anchorGeo: anchor_geo,
      startTime: performance.now(),
      duration: ZOOM_ANIM_MS,
    };
    this.#schedule_render();
  }


  setUserLocation(location) {
    this.userLocation = location;
    this.#schedule_render();
  }


  trimMemory() {
    this.loader.abortAll();
    this.cache.pruneUnused(this.lastDesiredKeys, 0);
    this.overlayLoader.abortAll();
    this.overlayCache.pruneUnused(this.lastDesiredKeys, 0);
  }


  destroy() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
    }
    if (this.pruneTimerId) {
      clearTimeout(this.pruneTimerId);
    }
    this.resizeObserver?.disconnect();
    this.loader.abortAll();
    this.cache.clear();
    this.overlayLoader.abortAll();
    this.overlayCache.clear();
    this.#unbind_events();
  }


  #bind_events() {
    const on_resize = () => {
      this.#update_canvas_size();
      this.#schedule_render();
    };

    this.resizeObserver = new ResizeObserver(on_resize);
    this.resizeObserver.observe(this.canvas);

    this.onPointerDownBound = (e) => this.#on_pointer_down(e);
    this.onPointerMoveBound = (e) => this.#on_pointer_move(e);
    this.onPointerUpBound = (e) => this.#on_pointer_up(e);
    this.onWheelBound = (e) => this.#on_wheel(e);
    this.onKeyDownBound = (e) => this.#on_key_down(e);
    this.onDblClickBound = (e) => this.#on_dbl_click(e);
    this.onVisibilityChangeBound = () => {
      if (document.hidden) {
        this.trimMemory();
      } else {
        this.#schedule_render();
      }
    };

    this.onGesturePreventBound = (e) => {
      if (!e.target.closest?.("[data-map-ui]")) {
        e.preventDefault();
      }
    };

    const root = this.interactionRoot;
    root.addEventListener("pointerdown", this.onPointerDownBound);
    window.addEventListener("pointermove", this.onPointerMoveBound, { passive: true });
    window.addEventListener("pointerup", this.onPointerUpBound);
    window.addEventListener("pointercancel", this.onPointerUpBound);
    root.addEventListener("wheel", this.onWheelBound, { passive: false });
    root.addEventListener("gesturestart", this.onGesturePreventBound, { passive: false });
    root.addEventListener("dblclick", this.onDblClickBound);
    this.canvas.addEventListener("keydown", this.onKeyDownBound);
    document.addEventListener("visibilitychange", this.onVisibilityChangeBound);
  }


  #unbind_events() {
    const root = this.interactionRoot;
    root.removeEventListener("pointerdown", this.onPointerDownBound);
    window.removeEventListener("pointermove", this.onPointerMoveBound);
    window.removeEventListener("pointerup", this.onPointerUpBound);
    window.removeEventListener("pointercancel", this.onPointerUpBound);
    root.removeEventListener("wheel", this.onWheelBound);
    root.removeEventListener("gesturestart", this.onGesturePreventBound);
    root.removeEventListener("dblclick", this.onDblClickBound);
    this.canvas.removeEventListener("keydown", this.onKeyDownBound);
    document.removeEventListener("visibilitychange", this.onVisibilityChangeBound);
  }


  #update_canvas_size() {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    if (w === this.width && h === this.height && dpr === this.dpr) {
      return;
    }

    this.width = w;
    this.height = h;
    this.dpr = dpr;

    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);

    if (this.vectorCanvas) {
      this.vectorCanvas.width = this.canvas.width;
      this.vectorCanvas.height = this.canvas.height;
    }
  }


  #find_draft_vertex_hit(screen_x, screen_y) {
    if (!this.draftPolygon || this.draftPolygon.length === 0) {
      return -1;
    }
    let best_idx = -1;
    let best_dist = 18;
    for (let i = 0; i < this.draftPolygon.length; i++) {
      const p = this.geoToScreen(this.draftPolygon[i][0], this.draftPolygon[i][1]);
      const d = Math.hypot(screen_x - p.x, screen_y - p.y);
      if (d <= best_dist) {
        best_dist = d;
        best_idx = i;
      }
    }

    return best_idx;
  }


  #clear_long_press() {
    if (this.longPressTimer) {
      clearTimeout(this.longPressTimer);
      this.longPressTimer = 0;
    }
  }


  #on_pointer_down(e) {
    if (e.pointerType === "mouse" && e.button !== 0) {
      return;
    }
    if (e.target.closest?.("[data-map-ui]")) {
      return;
    }

    const marker_el = e.target.closest?.(".map-marker");
    this.downOnMarker = Boolean(marker_el);
    this.downMarkerId = marker_el ? Number(marker_el.dataset.id) : null;
    if (!this.downOnMarker) {
      this.canvas.focus({ preventScroll: true });
    }

    const pt = this.#local_point(e);

    if (this.pointers.size === 0 && !this.downOnMarker) {
      const vertex_idx = this.#find_draft_vertex_hit(pt.x, pt.y);
      if (vertex_idx !== -1) {
        this.draggingVertexIdx = vertex_idx;
        this.pointers.set(e.pointerId, pt);
        this.inertia = null;
        this.flyAnim = null;
        try {
          this.canvas.setPointerCapture(e.pointerId);
          this.capturedPointerId = e.pointerId;
        } catch {
        }

        return;
      }
    }

    this.pendingRouteNodeId = null;
    if (this.pointers.size === 0 && !this.downOnMarker && this.draftRoute?.nodes) {
      const hit = this.hitTestDraftRoute(pt.x, pt.y);
      if (hit && hit.nodeId !== null) {
        this.pendingRouteNodeId = hit.nodeId;
      }
    }

    this.pointers.set(e.pointerId, pt);
    this.inertia = null;
    this.flyAnim = null;

    if (this.pointers.size === 1) {
      this.dragMoved = false;
      this.dragStartX = pt.x;
      this.dragStartY = pt.y;
      this.velocitySamples = [{ x: pt.x, y: pt.y, t: performance.now() }];

      this.#clear_long_press();
      const pointer_id = e.pointerId;
      if (this.downOnMarker && this.downMarkerId !== null) {
        const marker_id = this.downMarkerId;
        const on_timeout = () => {
          this.longPressTimer = 0;
          if (this.dragMoved || !this.pointers.has(pointer_id)) {
            return;
          }
          this.draggingMarkerId = marker_id;
          this.dragMoved = true;
          try {
            this.canvas.setPointerCapture(pointer_id);
            this.capturedPointerId = pointer_id;
          } catch {
          }
          navigator.vibrate?.(20);
          this.onMarkerLongPress?.(marker_id);
        };

        this.longPressTimer = setTimeout(on_timeout, LONG_PRESS_MS);
      } else if (!this.draftPolygon && !this.draftRoute) {
        const start_pt = { ...pt };
        const route_hit = this.hitTestRoute(start_pt.x, start_pt.y);
        if (route_hit && route_hit.nodeId !== null) {
          const on_timeout = () => {
            this.longPressTimer = 0;
            if (this.dragMoved || !this.pointers.has(pointer_id)) {
              return;
            }
            this.draggingSavedRouteNode = {
              route: route_hit.route,
              nodeId: route_hit.nodeId,
            };
            this.dragMoved = true;
            try {
              this.canvas.setPointerCapture(pointer_id);
              this.capturedPointerId = pointer_id;
            } catch {
            }
            navigator.vibrate?.(20);
            this.onRouteNodeLongPress?.(route_hit.route, route_hit.nodeId);
          };

          this.longPressTimer = setTimeout(on_timeout, LONG_PRESS_MS);
        } else if (this.zoom >= FULL_DETAIL_MIN_ZOOM) {
          const on_timeout = () => {
            this.longPressTimer = 0;
            if (this.dragMoved || !this.pointers.has(pointer_id)) {
              return;
            }
            const geo = this.#screen_to_geo(start_pt.x, start_pt.y);
            const triggered = this.onTerritoryLongPress?.(geo);
            if (triggered) {
              this.pointers.delete(pointer_id);
              navigator.vibrate?.(20);
            }
          };

          this.longPressTimer = setTimeout(on_timeout, LONG_PRESS_MS);
        }
      }
    } else if (this.pointers.size === 2) {
      this.#clear_long_press();
      this.draggingVertexIdx = -1;
      this.draggingMarkerId = null;
      this.draggingSavedRouteNode = null;
      this.dragMoved = true;
      this.zoomAnim = null;
      this.velocitySamples.length = 0;
    }
  }


  #on_pointer_move(e) {
    const next = this.#local_point(e);

    if (this.draggingSavedRouteNode && this.pointers.has(e.pointerId)) {
      const geo = this.#screen_to_geo(next.x, next.y);
      this.onRouteNodeDragMove?.(this.draggingSavedRouteNode.route, this.draggingSavedRouteNode.nodeId, geo);

      return;
    }

    if (this.draggingMarkerId !== null && this.pointers.has(e.pointerId)) {
      const geo = this.#screen_to_geo(next.x, next.y);
      this.onMarkerDragMove?.(this.draggingMarkerId, geo);

      return;
    }

    if (this.draggingVertexIdx !== -1 && this.pointers.has(e.pointerId)) {
      const geo = this.#screen_to_geo(next.x, next.y);
      this.draftPolygon[this.draggingVertexIdx] = [geo.lat, geo.lon];
      this.onDraftPolygonChange?.(this.draftPolygon);
      this.#schedule_render();

      return;
    }

    if (this.draggingRouteNodeId !== null && this.pointers.has(e.pointerId)) {
      const node = this.draftRoute?.nodes?.find((n) => n.id === this.draggingRouteNodeId);
      if (node) {
        const geo = this.#screen_to_geo(next.x, next.y);
        node.lat = geo.lat;
        node.lon = geo.lon;
        this.#schedule_render();
      }

      return;
    }

    if (this.pointers.size === 0 && e.pointerType === "mouse") {
      if (this.draftPolygon?.length) {
        const hit = this.#find_draft_vertex_hit(next.x, next.y);
        this.canvas.style.cursor = hit !== -1 ? "move" : "";
      } else if (this.draftRoute?.nodes?.length) {
        const hit = this.hitTestDraftRoute(next.x, next.y);
        this.canvas.style.cursor = hit?.nodeId !== null ? "move" : hit ? "pointer" : "";
      } else if (this.canvas.style.cursor) {
        this.canvas.style.cursor = "";
      }
    }

    if (!this.pointers.has(e.pointerId)) {
      return;
    }

    const prev = this.pointers.get(e.pointerId);

    if (this.pointers.size === 1) {
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      this.pointers.set(e.pointerId, next);

      if (!this.dragMoved) {
        const drag_threshold = e.pointerType === "touch" ? 12 : 6;
        const total_dist = Math.hypot(next.x - this.dragStartX, next.y - this.dragStartY);
        if (total_dist > drag_threshold) {
          this.#clear_long_press();
          if (this.pendingRouteNodeId !== null) {
            this.draggingRouteNodeId = this.pendingRouteNodeId;
            this.pendingRouteNodeId = null;
          }
          this.dragMoved = true;
          this.onUserPan?.();
          if (this.capturedPointerId === null) {
            try {
              this.canvas.setPointerCapture(e.pointerId);
              this.capturedPointerId = e.pointerId;
            } catch {
            }
          }
          if (this.draggingRouteNodeId !== null) {
            return;
          }
        }
      }

      if (this.dragMoved && (dx !== 0 || dy !== 0)) {
        this.#pan_by_pixels(dx, dy);
        const now = performance.now();
        this.velocitySamples.push({ x: next.x, y: next.y, t: now });
        while (
          this.velocitySamples.length > 2 &&
          now - this.velocitySamples[0].t > 90
        ) {
          this.velocitySamples.shift();
        }
      }
    } else if (this.pointers.size === 2) {
      const other = this.#get_other_pointer(e.pointerId);
      if (!other) {
        return;
      }

      const prev_mid_x = (prev.x + other.x) / 2;
      const prev_mid_y = (prev.y + other.y) / 2;
      const prev_dist = Math.hypot(prev.x - other.x, prev.y - other.y);

      this.pointers.set(e.pointerId, next);

      const curr_mid_x = (next.x + other.x) / 2;
      const curr_mid_y = (next.y + other.y) / 2;
      const curr_dist = Math.hypot(next.x - other.x, next.y - other.y);

      this.onUserPan?.();
      this.#pan_by_pixels(curr_mid_x - prev_mid_x, curr_mid_y - prev_mid_y);

      if (prev_dist > 10 && curr_dist > 10) {
        const delta_zoom = Math.log2(curr_dist / prev_dist);
        if (Math.abs(delta_zoom) > 1e-4) {
          this.#set_zoom_anchored(this.zoom + delta_zoom, curr_mid_x, curr_mid_y);
        }
      }
    }
  }


  #on_pointer_up(e) {
    this.#clear_long_press();
    if (!this.pointers.has(e.pointerId)) {
      return;
    }
    const pt = this.#local_point(e);
    this.pointers.delete(e.pointerId);

    if (this.capturedPointerId === e.pointerId) {
      try {
        if (this.canvas.hasPointerCapture?.(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {
      }
      this.capturedPointerId = null;
    }

    if (this.draggingSavedRouteNode) {
      const { route, nodeId: node_id } = this.draggingSavedRouteNode;
      this.draggingSavedRouteNode = null;
      const geo = this.#screen_to_geo(pt.x, pt.y);
      this.onRouteNodeDragEnd?.(route, node_id, geo);

      return;
    }

    if (this.draggingMarkerId !== null) {
      const marker_id = this.draggingMarkerId;
      this.draggingMarkerId = null;
      const geo = this.#screen_to_geo(pt.x, pt.y);
      this.onMarkerDragEnd?.(marker_id, geo);

      return;
    }

    this.pendingRouteNodeId = null;

    if (this.draggingRouteNodeId !== null) {
      this.draggingRouteNodeId = null;

      return;
    }

    if (this.draggingVertexIdx !== -1) {
      this.draggingVertexIdx = -1;

      return;
    }

    if (this.pointers.size === 1) {
      const [remaining] = this.pointers.values();
      this.velocitySamples = [{ x: remaining.x, y: remaining.y, t: performance.now() }];

      return;
    }

    if (this.pointers.size === 0) {
      if (!this.dragMoved) {
        if (e.pointerType === "touch") {
          const now = performance.now();
          const tap_dist = Math.hypot(pt.x - this.lastTapX, pt.y - this.lastTapY);
          if (now - this.lastTapTime < 280 && tap_dist < 32 && !this.downOnMarker) {
            this.lastTapTime = 0;
            this.zoomBy(1, pt.x, pt.y);

            return;
          }
          this.lastTapTime = now;
          this.lastTapX = pt.x;
          this.lastTapY = pt.y;
        }

        if (!this.downOnMarker && e.type === "pointerup") {
          const geo = this.#screen_to_geo(pt.x, pt.y);
          this.onMapClick?.({ x: pt.x, y: pt.y, lat: geo.lat, lon: geo.lon });
        }

        return;
      }

      this.#start_inertia();
    }
  }


  #on_dbl_click(e) {
    if (e.target.closest?.("[data-map-ui]") || e.target.closest?.(".map-marker")) {
      return;
    }
    const pt = this.#local_point(e);
    this.zoomBy(e.shiftKey ? -1 : 1, pt.x, pt.y);
  }


  #on_wheel(e) {
    if (e.target.closest?.("[data-map-ui]")) {
      return;
    }
    e.preventDefault();
    const pt = this.#local_point(e);
    this.onUserPan?.();

    const now = performance.now();
    const is_recent_trackpad =
      this.lastWheelWasTrackpad && now - this.lastWheelTime < 180;
    const zoom_options = {
      deltaY: e.deltaY,
      deltaX: e.deltaX,
      deltaMode: e.deltaMode,
      ctrlKey: e.ctrlKey,
      isRecentTrackpad: is_recent_trackpad,
    };

    const res = compute_wheel_zoom(zoom_options);
    this.lastWheelTime = now;
    this.lastWheelWasTrackpad = res.isTrackpad;

    if (res.deltaZoom === 0) {
      return;
    }

    if (!res.animated) {
      this.zoomAnim = null;
      this.inertia = null;
      this.#set_zoom_anchored(this.zoom + res.deltaZoom, pt.x, pt.y);

      return;
    }

    this.zoomBy(res.deltaZoom, pt.x, pt.y);
  }


  #on_key_down(e) {
    const pan_step = 90;
    switch (e.key) {
      case "+":
      case "=":
        e.preventDefault();
        this.zoomBy(1);
        break;
      case "-":
      case "_":
        e.preventDefault();
        this.zoomBy(-1);
        break;
      case "ArrowUp":
        e.preventDefault();
        this.onUserPan?.();
        this.#pan_by_pixels(0, pan_step);
        break;
      case "ArrowDown":
        e.preventDefault();
        this.onUserPan?.();
        this.#pan_by_pixels(0, -pan_step);
        break;
      case "ArrowLeft":
        e.preventDefault();
        this.onUserPan?.();
        this.#pan_by_pixels(pan_step, 0);
        break;
      case "ArrowRight":
        e.preventDefault();
        this.onUserPan?.();
        this.#pan_by_pixels(-pan_step, 0);
        break;
    }
  }


  #local_point(e) {
    const rect = this.canvas.getBoundingClientRect();

    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }


  #get_other_pointer(exclude_id) {
    for (const [id, pt] of this.pointers) {
      if (id !== exclude_id) {
        return pt;
      }
    }

    return null;
  }


  #pan_by_pixels(dx, dy) {
    const center_px = lat_lon_to_world_px(this.lat, this.lon, this.zoom);
    const next = world_px_to_lat_lon(center_px.x - dx, center_px.y - dy, this.zoom);
    this.lat = next.lat;
    this.lon = next.lon;
    this.#notify_view_change();
    this.#schedule_render();
  }


  #screen_to_geo(screen_x, screen_y) {
    const center_px = lat_lon_to_world_px(this.lat, this.lon, this.zoom);
    const world_x = center_px.x + (screen_x - this.width / 2);
    const world_y = center_px.y + (screen_y - this.height / 2);

    return world_px_to_lat_lon(world_x, world_y, this.zoom);
  }


  #set_zoom_anchored(new_zoom, anchor_x, anchor_y, fixed_geo = null) {
    const clamped_zoom = clamp(new_zoom, MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(clamped_zoom - this.zoom) < 1e-5) {
      return;
    }

    const geo = fixed_geo ?? this.#screen_to_geo(anchor_x, anchor_y);
    this.zoom = clamped_zoom;

    const anchor_px = lat_lon_to_world_px(geo.lat, geo.lon, this.zoom);
    const center_x = anchor_px.x - (anchor_x - this.width / 2);
    const center_y = anchor_px.y - (anchor_y - this.height / 2);
    const next_center = world_px_to_lat_lon(center_x, center_y, this.zoom);

    this.lat = next_center.lat;
    this.lon = next_center.lon;
    this.#notify_view_change();
    this.#schedule_render();
  }


  #start_inertia() {
    if (this.velocitySamples.length < 2) {
      return;
    }
    const first = this.velocitySamples[0];
    const last = this.velocitySamples[this.velocitySamples.length - 1];
    const dt = last.t - first.t;
    this.velocitySamples.length = 0;

    if (dt < 8 || dt > 150) {
      return;
    }

    const vx = (last.x - first.x) / dt;
    const vy = (last.y - first.y) / dt;
    const speed = Math.hypot(vx, vy);

    if (speed < 0.12) {
      return;
    }

    const max_speed = 2.4;
    const scale = speed > max_speed ? max_speed / speed : 1;

    this.inertia = {
      vx: vx * scale,
      vy: vy * scale,
      lastTime: performance.now(),
    };
    this.#schedule_render();
  }


  #step_animations(now) {
    let active = false;

    if (this.flyAnim) {
      const a = this.flyAnim;
      const t = clamp((now - a.startTime) / a.duration, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      this.lat = a.startLat + (a.targetLat - a.startLat) * eased;
      const d_lon = ((((a.targetLon - a.startLon) + 540) % 360) - 180);
      this.lon = wrap_lon(a.startLon + d_lon * eased);
      this.zoom = a.startZoom + (a.targetZoom - a.startZoom) * eased;
      this.#notify_view_change();

      if (t >= 1) {
        this.flyAnim = null;
      } else {
        active = true;
      }
    }

    if (this.zoomAnim) {
      const a = this.zoomAnim;
      const t = clamp((now - a.startTime) / a.duration, 0, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      const next_zoom = a.startZoom + (a.targetZoom - a.startZoom) * eased;
      this.#set_zoom_anchored(next_zoom, a.anchorX, a.anchorY, a.anchorGeo);

      if (t >= 1) {
        this.zoomAnim = null;
      } else {
        active = true;
      }
    }

    if (this.inertia) {
      const dt = Math.min(40, now - this.inertia.lastTime);
      this.inertia.lastTime = now;

      if (dt > 0) {
        const speed = Math.hypot(this.inertia.vx, this.inertia.vy);
        if (speed <= INERTIA_MIN_SPEED) {
          this.inertia = null;
        } else {
          const dx = this.inertia.vx * dt;
          const dy = this.inertia.vy * dt;
          const center_px = lat_lon_to_world_px(this.lat, this.lon, this.zoom);
          const next = world_px_to_lat_lon(center_px.x - dx, center_px.y - dy, this.zoom);
          this.lat = next.lat;
          this.lon = next.lon;
          this.#notify_view_change();

          const next_speed = Math.max(0, speed - INERTIA_DECEL * dt);
          const factor = next_speed / speed;
          this.inertia.vx *= factor;
          this.inertia.vy *= factor;
          active = true;
        }
      } else {
        active = true;
      }
    }

    return active;
  }


  #schedule_render(update_vectors = true) {
    if (update_vectors) {
      this.vector_dirty = true;
    }
    if (this.rafId) {
      return;
    }
    const render_frame = (now) => {
      this.rafId = 0;
      this.#render(now);
    };

    this.rafId = requestAnimationFrame(render_frame);
  }


  #schedule_idle_prune() {
    if (this.pruneTimerId) {
      clearTimeout(this.pruneTimerId);
    }
    const on_timeout = () => {
      this.pruneTimerId = 0;
      this.cache.pruneUnused(this.lastDesiredKeys, 64);
      if (this.overlayUrlTemplate) {
        this.overlayCache.pruneUnused(this.lastDesiredKeys, 40);
      }
    };

    this.pruneTimerId = setTimeout(on_timeout, IDLE_PRUNE_DELAY_MS);
  }


  #render(now) {
    const has_active_anim = this.#step_animations(now);

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    const tile_options = {
      centerLat: this.lat,
      centerLon: this.lon,
      zoom: this.zoom,
      viewportWidth: this.width,
      viewportHeight: this.height,
      edgeMarginPx: EDGE_MARGIN_PX,
      maxTileZoom: this.maxTileZoom,
    };

    const { scale, tiles } = compute_visible_tiles(tile_options);

    const next_desired_keys = new Set();
    for (const tile of tiles) {
      next_desired_keys.add(tile.key);
    }
    this.lastDesiredKeys = next_desired_keys;

    this.cache.setBudgetForViewport(tiles.length);
    this.loader.syncDesired(tiles);

    const has_overlay = Boolean(this.overlayUrlTemplate);
    if (has_overlay) {
      this.overlayCache.setBudgetForViewport(tiles.length);
      const overlay_tiles = tiles.filter((tile) => tile.isVisible && this.cache.has(tile.key));
      this.overlayLoader.syncDesired(overlay_tiles);
    }

    const is_exact_scale = Math.abs(scale - 1) < 1e-4;
    ctx.imageSmoothingEnabled = !is_exact_scale;

    for (const tile of tiles) {
      if (!tile.isVisible) {
        continue;
      }

      const x0 = is_exact_scale ? Math.round(tile.screenX) : Math.floor(tile.screenX);
      const y0 = is_exact_scale ? Math.round(tile.screenY) : Math.floor(tile.screenY);
      const draw_w = is_exact_scale
        ? TILE_SIZE
        : Math.ceil(tile.screenX + tile.drawSize) - x0;
      const draw_h = is_exact_scale
        ? TILE_SIZE
        : Math.ceil(tile.screenY + tile.drawSize) - y0;

      const bitmap = this.cache.get(tile.key);
      if (bitmap) {
        ctx.drawImage(bitmap, x0, y0, draw_w, draw_h);
      } else {
        const fallback = this.cache.findParentFallback(tile.z, tile.x, tile.y, 5);
        if (fallback) {
          ctx.drawImage(fallback.bitmap, fallback.sx, fallback.sy, fallback.sSize, fallback.sSize, x0, y0, draw_w, draw_h);
        }
      }

      if (has_overlay) {
        const overlay_bmp = this.overlayCache.get(tile.key);
        if (overlay_bmp) {
          ctx.globalAlpha = this.overlayAlpha;
          ctx.drawImage(overlay_bmp, x0, y0, draw_w, draw_h);
          ctx.globalAlpha = 1;
        }
      }
    }

    if (this.vector_dirty || !this.vectorCanvas) {
      this.vector_dirty = false;
      const center_px = lat_lon_to_world_px(this.lat, this.lon, this.zoom);
      const half_w = this.width / 2;
      const half_h = this.height / 2;
  
      const project_fast = (lat, lon) => {
        const pt = lat_lon_to_world_px(lat, lon, this.zoom);
  
        return {
          x: half_w + (pt.x - center_px.x),
          y: half_h + (pt.y - center_px.y),
        };
      };
  
      const vctx = this.vctx;
      if (this.vectorCanvas) {
        vctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        vctx.clearRect(0, 0, this.width, this.height);
      }
  
      const is_full_detail = this.zoom >= FULL_DETAIL_MIN_ZOOM;
  
      if (is_full_detail) {
        this.lastLodEntries = [];
        this.#draw_territories(vctx, center_px, project_fast);
        this.#draw_routes(vctx, center_px, project_fast);
      } else {
        const lod_options = {
          items: this.allItems,
          zoom: this.zoom,
          width: this.width,
          height: this.height,
          centerLat: this.lat,
          centerLon: this.lon,
        };
  
        this.lastLodEntries = build_lod_entries(lod_options);
        this.#draw_lod_entries(vctx);
      }
  
      this.#draw_draft_polygon(vctx, project_fast);
      this.#draw_draft_route(vctx, project_fast);
      this.#draw_target_pin(vctx, project_fast);
      this.#draw_user_location(vctx, project_fast);
  
      if (this.onRenderFrame != null) {
        const frame = {
          lat: this.lat,
          lon: this.lon,
          zoom: this.zoom,
          width: this.width,
          height: this.height,
          showMarkers: is_full_detail,
          projectFast: project_fast,
        };
  
        this.onRenderFrame(frame);
      }
    }

    if (has_active_anim) {
      this.#schedule_render();
    } else {
      this.#schedule_idle_prune();
    }
  }


  #draw_lod_entries(ctx) {
    if (this.lastLodEntries.length === 0) {
      return;
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";

    for (const entry of this.lastLodEntries) {
      if (entry.kind !== "region") {
        continue;
      }
      const cat = this.categoryMap.get(entry.categoryId);
      const color = cat?.color ?? "#f0aa14";
      const radius = Math.min(34, Math.max(18, 14 + Math.sqrt(entry.count) * 4.5));
      entry.radius = radius;

      ctx.beginPath();
      ctx.arc(entry.x, entry.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = hex_to_rgba(color, 0.22);
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = hex_to_rgba(color, 0.85);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(entry.x, entry.y, 10, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      ctx.fillStyle = "#11110f";
      ctx.fillText(String(entry.count), entry.x, entry.y + 0.5);
    }

    for (const entry of this.lastLodEntries) {
      if (entry.kind !== "dot") {
        continue;
      }
      const item = entry.item;
      const cat = this.categoryMap.get(item.categoryId);
      const color = cat?.color ?? "#f0aa14";
      const is_selected = item.id === this.selectedId;
      const is_unvisited = !item.visitedAt;

      ctx.save();
      if (is_unvisited && !is_selected) {
        ctx.globalAlpha = 0.56;
      }

      if (is_selected) {
        ctx.beginPath();
        ctx.arc(entry.x, entry.y, 9.5, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(entry.x, entry.y, is_selected ? 5.5 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = "#11110f";
      ctx.stroke();
      ctx.restore();
    }
  }


  #draw_territories(ctx, center_px, project_fast) {
    if (this.territories.length === 0) {
      return;
    }

    const top_left = world_px_to_lat_lon(center_px.x - this.width / 2 - 40, center_px.y - this.height / 2 - 40, this.zoom);
    const bottom_right = world_px_to_lat_lon(center_px.x + this.width / 2 + 40, center_px.y + this.height / 2 + 40, this.zoom);
    const view_min_lat = bottom_right.lat;
    const view_max_lat = top_left.lat;
    const view_min_lon = top_left.lon;
    const view_max_lon = bottom_right.lon;
    const check_lon = view_min_lon <= view_max_lon;

    for (const t of this.territories) {
      if (t.id === this.editingTerritoryId) {
        continue;
      }
      if (!t.polygon || t.polygon.length < 3) {
        continue;
      }
      if (t.maxLat < view_min_lat || t.minLat > view_max_lat) {
        continue;
      }
      if (check_lon && (t.maxLon < view_min_lon || t.minLon > view_max_lon)) {
        continue;
      }

      const cat = this.categoryMap.get(t.categoryId);
      const color = cat?.color ?? "#f0aa14";
      const stroke_color = cat?.borderColor ?? color;
      const is_selected = t.id === this.selectedId;
      const is_unvisited = !t.visitedAt;

      ctx.beginPath();
      for (let i = 0; i < t.polygon.length; i++) {
        const pt = project_fast(t.polygon[i][0], t.polygon[i][1]);
        if (i === 0) {
          ctx.moveTo(pt.x, pt.y);
        } else {
          ctx.lineTo(pt.x, pt.y);
        }
      }
      ctx.closePath();

      const fill_alpha = is_selected ? 0.25 : is_unvisited ? 0.09 : 0.15;
      ctx.fillStyle = hex_to_rgba(color, fill_alpha);
      ctx.fill();

      ctx.lineWidth = is_selected ? 2.6 : 2.0;
      ctx.strokeStyle = is_unvisited && !is_selected ? hex_to_rgba(stroke_color, 0.56) : stroke_color;
      ctx.stroke();
    }
  }


  #draw_routes(ctx, center_px, project_fast) {
    if (this.routes.length === 0) {
      return;
    }

    const top_left = world_px_to_lat_lon(center_px.x - this.width / 2 - 40, center_px.y - this.height / 2 - 40, this.zoom);
    const bottom_right = world_px_to_lat_lon(center_px.x + this.width / 2 + 40, center_px.y + this.height / 2 + 40, this.zoom);
    const view_min_lat = bottom_right.lat;
    const view_max_lat = top_left.lat;
    const view_min_lon = top_left.lon;
    const view_max_lon = bottom_right.lon;
    const check_lon = view_min_lon <= view_max_lon;

    for (const r of this.routes) {
      if (r.id === this.editingRouteId) {
        continue;
      }
      if (r.maxLat < view_min_lat || r.minLat > view_max_lat) {
        continue;
      }
      if (check_lon && (r.maxLon < view_min_lon || r.minLon > view_max_lon)) {
        continue;
      }

      const route_options = {
        nodes: r.nodes,
        segments: r.segments,
        isSelected: r.id === this.selectedRouteId,
        isDraft: false,
        activeBranchNodeId: null,
        selectedSegmentIdx: -1,
      };

      this.#draw_route_graph(ctx, project_fast, route_options);
    }
  }


  #draw_draft_route(ctx, project_fast) {
    if (!this.draftRoute || !this.draftRoute.nodes?.length) {
      return;
    }
    const route_options = {
      nodes: this.draftRoute.nodes,
      segments: this.draftRoute.segments ?? [],
      isSelected: true,
      isDraft: true,
      activeBranchNodeId: this.draftRoute.activeBranchNodeId ?? null,
      selectedSegmentIdx: this.draftRoute.selectedSegmentIdx ?? -1,
    };

    this.#draw_route_graph(ctx, project_fast, route_options);
  }


  #draw_route_graph(ctx, project_fast, { nodes, segments, isSelected: is_selected, isDraft: is_draft, activeBranchNodeId: active_branch_node_id, selectedSegmentIdx: selected_segment_idx }) {
    const default_color = this.routeConfig?.defaultStyle?.color ?? "#e04f44";
    const base_width = this.routeConfig?.defaultStyle?.width ?? 2.6;
    const start_color = this.routeConfig?.endpoints?.start?.color ?? "#56d17a";
    const end_color = this.routeConfig?.endpoints?.end?.color ?? "#ef5b52";
    const waypoint_color = this.routeConfig?.endpoints?.waypoint?.color ?? "#eceae4";
    const waypoint_radius = this.routeConfig?.endpoints?.waypoint?.radius ?? 3.5;

    const screen_pts = new Map();
    for (const n of nodes) {
      screen_pts.set(n.id, project_fast(n.lat, n.lon));
    }

    const graph = analyze_route_graph(nodes, segments);

    ctx.save();
    ctx.globalAlpha = is_draft ? 1 : is_selected ? 0.82 : 0.58;

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const a = screen_pts.get(seg.from);
      const b = screen_pts.get(seg.to);
      if (!a || !b) {
        continue;
      }

      const seg_type = this.routeSegmentTypes.get(seg.typeId);
      const color = seg_type?.color ?? default_color;
      const dash = Array.isArray(seg_type?.dash) ? seg_type.dash : [];
      const is_seg_selected = is_draft && i === selected_segment_idx;

      if (is_seg_selected || is_selected) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.setLineDash([]);
        ctx.lineWidth = is_seg_selected ? base_width + 5 : base_width + 2.5;
        ctx.strokeStyle = is_seg_selected
          ? "rgba(255, 255, 255, 0.35)"
          : "rgba(17, 17, 15, 0.55)";
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.setLineDash(dash);
      ctx.lineWidth = is_seg_selected ? base_width + 1.2 : base_width;
      ctx.strokeStyle = color;
      ctx.stroke();
    }
    ctx.setLineDash([]);

    for (const n of nodes) {
      const p = screen_pts.get(n.id);
      if (!p) {
        continue;
      }

      if (is_draft && n.id === active_branch_node_id) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
        ctx.strokeStyle = "#f0aa14";
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      if (n.id === graph.startId) {
        this.#draw_endpoint_badge(ctx, p.x, p.y, "start", start_color, null);
        continue;
      }

      const end_num = graph.endNumbers.get(n.id);
      if (end_num !== undefined) {
        const label = end_num >= 2 ? `#${end_num}` : null;
        this.#draw_endpoint_badge(ctx, p.x, p.y, "end", end_color, label);
        continue;
      }

      if (is_draft) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, waypoint_radius + 1, 0, Math.PI * 2);
        ctx.fillStyle = waypoint_color;
        ctx.fill();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = "#11110f";
        ctx.stroke();
      }
    }

    ctx.restore();
  }


  #draw_endpoint_badge(ctx, x, y, kind, color, label) {
    ctx.save();
    ctx.translate(x, y);

    ctx.beginPath();
    ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
    ctx.fillStyle = "#11110f";
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = color;
    ctx.stroke();

    const paths = this.routeEndpointPaths[kind] ?? [];
    if (paths.length > 0) {
      ctx.save();
      ctx.translate(-6, -6);
      ctx.scale(0.5, 0.5);
      for (const p of paths) {
        if (p.fill) {
          ctx.fillStyle = color;
          ctx.fill(p.path);
        }
        if (p.stroke) {
          ctx.strokeStyle = color;
          ctx.lineWidth = p.strokeWidth;
          ctx.stroke(p.path);
        }
      }
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }

    if (label) {
      ctx.font = "700 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#11110f";
      ctx.fillText(label, 12, 1);
      ctx.fillStyle = color;
      ctx.fillText(label, 11, 0);
    }

    ctx.restore();
  }


  #draw_draft_polygon(ctx, project_fast) {
    if (!this.draftPolygon || this.draftPolygon.length === 0) {
      return;
    }

    const pts = this.draftPolygon.map(([lat, lon]) => project_fast(lat, lon));

    if (pts.length >= 2) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      if (pts.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = hex_to_rgba(this.draftColor, 0.22);
        ctx.fill();
      }
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = this.draftColor;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (let i = 0; i < pts.length; i++) {
      ctx.beginPath();
      ctx.arc(pts[i].x, pts[i].y, i === 0 ? 6.5 : 5.5, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? this.draftColor : "#11110f";
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = this.draftColor;
      ctx.stroke();
    }
  }


  #draw_target_pin(ctx, project_fast) {
    if (!this.targetPin) {
      return;
    }
    const p = project_fast(this.targetPin.lat, this.targetPin.lon);

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(Math.PI / 4);
    ctx.strokeStyle = "#f0aa14";
    ctx.lineWidth = 1.8;
    ctx.strokeRect(-6, -6, 12, 12);
    ctx.restore();

    ctx.beginPath();
    ctx.arc(p.x, p.y, 2, 0, Math.PI * 2);
    ctx.fillStyle = "#f0aa14";
    ctx.fill();
  }


  #draw_user_location(ctx, project_fast) {
    if (!this.userLocation) {
      return;
    }

    const p = project_fast(this.userLocation.lat, this.userLocation.lon);
    if (p.x < -200 || p.y < -200 || p.x > this.width + 200 || p.y > this.height + 200) {
      return;
    }

    const mpp = meters_per_pixel(this.userLocation.lat, this.zoom);
    const accuracy_radius_px = this.userLocation.accuracy
      ? Math.min(Math.max(this.userLocation.accuracy / mpp, 10), 180)
      : 16;

    ctx.beginPath();
    ctx.arc(p.x, p.y, accuracy_radius_px, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(86, 209, 122, 0.16)";
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = "rgba(86, 209, 122, 0.55)";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(p.x, p.y, 6.5, 0, Math.PI * 2);
    ctx.fillStyle = "#56d17a";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#0e1410";
    ctx.stroke();
  }


  #notify_view_change() {
    if (this.onViewChange != null) {
      const view = {
        lat: this.lat,
        lon: this.lon,
        zoom: this.zoom,
      };

      this.onViewChange(view);
    }
  }
}



export {
  compute_wheel_zoom as computeWheelZoom,
};
