import { analyzeRouteGraph as analyze_route_graph } from "../math/geometry.js";
import { STAT_TOOLTIPS } from "../utils/format.js";
import { positionFloatingElement as position_floating_element } from "./floating_pos.js";
import { createDiamondIconSvg as create_diamond_icon_svg, createMarkPinSvg as create_mark_pin_svg, isMarkStale as is_mark_stale } from "./marker_layer.js";



function build_google_earth_url(lat, lon) {
  return `https://earth.google.com/web/@${lat.toFixed(6)},${lon.toFixed(6)},0a,1200d,35y,0h,0t,0r`;
}


function format_visit_date(visited_at) {
  if (!visited_at) {
    return "Не посещено";
  }
  const parts = visited_at.split("-");
  if (parts.length === 3) {
    return `Посещено: ${parts[2]}.${parts[1]}.${parts[0]}`;
  }

  return `Посещено: ${visited_at}`;
}



export class PopupCard {
  constructor(options) {
    const {
      element,
      onClose: on_close,
      onEdit: on_edit,
      onDelete: on_delete,
      onDeletePhoto: on_delete_photo = null,
      onSelectChildObject: on_select_child_object,
      onCopyCoords: on_copy_coords,
      onEditRoute: on_edit_route,
      onEditRoutePath: on_edit_route_path,
      onDeleteRoute: on_delete_route,
    } = options;

    this.el = element;
    this.onClose = on_close;
    this.onEdit = on_edit;
    this.onDelete = on_delete;
    this.onDeletePhoto = on_delete_photo;
    this.onSelectChildObject = on_select_child_object;
    this.onCopyCoords = on_copy_coords;
    this.onEditRoute = on_edit_route;
    this.onEditRoutePath = on_edit_route_path;
    this.onDeleteRoute = on_delete_route;

    this.item = null;
    this.route = null;
    this.category = null;
    this.photoIndex = 0;
    this.deleteArmed = false;
    this.deleteArmTimer = 0;

    this.swipeStartX = null;
    this.lastPosKey = "";

    const handle_click = (e) => {
      const action_btn = e.target.closest("[data-action]");
      if (action_btn) {
        this.#handle_action(action_btn.dataset.action, action_btn);

        return;
      }

      const dot_btn = e.target.closest("[data-photo-idx]");
      if (dot_btn) {
        this.#set_photo_index(Number(dot_btn.dataset.photoIdx));

        return;
      }

      const child_btn = e.target.closest("[data-child-id]");
      if (child_btn) {
        this.onSelectChildObject?.(Number(child_btn.dataset.childId));
      }
    };

    this.el.addEventListener("click", handle_click);

    const handle_pointerdown = (e) => {
      const stage = e.target.closest(".carousel-stage");
      if (!stage) {
        return;
      }
      this.swipeStartX = e.clientX;
    };

    this.el.addEventListener("pointerdown", handle_pointerdown);

    const handle_pointerup = (e) => {
      if (this.swipeStartX === null) {
        return;
      }
      const dx = e.clientX - this.swipeStartX;
      this.swipeStartX = null;
      if (Math.abs(dx) > 36) {
        this.#step_photo(dx < 0 ? 1 : -1);
      }
    };

    this.el.addEventListener("pointerup", handle_pointerup);

    const handle_pointercancel = () => {
      this.swipeStartX = null;
    };

    this.el.addEventListener("pointercancel", handle_pointercancel);
  }


  get isOpen() {
    return this.item !== null || this.route !== null;
  }


  open({ item, category, insideObjects: inside_objects = [] }) {
    this.route = null;
    this.item = item;
    this.category = category;
    this.insideObjects = inside_objects;
    this.photoIndex = 0;
    this.#disarm_delete();
    this.lastPosKey = "";
    this.#render_content();
    this.el.hidden = false;
  }


  openRoute({ route }) {
    this.item = null;
    this.route = route;
    this.#disarm_delete();
    this.lastPosKey = "";
    this.#render_route_content();
    this.el.hidden = false;
  }


  close() {
    if (!this.item && !this.route) {
      return;
    }
    this.item = null;
    this.route = null;
    this.#disarm_delete();
    this.el.hidden = true;
    this.el.innerHTML = "";
  }


  updatePosition(screen_x, screen_y, viewport_w, viewport_h) {
    if (!this.item && !this.route) {
      return;
    }
    this.lastPosKey = position_floating_element(this.el, screen_x, screen_y, viewport_w, viewport_h, this.lastPosKey);
  }


  #render_content() {
    const item = this.item;
    const cat = this.category;
    const is_mark = item.type === "mark";
    const color = cat?.color ?? (is_mark ? "#ef5b52" : "#f0aa14");
    const accent = cat?.borderColor ?? color;
    const cat_name = cat?.name ?? item.categoryId;
    const ge_url = build_google_earth_url(item.lat, item.lon);

    this.el.style.setProperty("--card-accent", accent);
    this.el.innerHTML = "";

    const header = document.createElement("div");
    header.className = "card-header";

    const badge_wrap = document.createElement("div");
    badge_wrap.className = "card-badge";
    if (is_mark) {
      const pin_options = {
      markId: cat?.id ?? "stash",
      color,
      iconColor: cat?.iconColor ?? "#FFFFFF",
      shape: cat?.shape ?? "circle",
      filled: true,
      stale: is_mark_stale(item.verifiedAt),
      size: 32,
    };

      badge_wrap.appendChild(create_mark_pin_svg(pin_options));
    } else {
      const icon_options = {
      categoryId: cat?.id ?? "hub",
      color,
      iconColor: cat?.iconColor ?? null,
      borderColor: cat?.borderColor ?? null,
      filled: true,
      isUnderground: Boolean(item.isUnderground),
      isArchived: Boolean(item.isArchived),
      size: 34,
    };

      badge_wrap.appendChild(create_diamond_icon_svg(icon_options));
    }

    const title_wrap = document.createElement("div");
    title_wrap.className = "card-title-wrap";

    const cat_line = document.createElement("div");
    cat_line.className = "card-category";
    cat_line.style.color = accent;
    const base_cat_label =
      item.type === "territory"
        ? `${cat_name} · ТЕРРИТОРИЯ`
        : is_mark
          ? `МЕТКА · ${cat_name}`
          : cat_name;
    const flag_labels = [];
    if (!is_mark && item.isUnderground) {
      flag_labels.push("ПОДЗЕМНЫЙ");
    }
    if (!is_mark && item.isArchived) {
      flag_labels.push("АРХИВ");
    }
    cat_line.textContent = flag_labels.length
      ? `${base_cat_label} · ${flag_labels.join(" · ")}`
      : base_cat_label;

    const title_el = document.createElement("h2");
    title_el.className = "card-title";
    title_el.textContent = item.name;

    title_wrap.append(cat_line, title_el);

    const close_btn = document.createElement("button");
    close_btn.type = "button";
    close_btn.className = "card-close-btn";
    close_btn.dataset.action = "close";
    close_btn.setAttribute("aria-label", "Закрыть");
    close_btn.textContent = "×";

    header.append(badge_wrap, title_wrap, close_btn);
    this.el.appendChild(header);

    const body = document.createElement("div");
    body.className = "card-body";

    if (item.photoIds && item.photoIds.length > 0) {
      body.appendChild(this.#build_carousel(item.photoIds));
    }

    if (!is_mark) {
      const stats_wrap = document.createElement("div");
      stats_wrap.className = "card-stats";
      stats_wrap.append(this.#build_stat_row("security", "Охраняемость", item.security, accent), this.#build_stat_row("preservation", "Сохранность", item.preservation, accent), this.#build_stat_row("interest", "Интересность", item.interest, accent));
      body.appendChild(stats_wrap);
    }

    const meta_row = document.createElement("div");
    meta_row.className = "card-meta-row";

    const coords_btn = document.createElement("button");
    coords_btn.type = "button";
    coords_btn.className = "card-coords-link mono";
    coords_btn.dataset.action = "copy-coords";
    coords_btn.title = "Нажмите, чтобы скопировать координаты";
    coords_btn.textContent = `${item.lat.toFixed(5)}, ${item.lon.toFixed(5)}`;

    meta_row.appendChild(coords_btn);

    if (!is_mark) {
      const visit_el = document.createElement("span");
      visit_el.className = `card-visit ${item.visitedAt ? "is-visited" : "is-unvisited"}`;
      visit_el.textContent = format_visit_date(item.visitedAt);
      meta_row.appendChild(visit_el);
    } else {
      if (item.verifiedAt) {
        const stale = is_mark_stale(item.verifiedAt);
        const ver_el = document.createElement("span");
        ver_el.className = `card-visit ${stale ? "is-unvisited" : "is-visited"}`;
        ver_el.textContent = stale
          ? `Проверено: ${item.verifiedAt} (устарела)`
          : `Проверено: ${item.verifiedAt}`;
        meta_row.appendChild(ver_el);
      }
      if (item.azimuth !== null && item.azimuth !== undefined && Number.isFinite(item.azimuth)) {
        const az_el = document.createElement("span");
        az_el.className = "card-visit mono";
        az_el.textContent = `Азимут: ${Math.round(item.azimuth)}°`;
        meta_row.appendChild(az_el);
      }
    }

    body.appendChild(meta_row);

    if (item.type === "territory" && this.insideObjects.length > 0) {
      const children_block = document.createElement("div");
      children_block.className = "card-children";

      const children_label = document.createElement("div");
      children_label.className = "card-section-label";
      children_label.textContent = `Объекты на территории (${this.insideObjects.length})`;
      children_block.appendChild(children_label);

      const list = document.createElement("div");
      list.className = "card-children-list";
      for (const child of this.insideObjects) {
        const child_btn = document.createElement("button");
        child_btn.type = "button";
        child_btn.className = "child-chip";
        child_btn.dataset.childId = String(child.id);
        child_btn.textContent = child.name;
        list.appendChild(child_btn);
      }
      children_block.appendChild(list);
      body.appendChild(children_block);
    }

    if (item.description && item.description.trim().length > 0) {
      const desc_el = document.createElement("p");
      desc_el.className = "card-description";
      desc_el.textContent = item.description;
      body.appendChild(desc_el);
    }

    this.el.appendChild(body);

    const footer = document.createElement("div");
    footer.className = "card-actions";

    const delete_btn = document.createElement("button");
    delete_btn.type = "button";
    delete_btn.className = "card-btn card-btn-danger";
    delete_btn.dataset.action = "delete";
    delete_btn.textContent = "Удалить";

    const ge_btn = document.createElement("a");
    ge_btn.className = "card-btn card-btn-ghost";
    ge_btn.href = ge_url;
    ge_btn.target = "_blank";
    ge_btn.rel = "noopener noreferrer";
    ge_btn.textContent = "Открыть в GE";

    const edit_btn = document.createElement("button");
    edit_btn.type = "button";
    edit_btn.className = "card-btn card-btn-primary";
    edit_btn.dataset.action = "edit";
    edit_btn.textContent = "Изменить";

    footer.append(delete_btn, ge_btn, edit_btn);
    this.el.appendChild(footer);
  }


  #build_carousel(photo_ids) {
    const wrap = document.createElement("div");
    wrap.className = "card-carousel";

    const stage = document.createElement("div");
    stage.className = "carousel-stage";

    const img = document.createElement("img");
    img.className = "carousel-img";
    img.alt = this.item.name;
    img.loading = "lazy";
    img.decoding = "async";
    img.src = `/api/photos/${photo_ids[this.photoIndex]}?private=1`;
    img.draggable = false;
    stage.appendChild(img);

    if (this.onDeletePhoto) {
      const del_photo_btn = document.createElement("button");
      del_photo_btn.type = "button";
      del_photo_btn.className = "carousel-delete-btn";
      del_photo_btn.dataset.action = "photo-delete";
      del_photo_btn.title = "Удалить фото";
      del_photo_btn.setAttribute("aria-label", "Удалить фото");
      del_photo_btn.textContent = "×";
      stage.appendChild(del_photo_btn);
    }

    const counter = document.createElement("span");
    counter.className = "carousel-counter mono";
    counter.textContent = `${this.photoIndex + 1} / ${photo_ids.length}`;
    stage.appendChild(counter);

    if (photo_ids.length > 1) {
      const prev_btn = document.createElement("button");
      prev_btn.type = "button";
      prev_btn.className = "carousel-nav carousel-prev";
      prev_btn.dataset.action = "photo-prev";
      prev_btn.setAttribute("aria-label", "Предыдущее фото");
      prev_btn.textContent = "‹";

      const next_btn = document.createElement("button");
      next_btn.type = "button";
      next_btn.className = "carousel-nav carousel-next";
      next_btn.dataset.action = "photo-next";
      next_btn.setAttribute("aria-label", "Следующее фото");
      next_btn.textContent = "›";

      stage.append(prev_btn, next_btn);
    }

    wrap.appendChild(stage);

    if (photo_ids.length > 1) {
      const dots = document.createElement("div");
      dots.className = "carousel-dots";
      for (let i = 0; i < photo_ids.length; i++) {
        const dot = document.createElement("button");
        dot.type = "button";
        dot.className = `carousel-dot${i === this.photoIndex ? " is-active" : ""}`;
        dot.dataset.photoIdx = String(i);
        dot.setAttribute("aria-label", `Фото ${i + 1}`);
        dots.appendChild(dot);
      }
      wrap.appendChild(dots);
    }

    return wrap;
  }


  #build_stat_row(key, label, value, color) {
    const tooltips = STAT_TOOLTIPS[key] || {};
    const num_val = Number(value ?? 0);
    const row = document.createElement("div");
    row.className = "stat-row";

    const label_el = document.createElement("span");
    label_el.className = "stat-label";
    label_el.textContent = label;
    if (tooltips[num_val]) {
      label_el.title = `${num_val} — ${tooltips[num_val]}`;
    }

    const bars = document.createElement("div");
    bars.className = "stat-bars";
    bars.setAttribute("aria-label", `${label}: ${num_val} из 5`);
    if (num_val === 0 && tooltips[0]) {
      bars.title = `0 — ${tooltips[0]}`;
    }

    for (let i = 1; i <= 5; i++) {
      const seg = document.createElement("span");
      seg.className = `stat-seg${i <= num_val ? " is-filled" : ""}`;
      if (i <= num_val) {
        seg.style.backgroundColor = color;
      }
      if (tooltips[i]) {
        seg.title = `${i} — ${tooltips[i]}`;
      }
      bars.appendChild(seg);
    }

    row.append(label_el, bars);

    return row;
  }


  #step_photo(delta) {
    const total = this.item?.photoIds?.length ?? 0;
    if (total <= 1) {
      return;
    }
    const next = (this.photoIndex + delta + total) % total;
    this.#set_photo_index(next);
  }


  #set_photo_index(idx) {
    const photo_ids = this.item?.photoIds;
    if (!photo_ids || idx < 0 || idx >= photo_ids.length) {
      return;
    }
    this.photoIndex = idx;

    const img = this.el.querySelector(".carousel-img");
    const counter = this.el.querySelector(".carousel-counter");
    if (img) {
      img.src = `/api/photos/${photo_ids[idx]}?private=1`;
    }
    if (counter) {
      counter.textContent = `${idx + 1} / ${photo_ids.length}`;
    }

    const dots = this.el.querySelectorAll(".carousel-dot");
    dots.forEach((dot, i) => dot.classList.toggle("is-active", i === idx));
  }


  #render_route_content() {
    const route = this.route;
    const graph = analyze_route_graph(route.nodes, route.segments);
    const dist_str =
      graph.totalMeters >= 1000
        ? `${(graph.totalMeters / 1000).toFixed(2)} км`
        : `${Math.round(graph.totalMeters)} м`;

    this.el.style.setProperty("--card-accent", "#e04f44");
    this.el.innerHTML = "";

    const header = document.createElement("div");
    header.className = "card-header";

    const title_wrap = document.createElement("div");
    title_wrap.className = "card-title-wrap";

    const cat_line = document.createElement("div");
    cat_line.className = "card-category";
    cat_line.style.color = "#e04f44";
    cat_line.textContent = "МАРШРУТ";

    const title_el = document.createElement("h2");
    title_el.className = "card-title";
    title_el.textContent = route.name;

    title_wrap.append(cat_line, title_el);

    const close_btn = document.createElement("button");
    close_btn.type = "button";
    close_btn.className = "card-close-btn";
    close_btn.dataset.action = "close";
    close_btn.setAttribute("aria-label", "Закрыть");
    close_btn.textContent = "×";

    header.append(title_wrap, close_btn);
    this.el.appendChild(header);

    const body = document.createElement("div");
    body.className = "card-body";

    const meta_row = document.createElement("div");
    meta_row.className = "card-meta-row mono";
    meta_row.innerHTML = `
      <span>Длина: ${dist_str}</span>
      <span>Сегментов: ${route.segments.length}</span>
      <span>Концов: ${graph.endCount}</span>
    `;
    body.appendChild(meta_row);

    if (route.description && route.description.trim().length > 0) {
      const desc_el = document.createElement("p");
      desc_el.className = "card-description";
      desc_el.textContent = route.description;
      body.appendChild(desc_el);
    }

    this.el.appendChild(body);

    const footer = document.createElement("div");
    footer.className = "card-actions card-actions-2";

    const delete_btn = document.createElement("button");
    delete_btn.type = "button";
    delete_btn.className = "card-btn card-btn-danger";
    delete_btn.dataset.action = "delete";
    delete_btn.textContent = "Удалить";

    const edit_btn = document.createElement("button");
    edit_btn.type = "button";
    edit_btn.className = "card-btn card-btn-primary";
    edit_btn.dataset.action = "edit";
    edit_btn.textContent = "Изменить";

    footer.append(delete_btn, edit_btn);
    this.el.appendChild(footer);
  }


  #handle_action(action, btn) {
    switch (action) {
      case "close":
        this.onClose?.();
        break;
      case "photo-prev":
        this.#step_photo(-1);
        break;
      case "photo-next":
        this.#step_photo(1);
        break;
      case "photo-delete":
        if (this.item?.photoIds?.length) {
          if (btn.dataset.armed !== "1") {
            btn.dataset.armed = "1";
            btn.textContent = "Удалить?";
            btn.classList.add("is-armed");
            const on_timeout = () => {
              if (btn.isConnected && btn.dataset.armed === "1") {
                btn.dataset.armed = "0";
                btn.textContent = "×";
                btn.classList.remove("is-armed");
              }
            };

            setTimeout(on_timeout, 3000);
          } else {
            const photo_id = this.item.photoIds[this.photoIndex];
            this.onDeletePhoto?.(this.item, photo_id);
          }
        }
        break;
      case "copy-coords":
        if (this.item) {
          this.onCopyCoords?.(this.item);
        }
        break;
      case "edit-route-path":
        if (this.route) {
          this.onEditRoutePath?.(this.route);
        }
        break;
      case "edit":
        if (this.route) {
          this.onEditRoute?.(this.route);
        } else {
          this.onEdit?.(this.item);
        }
        break;
      case "delete":
        if (!this.deleteArmed) {
          this.deleteArmed = true;
          btn.textContent = "Точно?";
          btn.classList.add("is-armed");
          const on_timeout = () => {
            this.#disarm_delete();
          };

          this.deleteArmTimer = setTimeout(on_timeout, 3000);
        } else {
          const item = this.item;
          const route = this.route;
          this.#disarm_delete();
          if (route) {
            this.onDeleteRoute?.(route);
          } else {
            this.onDelete?.(item);
          }
        }
        break;
    }
  }


  #disarm_delete() {
    this.deleteArmed = false;
    if (this.deleteArmTimer) {
      clearTimeout(this.deleteArmTimer);
      this.deleteArmTimer = 0;
    }
    const btn = this.el.querySelector('[data-action="delete"]');
    if (btn) {
      btn.textContent = "Удалить";
      btn.classList.remove("is-armed");
    }
  }
}
