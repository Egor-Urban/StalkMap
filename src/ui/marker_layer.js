const SVG_NS = "http://www.w3.org/2000/svg";
export const MARK_MIN_ZOOM = 13;
const UNDERGROUND_COLOR = "#11110f";
const ARCHIVED_COLOR = "#9ca3af";



function is_mark_stale(verified_at) {
  if (!verified_at) {
    return false;
  }
  const ts = Date.parse(verified_at);
  if (!Number.isFinite(ts)) {
    return false;
  }

  return Date.now() - ts > 365 * 86400 * 1000;
}


function build_azimuth_cone_path(azimuth_deg, cx = 18, cy = 18, radius = 34, half_spread_deg = 28) {
  const to_rad = (deg) => ((deg - 90) * Math.PI) / 180;
  const a1 = to_rad(azimuth_deg - half_spread_deg);
  const a2 = to_rad(azimuth_deg + half_spread_deg);
  const x1 = (cx + radius * Math.cos(a1)).toFixed(2);
  const y1 = (cy + radius * Math.sin(a1)).toFixed(2);
  const x2 = (cx + radius * Math.cos(a2)).toFixed(2);
  const y2 = (cy + radius * Math.sin(a2)).toFixed(2);

  return `M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 0 1 ${x2} ${y2} Z`;
}


function mount_symbol_sprite(items, sprite_id, symbol_prefix) {
  let sprite = document.getElementById(sprite_id);
  if (sprite) {
    sprite.remove();
  }

  sprite = document.createElementNS(SVG_NS, "svg");
  sprite.id = sprite_id;
  sprite.setAttribute("aria-hidden", "true");
  sprite.style.cssText =
    "position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;";

  const defs = document.createElementNS(SVG_NS, "defs");

  for (const item of items) {
    const symbol = document.createElementNS(SVG_NS, "symbol");
    symbol.id = `${symbol_prefix}-${item.id}`;
    symbol.setAttribute("viewBox", "0 0 24 24");

    for (const p of item.paths ?? []) {
      const path_el = document.createElementNS(SVG_NS, "path");
      path_el.setAttribute("d", p.d);
      path_el.setAttribute("fill", p.fill ? "currentColor" : "none");
      if (p.stroke) {
        path_el.setAttribute("stroke", "currentColor");
        path_el.setAttribute("stroke-width", String(p.strokeWidth ?? 2));
        path_el.setAttribute("stroke-linecap", "round");
        path_el.setAttribute("stroke-linejoin", "round");
      }
      symbol.appendChild(path_el);
    }

    defs.appendChild(symbol);
  }

  sprite.appendChild(defs);
  document.body.appendChild(sprite);
}



function mount_category_sprite(categories) {
  mount_symbol_sprite(categories, "category-svg-sprite", "cat-icon");
}


function mount_mark_sprite(marks) {
  mount_symbol_sprite(marks, "mark-svg-sprite", "mark-icon");
}


function get_diamond_split_slices(category_color, is_underground, is_archived) {
  if (is_underground && is_archived) {
    return [
      { points: "18,18 18,3 33,18 27.51,23.49", fill: category_color },
      { points: "18,18 27.51,23.49 18,33 8.49,23.49", fill: UNDERGROUND_COLOR },
      { points: "18,18 8.49,23.49 3,18 18,3", fill: ARCHIVED_COLOR },
    ];
  }
  if (is_underground || is_archived) {
    return [
      { points: "18,3 25.5,10.5 10.5,25.5 3,18", fill: category_color },
      {
        points: "25.5,10.5 33,18 18,33 10.5,25.5",
        fill: is_underground ? UNDERGROUND_COLOR : ARCHIVED_COLOR,
      },
    ];
  }

  return [];
}


function render_diamond_split_group(group, category_color, is_underground, is_archived) {
  group.replaceChildren();
  const slices = get_diamond_split_slices(category_color, is_underground, is_archived);
  for (const slice of slices) {
    const poly = document.createElementNS(SVG_NS, "polygon");
    poly.setAttribute("points", slice.points);
    poly.setAttribute("fill", slice.fill);
    group.appendChild(poly);
  }

  return slices.length > 0;
}


function create_diamond_icon_svg(options) {
  const {
    categoryId: category_id,
    color,
    iconColor: icon_color = null,
    borderColor: border_color = null,
    filled = true,
    isUnderground: is_underground = false,
    isArchived: is_archived = false,
    size = 32,
  } = options;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.classList.add("diamond-badge-svg");
  svg.style.setProperty("--cat-color", color);

  const stroke_col = border_color ?? color;
  const is_split = filled && (is_underground || is_archived);

  if (is_split) {
    const splits_group = document.createElementNS(SVG_NS, "g");
    render_diamond_split_group(splits_group, color, is_underground, is_archived);
    svg.appendChild(splits_group);
  }

  const poly = document.createElementNS(SVG_NS, "polygon");
  poly.setAttribute("points", "18,3 33,18 18,33 3,18");
  poly.setAttribute("fill", is_split ? "none" : filled ? color : "rgba(17, 17, 15, 0.45)");
  poly.setAttribute("stroke", stroke_col);
  poly.setAttribute("stroke-width", "2.2");
  poly.setAttribute("stroke-linejoin", "miter");

  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#cat-icon-${category_id}`);
  use.setAttribute("x", "10");
  use.setAttribute("y", "10");
  use.setAttribute("width", "16");
  use.setAttribute("height", "16");
  use.style.color = is_split
    ? "#ffffff"
    : filled
      ? icon_color ?? "#11110f"
      : border_color ?? color;
  if (is_split) {
    use.style.filter = "drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.85))";
  }

  svg.append(poly, use);

  return svg;
}


function create_mark_pin_svg(options) {
  const {
    markId: mark_id,
    color,
    iconColor: icon_color = "#FFFFFF",
    shape = "circle",
    filled = true,
    stale = false,
    size = 30,
  } = options;

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 36 36");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.classList.add("mark-badge-svg");

  const is_stash = shape === "stash";
  const circle = document.createElementNS(SVG_NS, "circle");
  circle.setAttribute("cx", "18");
  circle.setAttribute("cy", "18");
  circle.setAttribute("r", "12.5");
  const value = is_stash
    ? "rgba(17, 17, 15, 0.72)"
    : filled
      ? color
      : "rgba(17, 17, 15, 0.45)";

  circle.setAttribute("fill", value);
  circle.setAttribute("stroke", stale ? "#ffffff" : is_stash || !filled ? color : "rgba(17, 17, 15, 0.85)");
  circle.setAttribute("stroke-width", is_stash ? "2.2" : "2");
  if (stale) {
    circle.setAttribute("stroke-dasharray", "3.5 2.5");
  }

  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#mark-icon-${mark_id}`);
  use.setAttribute("x", is_stash ? "9" : "10");
  use.setAttribute("y", is_stash ? "9" : "10");
  use.setAttribute("width", is_stash ? "18" : "16");
  use.setAttribute("height", is_stash ? "18" : "16");
  use.style.color = is_stash ? color : filled ? icon_color : color;

  svg.append(circle, use);

  return svg;
}



export class MarkerLayer {
  constructor({ container, onSelectItem: on_select_item, onHoverEnter: on_hover_enter = null, onHoverLeave: on_hover_leave = null }) {
    this.container = container;
    this.onSelectItem = on_select_item;
    this.onHoverEnter = on_hover_enter;
    this.onHoverLeave = on_hover_leave;

    this.items = [];
    this.categoryMap = new Map();
    this.markMap = new Map();
    this.selectedId = null;
    this.draggingId = null;
    this.suppressClickUntil = 0;

    this.activeNodes = new Map();
    this.pools = { object: [], mark: [] };

    const handle_container_click = (e) => {
      if (performance.now() < this.suppressClickUntil) {
        e.stopPropagation();

        return;
      }
      const btn = e.target.closest(".map-marker");
      if (!btn) {
        return;
      }
      e.stopPropagation();
      const id = Number(btn.dataset.id);
      const record = this.activeNodes.get(id);
      if (record) {
        this.onSelectItem?.(record.item);
      }
    };

    this.container.addEventListener("click", handle_container_click);

    const handle_container_pointerover = (e) => {
      if (e.pointerType !== "mouse") {
        return;
      }
      const btn = e.target.closest(".map-marker");
      if (!btn) {
        return;
      }
      if (e.relatedTarget && btn.contains(e.relatedTarget)) {
        return;
      }
      const record = this.activeNodes.get(Number(btn.dataset.id));
      if (record) {
        this.onHoverEnter?.(record.item);
      }
    };

    this.container.addEventListener("pointerover", handle_container_pointerover);

    const handle_container_pointerout = (e) => {
      if (e.pointerType !== "mouse") {
        return;
      }
      const btn = e.target.closest(".map-marker");
      if (!btn) {
        return;
      }
      if (e.relatedTarget && btn.contains(e.relatedTarget)) {
        return;
      }
      const record = this.activeNodes.get(Number(btn.dataset.id));
      if (record) {
        this.onHoverLeave?.(record.item);
      }
    };

    this.container.addEventListener("pointerout", handle_container_pointerout);
  }


  suppressNextClick(ms = 250) {
    this.suppressClickUntil = performance.now() + ms;
  }


  setCategories(category_map) {
    this.categoryMap = category_map;
    for (const entry of this.activeNodes.values()) {
      if (entry.kind === "object") {
        entry.catId = null;
      }
    }
  }


  setMarks(mark_map) {
    this.markMap = mark_map;
    for (const entry of this.activeNodes.values()) {
      if (entry.kind === "mark") {
        entry.catId = null;
      }
    }
  }


  setItems(items) {
    this.items = items;
  }


  setSelectedId(id) {
    if (this.selectedId === id) {
      return;
    }
    this.selectedId = id;
    for (const entry of this.activeNodes.values()) {
      const should_select = entry.item.id === id;
      if (entry.selected !== should_select) {
        entry.selected = should_select;
        entry.el.classList.toggle("is-selected", should_select);
      }
    }
  }


  setDraggingId(id) {
    if (this.draggingId === id) {
      return;
    }
    this.draggingId = id;
    for (const entry of this.activeNodes.values()) {
      const should_drag = entry.item.id === id;
      if (entry.dragging !== should_drag) {
        entry.dragging = should_drag;
        entry.el.classList.toggle("is-dragging", should_drag);
      }
    }
  }


  syncFrame({ zoom = 13, width, height, showMarkers: show_markers = true, projectFast: project_fast }) {
    if (!show_markers) {
      if (this.activeNodes.size > 0) {
        for (const entry of this.activeNodes.values()) {
          this.#release_node(entry);
        }
        this.activeNodes.clear();
      }

      return;
    }

    const margin = 48;
    const seen_ids = new Set();

    for (const item of this.items) {
      const kind = item.type === "mark" ? "mark" : "object";
      if (kind === "mark" && zoom < MARK_MIN_ZOOM && item.id !== this.selectedId) {
        continue;
      }

      const pos = project_fast(item.lat, item.lon);
      if (
        pos.x < -margin ||
        pos.y < -margin ||
        pos.x > width + margin ||
        pos.y > height + margin
      ) {
        continue;
      }

      seen_ids.add(item.id);

      let entry = this.activeNodes.get(item.id);
      if (entry && entry.kind !== kind) {
        this.#release_node(entry);
        entry = null;
      }

      if (!entry) {
        entry = this.#acquire_node(kind);
        entry.item = item;
        entry.el.dataset.id = String(item.id);
        this.activeNodes.set(item.id, entry);
      } else {
        entry.item = item;
      }

      const sx = Math.round(pos.x * 2) / 2;
      const sy = Math.round(pos.y * 2) / 2;

      if (entry.x !== sx || entry.y !== sy) {
        entry.x = sx;
        entry.y = sy;
        entry.el.style.transform = `translate3d(${sx}px, ${sy}px, 0) translate(-50%, -50%)`;
      }

      const is_underground = Boolean(item.isUnderground);
      const is_archived = Boolean(item.isArchived);
      const azimuth =
        item.azimuth === null || item.azimuth === undefined ? null : Number(item.azimuth);
      const stale = kind === "mark" && is_mark_stale(item.verifiedAt);
      const style_changed =
        entry.catId !== item.categoryId ||
        (kind === "mark" &&
          (entry.azimuth !== azimuth || entry.stale !== stale)) ||
        (kind !== "mark" &&
          (entry.isUnderground !== is_underground || entry.isArchived !== is_archived));

      if (style_changed) {
        entry.catId = item.categoryId;
        if (kind === "mark") {
          entry.azimuth = azimuth;
          entry.stale = stale;
          const mark_def = this.markMap.get(item.categoryId);
          const color = mark_def?.color ?? "#8B5CF6";
          const icon_color = mark_def?.iconColor ?? "#FFFFFF";
          const is_stash = mark_def?.shape === "stash";
          entry.el.classList.toggle("is-stash", is_stash);
          entry.el.classList.toggle("is-stale", stale);
          entry.el.style.setProperty("--cat-color", color);
          entry.el.style.setProperty("--cat-icon", icon_color);
          entry.el.style.setProperty("--cat-icon-selected", icon_color);
          entry.useEl.setAttribute("href", `#mark-icon-${mark_def ? mark_def.id : "stash"}`);
          if (is_stash) {
            entry.useEl.setAttribute("x", "9");
            entry.useEl.setAttribute("y", "9");
            entry.useEl.setAttribute("width", "18");
            entry.useEl.setAttribute("height", "18");
          } else {
            entry.useEl.setAttribute("x", "10");
            entry.useEl.setAttribute("y", "10");
            entry.useEl.setAttribute("width", "16");
            entry.useEl.setAttribute("height", "16");
          }
          if (entry.coneEl) {
            if (azimuth !== null && Number.isFinite(azimuth)) {
              entry.coneEl.setAttribute("d", build_azimuth_cone_path(azimuth));
              entry.coneEl.style.display = "";
            } else {
              entry.coneEl.style.display = "none";
            }
          }
        } else {
          entry.isUnderground = is_underground;
          entry.isArchived = is_archived;
          const cat = this.categoryMap.get(item.categoryId);
          const color = cat?.color ?? "#f0aa14";
          const border_color = cat?.borderColor ?? color;
          const is_split = render_diamond_split_group(entry.splitsEl, color, is_underground, is_archived);
          const icon_unselected = is_split ? "#ffffff" : cat?.borderColor ?? color;
          const icon_selected = is_split ? "#ffffff" : cat?.iconColor ?? "#11110f";
          entry.el.classList.toggle("is-split", is_split);
          entry.el.style.setProperty("--cat-color", color);
          entry.el.style.setProperty("--cat-border", border_color);
          entry.el.style.setProperty("--cat-icon", icon_unselected);
          entry.el.style.setProperty("--cat-icon-selected", icon_selected);
          entry.useEl.setAttribute("href", `#cat-icon-${cat ? cat.id : "hub"}`);
        }
        entry.el.setAttribute("aria-label", item.name);
      }

      const is_selected = item.id === this.selectedId;
      if (entry.selected !== is_selected) {
        entry.selected = is_selected;
        entry.el.classList.toggle("is-selected", is_selected);
      }

      const is_unvisited = kind === "object" && !item.visitedAt;
      if (entry.unvisited !== is_unvisited) {
        entry.unvisited = is_unvisited;
        entry.el.classList.toggle("is-unvisited", is_unvisited);
      }

      const is_dragging = item.id === this.draggingId;
      if (entry.dragging !== is_dragging) {
        entry.dragging = is_dragging;
        entry.el.classList.toggle("is-dragging", is_dragging);
      }
    }

    for (const [id, entry] of this.activeNodes) {
      if (!seen_ids.has(id)) {
        this.activeNodes.delete(id);
        this.#release_node(entry);
      }
    }
  }


  #acquire_node(kind) {
    const pool = this.pools[kind];
    if (pool.length > 0) {
      const entry = pool.pop();
      entry.el.style.display = "";

      return entry;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = kind === "mark" ? "map-marker map-marker-pin" : "map-marker";

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.classList.add("marker-svg");
    svg.setAttribute("aria-hidden", "true");

    let use_el;
    let splits_el = null;
    let cone_el = null;

    if (kind === "mark") {
      svg.setAttribute("viewBox", "0 0 36 36");

      cone_el = document.createElementNS(SVG_NS, "path");
      cone_el.classList.add("mark-cone");
      cone_el.style.display = "none";

      const pulse = document.createElementNS(SVG_NS, "circle");
      pulse.setAttribute("cx", "18");
      pulse.setAttribute("cy", "18");
      pulse.setAttribute("r", "12.5");
      pulse.classList.add("mark-pulse");

      const circle = document.createElementNS(SVG_NS, "circle");
      circle.setAttribute("cx", "18");
      circle.setAttribute("cy", "18");
      circle.setAttribute("r", "12.5");
      circle.classList.add("mark-circle");

      use_el = document.createElementNS(SVG_NS, "use");
      use_el.setAttribute("x", "10");
      use_el.setAttribute("y", "10");
      use_el.setAttribute("width", "16");
      use_el.setAttribute("height", "16");
      use_el.classList.add("diamond-icon");

      svg.append(cone_el, pulse, circle, use_el);
    } else {
      svg.setAttribute("viewBox", "0 0 36 36");

      const pulse = document.createElementNS(SVG_NS, "polygon");
      pulse.setAttribute("points", "18,3 33,18 18,33 3,18");
      pulse.classList.add("diamond-pulse");

      splits_el = document.createElementNS(SVG_NS, "g");
      splits_el.classList.add("diamond-splits");

      const shape = document.createElementNS(SVG_NS, "polygon");
      shape.setAttribute("points", "18,3 33,18 18,33 3,18");
      shape.classList.add("diamond-shape");

      use_el = document.createElementNS(SVG_NS, "use");
      use_el.setAttribute("x", "10");
      use_el.setAttribute("y", "10");
      use_el.setAttribute("width", "16");
      use_el.setAttribute("height", "16");
      use_el.classList.add("diamond-icon");

      svg.append(pulse, splits_el, shape, use_el);
    }

    btn.appendChild(svg);
    this.container.appendChild(btn);

    return {
      kind,
      el: btn,
      useEl: use_el,
      splitsEl: splits_el,
      coneEl: cone_el,
      item: null,
      x: NaN,
      y: NaN,
      catId: null,
      azimuth: null,
      stale: false,
      isUnderground: false,
      isArchived: false,
      selected: false,
      unvisited: false,
      dragging: false,
    };
  }


  #release_node(entry) {
    entry.item = null;
    entry.x = NaN;
    entry.y = NaN;
    entry.catId = null;
    entry.azimuth = null;
    entry.stale = false;
    entry.isUnderground = false;
    entry.isArchived = false;
    entry.selected = false;
    entry.unvisited = false;
    entry.dragging = false;
    if (entry.splitsEl) {
      entry.splitsEl.replaceChildren();
    }
    if (entry.coneEl) {
      entry.coneEl.style.display = "none";
    }
    entry.el.classList.remove("is-selected", "is-unvisited", "is-dragging", "is-split", "is-stash", "is-stale");

    const pool = this.pools[entry.kind];
    if (pool.length < 64) {
      entry.el.style.display = "none";
      pool.push(entry);
    } else {
      entry.el.remove();
    }
  }
}



export {
  is_mark_stale as isMarkStale,
  mount_category_sprite as mountCategorySprite,
  mount_mark_sprite as mountMarkSprite,
  create_diamond_icon_svg as createDiamondIconSvg,
  create_mark_pin_svg as createMarkPinSvg,
};
