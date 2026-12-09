import { STAT_TOOLTIPS } from "../utils/format.js";
import { positionFloatingElement as position_floating_element } from "./floating_pos.js";
import { createDiamondIconSvg as create_diamond_icon_svg, createMarkPinSvg as create_mark_pin_svg } from "./marker_layer.js";



function today_iso_date() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");

  return `${y}-${m}-${day}`;
}


function split_iso_date(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? "").trim());
  if (!m) {
    return { day: "", month: "", year: "" };
  }

  return { day: m[3], month: m[2], year: m[1] };
}


function render_date_segmented_html(id, iso, disabled = false) {
  const { day, month, year } = split_iso_date(iso);
  const dis_attr = disabled ? "disabled" : "";

  return `
    <div id="${id}" class="date-segmented form-input mono${disabled ? " is-disabled" : ""}">
      <input type="text" inputmode="numeric" maxlength="2" class="date-seg date-seg-2" data-part="day" placeholder="ДД" value="${day}" aria-label="День" ${dis_attr} />
      <span class="date-sep">.</span>
      <input type="text" inputmode="numeric" maxlength="2" class="date-seg date-seg-2" data-part="month" placeholder="ММ" value="${month}" aria-label="Месяц" ${dis_attr} />
      <span class="date-sep">.</span>
      <input type="text" inputmode="numeric" maxlength="4" class="date-seg date-seg-4" data-part="year" placeholder="ГГГГ" value="${year}" aria-label="Год" ${dis_attr} />
    </div>
  `;
}


function clamp_pad_segment(part, raw) {
  const digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) {
    return "";
  }
  let num = Number(digits);
  if (part === "day") {
    num = Math.max(1, Math.min(31, num));

    return String(num).padStart(2, "0");
  }
  if (part === "month") {
    num = Math.max(1, Math.min(12, num));

    return String(num).padStart(2, "0");
  }
  if (digits.length === 2) {
    return `20${digits}`;
  }

  return digits.padStart(4, "0").slice(0, 4);
}


function read_date_segmented_value(container) {
  if (!container) {
    return "";
  }
  const day_raw = container.querySelector('[data-part="day"]')?.value ?? "";
  const month_raw = container.querySelector('[data-part="month"]')?.value ?? "";
  const year_raw = container.querySelector('[data-part="year"]')?.value ?? "";
  if (!day_raw.trim() || !month_raw.trim() || !year_raw.trim()) {
    return "";
  }
  const day = clamp_pad_segment("day", day_raw);
  const month = clamp_pad_segment("month", month_raw);
  const year = clamp_pad_segment("year", year_raw);
  if (!day || !month || year.length !== 4) {
    return "";
  }

  return `${year}-${month}-${day}`;
}


function set_date_segmented_disabled(container, disabled) {
  if (!container) {
    return;
  }
  container.classList.toggle("is-disabled", disabled);
  const visit_dateseg_entry = (inp) => {
    inp.disabled = disabled;
  };

  container.querySelectorAll(".date-seg").forEach(visit_dateseg_entry);
}


function bind_date_segmented(container) {
  if (!container) {
    return;
  }
  const day_el = container.querySelector('[data-part="day"]');
  const month_el = container.querySelector('[data-part="month"]');
  const year_el = container.querySelector('[data-part="year"]');
  const order = [day_el, month_el, year_el];

  const visit_order_entry = (inp, idx) => {
    if (!inp) {
      return;
    }
    const part = inp.dataset.part;
    const max_len = part === "year" ? 4 : 2;
    const next_el = order[idx + 1] ?? null;
    const prev_el = order[idx - 1] ?? null;

    const handle_inp_focus = () => {
      inp.select();
    };

    inp.addEventListener("focus", handle_inp_focus);

    const handle_inp_input = () => {
      const cleaned = inp.value.replace(/\D/g, "").slice(0, max_len);
      if (inp.value !== cleaned) {
        inp.value = cleaned;
      }
      if ((part === "day" || part === "month") && cleaned.length === 2 && next_el) {
        next_el.focus();
        next_el.select();
      }
    };

    inp.addEventListener("input", handle_inp_input);

    const handle_inp_keydown = (e) => {
      if (e.key === "Enter" || e.key === "." || e.key === "/") {
        e.preventDefault();
        if (inp.value.length === 1 && (part === "day" || part === "month")) {
          inp.value = clamp_pad_segment(part, inp.value);
        }
        if (next_el) {
          next_el.focus();
          next_el.select();
        } else {
          inp.blur();
        }

        return;
      }
      if (e.key === "Backspace" && inp.value.length === 0 && prev_el) {
        e.preventDefault();
        prev_el.focus();
        prev_el.select();

        return;
      }
      if (
        e.key === "ArrowRight" &&
        next_el &&
        inp.selectionStart === inp.value.length &&
        inp.selectionEnd === inp.value.length
      ) {
        e.preventDefault();
        next_el.focus();
        next_el.select();

        return;
      }
      if (
        e.key === "ArrowLeft" &&
        prev_el &&
        inp.selectionStart === 0 &&
        inp.selectionEnd === 0
      ) {
        e.preventDefault();
        prev_el.focus();
        prev_el.select();
      }
    };

    inp.addEventListener("keydown", handle_inp_keydown);

    const handle_inp_blur = () => {
      if (inp.value.trim()) {
        inp.value = clamp_pad_segment(part, inp.value);
      }
    };

    inp.addEventListener("blur", handle_inp_blur);
  };

  order.forEach(visit_order_entry);
}



async function compress_image_file(file, max_dim = 1280, quality = 0.78) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bitmap = await createImageBitmap(file);
  }
  try {
    const scale = Math.min(1, max_dim / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0, w, h);

    let mime_type = "image/webp";
    let data_url = canvas.toDataURL(mime_type, quality);
    if (!data_url.startsWith("data:image/webp")) {
      mime_type = "image/jpeg";
      data_url = canvas.toDataURL(mime_type, quality);
    }
    canvas.width = 0;
    canvas.height = 0;

    return {
      mimeType: mime_type,
      data: data_url,
      previewUrl: data_url,
    };
  } finally {
    bitmap.close();
  }
}



export class ItemModal {
  constructor({ element, onSave: on_save, onCancel: on_cancel, onRedrawTerritory: on_redraw_territory }) {
    this.el = element;
    this.onSave = on_save;
    this.onCancel = on_cancel;
    this.onRedrawTerritory = on_redraw_territory;

    this.mode = "create";
    this.itemType = "object";
    this.editingId = null;
    this.categories = [];
    this.coords = { lat: 0, lon: 0 };
    this.polygon = null;

    this.keepPhotoIds = [];
    this.newPhotos = [];
    this.stats = { security: 3, preservation: 3, interest: 3 };
    this.selectedCategoryId = "hub";
    this.saving = false;
    this.opened = false;
    this.lastPosKey = "";
  }


  get isOpen() {
    return this.opened;
  }


  get anchorGeo() {
    if (!this.opened) {
      return null;
    }
    if (this.itemType === "territory" && this.polygon?.length) {
      return {
        lat: this.coords.lat || this.polygon[0][0],
        lon: this.coords.lon || this.polygon[0][1],
      };
    }

    return this.coords;
  }


  setPolygon(polygon) {
    this.polygon = polygon;
  }


  updatePosition(screen_x, screen_y, viewport_w, viewport_h) {
    if (!this.opened) {
      return;
    }
    this.lastPosKey = position_floating_element(this.el, screen_x, screen_y, viewport_w, viewport_h, this.lastPosKey);
  }


  open(options) {
    const {
      mode,
      type,
      categories,
      item = null,
      lat = 0,
      lon = 0,
      polygon = null,
    } = options;

    this.mode = mode;
    this.itemType = item?.type ?? type;
    this.editingId = item?.id ?? null;
    this.categories = categories;
    this.coords = {
      lat: item?.lat ?? lat,
      lon: item?.lon ?? lon,
    };
    this.polygon = polygon ?? item?.polygon ?? null;
    this.keepPhotoIds = item?.photoIds ? [...item.photoIds] : [];
    this.newPhotos = [];
    this.stats = {
      security: item?.security ?? 3,
      preservation: item?.preservation ?? 3,
      interest: item?.interest ?? 3,
    };
    this.selectedCategoryId = item?.categoryId ?? categories[0]?.id ?? "hub";
    this.saving = false;
    this.opened = true;
    this.lastPosKey = "";

    this.#render(item);
    this.el.hidden = false;

    const is_touch_device =
      typeof window !== "undefined" &&
      (window.matchMedia?.("(pointer: coarse)")?.matches || window.innerWidth <= 640);
    if (!is_touch_device) {
      this.el.querySelector("#field-name")?.focus();
    }
  }


  close() {
    this.opened = false;
    this.el.hidden = true;
    this.el.innerHTML = "";
    this.newPhotos = [];
  }


  #render(item) {
    const is_territory = this.itemType === "territory";
    const is_mark = this.itemType === "mark";
    const title_text =
      this.mode === "edit"
        ? is_territory
          ? "Изменить территорию"
          : is_mark
            ? "Изменить метку"
            : "Изменить объект"
        : is_territory
          ? "Новая территория"
          : is_mark
            ? "Новая метка"
            : "Новый объект";

    const is_visited = this.mode === "create" ? true : Boolean(item?.visitedAt);
    const visit_date_val = item?.visitedAt ?? today_iso_date();
    const verified_date_val = item?.verifiedAt ?? today_iso_date();
    const selected_mark_def = is_mark
      ? this.categories.find((c) => c.id === this.selectedCategoryId)
      : null;
    const show_azimuth = Boolean(selected_mark_def?.hasAzimuth || item?.azimuth != null);
    const azimuth_val = item?.azimuth != null ? String(Math.round(item.azimuth)) : "";

    this.el.innerHTML = `
      <form class="modal-dialog" novalidate>
        <div class="modal-header">
          <h2 class="modal-title">${title_text}</h2>
          <button type="button" class="card-close-btn" data-close="1" aria-label="Закрыть">&times;</button>
        </div>

        <div class="modal-body">
          <label class="form-field">
            <span class="form-label">Название</span>
            <input id="field-name" class="form-input" type="text" ${is_mark ? "" : "required"} maxlength="120" placeholder="${is_mark ? "Необязательно (подставится тип метки)" : "Например: Химический завод"}" />
          </label>

          <div class="form-field">
            <span class="form-label">${is_mark ? "Тип метки" : "Категория"}</span>
            <div id="category-picker" class="category-picker"></div>
          </div>

          ${
            is_mark
              ? `<div class="form-row-2">
                   <div class="form-field">
                     <span class="form-label">Дата проверки</span>
                     ${render_date_segmented_html("field-verified-at", verified_date_val, false)}
                   </div>
                   <label id="azimuth-field-wrap" class="form-field" ${show_azimuth ? "" : "hidden"}>
                     <span class="form-label">Азимут обзора (°)</span>
                     <input id="field-azimuth" class="form-input mono" type="number" min="0" max="359" step="1" placeholder="0–359" value="${azimuth_val}" />
                   </label>
                 </div>`
              : `<div class="form-stats" id="form-stats"></div>
                 <div class="form-row-2">
                   <label class="form-check">
                     <input id="field-visited-toggle" type="checkbox" ${is_visited ? "checked" : ""} />
                     <span>Объект посещён</span>
                   </label>
                   ${render_date_segmented_html("field-visited-date", visit_date_val, !is_visited)}
                 </div>
                 <div class="form-flags-row">
                   <label class="toggle-check">
                     <input id="field-underground" type="checkbox" ${item?.isUnderground ? "checked" : ""} />
                     <span>Подземность</span>
                   </label>
                   <label class="toggle-check">
                     <input id="field-archived" type="checkbox" ${item?.isArchived ? "checked" : ""} />
                     <span>Архив</span>
                   </label>
                 </div>`
          }

          ${
            is_territory
              ? `<div class="form-territory-info">
                  <span class="mono">Вершин полигона: ${this.polygon?.length ?? 0}</span>
                  ${
                    this.mode === "edit"
                      ? `<button type="button" id="btn-redraw-poly" class="card-btn card-btn-ghost">Перерисовать границы</button>`
                      : ""
                  }
                </div>`
              : `<div class="form-row-2">
                  <label class="form-field">
                    <span class="form-label">Широта</span>
                    <input id="field-lat" class="form-input mono" type="number" step="any" value="${this.coords.lat.toFixed(6)}" required />
                  </label>
                  <label class="form-field">
                    <span class="form-label">Долгота</span>
                    <input id="field-lon" class="form-input mono" type="number" step="any" value="${this.coords.lon.toFixed(6)}" required />
                  </label>
                </div>`
          }

          <div class="form-field">
            <span class="form-label">Фотографии</span>
            <div class="photo-uploader">
              <label class="upload-trigger">
                <input id="field-photos" type="file" accept="image/*" multiple hidden />
                + Добавить фото
              </label>
              <div id="photo-thumbs" class="photo-thumbs"></div>
            </div>
          </div>

          <label class="form-field">
            <span class="form-label">Описание</span>
            <textarea id="field-desc" class="form-input form-textarea" rows="6" placeholder="Заметки, подходы, особенности..."></textarea>
          </label>
        </div>

        <div class="modal-footer">
          <span id="form-error" class="form-error" hidden></span>
          <div class="modal-actions">
            <button type="button" class="card-btn card-btn-ghost" data-close="1">Отмена</button>
            <button type="submit" id="btn-save-item" class="card-btn card-btn-primary">Сохранить</button>
          </div>
        </div>
      </form>
    `;

    const name_input = this.el.querySelector("#field-name");
    const desc_input = this.el.querySelector("#field-desc");
    name_input.value = item?.name ?? "";
    desc_input.value = item?.description ?? "";

    this.#render_category_picker();
    this.#render_stat_pickers();
    this.#render_photo_thumbs();

    const visit_query_selector_alldataclose_entry = (node) => {
      const handle_node_click = () => {
        this.close();
        this.onCancel?.();
      };

      node.addEventListener("click", handle_node_click);
    };

    this.el.querySelectorAll("[data-close]").forEach(visit_query_selector_alldataclose_entry);

    const visited_toggle = this.el.querySelector("#field-visited-toggle");
    const visited_date = this.el.querySelector("#field-visited-date");
    const verified_date = this.el.querySelector("#field-verified-at");
    bind_date_segmented(visited_date);
    bind_date_segmented(verified_date);

    if (visited_toggle && visited_date) {
      const handle_visited_toggle_change = () => {
        set_date_segmented_disabled(visited_date, !visited_toggle.checked);
        if (visited_toggle.checked && !read_date_segmented_value(visited_date)) {
          const { day, month, year } = split_iso_date(today_iso_date());
          const d_el = visited_date.querySelector('[data-part="day"]');
          const m_el = visited_date.querySelector('[data-part="month"]');
          const y_el = visited_date.querySelector('[data-part="year"]');
          if (d_el) {
            d_el.value = day;
          }
          if (m_el) {
            m_el.value = month;
          }
          if (y_el) {
            y_el.value = year;
          }
        }
      };

      visited_toggle.addEventListener("change", handle_visited_toggle_change);
    }

    const redraw_btn = this.el.querySelector("#btn-redraw-poly");
    if (redraw_btn) {
      const handle_redraw_click = () => {
        const draft_form = this.#collect_form_values();
        this.close();
        if (this.onRedrawTerritory != null) {
          const draft = {
            id: this.editingId,
            keepPhotoIds: this.keepPhotoIds,
            newPhotos: this.newPhotos,
            ...draft_form,
          };

          this.onRedrawTerritory(draft);
        }
      };

      redraw_btn.addEventListener("click", handle_redraw_click);
    }

    const file_input = this.el.querySelector("#field-photos");
    const handle_file_input_change = async () => {
      const files = Array.from(file_input.files ?? []);
      file_input.value = "";
      for (const file of files) {
        try {
          const compressed = await compress_image_file(file);
          this.newPhotos.push(compressed);
          this.#render_photo_thumbs();
        } catch {
        }
      }
    };

    file_input.addEventListener("change", handle_file_input_change);

    const form = this.el.querySelector("form");
    const handle_form_submit = async (e) => {
      e.preventDefault();
      if (this.saving) {
        return;
      }

      const values = this.#collect_form_values();
      if (!values.name) {
        this.#show_error("Укажите название");
        name_input.focus();

        return;
      }

      if (!is_territory && (!Number.isFinite(values.lat) || !Number.isFinite(values.lon))) {
        this.#show_error("Некорректные координаты");

        return;
      }

      this.saving = true;
      const save_btn = this.el.querySelector("#btn-save-item");
      save_btn.disabled = true;
      save_btn.textContent = "Сохранение...";

      try {
        const photo_payload = (photo) => ({ mimeType: photo.mimeType, data: photo.data });
        const payload = {
          mode: this.mode,
          id: this.editingId,
          type: this.itemType,
          ...values,
          polygon: this.polygon,
          keepPhotoIds: this.keepPhotoIds,
          newPhotos: this.newPhotos.map(photo_payload),
        };

        await this.onSave(payload);
        this.close();
      } catch (err) {
        this.saving = false;
        save_btn.disabled = false;
        save_btn.textContent = "Сохранить";
        this.#show_error(err?.message ?? "Ошибка сохранения");
      }
    };

    form.addEventListener("submit", handle_form_submit);
  }


  #render_category_picker() {
    const picker = this.el.querySelector("#category-picker");
    picker.innerHTML = "";
    const is_mark = this.itemType === "mark";

    const render_chip = (cat) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `cat-chip${cat.id === this.selectedCategoryId ? " is-selected" : ""}`;
      btn.style.setProperty("--chip-color", cat.borderColor ?? cat.color);
      if (cat.description) {
        btn.title = cat.description;
      }

      if (is_mark) {
        const pin_options = {
        markId: cat.id,
        color: cat.color,
        iconColor: cat.iconColor ?? "#FFFFFF",
        shape: cat.shape ?? "circle",
        filled: cat.id === this.selectedCategoryId,
        size: 20,
      };

        btn.appendChild(create_mark_pin_svg(pin_options));
      } else {
        const icon_options = {
        categoryId: cat.id,
        color: cat.color,
        iconColor: cat.iconColor ?? null,
        borderColor: cat.borderColor ?? null,
        filled: cat.id === this.selectedCategoryId,
        size: 20,
      };

        btn.appendChild(create_diamond_icon_svg(icon_options));
      }

      const label = document.createElement("span");
      label.textContent = cat.name;
      btn.appendChild(label);

      const handle_btn_click = () => {
        this.selectedCategoryId = cat.id;
        this.#render_category_picker();
        this.#render_stat_pickers();
        if (is_mark) {
          const az_wrap = this.el.querySelector("#azimuth-field-wrap");
          const az_input = this.el.querySelector("#field-azimuth");
          if (az_wrap) {
            const should_show = Boolean(cat.hasAzimuth || (az_input && az_input.value !== ""));
            az_wrap.hidden = !should_show;
          }
        }
      };

      btn.addEventListener("click", handle_btn_click);

      return btn;
    };

    const has_groups = this.categories.some((c) => Boolean(c.group));
    if (has_groups) {
      const groups = new Map();
      for (const cat of this.categories) {
        const g_name = cat.group ?? "Прочее";
        if (!groups.has(g_name)) {
          groups.set(g_name, []);
        }
        groups.get(g_name).push(cat);
      }
      for (const [g_name, items] of groups) {
        const group_el = document.createElement("div");
        group_el.className = "cat-group";

        const title_el = document.createElement("div");
        title_el.className = "cat-group-title";
        if (is_mark) {
          title_el.style.color = items[0]?.color ?? "#9ca3af";
        }
        title_el.textContent = g_name;

        const grid_el = document.createElement("div");
        grid_el.className = "cat-group-grid";
        for (const cat of items) {
          grid_el.appendChild(render_chip(cat));
        }

        group_el.append(title_el, grid_el);
        picker.appendChild(group_el);
      }
    } else {
      for (const cat of this.categories) {
        picker.appendChild(render_chip(cat));
      }
    }
  }


  #render_stat_pickers() {
    const container = this.el.querySelector("#form-stats");
    if (!container) {
      return;
    }
    container.innerHTML = "";
    const cat = this.categories.find((c) => c.id === this.selectedCategoryId);
    const color = cat?.borderColor ?? cat?.color ?? "#f0aa14";

    const defs = [
      { key: "security", label: "Охраняемость", allowZero: true },
      { key: "preservation", label: "Сохранность", allowZero: true },
      { key: "interest", label: "Интересность", allowZero: true },
    ];

    for (const def of defs) {
      const tooltips = STAT_TOOLTIPS[def.key] || {};
      const row = document.createElement("div");
      row.className = "stat-row";

      const label_el = document.createElement("span");
      label_el.className = "stat-label";
      label_el.textContent = def.label;
      const current_val = Number(this.stats[def.key] ?? 0);
      if (tooltips[current_val]) {
        label_el.title = `${current_val} — ${tooltips[current_val]}`;
      }

      const bars = document.createElement("div");
      bars.className = "stat-bars stat-bars-interactive";

      const zero_btn = document.createElement("button");
      zero_btn.type = "button";
      zero_btn.className = `stat-zero-btn${current_val === 0 ? " is-active" : ""}`;
      zero_btn.textContent = "0";
      if (tooltips[0]) {
        zero_btn.title = `0 — ${tooltips[0]}`;
      }
      zero_btn.setAttribute("aria-label", `${def.label}: 0${tooltips[0] ? ` (${tooltips[0]})` : ""}`);
      const handle_zero_click = () => {
        this.stats[def.key] = 0;
        this.#render_stat_pickers();
      };

      zero_btn.addEventListener("click", handle_zero_click);
      bars.appendChild(zero_btn);

      for (let i = 1; i <= 5; i++) {
        const seg = document.createElement("button");
        seg.type = "button";
        seg.className = `stat-seg${i <= current_val ? " is-filled" : ""}`;
        if (i <= current_val) {
          seg.style.backgroundColor = color;
        }
        if (tooltips[i]) {
          seg.title = `${i} — ${tooltips[i]}`;
        }
        seg.setAttribute("aria-label", `${def.label}: ${i}${tooltips[i] ? ` (${tooltips[i]})` : ""}`);
        const handle_seg_click = () => {
          if (def.allowZero && i === 1 && this.stats[def.key] === 1) {
            this.stats[def.key] = 0;
          } else {
            this.stats[def.key] = i;
          }
          this.#render_stat_pickers();
        };

        seg.addEventListener("click", handle_seg_click);
        bars.appendChild(seg);
      }

      row.append(label_el, bars);
      container.appendChild(row);
    }
  }


  #render_photo_thumbs() {
    const container = this.el.querySelector("#photo-thumbs");
    container.innerHTML = "";

    const visit_keep_photo_ids_entry = (photo_id, idx) => {
      const remove_photo = () => {
        this.keepPhotoIds.splice(idx, 1);
        this.#render_photo_thumbs();
      };

      const thumb = this.#make_thumb(`/api/photos/${photo_id}?private=1`, remove_photo);
      container.appendChild(thumb);
    };

    this.keepPhotoIds.forEach(visit_keep_photo_ids_entry);

    const visit_new_photos_entry = (photo, idx) => {
      const remove_photo = () => {
        this.newPhotos.splice(idx, 1);
        this.#render_photo_thumbs();
      };

      const thumb = this.#make_thumb(photo.previewUrl, remove_photo);
      container.appendChild(thumb);
    };

    this.newPhotos.forEach(visit_new_photos_entry);
  }


  #make_thumb(src, on_remove) {
    const wrap = document.createElement("div");
    wrap.className = "photo-thumb";

    const img = document.createElement("img");
    img.src = src;
    img.alt = "";

    const remove_btn = document.createElement("button");
    remove_btn.type = "button";
    remove_btn.className = "photo-thumb-remove";
    remove_btn.textContent = "×";
    remove_btn.setAttribute("aria-label", "Удалить фото");
    remove_btn.addEventListener("click", on_remove);

    wrap.append(img, remove_btn);

    return wrap;
  }


  #collect_form_values() {
    let name = this.el.querySelector("#field-name").value.trim();
    if (!name && this.itemType === "mark") {
      const mark_def = this.categories.find((c) => c.id === this.selectedCategoryId);
      name = mark_def?.name ?? "Метка";
    }
    const visited_toggle = this.el.querySelector("#field-visited-toggle");
    const visited_date = this.el.querySelector("#field-visited-date");
    const visited = visited_toggle ? visited_toggle.checked : false;
    const underground_toggle = this.el.querySelector("#field-underground");
    const archived_toggle = this.el.querySelector("#field-archived");
    const verified_at_input = this.el.querySelector("#field-verified-at");
    const azimuth_input = this.el.querySelector("#field-azimuth");
    const description = this.el.querySelector("#field-desc").value.trim();
    const lat_input = this.el.querySelector("#field-lat");
    const lon_input = this.el.querySelector("#field-lon");

    const raw_azimuth = azimuth_input?.value?.trim() ?? "";
    const azimuth =
      raw_azimuth !== "" && Number.isFinite(Number(raw_azimuth))
        ? ((Number(raw_azimuth) % 360) + 360) % 360
        : null;

    return {
      name,
      categoryId: this.selectedCategoryId,
      security: this.stats.security,
      preservation: this.stats.preservation,
      interest: this.stats.interest,
      visitedAt: visited ? (read_date_segmented_value(visited_date) || today_iso_date()) : null,
      isUnderground: underground_toggle ? underground_toggle.checked : false,
      isArchived: archived_toggle ? archived_toggle.checked : false,
      verifiedAt: this.itemType === "mark" ? (read_date_segmented_value(verified_at_input) || null) : null,
      azimuth: this.itemType === "mark" ? azimuth : null,
      description,
      lat: lat_input ? Number(lat_input.value) : this.coords.lat,
      lon: lon_input ? Number(lon_input.value) : this.coords.lon,
    };
  }


  #show_error(msg) {
    const err_el = this.el.querySelector("#form-error");
    err_el.textContent = msg;
    err_el.hidden = false;
  }
}
