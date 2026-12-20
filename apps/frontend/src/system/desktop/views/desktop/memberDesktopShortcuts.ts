/** Personal desktop references. No archive mutations, credentials or file bytes are stored. */
export type FolderReference = { id: string; name: string; kind?: string };
export type DesktopShortcutTarget =
  | { kind: "folder"; folder: FolderReference; trail: FolderReference[] }
  | { kind: "documents" }
  | { kind: "application"; applicationId: string };
export type DesktopShortcut = { id: string; title: string; target: DesktopShortcutTarget };
type StoragePort = Pick<Storage, "getItem" | "setItem">;

const PREFIX = "bonni.desktop.shortcuts.v1";
const sessions = new Map<string, DesktopShortcut[]>();
const MAX_SHORTCUTS = 250;

export function desktopOwnerScope(owner: unknown, organization: unknown = ""): string | null {
  const account = String(owner ?? "").trim();
  if (!account) return null;
  return JSON.stringify([String(organization ?? "").trim(), account]);
}

export function shortcutStorageKey(scope: string | null): string | null {
  return scope ? `${PREFIX}:${encodeURIComponent(scope)}` : null;
}

function browserStorage(): StoragePort | null {
  try { return globalThis.window?.localStorage ?? null; } catch { return null; }
}

function label(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 150) : "";
}

function folderReference(value: unknown): FolderReference | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (typeof input.id !== "string" || !input.id.trim() || input.id.length > 500) return null;
  return { id: input.id, name: label(input.name) || "Ordner",
    ...(typeof input.kind === "string" ? { kind: input.kind.slice(0, 60) } : {}) };
}

export function normalizeShortcutTarget(value: unknown): DesktopShortcutTarget | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  if (input.kind === "documents") return { kind: "documents" };
  if (input.kind === "application" && typeof input.applicationId === "string"
    && input.applicationId.trim() && input.applicationId.length <= 200) {
    return { kind: "application", applicationId: input.applicationId };
  }
  if (input.kind !== "folder") return null;
  const folder = folderReference(input.folder);
  if (!folder) return null;
  const trail = (Array.isArray(input.trail) ? input.trail : []).slice(0, 100)
    .map(folderReference).filter((entry): entry is FolderReference => Boolean(entry));
  if (trail.at(-1)?.id !== folder.id) trail.push(folder);
  return { kind: "folder", folder, trail };
}

export function normalizeDesktopShortcuts(value: unknown): DesktopShortcut[] {
  const ids = new Set<string>();
  const result: DesktopShortcut[] = [];
  for (const raw of Array.isArray(value) ? value.slice(0, MAX_SHORTCUTS) : []) {
    if (!raw || typeof raw !== "object") continue;
    const title = label(raw.title), target = normalizeShortcutTarget(raw.target);
    if (typeof raw.id !== "string" || !/^shortcut-[A-Za-z0-9-]{1,100}$/.test(raw.id)
      || ids.has(raw.id) || !title || !target) continue;
    ids.add(raw.id);
    result.push({ id: raw.id, title, target });
  }
  return result;
}

export function readDesktopShortcuts(scope: string | null, storage: StoragePort | null = browserStorage()) {
  const key = shortcutStorageKey(scope);
  if (!key) return { shortcuts: [] as DesktopShortcut[], persistent: false };
  try {
    if (!storage) throw new Error("Storage unavailable");
    const saved = JSON.parse(storage.getItem(key) || "null");
    const shortcuts = sessions.get(key) ?? normalizeDesktopShortcuts(saved?.version === 1 ? saved.shortcuts : []);
    return { shortcuts: normalizeDesktopShortcuts(shortcuts), persistent: true };
  } catch {
    return { shortcuts: normalizeDesktopShortcuts(sessions.get(key) ?? []), persistent: false };
  }
}

export function saveDesktopShortcuts(scope: string | null, value: unknown, storage: StoragePort | null = browserStorage()) {
  const key = shortcutStorageKey(scope), shortcuts = normalizeDesktopShortcuts(value);
  if (!key) return { shortcuts: [] as DesktopShortcut[], persistent: false };
  sessions.set(key, shortcuts);
  try {
    if (!storage) throw new Error("Storage unavailable");
    storage.setItem(key, JSON.stringify({ version: 1, shortcuts }));
    return { shortcuts, persistent: true };
  } catch { return { shortcuts, persistent: false }; }
}

export function createDesktopShortcut(value: { title?: unknown; target?: unknown }, id?: string): DesktopShortcut | null {
  const title = label(value.title), target = normalizeShortcutTarget(value.target);
  if (!title || !target) return null;
  const generated = id || `shortcut-${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
  return normalizeDesktopShortcuts([{ id: generated, title, target }])[0] ?? null;
}

export function renameDesktopShortcut(shortcuts: DesktopShortcut[], id: string, title: unknown) {
  const nextTitle = label(title);
  if (!nextTitle) return shortcuts;
  return shortcuts.map((entry) => entry.id === id ? { ...entry, title: nextTitle } : entry);
}

export function removeDesktopShortcut(shortcuts: DesktopShortcut[], id: string) {
  return shortcuts.filter((entry) => entry.id !== id);
}

export function shortcutLocation(target: DesktopShortcutTarget) {
  if (target.kind === "documents") return { documents: true, folder: null, trail: [] };
  if (target.kind === "application") return null;
  // The receiving archive page fetches this ID again and enforces current server permissions.
  return { folder: target.folder, trail: target.trail };
}
