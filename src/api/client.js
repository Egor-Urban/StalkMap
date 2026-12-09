let active_map_user_id = null;
let pending_changes = 0;



export function has_pending_changes() {
  return pending_changes > 0;
}


async function request_api(url, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (active_map_user_id !== null && url.startsWith("/api/")) {
    headers["X-Map-User-Id"] = String(active_map_user_id);
  }
  const is_change = ["POST", "PUT", "DELETE", "PATCH"].includes(options.method);
  let response;
  if (is_change) {
    pending_changes += 1;
  }
  try {
    response = await fetch(url, { ...options, headers });
  } finally {
    if (is_change) {
      pending_changes -= 1;
    }
  }
  if (response.status === 401 && typeof window !== "undefined") {
    window.location.replace("/login");
    throw new Error("Требуется авторизация");
  }

  return response;
}



function set_active_map_user_id(user_id) {
  active_map_user_id = user_id ? Number(user_id) : null;
}


function get_active_map_user_id() {
  return active_map_user_id;
}


async function fetch_auth_me() {
  const response = await request_api("/api/auth/me", { cache: "no-store" });
  if (!response.ok) {
    throw new Error("Не удалось проверить сессию");
  }

  return response.json();
}


async function fetch_admin_users() {
  const response = await request_api("/api/admin/users", { cache: "no-store" });
  if (!response.ok) {
    throw new Error("Не удалось загрузить пользователей");
  }
  const data = await response.json();

  return data.users ?? [];
}


export async function logout() {
  const response = await fetch("/api/logout", { method: "POST" });
  if (!response.ok) {
    throw new Error("Не удалось выйти. Повторите попытку.");
  }
  if (typeof window !== "undefined") {
    window.location.replace("/login");
  }
}


async function fetch_categories() {
  const response = await request_api("/data/categories.json", { cache: "no-cache" });
  if (!response.ok) {
    throw new Error("Не удалось загрузить категории");
  }
  const data = await response.json();

  return data.categories ?? [];
}


async function fetch_marks() {
  const response = await request_api("/data/marks.json", { cache: "no-cache" });
  if (!response.ok) {
    throw new Error("Не удалось загрузить типы меток");
  }
  const data = await response.json();

  return data.marks ?? [];
}


async function fetch_routes_config() {
  const response = await request_api("/data/routes.json", { cache: "no-cache" });
  if (!response.ok) {
    throw new Error("Не удалось загрузить типы маршрутов");
  }

  return response.json();
}


async function fetch_items(user_id = null, on_page = null) {
  const entries = [];
  let cursor = Number.MAX_SAFE_INTEGER;
  const owner_id = user_id ?? active_map_user_id;
  while (cursor !== null) {
    const params = new URLSearchParams({ cursor: String(cursor) });
    if (owner_id !== null) {
      params.set("userId", String(owner_id));
    }
    const response = await request_api(`/api/items?${params}`, { cache: "no-store" });
    if (!response.ok) {
      throw new Error("Не удалось загрузить данные карты");
    }
    const data = await response.json();
    entries.push(...data.items);
    cursor = data.nextCursor;
    if (on_page) {
      on_page([...entries]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return entries;
}


async function create_item(payload) {
  const request_options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };

  const response = await request_api("/api/items", request_options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Ошибка создания");
  }

  return data.item;
}


async function update_item(id, payload) {
  const request_options = {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };

  const response = await request_api(`/api/items/${id}`, request_options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Ошибка обновления");
  }

  return data.item;
}


async function delete_item(id) {
  const response = await request_api(`/api/items/${id}`, { method: "DELETE" });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Ошибка удаления");
  }

  return true;
}


async function fetch_routes(user_id = null, on_page = null) {
  const entries = [];
  let cursor = Number.MAX_SAFE_INTEGER;
  const owner_id = user_id ?? active_map_user_id;
  while (cursor !== null) {
    const params = new URLSearchParams({ cursor: String(cursor) });
    if (owner_id !== null) {
      params.set("userId", String(owner_id));
    }
    const response = await request_api(`/api/routes?${params}`, { cache: "no-store" });
    if (!response.ok) {
      throw new Error("Не удалось загрузить данные карты");
    }
    const data = await response.json();
    entries.push(...data.routes);
    cursor = data.nextCursor;
    if (on_page) {
      on_page([...entries]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  return entries;
}


async function create_route(payload) {
  const request_options = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };

  const response = await request_api("/api/routes", request_options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Ошибка создания маршрута");
  }

  return data.route;
}


async function update_route(id, payload) {
  const request_options = {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };

  const response = await request_api(`/api/routes/${id}`, request_options);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Ошибка обновления маршрута");
  }

  return data.route;
}


async function delete_route(id) {
  const response = await request_api(`/api/routes/${id}`, { method: "DELETE" });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Ошибка удаления маршрута");
  }

  return true;
}



export {
  set_active_map_user_id as setActiveMapUserId,
  get_active_map_user_id as getActiveMapUserId,
  fetch_auth_me as fetchAuthMe,
  fetch_admin_users as fetchAdminUsers,
  fetch_categories as fetchCategories,
  fetch_marks as fetchMarks,
  fetch_routes_config as fetchRoutesConfig,
  fetch_items as fetchItems,
  create_item as createItem,
  update_item as updateItem,
  delete_item as deleteItem,
  fetch_routes as fetchRoutes,
  create_route as createRoute,
  update_route as updateRoute,
  delete_route as deleteRoute,
};
