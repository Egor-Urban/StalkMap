function is_mark_stale_date(verified_at) {
  if (!verified_at) {
    return false;
  }
  const ts = Date.parse(verified_at);
  if (!Number.isFinite(ts)) {
    return false;
  }

  return Date.now() - ts > 365 * 86400 * 1000;
}


function filter_visible_items(items, filter_state) {
  if (!filter_state) {
    return items;
  }
  const { types, hiddenCategories: hidden_categories, status, hiddenStats: hidden_stats } = filter_state;

  const matches_filter = (item) => {
    if (types && types[item.type] === false) {
      return false;
    }
    if (
      (item.type === "object" || item.type === "territory") &&
      hidden_categories?.has(item.categoryId)
    ) {
      return false;
    }

    if (item.type !== "mark" && hidden_stats) {
      if (hidden_stats.security?.has(item.security)) {
        return false;
      }
      if (hidden_stats.preservation?.has(item.preservation)) {
        return false;
      }
      if (hidden_stats.interest?.has(item.interest)) {
        return false;
      }
    }

    if (status) {
      if (item.type === "mark") {
        const stale = is_mark_stale_date(item.verifiedAt);
        if (stale && status.staleMarks === false) {
          return false;
        }
        if (!stale && status.freshMarks === false) {
          return false;
        }
      } else {
        const is_visited = Boolean(item.visitedAt);
        if (is_visited && status.visited === false) {
          return false;
        }
        if (!is_visited && status.unvisited === false) {
          return false;
        }

        const is_archived = Boolean(item.isArchived);
        if (is_archived && status.archived === false) {
          return false;
        }
        if (!is_archived && status.active === false) {
          return false;
        }

        const is_underground = Boolean(item.isUnderground);
        if (is_underground && status.underground === false) {
          return false;
        }
        if (!is_underground && status.surface === false) {
          return false;
        }
      }
    }

    return true;
  };

  return items.filter(matches_filter);
}


function filter_visible_routes(routes, filter_state) {
  if (!filter_state?.types) {
    return routes;
  }

  return filter_state.types.route === false ? [] : routes;
}


function has_active_filters(filter_state) {
  if (!filter_state) {
    return false;
  }
  const { types, hiddenCategories: hidden_categories, status, hiddenStats: hidden_stats } = filter_state;
  if (types && Object.values(types).some((v) => v === false)) {
    return true;
  }
  if (status && Object.values(status).some((v) => v === false)) {
    return true;
  }
  if (hidden_categories && hidden_categories.size > 0) {
    return true;
  }
  if (
    hidden_stats &&
    ((hidden_stats.security?.size ?? 0) > 0 ||
      (hidden_stats.preservation?.size ?? 0) > 0 ||
      (hidden_stats.interest?.size ?? 0) > 0)
  ) {
    return true;
  }

  return false;
}



export {
  filter_visible_items as filterVisibleItems,
  filter_visible_routes as filterVisibleRoutes,
  has_active_filters as hasActiveFilters,
};
