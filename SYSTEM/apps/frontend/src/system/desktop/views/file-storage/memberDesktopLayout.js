const sessionLayouts = new Map();
const STORAGE_PREFIX = "bonni.desktop.layout.v1";

export function desktopStorageKey(ownerKey, folderKey = "root") {
  if (ownerKey === undefined || ownerKey === null || String(ownerKey).trim() === "") return null;
  return `${STORAGE_PREFIX}:${encodeURIComponent(String(ownerKey))}:${encodeURIComponent(String(folderKey))}`;
}

export function normalizeDesktopOrder(savedOrder, itemIds) {
  const available = new Set(itemIds);
  const order = [];
  for (const id of Array.isArray(savedOrder) ? savedOrder : []) {
    if (typeof id === "string" && available.delete(id)) order.push(id);
  }
  for (const id of itemIds) {
    if (available.delete(id)) order.push(id);
  }
  return order;
}

export function moveDesktopItem(order, itemId, targetIndex) {
  const from = order.indexOf(itemId);
  const target = Math.max(0, Math.min(order.length - 1, targetIndex));
  if (from < 0 || from === target) return order;
  const next = [...order];
  next.splice(from, 1);
  next.splice(target, 0, itemId);
  return next;
}

export function readDesktopLayout(key) {
  if (!key) return { order: [], persistent: false };
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) || "null");
    const order = Array.isArray(stored) ? stored.filter((id) => typeof id === "string") : [];
    return { order: sessionLayouts.get(key) || order, persistent: true };
  } catch {
    return { order: sessionLayouts.get(key) || [], persistent: false };
  }
}

export function saveDesktopLayout(key, order) {
  if (!key) return false;
  // Only stable archive IDs are retained, never names, file contents or login tokens.
  sessionLayouts.set(key, [...order]);
  try {
    window.localStorage.setItem(key, JSON.stringify(order));
    return true;
  } catch {
    // Opaque Core sandboxes deliberately block localStorage. Keep the same safe
    // layout for this account/folder while the app remains open instead.
    return false;
  }
}
