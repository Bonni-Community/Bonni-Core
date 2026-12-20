/** Display and interaction choices only. Never store file paths, tokens or grants. */
export const DEFAULT_DESKTOP_PREFERENCES = Object.freeze({
  folderMode: "same",
  openMode: "double",
  pathSeparator: "/",
  showFolderTree: true,
  viewMode: "tiles",
  iconSize: "small",
  taskbarHeight: 36,
  taskbarLabels: true,
  locale: "de-DE",
});

const PREFIX = "bonni.desktop.preferences.v1";
const sessionPreferences = new Map();
const ALLOWED_HEIGHTS = new Set([32, 36, 40]);

export function normalizeDesktopPreferences(value) {
  const input = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    folderMode: input.folderMode === "new" ? "new" : "same",
    openMode: input.openMode === "single" ? "single" : "double",
    pathSeparator: input.pathSeparator === "\\" ? "\\" : "/",
    showFolderTree: typeof input.showFolderTree === "boolean" ? input.showFolderTree : true,
    viewMode: ["details", "list", "tiles"].includes(input.viewMode) ? input.viewMode : "tiles",
    iconSize: input.iconSize === "medium" ? "medium" : "small",
    taskbarHeight: ALLOWED_HEIGHTS.has(input.taskbarHeight) ? input.taskbarHeight : 36,
    taskbarLabels: typeof input.taskbarLabels === "boolean" ? input.taskbarLabels : true,
    locale: input.locale === "en-GB" ? "en-GB" : "de-DE",
  };
}

export function desktopPreferencesKey(ownerKey) {
  if (typeof ownerKey !== "string" || !ownerKey.trim() || ownerKey.length > 2000) return null;
  return `${PREFIX}:${encodeURIComponent(ownerKey)}`;
}

function browserStorage() {
  try { return globalThis.window?.localStorage ?? null; } catch { return null; }
}

export function readDesktopPreferences(ownerKey, storage = browserStorage()) {
  const key = desktopPreferencesKey(ownerKey);
  if (!key) return { preferences: { ...DEFAULT_DESKTOP_PREFERENCES }, persistent: false };
  try {
    if (!storage) throw new Error("Storage unavailable");
    const raw = storage.getItem(key);
    if (raw === null) return { preferences: { ...DEFAULT_DESKTOP_PREFERENCES }, persistent: true };
    if (typeof raw !== "string" || raw.length > 16384) throw new Error("Invalid preferences");
    const record = JSON.parse(raw);
    if (record?.version !== 1) throw new Error("Unsupported preferences");
    return { preferences: normalizeDesktopPreferences(record.preferences), persistent: true };
  } catch {
    return { preferences: normalizeDesktopPreferences(sessionPreferences.get(key)), persistent: false };
  }
}

export function saveDesktopPreferences(ownerKey, value, storage = browserStorage()) {
  const preferences = normalizeDesktopPreferences(value), key = desktopPreferencesKey(ownerKey);
  if (!key) return { preferences, persistent: false };
  sessionPreferences.delete(key);
  sessionPreferences.set(key, preferences);
  if (sessionPreferences.size > 64) sessionPreferences.delete(sessionPreferences.keys().next().value);
  try {
    if (!storage) throw new Error("Storage unavailable");
    storage.setItem(key, JSON.stringify({ version: 1, preferences }));
    return { preferences: { ...preferences }, persistent: true };
  } catch {
    return { preferences: { ...preferences }, persistent: false };
  }
}
