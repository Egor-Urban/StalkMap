import { positionFloatingElement as position_floating_element } from "./floating_pos.js";



export class RouteModal {
  constructor({ element, onSave: on_save, onCancel: on_cancel }) {
    this.el = element;
    this.onSave = on_save;
    this.onCancel = on_cancel;
    this.saving = false;
    this.opened = false;
    this.lastPosKey = "";
    this.nodes = [];
    this.segments = [];
  }


  get isOpen() {
    return this.opened;
  }


  get anchorGeo() {
    if (!this.opened || this.nodes.length === 0) {
      return null;
    }

    return { lat: this.nodes[0].lat, lon: this.nodes[0].lon };
  }


  updatePosition(screen_x, screen_y, viewport_w, viewport_h) {
    if (!this.opened) {
      return;
    }
    this.lastPosKey = position_floating_element(this.el, screen_x, screen_y, viewport_w, viewport_h, this.lastPosKey);
  }


  getDraftValues() {
    if (!this.opened) {
      return null;
    }
    const name_input = this.el.querySelector("#route-field-name");
    const desc_input = this.el.querySelector("#route-field-desc");

    return {
      name: name_input?.value.trim() || this.route?.name || "Маршрут",
      description: desc_input?.value.trim() ?? "",
    };
  }


  open({ mode = "create", route = null, nodes = null, segments = null }) {
    this.mode = mode;
    this.routeId = route?.id ?? null;
    this.route = route;
    this.nodes = nodes ?? route?.nodes ?? [];
    this.segments = segments ?? route?.segments ?? [];
    this.saving = false;
    this.opened = true;
    this.lastPosKey = "";

    const title_text = mode === "edit" ? "Изменить маршрут" : "Сохранить маршрут";

    this.el.innerHTML = `
      <form class="modal-dialog" novalidate>
        <div class="modal-header">
          <h2 class="modal-title">${title_text}</h2>
          <button type="button" class="card-close-btn" data-close="1" aria-label="Закрыть">&times;</button>
        </div>

        <div class="modal-body">
          <label class="form-field">
            <span class="form-label">Название маршрута</span>
            <input id="route-field-name" class="form-input" type="text" required maxlength="120" placeholder="Например: Обход КПП через лес" />
          </label>

          ${
            mode === "edit"
              ? `<div class="form-territory-info">
                  <span>Сегменты, ветки и точки можно менять прямо на карте.</span>
                </div>`
              : ""
          }

          <label class="form-field">
            <span class="form-label">Описание</span>
            <textarea id="route-field-desc" class="form-input form-textarea" rows="3" placeholder="Ориентиры, особенности прохода..."></textarea>
          </label>
        </div>

        <div class="modal-footer">
          <span id="route-form-error" class="form-error" hidden></span>
          <div class="modal-actions">
            <button type="button" class="card-btn card-btn-ghost" data-close="1">Отмена</button>
            <button type="submit" id="btn-save-route" class="card-btn card-btn-primary">Сохранить</button>
          </div>
        </div>
      </form>
    `;

    const name_input = this.el.querySelector("#route-field-name");
    const desc_input = this.el.querySelector("#route-field-desc");
    name_input.value = route?.name ?? "";
    desc_input.value = route?.description ?? "";

    const visit_query_selector_alldataclose_entry = (node) => {
      const handle_node_click = () => {
        this.close();
        this.onCancel?.();
      };

      node.addEventListener("click", handle_node_click);
    };

    this.el.querySelectorAll("[data-close]").forEach(visit_query_selector_alldataclose_entry);

    const handle_query_selectorform_submit = async (e) => {
      e.preventDefault();
      if (this.saving) {
        return;
      }

      const name = name_input.value.trim();
      const description = desc_input.value.trim();
      if (!name) {
        const err_el = this.el.querySelector("#route-form-error");
        err_el.textContent = "Укажите название маршрута";
        err_el.hidden = false;
        name_input.focus();

        return;
      }

      this.saving = true;
      const save_btn = this.el.querySelector("#btn-save-route");
      save_btn.disabled = true;
      save_btn.textContent = "Сохранение...";

      try {
        const payload = {
          mode: this.mode,
          id: this.routeId,
          name,
          description,
          nodes: this.nodes,
          segments: this.segments,
        };

        await this.onSave(payload);
        this.close();
      } catch (err) {
        this.saving = false;
        save_btn.disabled = false;
        save_btn.textContent = "Сохранить";
        const err_el = this.el.querySelector("#route-form-error");
        err_el.textContent = err?.message ?? "Ошибка сохранения";
        err_el.hidden = false;
      }
    };

    this.el.querySelector("form").addEventListener("submit", handle_query_selectorform_submit);

    this.el.hidden = false;
    const is_touch_device =
      typeof window !== "undefined" &&
      (window.matchMedia?.("(pointer: coarse)")?.matches || window.innerWidth <= 640);
    if (!is_touch_device) {
      name_input.focus();
    }
  }


  close() {
    this.opened = false;
    this.el.hidden = true;
    this.el.innerHTML = "";
  }
}
