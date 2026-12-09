import { hasActiveFilters as has_active_filters } from "../utils/filters.js";
import { createDiamondIconSvg as create_diamond_icon_svg } from "./marker_layer.js";



export function render_filter_popover(filter_popover_el, filter_state, categories, on_change) {
  filter_popover_el.innerHTML = "";

  const layers_sec = document.createElement("div");
  const layers_head = document.createElement("div");
  layers_head.className = "filter-section-head";

  const layers_title = document.createElement("span");
  layers_title.className = "filter-section-title";
  layers_title.textContent = "Отображать";

  const reset_btn = document.createElement("button");
  reset_btn.type = "button";
  reset_btn.className = "filter-reset-btn";
  reset_btn.textContent = "Сбросить";
  reset_btn.hidden = !has_active_filters(filter_state);
  const handle_reset_click = () => {
    filter_state.types = { object: true, territory: true, mark: true, route: true };
    filter_state.status = {
      visited: true,
      unvisited: true,
      active: true,
      archived: true,
      surface: true,
      underground: true,
      freshMarks: true,
      staleMarks: true,
    };
    filter_state.hiddenCategories.clear();
    filter_state.hiddenStats.security.clear();
    filter_state.hiddenStats.preservation.clear();
    filter_state.hiddenStats.interest.clear();
    on_change();
  };

  reset_btn.addEventListener("click", handle_reset_click);

  layers_head.append(layers_title, reset_btn);
  layers_sec.appendChild(layers_head);

  const layers_grid = document.createElement("div");
  layers_grid.className = "filter-grid";

  const type_defs = [
    { key: "object", label: "Объекты" },
    { key: "territory", label: "Территории" },
    { key: "mark", label: "Метки" },
    { key: "route", label: "Маршруты" },
  ];

  for (const def of type_defs) {
    const on = filter_state.types[def.key] !== false;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `filter-chip filter-chip-neutral${on ? " is-on" : ""}`;
    chip.textContent = def.label;
    const handle_chip_click = () => {
      filter_state.types[def.key] = !on;
      on_change();
    };

    chip.addEventListener("click", handle_chip_click);
    layers_grid.appendChild(chip);
  }
  layers_sec.appendChild(layers_grid);
  filter_popover_el.appendChild(layers_sec);

  const status_sec = document.createElement("div");
  const status_head = document.createElement("div");
  status_head.className = "filter-section-head";
  const status_title = document.createElement("span");
  status_title.className = "filter-section-title";
  status_title.textContent = "Статус";
  status_head.appendChild(status_title);
  status_sec.appendChild(status_head);

  const status_grid = document.createElement("div");
  status_grid.className = "filter-grid";

  const status_defs = [
    { key: "visited", label: "Посещённые" },
    { key: "unvisited", label: "Непосещённые" },
    { key: "active", label: "Актуальные" },
    { key: "archived", label: "Архив" },
    { key: "surface", label: "Наземные" },
    { key: "underground", label: "Подземные" },
    { key: "freshMarks", label: "Свежие метки" },
    { key: "staleMarks", label: "Устаревшие метки" },
  ];

  for (const def of status_defs) {
    const on = filter_state.status[def.key] !== false;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = `filter-chip filter-chip-neutral${on ? " is-on" : ""}`;
    chip.textContent = def.label;
    const handle_chip_click = () => {
      filter_state.status[def.key] = !on;
      on_change();
    };

    chip.addEventListener("click", handle_chip_click);
    status_grid.appendChild(chip);
  }
  status_sec.appendChild(status_grid);
  filter_popover_el.appendChild(status_sec);

  const stats_sec = document.createElement("div");
  const stats_head = document.createElement("div");
  stats_head.className = "filter-section-head";
  const stats_title = document.createElement("span");
  stats_title.className = "filter-section-title";
  stats_title.textContent = "Характеристики";
  stats_head.appendChild(stats_title);
  stats_sec.appendChild(stats_head);

  const stat_rows = [
    { key: "security", label: "Охраняемость", values: [0, 1, 2, 3, 4, 5] },
    { key: "preservation", label: "Сохранность", values: [0, 1, 2, 3, 4, 5] },
    { key: "interest", label: "Интересность", values: [0, 1, 2, 3, 4, 5] },
  ];

  for (const row_def of stat_rows) {
    const row_el = document.createElement("div");
    row_el.className = "filter-stat-row";

    const lbl_el = document.createElement("span");
    lbl_el.className = "filter-stat-label";
    lbl_el.textContent = row_def.label;

    const chips_el = document.createElement("div");
    chips_el.className = "filter-stat-chips";

    const hidden_set = filter_state.hiddenStats[row_def.key];
    for (const val of row_def.values) {
      const on = !hidden_set.has(val);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `filter-chip filter-chip-neutral filter-stat-chip mono${on ? " is-on" : ""}`;
      chip.textContent = String(val);
      const handle_chip_click = () => {
        if (on) {
          hidden_set.add(val);
        } else {
          hidden_set.delete(val);
        }
        on_change();
      };

      chip.addEventListener("click", handle_chip_click);
      chips_el.appendChild(chip);
    }

    row_el.append(lbl_el, chips_el);
    stats_sec.appendChild(row_el);
  }
  filter_popover_el.appendChild(stats_sec);

  const cat_sec = document.createElement("div");
  const cat_head = document.createElement("div");
  cat_head.className = "filter-section-head";

  const cat_title = document.createElement("span");
  cat_title.className = "filter-section-title";
  cat_title.textContent = "Категории";
  cat_head.appendChild(cat_title);
  cat_sec.appendChild(cat_head);

  const cat_groups = new Map();
  for (const cat of categories) {
    const g_name = cat.group ?? "Прочее";
    if (!cat_groups.has(g_name)) {
      cat_groups.set(g_name, []);
    }
    cat_groups.get(g_name).push(cat);
  }

  for (const [g_name, group_cats] of cat_groups) {
    const group_wrap = document.createElement("div");
    group_wrap.className = "cat-group";

    const group_title = document.createElement("div");
    group_title.className = "cat-group-title";
    group_title.textContent = g_name;

    const cat_grid = document.createElement("div");
    cat_grid.className = "filter-grid";

    for (const cat of group_cats) {
      const on = !filter_state.hiddenCategories.has(cat.id);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `filter-chip${on ? " is-on" : ""}`;
      chip.style.setProperty("--chip-color", cat.borderColor ?? cat.color);
      if (cat.description) {
        chip.title = cat.description;
      }
      const icon_options = {
        categoryId: cat.id,
        color: cat.color,
        iconColor: cat.iconColor ?? null,
        borderColor: cat.borderColor ?? null,
        filled: on,
        size: 16,
      };

      chip.appendChild(create_diamond_icon_svg(icon_options));
      const lbl = document.createElement("span");
      lbl.textContent = cat.name;
      chip.appendChild(lbl);

      const handle_chip_click = () => {
        if (on) {
          filter_state.hiddenCategories.add(cat.id);
        } else {
          filter_state.hiddenCategories.delete(cat.id);
        }
        on_change();
      };

      chip.addEventListener("click", handle_chip_click);
      cat_grid.appendChild(chip);
    }

    group_wrap.append(group_title, cat_grid);
    cat_sec.appendChild(group_wrap);
  }
  filter_popover_el.appendChild(cat_sec);
}
