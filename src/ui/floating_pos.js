function position_floating_element(el, screen_x, screen_y, viewport_w, viewport_h, last_pos_key = "") {
  if (viewport_w <= 640) {
    if (last_pos_key !== "mobile") {
      el.style.transform = "";

      return "mobile";
    }

    return last_pos_key;
  }

  const card_w = el.offsetWidth || 372;
  const card_h = el.offsetHeight || 420;
  const pad = 14;
  const offset = 24;

  let x = screen_x + offset;
  if (x + card_w > viewport_w - pad) {
    x = screen_x - card_w - offset;
  }
  x = Math.max(pad, Math.min(viewport_w - card_w - pad, x));

  let y = screen_y - Math.round(card_h * 0.35);
  y = Math.max(pad, Math.min(viewport_h - card_h - pad, y));

  const rx = Math.round(x);
  const ry = Math.round(y);
  const key = `${rx},${ry}`;
  if (key !== last_pos_key) {
    el.style.transform = `translate3d(${rx}px, ${ry}px, 0)`;
  }

  return key;
}



export {
  position_floating_element as positionFloatingElement,
};
